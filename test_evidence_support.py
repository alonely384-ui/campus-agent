"""Offline regression cases for measured quantities and split citations."""
import copy
import json
from pathlib import Path
import unittest

from evidence_support import claim_issues, complete_citations, citation_text
from insight_service import _clean_model

ROOT = Path(__file__).resolve().parent
INS12 = ROOT.parents[1] / "ins12"


class EvidenceSupportTests(unittest.TestCase):
    def test_original_numeric_regressions(self):
        samples = json.loads((INS12 / "assigned/demo/numeric-audit-results.json").read_text("utf8"))["samples"]
        for sample in samples:
            if sample["expected_fact_support"] is None:
                continue
            with self.subTest(sample=sample["id"]):
                issues = claim_issues(sample["claim"], sample["quote"],
                    metadata_text=sample["quote"], years={2017, 2023})
                self.assertEqual(not issues, sample["expected_fact_support"], issues)

    def test_ratio_objects_cannot_swap(self):
        source = "Compared to GPT-3 175B, trainable parameters by 10,000 times and GPU memory requirement by 3 times."
        self.assertFalse(claim_issues("可训练参数减少1万倍，显存需求降低3倍。", source))
        self.assertTrue(claim_issues("可训练参数减少3倍，显存需求降低1万倍。", source))

    def test_normalization_keeps_experiment_values_citation_scoped(self):
        self.assertTrue(claim_issues("使用8张GPU", "We train 6 layers."))
        self.assertTrue(claim_issues("训练100000步", "A model has 100000 parameters."))
        self.assertTrue(claim_issues("减少1万倍", "Reduced by 100 times."))
        self.assertTrue(claim_issues("450万句对", "Only 45 million sentence pairs."))
        self.assertFalse(claim_issues("450万句对", "Approximately 4.5 million sentence pairs."))
        self.assertTrue(claim_issues("使用8张P8 GPU", "We used 8 NVIDIA P100 GPUs."))
        self.assertTrue(claim_issues("base训练12小时", "We trained a model for 12 hours."))

    def test_qlora_split_sentence_in_normal_cleaner(self):
        saved = json.loads((INS12 / "review3/three-paper.json").read_text("utf8"))
        report = saved[-1]["report"] if isinstance(saved, list) else saved.get("report", saved)
        item = next(item for item in report["overview"]["limits"] if "QLoRA" in item["text"])
        before = copy.deepcopy(report)
        raw = {"overview": {"limits": [item]}}
        result = _clean_model(raw, report["documents"], report["evidence"])
        cleaned = result["overview"]["limits"]
        self.assertEqual(len(cleaned), 1)
        extra = [key for key in cleaned[0]["evidence_ids"] if key not in item["evidence_ids"]]
        self.assertTrue(any(":p15:1800" in key for key in extra))
        self.assertEqual(report, before)
        evidence = {row["id"]: row for row in report["evidence"]}
        combined = citation_text(cleaned[0]["evidence_ids"], evidence)
        self.assertIn("can match full 16-bit finetuning performance at 33B and 65B", combined)

    def test_completion_is_same_page_and_version_only(self):
        evidence = {
            "doc:p1:0": {"id": "doc:p1:0", "document_id": "doc", "page": 1, "quote": "sup", "version_hash": "v1"},
            "doc:p1:3": {"id": "doc:p1:3", "document_id": "doc", "page": 1, "quote": "port", "version_hash": "v2"},
        }
        self.assertEqual(complete_citations(["doc:p1:0"], evidence), ["doc:p1:0"])
        evidence["doc:p1:3"]["version_hash"] = "v1"
        self.assertEqual(complete_citations(["doc:p1:0"], evidence), ["doc:p1:0", "doc:p1:3"])
        self.assertEqual(citation_text(["doc:p1:3", "doc:p1:0"], evidence), "\nsupport")

    def test_cleaner_holds_wrong_condition_and_retains_correct_condition(self):
        documents = [{"document_id": "d", "title": "Paper"}]
        evidence = [{"id": "E1", "document_id": "d", "page": 7, "quote":
            "For base models, we trained 100,000 steps or 12 hours. For big models, we trained 300,000 steps (3.5 days).",
            "version_hash": "v1"}]
        def clean(text):
            return _clean_model({"overview": {"limits": [{"text": text, "evidence_ids": ["E1"]}]}}, documents, evidence)
        self.assertEqual(len(clean("base模型训练100000步或12小时。")["overview"]["limits"]), 1)
        wrong = clean("base模型训练300000步或3.5天。")
        self.assertEqual(wrong["overview"]["limits"], [])
        self.assertTrue(any(issue.get("unsupported_numbers") for issue in wrong["pending_verification"]))


if __name__ == "__main__":
    unittest.main()
