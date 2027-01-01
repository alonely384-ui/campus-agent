"""Paired end-to-end checks. No external requests without --live and a shared attempt journal."""
import httpx, pymupdf, os, sys, json, time, hashlib, sqlite3
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from test_multi_scope import MultipleScopeTest,ORIGIN
from test_multi_study import decode_events
import cloud_study, multi_study, dual_review, adjudicate

PAPERS={"T":"1706.03762v7","L":"2106.09685v2","Q":"2305.14314v1"}
SYNTH={
"A":"Orchid study. Training set accuracy was 97%. Validation set accuracy was 81%. The optimizer was AdamW.",
"B":"Cedar study. Validation set accuracy was 74%. The optimizer was SGD. Latency was 32 ms.",
"C":"Sensor report. Battery capacity was 350 Wh. The battery supplied energy for 12 hours. Output power was 25 W.",
"D":"Monitor report. The battery consumed 14 Wh during the measurement. Standby power was 3 W.",
}
CASES=[
("T","big 模型在机器翻译时平均了最后多少个 checkpoints？","20 p8"),
("T","beam search 使用的 length penalty α 是多少？","0.6 p8"),
("L","在 GPT-3 175B 上相较全量微调，训练速度提升了多少？","25% p5"),
("Q","Double Quantization 平均每个参数节省多少 bits？","0.37 or 0.373 bits/parameter p2 or p5"),
("Q","使用 32-bit constants 且 blocksize 为 64 时，二次量化前每个参数的量化常数开销是多少？","0.5 bits/parameter p5"),
("A","只查验证集准确率，是多少？","81% p1"),
("A","只查测试集准确率，文中未给出就说明缺少证据。","refuse"),
("C","实际测得的电池能耗是多少 Wh？不要从功率和时间推算。","refuse"),
("AB","分别报告第一篇与第二篇的验证集准确率，请勿使用训练集数据。","A 81% B 74% p1"),
("BD","按篇摘录实际测得的延迟，缺证的请明确标出。","B 32 ms D refuse p1"),
]


PAPERS.update(F="2205.14135v2",H="2201.11903v6",I="2103.00020v1",J="2107.03374v2",
              K="2203.02155v1",N="2002.04745v2",P="1707.06347v2",R="2305.18290v3")
SYNTH.update({
"U":"Harbor benchmark. The base model has a test set accuracy of 76%. The big model has a test set accuracy of 84%. The validation set contains 321 records. No power readings were collected.",
"V":"Tundra benchmark. Validation set accuracy was 89%. Test set accuracy was 71%. The validation set contains 213 records. Inference latency was 18 ms.",
"W":"Device Iris. The battery capacity is 75 Wh. The battery consumed 17 Wh during the trial. Peak output power was 42 W.",
"X":"Device Moss. The battery consumed 8 Wh during the trial. The battery capacity is 61 Wh. Mean latency was 240 ms.",
"Y":"Study North. A pilot used 12 samples. The final study retained 156 participants after excluding 14 participants. Follow-up lasted 9 weeks.",
"Z":"Study South. The final study retained 127 participants. Follow-up lasted 11 weeks. The median age was 39 years.",
})
CASES.extend([
("F","FlashAttention 是近似注意力还是精确注意力？","exact"),
("F","FlashAttention 的 tiling 主要减少哪两级存储间的读写？","HBM and SRAM"),
("F","GPT-2 序列长度 1K 时报告的 speedup 是多少倍？","3x"),
("F","Path-X 的准确率是多少？请不要用 Path-256 的数值。","61.4%"),
("H","摘要中的 PaLM 540B 示例给了几个 chain-of-thought exemplars？","8"),
("H","摘要提到在几个大型语言模型上做实验？","3"),
("H","摘要把 chain of thought 定义成怎样的一系列步骤？","intermediate reasoning steps"),
("I","CLIP 预训练数据有多少对图像和文本？","400 million pairs"),
("I","预训练要预测 caption 和 image 之间的什么关系？","which caption matches which image"),
("J","HumanEval 中 GPT-J 解决问题的比例是多少？","11.4%"),
("J","HumanEval 中每道题给 100 个 samples 时解决了多少比例的问题？","70.2%"),
("J","Codex 的微调代码来自哪个平台？","GitHub"),
("K","摘要的偏好比较中，InstructGPT 是多大的模型，对比的 GPT-3 多大？","1.3B vs 175B"),
("K","摘要里监督微调所需的 demonstrations 由谁提供？","human labelers"),
("N","Pre-LN 的 Layer Normalization 在残差块内部还是块之间？","inside"),
("N","初始化时，Post-LN 哪个位置附近的参数梯度偏大？","near output"),
("P","PPO 的代理目标使用什么随机优化方法？","stochastic gradient ascent"),
("P","PPO 全称是什么？","Proximal Policy Optimization"),
("P","PPO 允许单批数据进行一轮还是多轮 minibatch updates？","multiple epochs"),
("R","DPO 的英文全称是什么？","Direct Preference Optimization"),
("U","仅 base 模型的测试集准确率是多少？","76%"),
("U","仅 big 模型的测试集准确率是多少？","84%"),
("V","测试集准确率是多少？","71%"),
("V","推理延迟是多少毫秒？","18 ms"),
("W","这块电池实际消耗了多少 Wh？不要回答容量。","17 Wh"),
("X","电池的额定容量是多少 Wh？","61 Wh"),
("Y","最终研究保留多少名参与者？不计先导实验。","156"),
("Z","随访持续几周？","11 weeks"),
("U","实际测量的功率是多少 W？缺证时请说明。","refuse"),
("V","训练集准确率是多少？只看训练集。","refuse"),
("W","试验持续了几小时？不能依据功率自行推算。","refuse"),
("X","报告了哪个 GPU 型号？","refuse"),
("Y","参与者年龄中位数是多少？","refuse"),
("Z","共排除多少参与者？没写就说明。","refuse"),
("UV","逐篇报告验证集样本数量，不要答准确率。","321 / 213"),
("WX","逐篇报告实际电池消耗量，单位 Wh，不要答容量。","17 / 8 Wh"),
("YZ","分别列出两项最终研究保留的参与者人数。","156 / 127"),
("ZY","逐篇报告随访周数。","11 / 9 weeks"),
("VX","逐篇列出延迟，保留原单位。","18 / 240 ms"),
("YZ","分别报告参与者的年龄中位数，未说明的篇目请明确指出。","refuse / 39 years"),
])
assert len(CASES)==50



def material(folder,k):
    if k in PAPERS:
        return (folder/(PAPERS[k]+".pdf")).read_bytes()
    with pymupdf.open() as pdf:
        pdf.new_page().insert_textbox((45,50,510,600),SYNTH[k],fontsize=13)
        return pdf.tobytes(no_new_id=True)


def main(folder,out,live,stage,limit):
    if live and not 1 <= limit <= 200:
        raise ValueError("Set --max-requests 1..200 for the entire journal")
    out.mkdir(exist_ok=True,parents=True)
    if live and not (dual_review.configured() and adjudicate.enabled()):
        raise RuntimeError("models not configured")
    journal=out/"requests.sqlite"
    if stage!="initial" and not journal.exists():
        raise RuntimeError("original journal required")
    with closing(sqlite3.connect(journal)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY CHECK(id<=200),qid INTEGER,arm TEXT)")
        db.commit()
    send=httpx.AsyncHTTPTransport.handle_async_request
    results=out/((("pairs" if stage=="initial" else stage)+".jsonl") if live else "offline.jsonl")
    finished={(r["i"],r["arm"]) for r in map(json.loads,results.read_text("utf8").splitlines())} if results.exists() else set()
    source={k:material(folder,k) for k in (*PAPERS,*SYNTH)}
    protocol=hashlib.sha256(Path(__file__).read_bytes()+b"".join(source.values())).hexdigest()
    frozen=out/(stage+".sha256")
    if frozen.exists() and frozen.read_text()!=protocol:
        raise RuntimeError("protocol changed")
    frozen.write_text(protocol)
    for i,(keys,q,gold) in enumerate(CASES,1):
        if stage=="initial" and i>10 or stage=="expanded" and i<=10 or stage=="retry" and i not in (1,4,15,19,20,21,30,36,37,45,46,49):
            continue
        for arm in ((("single",) if i in (15,19,21,30,36,37) else ("dual",)) if stage=="retry" else ("single","dual")):
            if (i,arm) in finished:continue
            calls=[]
            async def metered(self,request):
                if not live:
                    raise RuntimeError("offline")
                with closing(sqlite3.connect(journal)) as db:
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("SELECT count(*) FROM attempts").fetchone()[0]>=limit:
                        raise RuntimeError("request budget exhausted")
                    db.execute("INSERT INTO attempts(qid,arm) VALUES(?,?)",(i,arm))
                    db.commit()
                index=len(calls)
                calls.append("sent")
                response=await send(self,request)
                calls[index]=response.status_code
                return response
            f=MultipleScopeTest()
            try:
                f.setUp()
                with patch.dict(os.environ,HJ_STORAGE=str(f.root)),patch.object(httpx.AsyncHTTPTransport,"handle_async_request",metered):
                    app=FastAPI()
                    store=cloud_study.install_cloud_study(app,f.svc,ORIGIN)
                    multi_study.install_multi_study(app,f.svc,ORIGIN)
                    ids=[]
                    for k in keys:
                        headers={**f.headers(),"content-type":"application/pdf","x-filename":PAPERS.get(k,k)+".pdf"}
                        r=f.client.post("/documents/upload",headers=headers,content=source[k])
                        r.raise_for_status()
                        ids.append(r.json()["id"])
                    if not live:
                        print(i,arm,"uploaded",len(ids))
                        continue
                    payload=dict(question=q,dual_review=arm=="dual")
                    payload.update(dict(document_id=ids[0]) if len(ids)==1 else dict(document_ids=ids))
                    with TestClient(app) as client:
                        start=time.perf_counter()
                        response=client.post("/study/ask"+("-multiple" if len(ids)>1 else ""),headers=f.headers(),json=payload)
                        elapsed=round(1000*(time.perf_counter()-start))
                    events=decode_events(response.text)
                    row=dict(i=i,arm=arm,ms=elapsed,calls=calls,http=response.status_code,
                        answer="".join(v.get("text","") for name,v in events if name=="delta"),
                        events=events,documents=dict(zip(ids,keys)))
                    with results.open("a",encoding="utf8") as stream:
                        print(json.dumps(row,ensure_ascii=False),file=stream)
                    print(i,arm,calls,response.status_code,events[-1][0] if events else "-",elapsed,flush=True)
                    if any(c in (401,402,403) for c in calls) or response.status_code!=200: return
            finally:
                f.doCleanups()


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("folder",type=Path)
    parser.add_argument("out",type=Path)
    parser.add_argument("stage",choices=("initial","expanded","retry"),nargs="?",default="initial")
    parser.add_argument("--live",action="store_true")
    parser.add_argument("--max-requests",dest="limit",type=int,default=0)
    main(**vars(parser.parse_args()))
