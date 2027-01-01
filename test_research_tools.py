import json
from unittest.mock import patch

import pytest

import adjudicate
from experiment_scope import permits
from multi_scope import ScopedDocument,SelectionScope
from research_plan import plan


def run(q,*texts):
    from multi_scope import SelectionGuard
    scope=SelectionScope(1,tuple(ScopedDocument(str(i)*32,str(i)+".pdf",str(i)*64,tuple(t.split("|"))) for i,t in enumerate(texts,1)))
    with patch.object(SelectionGuard,"assert_fresh",return_value=None):
        guard=object.__new__(SelectionGuard)
        steps=list(plan(guard,scope,q))
    assert len(steps)<=5
    return steps


def test_gaps_and_conditional_tools():
    a="We propose efficient battery recycling. We reduce energy usage by 24 percent."
    b="This is a study on optics.|Appendix|The battery energy consumption was 50 Wh."
    with patch("research_plan.extract",side_effect=AssertionError("unused graph")):
        s=run("比较两篇论文的电池能耗",a,b)
        assert len(s[-1]["findings"])==1
        assert s[-1]["findings"][0]["page"]==3
        assert s[-1]["status"]=="insufficient"
        assert s[-2]["tool"]=="expand"
        s=run("比较两篇论文的电池能耗",b.split("|")[-1],"The battery energy consumption was 26 Wh.")
        assert [x.get("tool") for x in s]==["plan","search",None]
        assert s[-1]["status"]=="review"
    s=run("这些论文之间有哪些引用关系？",a,b)
    assert [x.get("tool") for x in s]==["plan","graph",None]
    assert s[-1]["status"]=="insufficient"


@pytest.mark.parametrize("q,yes,no",[
    ("比较两篇论文的验证集准确率","Validation set accuracy was 72%.","Test set accuracy was 90%."),
    ("比较测试集准确率","Test set accuracy was 91%.","Training set accuracy was 99%."),
    ("比较 CIFAR-10 准确率","CIFAR-10 accuracy reached 72%.","CIFAR-100 accuracy reached 94%."),
])
def test_scope_gate(q,yes,no):
    assert permits(q,yes) and not permits(q,no)
    assert adjudicate.eligible_sources(q,{"a":yes,"b":no})=={"a":yes}
    out=run(q,yes,no)[-1]
    assert [x["quote"] for x in out["findings"]]==[yes]


def test_surveys_and_limitations():
    text="We propose a lightweight encoder. Our results show a reduction in runtime. Future work will study larger datasets."
    with patch("research_plan.extract",side_effect=RuntimeError()):
        s=run("梳理所选论文的方法、结果和局限，生成综述提纲",text,text)
        assert any(step.get("failed") for step in s)
        assert len(s[-1]["findings"])==6
        assert all(x["count"]==2 for x in s[-1]["comparison"])
    s=run("逐篇列出局限与未来工作",text,"We measure system speed.|\nReferences\n|Future work will use a different model.")
    assert len(s[-1]["findings"])==1
    assert "Future work" in s[-1]["findings"][0]["quote"]


def test_no_second_pass_when_only_wrong_split(monkeypatch):
    import test_dual_api
    case=test_dual_api.DualApi()
    case.setUp()
    try:
        monkeypatch.setenv("HJ_RECHECK","1")
        case.body["question"]="测试集准确率是多少？"
        quote="Validation set accuracy was 72%."
        requests=[]
        async def respond(name,prompt,**kw):
            requests.append(name)
            return json.dumps(dict(claims=[dict(topic="answer",statement=quote,quote=quote,evidence_id="E1",page=1)])),{}
        with patch("dual_review.complete",respond),patch("cloud_study._extract",return_value=[dict(page=1,quote=quote)]):
            answer=case.ask().text
        assert len(requests)==2 and "未发起额外" in answer
        assert "暂无可采纳" in answer
    finally:
        case.doCleanups()

def test_numeric_disagreement():
    out=run("比较验证集准确率","Validation set accuracy was 88%.","Validation set accuracy was 89%.")[-1]
    assert out["comparison"][0]["numeric_difference"]
    assert not run("比较验证集准确率","Validation set accuracy was not reported.","Test set accuracy was 99%.")[-1]["findings"]


@pytest.mark.parametrize("shift,repeat,expected",[(0,False,True),(20,False,False),(0,True,False)])
def test_unfamiliar_table(tmp_path,shift,repeat,expected):
    import pymupdf
    import layout_evidence as le
    from legacy_reader import _exact_span
    path=tmp_path/"trial.pdf"
    with pymupdf.open() as pdf:
        for _ in range(2 if repeat else 1):
            page=pdf.new_page()
            page.insert_text((60,60),"Table 17: Detector results")
            for n,line in enumerate([["Detector","Specificity","Fscore"],["Falcon","82.561%","71.412%"],["Puffin","79.230%","83.560%"]]):
                for i,word in enumerate(line):
                    width=pymupdf.get_text_length(word,fontsize=11)
                    page.insert_text((90+140*i-width/2+(shift if n==2 and i==2 else 0),100+n*22),word)
        pdf.save(path)
    result=le.lookup(path,"查表17，Puffin 行 Fscore 列是多少？")
    assert bool(result)==expected
    if result:
        assert "83.560%" in result[1]
        with pymupdf.open(path) as doc:
            assert all(_exact_span(doc[n-1],s) for n,s in result[3])


def test_scanned_research():
    import os
    import pymupdf
    import test_multi_scope
    if not os.getenv("TESSDATA_PREFIX"):
        pytest.skip("optional OCR language data")
    f=test_multi_scope.MultipleScopeTest()
    f.setUp()
    try:
        with pymupdf.open() as text,pymupdf.open() as scan:
            page=text.new_page()
            page.insert_text((50,100),"Validation set accuracy was 84%.",fontsize=18)
            page.insert_text((50,160),"Training set accuracy was 99%.",fontsize=18)
            image=page.get_pixmap(dpi=180)
            target=scan.new_page()
            target.insert_image(target.rect,pixmap=image)
            response=f.client.post("/documents/upload",content=scan.tobytes(),
                headers={**f.headers(),"content-type":"application/pdf","x-filename":"trial.pdf"}).json()
        assert response["ocr"]=="indexed"
        second=f.upload("Validation set accuracy was 73%.")
        res=f.client.post("/study/selection/research",headers=f.headers(),
            json=dict(document_ids=[response["id"],second],question="比较验证集准确率"))
        out=json.loads(res.text.splitlines()[-1])
        assert len(out["findings"])==2
        assert "84%" in out["findings"][0]["quote"] and "73%" in out["findings"][1]["quote"]
        assert "99%" not in res.text
    finally:
        f.doCleanups()


def test_composite_request_keeps_named_tools_and_scientific_terms():
    from research_tools import route
    q = "逐篇列出研究方法与未来工作，并检查引用关系"
    task = route(q)
    assert task.graph and task.facets == ("研究方法", "局限与展望")
    assert not task.terms
    text = "We propose a lightweight encoder. Future work will study longer texts."
    result = run(q, text, text)[-1]
    assert len(result["findings"]) == 4
    assert "battery" in " ".join(route("比较电池能耗，并检查引用关系").terms)


def test_baseline_or_split_word_does_not_establish_a_limitation():
    for text in ("tion cannot be applied to online learning tasks.",
                 "Previous methods cannot handle new devices.",
                 "We show that the baseline cannot handle new devices."):
        result = run("比较两篇论文的局限", text, "Our model is limited by memory.")[-1]
        assert [item["quote"] for item in result["findings"]] == ["Our model is limited by memory."]
        assert result["status"] == "insufficient"
