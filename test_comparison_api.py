import json
import re
import unittest
import httpx
from unittest.mock import patch
import test_multi_study as fixtures
from test_multi_study import decode_events
from comparison_contract import MatrixStore


class ComparisonAPITest(unittest.TestCase):
    # Reuse upload/auth fixtures without inheriting and duplicating the old tests.
    setUp = fixtures.MultiStudyTest.setUp
    headers = fixtures.MultiStudyTest.headers
    upload = fixtures.MultiStudyTest.upload
    ask = fixtures.MultiStudyTest.ask
    history = fixtures.MultiStudyTest.history
    ledger = fixtures.MultiStudyTest.ledger
    mock_provider = fixtures.MultiStudyTest.mock_provider

    def provider(self, request):
        payload = json.loads(request.content)
        self.calls.append(payload)
        self.assertEqual(payload["max_tokens"], 1800)
        self.assertIn("output_schema", payload["messages"][0]["content"])
        prompt = payload["messages"][-1]["content"]
        records = re.findall(r"\[(E\d+)\] 文档([a-f0-9]{32})《([^》]*)》PDF第(\d+)页\n(.*?)(?=\n\n\[E|\n\n问题\n|$)", prompt, re.S)
        cells = []
        for alias, doc, title, page, quote in records:
            cells.append({"document_id": doc, "dimension": "通量", "status": "evidence_found",
                "value": quote.strip(), "condition": "", "evidence": [{"id": alias, "quote": quote.strip()}]})
        if self.variant == "partial": cells = cells[:1]
        if self.variant == "all_missing": cells = []
        if self.variant == "foreign": cells[0]["evidence"][0]["id"] = cells[1]["evidence"][0]["id"]
        if self.variant == "bad_number": cells[0]["value"] = "Photon flux is 9999 units."
        answer = json.dumps({"cells": cells}) if self.variant != "bad_json" else '{"cells":'
        events = []
        for i in range(0, len(answer), 11):
            events.append({"choices": [{"delta": {"content": answer[i:i+11]}, "finish_reason": None}]})
        events.extend([{"choices": [{"delta": {}, "finish_reason": "length" if self.variant == "truncated" else "stop"}]},
                       {"choices": [], "usage": {"prompt_tokens": 90, "completion_tokens": 30}}])
        stream = "".join("data: " + json.dumps(event) + "\n\n" for event in events) + "data: [DONE]\n\n"
        return httpx.Response(200, content=stream, headers={"Content-Type": "text/event-stream"})

    def run_question(self, **kwargs):
        with self.mock_provider():
            return self.ask(comparison=True, comparison_format="matrix", comparison_preset="custom", comparison_dimensions=["通量"], **kwargs)

    def test_matrix_single_call_history_and_owner_isolation(self):
        response = self.run_question()
        events = decode_events(response.text)
        self.assertEqual(events[-1][0], "done", response.text)
        matrix = next(data for event, data in events if event == "matrix")
        self.assertFalse(matrix["partial"])
        self.assertEqual(len(matrix["cells"]), 3)
        self.assertEqual(len(self.calls), 1)
        self.assertNotIn("SENTINEL", self.calls[0]["messages"][-1]["content"])
        saved = self.history().json()["history"][0]
        self.assertEqual(saved["matrix"], matrix)
        self.assertEqual(self.history(token=self.bob).status_code, 404)
        owner = self.svc.principal_for_token(self.bob).user_id
        self.assertIsNone(MatrixStore(self.store.path).get(owner, saved["id"]))
        self.assertEqual(self.ledger()[0][0], "completed")

    def test_partial_and_all_missing_are_honest_completed_results(self):
        for variant in ["partial", "all_missing", "bad_number"]:
            self.variant = variant
            response = self.run_question()
            events = decode_events(response.text)
            self.assertEqual(events[-1][0], "done", response.text)
            self.assertTrue(events[-1][1]["partial"])
            self.assertNotIn("9999", "".join(data["text"] for event, data in events if event == "delta"))
            self.assertTrue(self.history().json()["history"][-1]["partial"])

    def test_bad_json_cross_document_and_truncation_publish_no_cells(self):
        for variant, code in [("bad_json", "invalid_comparison_json"), ("foreign", "invalid_comparison_scope"), ("truncated", "model_output_truncated")]:
            self.variant = variant
            events = decode_events(self.run_question().text)
            self.assertEqual(events[-1][1]["code"], code)
            self.assertFalse(any(event in {"delta", "matrix", "evidence"} for event, _ in events))
        self.assertEqual([row[0] for row in self.ledger()], ["failed"] * 3)
        self.assertEqual(self.history().json()["history"], [])

    def test_empty_custom_dimensions_rejected_before_call(self):
        with self.mock_provider():
            response = self.ask(comparison=True, comparison_format="matrix", comparison_preset="custom")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.ledger(), [])

    def test_real_three_pdf_matrix_prompt_fits_existing_budget(self):
        papers = fixtures.Path(__file__).resolve().parents[3] / "hengjian-v3/demo-data/papers"
        ids = [self.upload(raw=(papers / name).read_bytes(), filename=name) for name in
            ["1706.03762v7.pdf", "2106.09685v2.pdf", "2305.14314v1.pdf"]]
        self.variant = "all_missing"  # Budget/scope test only, not model answer quality.
        events = decode_events(self.run_question(ids=ids).text)
        self.assertEqual(events[-1][0], "done")
        self.assertTrue(events[-1][1]["partial"])
        meta = next(data for event, data in events if event == "meta")
        self.assertGreater(meta["prompt_bytes"], 180000)
        self.assertLessEqual(meta["prompt_bytes"], 300000)
        self.assertEqual(len(self.calls), 1)
        print("REAL_TRIO_MATRIX_PROMPT_BYTES", meta["prompt_bytes"])


if __name__ == "__main__": unittest.main()
