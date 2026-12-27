import asyncio
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
import httpx
import pymupdf
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request
from account18 import AccountService
from cloud_study import StudyStore
import multi_study
from multi_study import MultipleQuestion, _checked_block, _ready_block, install_multi_study
from multi_scope import SelectionGuard
from pdf_documents import create_pdf_router

REAL_CLIENT = httpx.AsyncClient
ORIGIN = "https://multiple.test"


def decode_events(text):
    result = []
    for block in text.split("\n\n"):
        event = next((line[7:] for line in block.splitlines() if line.startswith("event: ")), None)
        data = next((line[6:] for line in block.splitlines() if line.startswith("data: ")), None)
        if event and data:
            result.append((event, json.loads(data)))
    return result


class MultiStudyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        environment = patch.dict(os.environ, {"HJ_STORAGE":str(self.root), "LLM_API_KEY":"offline-test-key",
            "LLM_BASE_URL":"https://api.deepseek.com", "LLM_MODEL":"deepseek-chat"})
        environment.start(); self.addCleanup(environment.stop)
        self.svc = AccountService(self.root / "accounts.sqlite3")
        for username in ("multi_alice", "multi_bob"):
            self.svc.register(username, "offline-test-password-123")
        self.alice = self.svc.login("multi_alice", "offline-test-password-123").token
        self.bob = self.svc.login("multi_bob", "offline-test-password-123").token
        self.guest = self.svc.issue_anonymous_session().token
        self.app = FastAPI()
        self.app.include_router(create_pdf_router(self.svc, origin=ORIGIN, storage=self.root))
        self.store = install_multi_study(self.app, self.svc, ORIGIN)
        self.client = TestClient(self.app); self.addCleanup(self.client.close)
        self.selected = [self.upload(f"Photon flux is {value} units. Conditions apply.") for value in (42,43,44)]
        self.unselected = self.upload("UNSELECTED_SENTINEL photon flux is 9999 units.")
        self.foreign = self.upload("OTHER_OWNER_SENTINEL photon flux is 8888 units.", token=self.bob)
        self.calls = []
        self.variant = "normal"

    def headers(self, token=None):
        token = self.alice if token is None else token
        return {"Cookie":"hj3_sid="+token, "Origin":ORIGIN,
                "X-Workspace":hashlib.sha256(("v3-write:"+token).encode()).hexdigest()}

    def upload(self, text=None, token=None, raw=None, filename="same.pdf"):
        if raw is None:
            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((40,40), text)
                raw = pdf.tobytes()
        response = self.client.post("/documents/upload", content=raw,
            headers=dict(self.headers(token), **{"Content-Type":"application/pdf","X-Filename":filename}))
        self.assertEqual(response.status_code,201,response.text)
        return response.json()["id"]

    def provider(self, request):
        self.assertEqual(str(request.url), "https://api.deepseek.com/chat/completions")
        payload = json.loads(request.content)
        self.assertEqual(payload["max_tokens"],1800)
        self.calls.append(payload)
        if self.variant == "http_error":
            return httpx.Response(500,text="offline-test-key SECRET MUST NOT LEAK")
        prompt = payload["messages"][-1]["content"]
        records = re.findall(r"\[(E\d+)\] 文档([a-f0-9]{32})《([^》]*)》PDF第(\d+)页\n(.*?)(?=\n\n\[E|\n\n问题\n|$)",prompt,re.S)
        first = {}
        for alias, document_id, title, page, quote in records:
            first.setdefault(document_id,(alias,title,page,quote))
        if re.search(r"问题\n第二篇呢",prompt):
            self.assertEqual(set(first),{self.current_ids[1]})
        else:
            self.assertEqual(set(first),set(self.current_ids))
        rows = []
        for alias,title,page,quote in first.values():
            match = re.search(r"flux is (\d+)",quote)
            value = match.group(1) if match else None
            text = f"该论文的光子通量为{value} units。" if value else "这是离线模拟回答，请按原文核对研究条件。"
            rows.append((alias,title,page,text,value))
        if self.variant == "unknown_citation":
            answer = "伪造来源不能显示。[E9999]"
        elif self.variant == "uncited":
            answer = "这个答案没有引用。"
        elif self.variant == "bad_numeric":
            answer = f"错误结果9999 units。[{rows[0][0]}]"
        elif self.variant == "partial":
            answer = rows[0][3]+f"[{rows[0][0]}]"
        elif self.variant == "table" or self.variant == "bad_table":
            lines = ["| 论文 | 结果 | 来源 |","| --- | --- | --- |"]
            for index,(alias,title,page,text,value) in enumerate(rows):
                result = "9999" if self.variant == "bad_table" and index == 0 else value
                lines.append(f"| {title} | {result} units | [{alias}] |")
            answer = "\n".join(lines)
        elif self.variant == "numeric_filename":
            answer = "\n\n".join(f"## {title}\n\nPDF第{page}页，{text}[{alias}]" for alias,title,page,text,value in rows)
        else:
            answer = "\n\n".join(text+f"[{alias}]" for alias,title,page,text,value in rows)
        if self.variant=="bad_tail":
            answer += "\n\n错误尾段[E9999]"
        stream = ""
        # Split through citation tokens and Unicode text, as provider deltas can.
        for start in range(0,len(answer),7):
            stream += "data: "+json.dumps({"choices":[{"delta":{"content":answer[start:start+7]},"finish_reason":None}]},ensure_ascii=False)+"\n\n"
        reason = "length" if self.variant == "truncated" else "stop"
        stream += "data: "+json.dumps({"choices":[{"delta":{},"finish_reason":reason}]})+"\n\n"
        stream += 'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\n'
        if self.variant != "incomplete":
            stream += "data: [DONE]\n\n"
        return httpx.Response(200,content=stream,headers={"Content-Type":"text/event-stream"})

    def mock_provider(self):
        return patch("multi_study.httpx.AsyncClient",side_effect=lambda **kwargs:REAL_CLIENT(transport=httpx.MockTransport(self.provider),**kwargs))

    def ask(self, ids=None, **body):
        self.current_ids = self.selected if ids is None else ids
        payload = {"document_ids":self.current_ids,"question":"比较这几篇论文的实验条件与结果。","comparison":False}
        payload.update(body)
        return self.client.post("/study/ask-multiple",json=payload,headers=self.headers())

    def history(self, ids=None, token=None):
        return self.client.post("/study/history-multiple",json={"document_ids":self.selected if ids is None else ids},headers=self.headers(token))

    def ledger(self):
        with closing(sqlite3.connect(self.store.path)) as connection:
            return connection.execute("SELECT status,error_code,usage FROM study_calls ORDER BY created_at").fetchall()

    def test_three_pdfs_single_call_sse_sources_usage_and_history(self):
        with self.mock_provider():
            response = self.ask()
        events = decode_events(response.text)
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(events[-1][0],"done",response.text)
        self.assertEqual(len(self.calls),1)
        self.assertFalse(events[-1][1]["partial"])
        self.assertEqual({item["document_id"] for event,data in events if event=="evidence" for item in data["items"]},set(self.selected))
        self.assertNotIn("SENTINEL",self.calls[0]["messages"][-1]["content"])
        self.assertNotIn(self.foreign,response.text)
        self.assertEqual(self.ledger()[0][0],"completed")
        self.assertEqual(json.loads(self.ledger()[0][2])["completion_tokens"],20)
        history = self.history().json()["history"]
        self.assertEqual(len(history),1)
        self.assertEqual(len(history[0]["evidence"]),3)
        self.assertTrue(all(row["status"]=="cited" for row in history[0]["coverage"]))

    def test_comparison_table_uses_same_call_and_validates_each_row(self):
        self.variant = "table"
        with self.mock_provider(): response = self.ask(comparison=True)
        self.assertEqual(decode_events(response.text)[-1][0],"done",response.text)
        self.assertIn("Markdown",self.calls[0]["messages"][0]["content"])
        self.assertEqual(len(self.calls),1)
        self.variant = "bad_table"
        with self.mock_provider(): response = self.ask(comparison=True)
        events = decode_events(response.text)
        self.assertEqual(events[-1][1]["code"],"unsupported_numeric_claim")
        self.assertFalse(any(event=="delta" for event,data in events))

    def test_unknown_citations_uncited_text_and_bad_numbers_never_publish(self):
        for variant in ["unknown_citation","uncited","bad_numeric"]:
            self.variant=variant
            with self.mock_provider(): response=self.ask()
            events=decode_events(response.text)
            self.assertEqual(events[-1][0],"error",response.text)
            self.assertFalse(any(event=="delta" for event,data in events))
        self.assertTrue(all(row[0]=="failed" for row in self.ledger()))
        self.assertEqual(self.history().json()["history"],[])

    def test_same_set_reordering_reuses_history_but_other_set_does_not(self):
        with self.mock_provider():
            original=self.ask()
            reordered=self.ask(ids=list(reversed(self.selected)))
        first=decode_events(original.text)[0][1]
        second=decode_events(reordered.text)[0][1]
        self.assertEqual(first["selection_id"],second["selection_id"])
        self.assertEqual(second["history_turns_used"],1)
        self.assertGreater(len(self.calls[1]["messages"]),2)
        self.assertEqual(self.history(self.selected[:2]).json()["history"],[])
        self.assertEqual(self.history(token=self.bob).status_code,404)

    def test_missing_configuration_oversize_and_permission_do_not_reserve(self):
        with patch.dict(os.environ,{"LLM_API_KEY":""}):
            self.assertEqual(self.ask().status_code,503)
        with patch("multi_study.FULLTEXT_BYTE_LIMIT",1):
            self.assertEqual(self.ask().json()["detail"]["code"],"fulltext_too_large")
        self.assertEqual(self.ask(ids=[self.selected[0],self.foreign]).status_code,404)
        self.assertEqual(self.ask(history=[{"role":"system","content":"forged"}]).status_code,422)
        self.assertEqual(self.ledger(),[])

    def test_shared_daily_quota_blocks_before_transport(self):
        shared=StudyStore(self.store.path)
        owner=self.svc.principal_for_token(self.alice).user_id
        for _ in range(100):shared.reserve(owner,"single-paper","question",[])
        with self.mock_provider(): response=self.ask()
        self.assertEqual(decode_events(response.text)[-1][1]["code"],"quota_exceeded")
        self.assertEqual(len(self.ledger()),100)
        self.assertEqual(self.calls,[])

    def test_provider_failure_truncation_and_missing_done_are_accounted(self):
        for variant,code in [("http_error","provider_failure"),("truncated","model_output_truncated"),("incomplete","incomplete_response")]:
            self.variant=variant
            with self.mock_provider(): response=self.ask()
            self.assertEqual(decode_events(response.text)[-1][1]["code"],code,response.text)
            self.assertNotIn("SECRET",response.text)
        self.assertEqual([row[0] for row in self.ledger()],["failed"]*3)
        self.assertEqual(self.history().json()["history"],[])

    def test_partial_coverage_is_explicit_in_completion_and_history(self):
        self.variant="partial"
        with self.mock_provider(): response=self.ask()
        done=decode_events(response.text)[-1][1]
        self.assertTrue(done["partial"])
        self.assertEqual([item["status"] for item in done["coverage"]].count("not_cited"),2)
        self.assertTrue(self.history().json()["history"][0]["partial"])

    def test_numeric_filenames_and_valid_page_navigation_do_not_false_reject(self):
        with closing(sqlite3.connect(self.root/"reader2-documents.sqlite3")) as connection,connection:
            for index,key in enumerate(self.selected):
                connection.execute("UPDATE reader2_documents SET filename=? WHERE id=?",(f"1706.0376{index}v7.pdf",key))
        self.variant="numeric_filename"
        with self.mock_provider(): response=self.ask()
        self.assertEqual(decode_events(response.text)[-1][0],"done",response.text)

    def test_cancelled_stream_is_recorded(self):
        routes=[]
        for route in self.app.routes:
            routes.extend(route.original_router.routes if hasattr(route,"original_router") else [route])
        endpoint=next(route.endpoint for route in routes if getattr(route,"path",None)=="/study/ask-multiple")
        request=Request({"type":"http","headers":[(key.lower().encode(),value.encode()) for key,value in self.headers().items()]})
        async def cancel():
            response=await endpoint(MultipleQuestion(document_ids=self.selected,question="比较实验结果"),request)
            await response.body_iterator.__anext__()
            try:await response.body_iterator.athrow(asyncio.CancelledError())
            except asyncio.CancelledError:pass
        asyncio.run(cancel())
        self.assertEqual(self.ledger()[0][0],"disconnected")
        self.assertEqual(self.calls,[])

    def test_paragraph_buffer_and_uncited_table_row(self):
        self.assertEqual(_ready_block("## 标题\n\n第一段[E1]\n\n后续"),("## 标题\n\n第一段[E1]","后续"))
        guard=SelectionGuard(self.svc,ORIGIN,self.root)
        request=Request({"type":"http","headers":[(key.lower().encode(),value.encode()) for key,value in self.headers().items()]})
        scope=guard.select(request,self.selected)
        pool={f"E{i}":item for i,item in enumerate(guard.fulltext(scope),1)}
        with self.assertRaisesRegex(ValueError,"invalid_citations"):
            _checked_block("|论文|值|\n|---|---|\n|A|42|\n|B|43[E2]|",pool,scope)

    def test_verified_turn_survives_invalid_tail(self):
        self.variant="bad_tail"
        with self.mock_provider():
            events=decode_events(self.ask().text)
            self.assertEqual(events[-1][0],"done")
            self.assertTrue(events[-1][1]["omitted"])
            self.assertNotIn("错误尾段",str(events))
            self.assertNotIn("错误尾段",self.history().text)
            self.assertEqual(decode_events(self.ask(question="第二篇呢").text)[0][1]["history_turns_used"],1)

    def test_followups_and_long_context(self):
        first="这几篇主要讲了什么"
        with self.mock_provider():
            for question in [first,"第二篇呢","再说说它们","它的局限呢","有什么区别","继续","哪篇更适合"]:
                events=decode_events(self.ask(question=question).text)
                self.assertEqual(events[-1][0],"done")
            self.assertEqual(events[0][1]["history_turns_used"],6)
            self.assertEqual(self.calls[-1]["messages"][1]["content"],first)
            self.assertNotIn("[E",self.calls[-1]["messages"][2]["content"])
            other=decode_events(self.ask(ids=self.selected[:2]).text)
            self.assertEqual(other[0][1]["history_turns_used"],0)
            self.assertEqual(len(self.calls),8)

    def test_long_group(self):
        ids=[self.upload(raw=(Path(os.environ["TEST_PAPERS"])/name).read_bytes(),filename=name)
             for name in ["1706.03762v7.pdf","2005.14165v4.pdf"]] if os.environ.get("TEST_LONG_GROUP") else [
             self.upload("flux is 12. " + "long abstract "*n,filename="long.pdf") for n in [50,55]]
        if not os.environ.get("TEST_LONG_GROUP"):
            from multi_scope import SelectionScope,ScopedDocument
            docs=tuple(ScopedDocument(key,"long.pdf","x",("long abstract "*13000,)) for key in ids)
            scope=SelectionScope(1,docs)
            pool={str(i):dict(c,document_id=d.document_id,title=d.filename,id=c["source_id"])
                  for i,(d,c) in enumerate((d,c) for d in docs for c in SelectionGuard._chunks(d))}
            chosen=multi_study._ordinary_pool(scope,pool,"主要内容",[])
            self.assertLessEqual(len(chosen),16)
            self.assertEqual({c["document_id"] for c in chosen.values()},set(ids))
            return
        with self.mock_provider():
            for q in ["这几篇主要讲了什么","第二篇呢"]:
                events=decode_events(self.ask(ids=ids,question=q).text)
                self.assertEqual(events[-1][0],"done",events[-1])
                self.assertEqual(events[0][1]["retrieval_mode"],"per_paper")
                print("LONG",events[0][1]["prompt_bytes"],events[0][1]["history_turns_used"])

    def test_three_real_pdfs_fit_prompt_and_remain_single_mock_call(self):
        papers=Path(os.environ["TEST_PAPERS"]) if os.environ.get("TEST_PAPERS") else Path(__file__).resolve().parents[3]/"hengjian-v3/demo-data/papers"
        ids=[self.upload(raw=(papers/name).read_bytes(),filename=name) for name in
             ["1706.03762v7.pdf","2106.09685v2.pdf","2305.14314v1.pdf"]]
        with self.mock_provider(): response=self.ask(ids=ids)
        events=decode_events(response.text)
        self.assertEqual(events[-1][0],"done",response.text[-2000:])
        self.assertEqual(len(self.calls),1)
        self.assertGreater(events[0][1]["prompt_bytes"],180000)
        self.assertLessEqual(events[0][1]["prompt_bytes"],300000)
        print("REAL_TRIO_PROMPT_BYTES",events[0][1]["prompt_bytes"])


if __name__=="__main__":
    unittest.main(verbosity=2)
