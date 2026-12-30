import json
import os
import unittest
from unittest.mock import patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pymupdf
import test_multi_scope as fixtures
from cloud_study import install_cloud_study, StudyStore
from multi_scope import install_selection_guard


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.MultipleScopeTest()
        f = self.fixture
        self.addCleanup(f.doCleanups)
        f.setUp()
        manifest = {}
        for i in range(2):
            name = f"open-{i}.pdf"
            path = f.root / name
            with pymupdf.open() as doc:
                doc.new_page().insert_text((50,100), f"Photon flux and transfer learning for sample {i}.")
                doc.save(path)
            manifest[name] = dict(filename=name, title=f"Open study {i}", path=str(path))
        # Keep the fixture allowlist independent of the packaged public catalog.
        snapshot = {"/papers/files": {"files": list(manifest.values())}}
        (f.root/"public.json").write_text(json.dumps(snapshot), "utf8")
        catalog_path = patch("public_study.__file__", str(f.root/"public_study.py"))
        catalog_path.start()
        self.addCleanup(catalog_path.stop)
        source = f.root/"manifest.json"
        source.write_text(json.dumps(manifest),"utf8")
        env = patch.dict(os.environ,HJ_PUBLIC_FILES=str(source),HJ_STORAGE=str(f.root),LLM_API_KEY="")
        env.start()
        self.addCleanup(env.stop)
        app=FastAPI()
        install_cloud_study(app,f.svc,fixtures.ORIGIN)
        self.guard=install_selection_guard(app,f.svc,fixtures.ORIGIN,f.root)
        self.client=TestClient(app,headers=f.headers())
        self.addCleanup(self.client.close)
        self.rows=self.client.get("/study/documents").json()["documents"]
        self.ids=[row["document_id"] for row in self.rows if row.get("public")]
        self.assertEqual(len(self.ids),2)

    def test_single_and_isolation(self):
        f=self.fixture
        self.assertNotIn(f.other_owner,[r["document_id"] for r in self.rows])
        self.assertEqual(self.client.get("/study/history/"+self.ids[0]).status_code,200)
        self.assertEqual(self.client.get("/study/history/"+f.other_owner).status_code,404)
        self.assertEqual(self.client.get("/study/documents", headers=f.headers(f.guest)).status_code,403)
        self.assertEqual(self.client.post("/study/ask",json=dict(document_id=self.ids[0],question="photon flux")).status_code,503)

    def test_mixed_and_public(self):
        f=self.fixture
        for ids in (self.ids, [self.ids[0],f.selected[0]]):
            r=self.client.post("/study/selection/validate",json=dict(document_ids=ids,question="photon flux"))
            self.assertEqual(r.status_code,200,r.text[:200])
            self.assertEqual({e["document_id"] for e in r.json()["evidence"]},set(ids))
        self.assertEqual(self.client.post("/study/selection/validate",json=dict(document_ids=[self.ids[0],f.other_owner])).status_code,404)

    def test_limits(self):
        store=StudyStore(self.fixture.root/"isolated.sqlite3")
        for owner in (1,2,3):
            for _ in range(100):
                store.reserve(owner,"test","q",[])
            with self.assertRaises(HTTPException) as error:
                store.reserve(owner,"test","q",[])
            self.assertEqual(error.exception.status_code,429)
            self.assertIn("100",error.exception.detail)
        with self.assertRaises(HTTPException) as error:
            store.reserve(4,"test","q",[])
        self.assertEqual(error.exception.status_code,429)
        self.assertIn("300",error.exception.detail)
