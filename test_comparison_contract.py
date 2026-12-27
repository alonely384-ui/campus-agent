import json
import unittest
from comparison_contract import dimensions_for, parse_matrix, render_answer
from multi_scope import ScopedDocument, SelectionScope


class ComparisonContractTest(unittest.TestCase):
    def setUp(self):
        self.a, self.b = "a" * 32, "b" * 32
        self.scope = SelectionScope(1, (ScopedDocument(self.a, "A.pdf", "v1", ("text",)), ScopedDocument(self.b, "B.pdf", "v2", ("text",))))
        self.pool = {"E1": {"id": self.a+":p1:0", "document_id": self.a, "title": "A.pdf", "page": 1,
            "quote": "Our model uses 117 million parameters. Dataset Alpha."},
            "E2": {"id": self.b+":p2:0", "document_id": self.b, "title": "B.pdf", "page": 2,
            "quote": "Our model uses 175 billion parameters. Dataset Beta."}}

    def cell(self, doc=None, alias="E1", **values):
        cell = {"document_id": doc or self.a, "dimension": "参数规模", "status": "evidence_found",
            "value": "117 million parameters", "condition": "Dataset Alpha.",
            "evidence": [{"id": alias, "quote": self.pool[alias]["quote"]}]}
        cell.update(values)
        return cell

    def parse(self, cells):
        return parse_matrix(json.dumps({"cells": cells}), self.scope, self.pool, ["参数规模"])

    def test_condition_from_separate_excerpt_needs_review(self):
        extra = dict(self.pool["E1"], id=self.a+":p2:0", page=2, quote="Dataset Beta.")
        self.pool["E3"] = extra
        cell = self.cell(condition=extra["quote"])
        cell["evidence"].append({"id":"E3", "quote":extra["quote"]})
        self.assertEqual(self.parse([cell])["cells"][0]["status"], "needs_review")

    def test_document_owner_and_section(self):
        from multi_study import _checked_block
        check = lambda text, state=None: _checked_block(text, self.pool, self.scope, state)
        self.assertEqual(check("B.pdf uses 175 billion parameters [E2]."), ["E2"])
        for wrong in ("A.pdf uses 175 billion parameters [E2].", "The A method uses 175 billion parameters [E2].",
                      "A.pdf 使用175 billion parameters [E1][E2]。"):
            with self.assertRaises(ValueError):
                check(wrong)
        state = {}
        check("## A.pdf\n117 million parameters [E1]", state)
        with self.assertRaises(ValueError):
            check("175 billion parameters [E2]", state)
        check("## B.pdf\n175 billion parameters [E2]", state)

    def test_base_big_asides(self):
        from evidence_support import claim_issues
        source = "Base models trained for 100,000 steps or 12 hours. Big models trained for 300,000 steps\n(3.5 days)."
        self.assertFalse(claim_issues("base为100000步或12小时，big为300000步或3.5天", source))
        self.assertTrue(claim_issues("big为100000步或12小时，base为300000步或3.5天", source))
        for main, other in (("base", "big"), ("big", "base")):
            source = f"For {main} models, unlike {other} models, we trained for 12 hours."
            self.assertTrue(claim_issues(other+"模型训练12小时", source))
            self.assertFalse(claim_issues(main+"模型训练12小时", source))

    def test_official_question_dimensions_and_custom(self):
        self.assertEqual(dimensions_for("GPT参数量与上下文长度变化"), ["参数规模", "上下文长度"])
        self.assertEqual(dimensions_for("GPT-2相对GPT-1的LN位置"), ["LayerNorm位置"])
        self.assertEqual(dimensions_for("Transformer与BERT的encoder继承关系"), ["架构组成"])
        self.assertEqual(dimensions_for("q", "custom", ["训练目标", "训练目标"]), ["训练目标"])
        with self.assertRaises(ValueError): dimensions_for("q", "custom", [])

    def test_cell_sources_missing_and_condition_warning(self):
        matrix = self.parse([self.cell(), self.cell(self.b, "E2", value="175 billion parameters", condition="Dataset Beta.")])
        self.assertFalse(matrix["partial"])
        self.assertEqual(matrix["warnings"][0]["code"], "condition_text_differs")
        self.assertEqual(matrix["cells"][1]["evidence"][0]["page"], 2)
        self.assertIn("175 billion parameters[E2]", render_answer(matrix))
        missing = self.parse([self.cell()])
        self.assertTrue(missing["partial"])
        self.assertIn("当前未提取到", render_answer(missing))
        self.assertNotIn("未报告", render_answer(missing))

    def test_foreign_evidence_duplicate_and_unknown_dimension_fail_closed(self):
        for cells in [[self.cell(alias="E2")], [self.cell(), self.cell()], [self.cell(dimension="invented")], [self.cell(document_id="c"*32)]]:
            with self.assertRaises(ValueError): self.parse(cells)

    def test_numbers_paraphrases_fake_quotes_and_conditions_are_removed(self):
        for override in [{"value": "9999 million parameters"}, {"value": "17 million parameters"}, {"value": "中文臆测更强"},
                         {"condition": "Dataset Gamma."}, {"evidence": [{"id": "E1", "quote": "Invented 117 million parameters"}]}]:
            matrix = self.parse([self.cell(**override)])
            cell = matrix["cells"][0]
            self.assertEqual(cell["status"], "needs_review")
            self.assertEqual(cell["value"], "")
            self.assertEqual(cell["evidence"], [])

    def test_missing_evidence_does_not_publish_model_claim_of_absence(self):
        matrix = self.parse([self.cell(status="not_found", value="This paper never reports hardware")])
        self.assertNotIn("never", render_answer(matrix))

    def test_bad_schema_is_explicit(self):
        for raw in ["truncated {", "[]", '{"cells":"bad"}', '{"cells":[],"summary":"unverified"}']:
            with self.assertRaises(ValueError): parse_matrix(raw, self.scope, self.pool, ["参数规模"])


if __name__ == "__main__": unittest.main()
