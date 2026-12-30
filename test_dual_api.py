import asyncio
import json
import os
import sqlite3
import unittest
from unittest.mock import patch

import dual_review
import test_public_study

ENV = dict(HJ_DUAL_ENABLED="1", GEMINI_CALLS_ENABLED="1", GEMINI_MODEL="gemini-fixture",
           GEMINI_API_KEY="fixture", LLM_MODEL="deepseek-fixture", LLM_API_KEY="fixture",
           LLM_BASE_URL="https://test.invalid/v1")


class DualApi(unittest.TestCase):
    def setUp(self):
        fixture = test_public_study.LibraryTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.client = fixture.client
        self.store = self.client.app.state.prov_study
        self.body = dict(document_id=fixture.ids[0], question="photon flux", dual_review=True)
        self.calls = []
        self.fail = set()
        self.env = patch.dict(os.environ, ENV)
        self.env.start()
        self.addCleanup(self.env.stop)

        async def respond(name, prompt):
            self.calls.append((name, prompt))
            await asyncio.sleep(0)
            if name in self.fail:
                raise TimeoutError("sensitive error")
            item = json.loads(prompt)["evidence"][0]
            claim = dict(topic="answer", statement="Photon flux", evidence_id=item["id"],
                         quote=item["text"], page=item["page"])
            return json.dumps(dict(claims=[claim])), {"tokens":1}
        mock = patch.object(dual_review,"complete",respond)
        mock.start()
        self.addCleanup(mock.stop)

    def ask(self):
        return self.client.post("/study/ask",json=self.body)

    def test_parallel_history(self):
        assert self.client.get("/study/dual-status").json()["available"]
        result=self.ask()
        assert "双模型独立核验" in result.text and "event: done" in result.text, result.text
        assert {name for name,_ in self.calls} == {"DeepSeek","Gemini"}
        assert self.calls[0][1] == self.calls[1][1]
        history=self.client.get("/study/history/"+self.body["document_id"]).json()["history"]
        assert len(history)==1 and "Photon flux [E1]" in history[0]["answer"], history
        with sqlite3.connect(self.store.path) as db:
            assert sorted(r[0] for r in db.execute("select status from study_calls"))==["completed","reviewed"]

    def test_degraded(self):
        self.fail.add("Gemini")
        assert "仅 DeepSeek 返回" in self.ask().text

    def test_failed(self):
        self.fail.update(("DeepSeek","Gemini"))
        text=self.ask().text
        assert "event: error" in text and "sensitive" not in text and "event: done" not in text

    def test_atomic_budget(self):
        self.store.PERSONAL_DAILY=1
        assert "额度" in self.ask().text
        assert not self.calls
        with sqlite3.connect(self.store.path) as db:
            assert not db.execute("select * from study_calls").fetchall()

    def test_disabled(self):
        os.environ.pop("GEMINI_API_KEY")
        assert not self.client.get("/study/dual-status").json()["available"]
        assert self.ask().status_code==503 and not self.calls

    def test_preview(self):
        self.body["preview_only"]=True
        assert self.ask().status_code==503 and not self.calls


class ProviderWire(unittest.IsolatedAsyncioTestCase):
    @patch.dict(os.environ, ENV)
    async def test_requests(self):
        import httpx
        new_client = httpx.AsyncClient
        seen = []

        def respond(request):
            data = json.loads(request.content)
            seen.append(data.get("model", request.url.path.split("/")[-1].split(":")[0]))
            if request.url.host == "test.invalid":
                assert request.url.path == "/v1/chat/completions"
                assert request.headers["authorization"] == "Bearer fixture"
                assert data["messages"][1]["content"] == "question"
                return httpx.Response(200, json={"choices":[{"finish_reason":"stop","message":{"content":"DS"}}]})
            assert str(request.url) == dual_review.GEMINI_API_BASE + "/gemini-fixture:generateContent"
            assert request.headers["x-goog-api-key"] == "fixture"
            assert data["contents"][0]["parts"][0]["text"] == "question"
            return httpx.Response(200, json={"candidates":[{"finishReason":"STOP","content":{
                "parts":[{"thought":True,"text":"hidden"},{"text":"GM"}]}}]})

        def client(**kwargs):
            return new_client(transport=httpx.MockTransport(respond), **kwargs)

        with patch.object(httpx, "AsyncClient", client):
            results = await asyncio.gather(*(dual_review.complete(name, "question") for name in ("DeepSeek","Gemini")))
        assert results == [("DS",{}), ("GM",{})]
        assert sorted(seen) == ["deepseek-fixture", "gemini-fixture"]


def test_pdf_wraps_preserve_original():
    raw="LoRA freezes pre-\ntrained weights and reduces pa-\nrameters from 1.2TB to\n350GB."
    assert dual_review.original_excerpt(raw,"pre-trained weights and reduces parameters from 1.2TB to 350GB.")==raw[13:]
    assert not dual_review.original_excerpt(raw,"1.2TB to 35GB.")
    assert not dual_review.original_excerpt("A-B","AB")


def test_numeric_boundaries_and_later_valid_match():
    for source,fragment in (("350GB","50GB"),("1.2TB","2TB"),("175B","75B"),
                            ("1.2TB","1"),("−3.2%","3.2%"),("10,000","000"),
                            ("8.5 units","8."),("350 GB","350"),("175 billion","175"),
                            ("350GB\nmemory","50GB memory")):
        assert not dual_review.original_excerpt(source,fragment)
    for source,fragment in (("350GB then 50GB","50GB"),("8 GPUs","8 GPUs"),
                            ("1.2TB to\n350GB","1.2TB to 350GB"),("训练8轮","8")):
        assert dual_review.original_excerpt(source,fragment)
