"""Question-driven, extractive evidence cells. No model calls or global retrieval.

Evidence binding is mechanical, not a semantic entailment guarantee. Extractive
values deliberately avoid publishing unsupported translations or paraphrases.
"""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import closing

PRESETS = {
    "architecture": ["架构组成", "训练目标", "LayerNorm位置"],
    "experiment": ["数据集与评测设置", "训练硬件与用量", "指标与结果"],
}
TOPICS = [
    (r"layer\s*norm|(?<![A-Za-z])ln(?![A-Za-z])|归一化", "LayerNorm位置"),
    (r"参数|parameter", "参数规模"),
    (r"上下文|context|窗口", "上下文长度"),
    (r"架构|encoder|decoder|继承|architecture", "架构组成"),
    (r"训练目标|objective|预训练任务", "训练目标"),
    (r"数据集|dataset|评测设置", "数据集与评测设置"),
    (r"硬件|gpu|tpu|训练用量|训练步|training.*(?:time|step)", "训练硬件与用量"),
    (r"指标|结果|bleu|accuracy|performance", "指标与结果"),
]


def dimensions_for(question, preset="auto", custom=()):
    if preset == "custom":
        values = list(dict.fromkeys(value.strip() for value in custom if value.strip()))
        if not 1 <= len(values) <= 5 or any(len(value) > 40 for value in values):
            raise ValueError("invalid_comparison_dimensions")
        return values
    if custom:
        raise ValueError("dimensions_require_custom_preset")
    if preset in PRESETS:
        return PRESETS[preset][:]
    values = [title for pattern, title in TOPICS if re.search(pattern, question, re.I)]
    # A short question-specific dimension is preferable to unrelated fixed rows.
    return values[:5] or ["问题所问要点", "适用条件"]


def prompt_for(dimensions, document_ids):
    schema = {"cells": [{"document_id": "选中文档ID", "dimension": dimensions[0],
        "status": "evidence_found|not_found|needs_review", "value": "原文精确摘录",
        "condition": "可选的原文条件摘录", "evidence": [{"id": "E编号"}]}]}
    return ("本次采用结构化逐项比较，不输出Markdown或代码围栏，只输出一个JSON对象。"
        "对每篇论文的每个维度填一个cell，document_id与dimension必须来自下列清单。"
        "value必须是所引E证据原文中的连续片段，不翻译、不改写、不补全数字；"
        "value与condition尽量简短，各控制在80字符以内，condition与value必须出自同一条E证据。"
        "evidence只需写id，服务端会回填该E的原文；若额外给出quote，须为对应E原文的连续片段且至少8字符。"
        "状态evidence_found表示有可定位摘录，不代表语义已经人工验证。"
        "缺证据填not_found且value/condition为空、evidence为空；存在歧义填needs_review。"
        "缺证据不能声称论文未报告。不要做跨实验排名，不添加额外字段。每格尽量短。"
        "\n维度=" + json.dumps(dimensions, ensure_ascii=False)
        + "\n文档=" + json.dumps(list(document_ids))
        + "\noutput_schema=" + json.dumps(schema, ensure_ascii=False))


def _norm(text):
    return re.sub(r"\s+", " ", text).strip()


def _contains(fragment, source):
    fragment, source = _norm(fragment), _norm(source)
    if not fragment:
        return False
    # Do not turn 175 billion into 5 billion or crop a model/unit token.
    left = r"(?<![A-Za-z0-9_.])" if re.match(r"[A-Za-z0-9]", fragment) else ""
    right = r"(?![A-Za-z0-9_]|[.,]\d)" if re.search(r"[A-Za-z0-9]$", fragment) else ""
    return re.search(left + re.escape(fragment) + right, source) is not None


def parse_matrix(raw, scope, pool, dimensions, *, question=""):
    from experiment_scope import permits
    try:
        data = json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError("invalid_comparison_json") from exc
    if not isinstance(data, dict) or set(data) != {"cells"} or not isinstance(data["cells"], list):
        raise ValueError("invalid_comparison_schema")
    if len(data["cells"]) > len(scope.documents) * len(dimensions):
        raise ValueError("invalid_comparison_schema")
    rows = {}
    for cell in data["cells"]:
        if not isinstance(cell, dict):
            raise ValueError("invalid_comparison_schema")
        if set(cell) - {"document_id", "dimension", "status", "value", "condition", "evidence"}:
            raise ValueError("invalid_comparison_schema")
        doc, dim = cell.get("document_id"), cell.get("dimension")
        if not isinstance(doc, str) or not isinstance(dim, str) or doc not in scope.document_ids or dim not in dimensions:
            raise ValueError("invalid_comparison_scope")
        if (doc, dim) in rows:
            raise ValueError("duplicate_comparison_cell")
        refs = cell.get("evidence", [])
        value, condition = cell.get("value", ""), cell.get("condition", "")
        status = cell.get("status")
        if status not in {"evidence_found", "not_found", "needs_review"} or not isinstance(refs, list):
            raise ValueError("invalid_comparison_schema")
        if not isinstance(value, str) or not isinstance(condition, str) or len(value) > 600 or len(condition) > 400 or len(refs) > 3:
            raise ValueError("invalid_comparison_schema")
        clean_refs = []
        reason = ""
        for ref in refs:
            if not isinstance(ref, dict) or set(ref) not in ({"id"}, {"id", "quote"}):
                raise ValueError("invalid_comparison_schema")
            alias = ref.get("id")
            if not isinstance(alias, str) or alias not in pool or pool[alias]["document_id"] != doc:
                raise ValueError("invalid_comparison_scope")
            item = pool[alias]
            if "quote" in ref:
                quote = ref["quote"]
                if not isinstance(quote, str) or not 8 <= len(quote) <= 600 or not _contains(quote, item["quote"]):
                    reason = "quote_not_in_source"
                    continue
                stored_quote = quote
            else:
                # id-only 引用：模型只给证据编号，服务端回填该 E 的原文窗口，
                # value/condition 仍按同一条原文做子串校验。
                stored_quote = item["quote"]
            clean_refs.append({"id": alias, "source_id": item["id"], "document_id": doc,
                "title": item["title"], "page": item["page"], "quote": stored_quote})
        if status != "evidence_found":
            reason = "needs_review" if status == "needs_review" else "no_evidence_extracted"
        elif not value.strip() or not clean_refs or not any(_contains(value, ref["quote"]) for ref in clean_refs):
            reason = reason or "value_not_in_quote"
        elif condition and not any(_contains(condition, ref["quote"]) for ref in clean_refs):
            reason = "condition_not_in_quote"
        elif condition and not any(_contains(value, ref["quote"]) and _contains(condition, ref["quote"]) for ref in clean_refs):
            reason = "condition_not_bound_to_value"
        elif question:
            clean_refs=[ref for ref in clean_refs if permits(
                question+" "+dim,ref["quote"],value=value,condition=condition)]
            if not clean_refs:
                reason="experimental_condition_mismatch"
        if reason:
            status = "not_found" if reason == "no_evidence_extracted" else "needs_review"
            value, condition, clean_refs = "", "", []
        rows[doc, dim] = {"document_id": doc, "dimension": dim, "status": status,
            "value": value, "condition": condition, "evidence": clean_refs, "reason": reason}
    cells = []
    for dim in dimensions:
        for doc in scope.documents:
            cells.append(rows.get((doc.document_id, dim), {"document_id": doc.document_id,
                "dimension": dim, "status": "not_found", "value": "", "condition": "",
                "evidence": [], "reason": "no_evidence_extracted"}))
    documents = [{"document_id": doc.document_id, "title": doc.filename} for doc in scope.documents]
    warnings = []
    for dim in dimensions:
        conditions = {c["condition"] for c in cells if c["dimension"] == dim and c["condition"]}
        if len(conditions) > 1:
            warnings.append({"dimension": dim, "code": "condition_text_differs",
                "message": "条件摘录不同，需核对数据集、设置和指标后判断是否可比"})
    return {"schema_version": 1, "dimensions": dimensions, "documents": documents, "cells": cells,
        "partial": any(c["status"] != "evidence_found" for c in cells), "warnings": warnings,
        "comparability": "not_assessed", "validation": "exact_source_binding_only"}


def render_answer(matrix):
    titles = {doc["document_id"]: doc["title"] for doc in matrix["documents"]}
    lines = ["以下按问题逐项摘录原文；引用已绑定来源，语义与实验可比性仍需核对。"]
    labels = {"not_found": "当前未提取到该项证据", "needs_review": "该项待核对，未展示未通过校验的内容"}
    for dim in matrix["dimensions"]:
        lines.append("\n" + dim)
        for cell in matrix["cells"]:
            if cell["dimension"] != dim:
                continue
            value = cell["value"] if cell["status"] == "evidence_found" else labels[cell["status"]]
            refs = "".join("[" + ref["id"] + "]" for ref in cell["evidence"])
            lines.append(titles[cell["document_id"]] + "：" + value + refs)
    return "\n".join(lines)


class MatrixStore:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path, timeout=15)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS multi_comparison_cells(call_id TEXT PRIMARY KEY, owner INTEGER NOT NULL, payload TEXT NOT NULL)")

    def save(self, owner, call_id, matrix):
        with closing(sqlite3.connect(self.path, timeout=15)) as db, db:
            db.execute("INSERT INTO multi_comparison_cells VALUES(?,?,?)", (call_id, owner, json.dumps(matrix, ensure_ascii=False)))

    def get(self, owner, call_id):
        with closing(sqlite3.connect(self.path, timeout=15)) as db:
            row = db.execute("SELECT m.payload FROM multi_comparison_cells m JOIN study_calls c ON c.id=m.call_id AND c.owner=m.owner WHERE m.call_id=? AND m.owner=? AND c.status='completed'", (call_id, owner)).fetchone()
        return json.loads(row[0]) if row else None
