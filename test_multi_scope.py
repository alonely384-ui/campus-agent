import copy
import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
import pymupdf
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from starlette.requests import Request
from account18 import AccountService
from multi_scope import MultipleSelection, install_selection_guard
from pdf_documents import create_pdf_router

ORIGIN = "https://scope.test"


class MultipleScopeTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.svc = AccountService(self.root / "accounts.sqlite3")
        for name in ("scope_alice", "scope_bob"):
            self.svc.register(name, "local-test-password-123")
        self.alice = self.svc.login("scope_alice", "local-test-password-123").token
        self.bob = self.svc.login("scope_bob", "local-test-password-123").token
        self.guest = self.svc.issue_anonymous_session().token
        app = FastAPI()
        app.include_router(create_pdf_router(self.svc, origin=ORIGIN, storage=self.root))
        self.guard = install_selection_guard(app, self.svc, ORIGIN, self.root)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.selected = [self.upload(f"Paper {index}. Photon flux is {42 + index} units.") for index in range(3)]
        self.unselected = self.upload("UNSELECTED_SENTINEL photon flux is private context.")
        self.other_owner = self.upload("OTHER_OWNER_SENTINEL photon flux is private context.", token=self.bob)

    def headers(self, token=None):
        token = self.alice if token is None else token
        return {"cookie": "hj3_sid=" + token, "origin": ORIGIN,
                "x-workspace": hashlib.sha256(("v3-write:" + token).encode()).hexdigest()}

    def upload(self, text, token=None):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), text)
            raw = pdf.tobytes()
        response = self.client.post("/documents/upload", content=raw,
            headers=dict(self.headers(token), **{"content-type": "application/pdf", "x-filename": "same.pdf"}))
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def validate(self, **body):
        payload = {"document_ids": self.selected}
        payload.update(body)
        return self.client.post("/study/selection/validate", json=payload, headers=self.headers())

    def scope(self):
        request = Request({"type": "http", "headers": [(key.encode(), value.encode()) for key, value in self.headers().items()]})
        return self.guard.select(request, self.selected)

    def test_three_same_name_pdfs_are_isolated_and_no_model_is_called(self):
        with patch("cloud_study.httpx.AsyncClient", side_effect=AssertionError("no provider calls")):
            response = self.validate(question="photon flux")
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data["document_ids"], self.selected)
        self.assertEqual({item["document_id"] for item in data["evidence"]}, set(self.selected))
        self.assertEqual(len({item["id"] for item in data["evidence"]}), len(data["evidence"]))
        self.assertEqual({doc["filename"] for doc in data["documents"]}, {"same.pdf"})
        self.assertNotIn("SENTINEL", response.text)
        self.assertNotIn(self.other_owner, response.text)
        self.assertNotIn(self.unselected, response.text)
        self.assertNotIn(str(self.root), response.text)
        self.assertEqual(data["model_calls"], 0)
        self.assertFalse((self.root / "cloud3-study.sqlite3").exists())

    def test_malformed_duplicate_empty_and_unsupported_scope_rejected(self):
        bad = [[], [self.selected[0]], [self.selected[0]] * 3, self.selected * 7,
               ["../private.pdf", self.selected[0]], ["public/demo", self.selected[0]],
               [None, self.selected[0]], [123, self.selected[0]]]
        with patch.object(self.guard, "_records", side_effect=AssertionError("invalid body must not query storage")):
            for ids in bad:
                with self.subTest(ids=ids):
                    self.assertEqual(self.validate(document_ids=ids).status_code, 422)
            self.assertEqual(self.validate(mode="all").status_code, 422)
            self.assertEqual(self.validate(owner_id=999).status_code, 422)

    def test_other_owner_and_unknown_id_return_same_generic_error(self):
        other = self.validate(document_ids=[self.selected[0], self.other_owner])
        missing = self.validate(document_ids=[self.selected[0], "f" * 32])
        self.assertEqual(other.status_code, 404)
        self.assertEqual(other.json(), missing.json())
        self.assertNotIn("SENTINEL", other.text)

    def test_login_guest_and_csrf_context(self):
        path = "/study/selection/validate"
        body = {"document_ids": self.selected}
        self.assertEqual(self.client.post(path, json=body).status_code, 401)
        self.assertEqual(self.client.post(path, json=body, headers=self.headers(self.guest)).status_code, 403)
        for headers in [dict(self.headers(), origin="https://other.test"), dict(self.headers(), **{"x-workspace": "bad"})]:
            self.assertEqual(self.client.post(path, json=body, headers=headers).status_code, 403)
        self.svc.logout(self.alice)
        self.assertEqual(self.client.post(path, json=body, headers=self.headers()).status_code, 401)

    def test_missing_file_no_text_and_invalid_question_fail_clearly(self):
        blank = self.upload("")
        response = self.validate(document_ids=[blank, self.selected[0]])
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "document_has_no_text")
        for question in ["   ", "x" * 4001]:
            self.assertEqual(self.validate(question=question).status_code, 422)
        (self.root / "reader2-pdfs" / (self.selected[0] + ".pdf")).unlink()
        self.assertEqual(self.validate().status_code, 404)

    def test_no_match_does_not_fall_back_to_unselected_or_other_owner(self):
        response = self.validate(question="UNSELECTED_SENTINEL")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["evidence"], [])
        self.assertEqual([item["status"] for item in response.json()["coverage"]], ["no_match"] * 3)

    def test_quote_page_version_offset_and_unknown_citations_rejected(self):
        scope = self.scope()
        evidence = self.guard.retrieve(scope, "photon flux")["evidence"]
        valid = self.guard.resolve_citations(scope, [evidence[0]["id"]], evidence)
        self.assertEqual(valid[0]["document_id"], self.selected[0])
        self.assertEqual(self.guard.resolve_citations(scope, [evidence[0]["id"]] * 2, evidence), valid)
        for fields in [{"document_id": self.other_owner}, {"document_id": self.unselected},
                       {"page": True}, {"page": 999}, {"version_hash": "fake"},
                       {"quote": "SENTINEL"}, {"id": evidence[0]["id"].rsplit(":", 1)[0] + ":999999"}]:
            with self.subTest(fields=fields):
                forged = copy.deepcopy(evidence)
                forged[0].update(fields)
                with self.assertRaises(HTTPException) as error:
                    self.guard.resolve_citations(scope, [evidence[0]["id"]], forged)
                self.assertEqual(error.exception.status_code, 502)
        with self.assertRaises(HTTPException):
            self.guard.resolve_citations(scope, [self.other_owner + ":p1:0"], evidence)
        with self.assertRaises(HTTPException):
            self.guard.resolve_citations(scope, ["E1"], evidence)

    def test_original_source_metadata_is_returned_instead_of_model_title(self):
        scope = self.scope()
        evidence = self.guard.retrieve(scope, "photon flux")["evidence"]
        evidence[0]["title"] = "<script>forged title</script>"
        result = self.guard.resolve_citations(scope, [evidence[0]["id"]], evidence)
        self.assertEqual(result[0]["title"], "same.pdf")

    def test_version_changes_after_selection_fail_closed(self):
        scope = self.scope()
        path = self.root / "reader2-pdfs" / (self.selected[0] + ".pdf")
        path.write_bytes(b"modified file")
        with self.assertRaises(HTTPException) as error:
            self.guard.retrieve(scope, "photon flux")
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.validate().status_code, 409)

    def test_owner_reassignment_after_selection_invalidates_scope(self):
        scope = self.scope()
        bob_id = self.svc.principal_for_token(self.bob).user_id
        with closing(sqlite3.connect(self.root / "reader2-documents.sqlite3")) as connection, connection:
            connection.execute("UPDATE reader2_documents SET owner=? WHERE id=?", (bob_id, self.selected[0]))
        with self.assertRaises(HTTPException) as error:
            self.guard.retrieve(scope, "photon flux")
        self.assertEqual(error.exception.status_code, 404)

    def test_corrupt_document_database_does_not_leak_paths(self):
        (self.root / "reader2-documents.sqlite3").write_bytes(b"not sqlite")
        response = self.validate()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn(str(self.root), response.text)

    def test_invalid_version_metadata_and_linked_storage_are_rejected(self):
        with closing(sqlite3.connect(self.root / "reader2-documents.sqlite3")) as connection, connection:
            connection.execute("UPDATE reader2_documents SET sha256=? WHERE id=?", ("invalid非ASCII", self.selected[0]))
        self.assertEqual(self.validate().status_code, 409)
        original = Path.is_symlink
        folder = self.root / "reader2-pdfs"
        with patch.object(Path, "is_symlink", lambda path: path == folder or original(path)):
            self.assertEqual(self.validate().status_code, 404)

    def test_no_question_preflight_returns_metadata_without_raw_pdf_text(self):
        response = self.validate()
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("evidence", response.json())
        self.assertNotIn("Photon flux", response.text)
        self.assertEqual(len(response.json()["documents"]), 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
