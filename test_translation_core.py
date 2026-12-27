import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
import tempfile
import os
import json
from pathlib import Path
import pymupdf
import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from translation_core import aligned_page
from legacy_translate import install_legacy_translate


class TestBlocks(unittest.IsolatedAsyncioTestCase):
    parts = ["The model trains on 8 GPUs [12].", "The formula is $x_1$."]
    boxes = [[0,.1,.8,.2], [0,.3,.8,.4]]

    async def test_blocks(self):
        async def translator(messages):
            return messages[-1]["content"].replace("The model trains on", "训练使用").replace("The formula is", "公式为")
        text, report = await aligned_page(self.parts, self.boxes, translator)
        self.assertIn("8 GPUs [12]", text)
        self.assertEqual(report["anchors"][1]["box"], self.boxes[1])
        self.assertIn("$x_1$", report["anchors"][1]["text"])

    async def test_corruption(self):
        for broken in ("【段落AB】结果【段落AA】错序", "【段落AA】丢公式【段落AB】译文",
                       "【段落AA】错段【段落AB】⟦RPB⟧ ⟦RPA⟧ ⟦RPC⟧"):
            with self.assertRaises(ValueError):
                await aligned_page(self.parts, self.boxes, AsyncMock(return_value=broken))

    async def test_echo(self):
        async def echo(messages):
            return messages[-1]["content"]
        chat = AsyncMock(side_effect=echo)
        with self.assertRaises(ValueError):
            await aligned_page(self.parts, self.boxes, chat)
        self.assertEqual(chat.await_count, 2)


class TestStream(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        path = self.root/"test.pdf"
        with pymupdf.open() as doc:
            for i in range(2):
                page = doc.new_page()
                page.insert_text((65,110),"The model trains on 8 GPUs [12].")
                page.insert_text((65,290),"The formula is $x_1$.")
            doc.save(path)
        patcher = patch.dict(os.environ, HJ_STORAGE=str(self.root), LLM_API_KEY="fixture",
                             LLM_MODEL="mock", LLM_BASE_URL="https://example.invalid")
        patcher.start()
        self.addCleanup(patcher.stop)
        app = FastAPI()
        self.user = SimpleNamespace(user_id=1,is_guest=False)
        svc = SimpleNamespace(principal_for_token=lambda token:self.user)
        install_legacy_translate(app, svc, "https://example.invalid", lambda name,r:(path,{}))
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def stream(self, pages="2,1"):
        r = self.client.get("/paper/test.pdf/translate", params={"pages":pages})
        self.assertEqual(r.status_code,200)
        return [json.loads(s[6:]) for s in r.text.splitlines() if s.startswith("data: ")]

    @staticmethod
    async def translate(url, **kwargs):
        content = kwargs['json']['messages'][1]['content']
        output = content.replace("The model trains on","训练使用").replace("The formula is","公式为")
        return httpx.Response(200, request=httpx.Request("POST",url),
                              json={"choices":[{"message":{"content":output}}]})

    def test_cache(self):
        with patch("httpx.AsyncClient.post",side_effect=self.translate) as mock:
            first=self.stream()
            self.assertEqual([s.get("page") for s in first],[2,1,None])
            self.assertEqual(len(first[0]["preservation"]["anchors"]),2)
            second=self.stream()
            self.assertTrue(all(e["cached"] for e in second[:-1]))
            self.assertEqual(mock.await_count,2)
            self.assertEqual(first[0]["preservation"],second[0]["preservation"])
            self.assertIn("anchors",self.client.get("/paper/test.pdf/translation").json()["pages"]["1"]["preservation"])

    def test_bad_page_not_saved(self):
        bad = httpx.Response(200, request=httpx.Request("POST","https://example.invalid"),
                             json={"choices":[{"message":{"content":"缺失标记"}}]})
        with patch("httpx.AsyncClient.post",return_value=bad):
            results=self.stream("1")
            self.assertTrue(results[0]["fallback"])
            self.assertEqual(self.client.get("/paper/test.pdf/translation").json()["pages"],{})

    def test_guest_denied(self):
        self.user.is_guest=True
        self.assertEqual(self.client.get("/paper/test.pdf/translate").status_code,403)

    def test_flat_cache(self):
        with patch("httpx.AsyncClient.post",side_effect=self.translate) as mock:
            self.stream("1")
            file=next((self.root/"translations").glob("*.json"))
            data=json.loads(file.read_text("utf8"))
            import hashlib
            from legacy_translate import _clean_text
            with pymupdf.open(self.root/"test.pdf") as doc:
                raw=_clean_text(doc[0].get_text("text"))
            data["pages"]["1"]={"hash":hashlib.sha256(raw.encode()).hexdigest()[:16],"markdown":"历史缓存"}
            file.write_text(json.dumps(data),"utf8")
            entry=self.stream("1")[0]
            self.assertTrue(entry["cached"])
            self.assertEqual(entry["markdown"],"历史缓存")
            self.assertIsNone(entry["preservation"])
            self.assertEqual(mock.await_count,1)
