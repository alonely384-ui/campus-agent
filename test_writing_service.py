import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
import pymupdf
from fastapi import FastAPI
from fastapi.testclient import TestClient
from writing_service import install_writing, SECTIONS


class WritingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        path = Path(self.temp.name)/"sample.pdf"
        with pymupdf.open() as doc:
            doc.new_page().insert_text((30,80),"Figure 1: Sample architecture")
            doc.new_page().insert_text((30,80),"Attention mechanisms improve the translation of long documents in this experiment.")
            doc.save(path)
        app = FastAPI()
        app.state.public_manifest = {"paper":{"path":str(path),"filename":"test.pdf"}}
        self.user = SimpleNamespace(user_id=1,is_guest=False)
        self.calls = []
        self.answer = "\n\n".join("## "+s+"\n正文 [C1]" for s in SECTIONS)
        async def mock(*args):
            self.calls.append(args)
            return self.answer
        install_writing(app,lambda r:self.user,lambda r:"abc",
                        {"/papers/files":{"files":[dict(filename="test.pdf",readable=True,title="Attention")]}},mock)
        self.client = TestClient(app,headers={"x-workspace":"abc"})
        self.req = dict(idea="注意力", filenames=["test.pdf"])

    def test_framework(self):
        res = self.client.post("/writing/framework",json=self.req).json()
        self.assertEqual(res["references"][0]["page"],2)
        self.assertIn("[C1]", res["markdown"])
        self.assertFalse(self.calls)

    def test_no_match(self):
        self.assertIn("warning", self.client.post("/writing/framework",json={"idea":"zzzzzz"}).json())

    def test_invalid_input(self):
        for name in ["../../test.pdf","missing.pdf",{},1]:
            self.assertEqual(self.client.post("/d21/draft",json=dict(self.req,filenames=[name])).status_code,422)
        self.assertFalse(self.calls)

    def test_guest(self):
        self.user.is_guest=True
        self.assertEqual(self.client.post("/d21/draft",json=self.req).status_code,403)
        self.assertFalse(self.calls)

    def test_session(self):
        self.assertEqual(self.client.post("/d21/draft",headers={"x-workspace":"bad"},json=self.req).status_code,403)
        self.assertFalse(self.calls)

    def test_draft(self):
        data = self.client.post("/d21/draft",json=self.req).json()
        self.assertEqual(data["references"][0]["local_file"],"test.pdf")
        self.assertIn("translation of long",self.calls[0][3][1]["content"])

    def test_outside(self):
        for suffix in [" [C99]"," [99]"," [C1, C2]"]:
            self.answer += suffix
            self.assertEqual(self.client.post("/d21/draft",json=self.req).status_code,502)

    def test_audit(self):
        body = {"markdown":"论点 [C1] [C2]","references":[{"key":"C1","local_file":"test.pdf","quote":"fake"},{"key":"C2","local_file":"../private.pdf"}]}
        result = self.client.post("/d21/audit",json=body).json()
        self.assertIn("C2",result["answer"])
        self.assertIn("Attention",result["evidence"][0]["lines"][0]["quote"])
        self.assertFalse(self.calls)

    def test_shared_and_missing_numbers(self):
        body = {"markdown":"准确率达 99.7% [C1][C2]。提升 17%。另有描述 [C1][C2]。",
                "references":[{"key":key,"local_file":"test.pdf"} for key in ("C1","C2")]}
        answer = self.client.post("/d21/audit",json=body).json()["answer"]
        self.assertIn("多篇合引，需逐篇确认数字归属：99.7% [C1] [C2]",answer)
        self.assertIn("数字缺少引用：17%",answer)
        self.assertEqual(answer.count("多篇合引"),1)
        self.assertFalse(self.calls)

    def test_translation(self):
        for answer, status in [("We used 3 GPUs [12] $x_1$.",200),("We used 4 GPUs [12] $x_1$.",502),("We used 3 GPUs [12] $x_2$.",502)]:
            self.answer=answer
            res=self.client.post("/writing/zh2en",json={"text":"使用 3 块 GPU [12] $x_1$。"})
            self.assertEqual(res.status_code,status)

    def test_figures(self):
        response = self.client.get("/writing/paper-figures",params={"paper":"Attention"}).json()
        self.assertEqual(response["figures"][0]["image_url"],"/v3/paper/test.pdf/page/1/preview")
        self.assertEqual(self.client.get("/writing/paper-figures",params={"paper":"../private.pdf"}).json()["figures"],[])

    def test_wrong_paper_number(self):
        from writing_service import check_numbers
        lines = [{"quote":"The base model trained on 8 GPUs."}]
        self.assertTrue(check_numbers("训练使用 32 GPUs [C1]", "C1", lines))
        self.assertFalse(check_numbers("训练使用 8 GPUs [C1]", "C1", lines))
        self.assertFalse(check_numbers("训练使用 32 GPUs [C2]", "C1", lines))

    def test_metadata_is_not_a_measurement(self):
        body = self.client.post("/writing/framework",json=self.req).json()
        check = lambda: self.client.post("/d21/audit",json=body).json()["answer"]
        self.assertNotIn("未能支持", check())
        body["markdown"] = body["markdown"].replace("第 2 页","第 1 页")
        self.assertIn("页码与原文不一致", check())
        body["markdown"] += "\n使用了 999999 GPUs [C1]。"
        self.assertIn("999999", check())
