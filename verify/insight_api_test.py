# -*- coding: utf-8 -*-
"""V4 writing-survey · insight_service 论文库复用直测（不调用模型）"""
import hashlib, json, os, shutil, sqlite3, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
DEMO = Path(os.environ["HJ_DEMO_DIR"])
WHITELIST = DEMO / "public-pdf-whitelist.private.json"
ORIGIN = "http://testserver"
TOKEN = "e2e-session"
results = {"checks": [], "ok": True}

def check(name, cond, extra=None):
    results["checks"].append({"name": name, "ok": bool(cond), "extra": extra})
    print(("PASS " if cond else "FAIL ") + name + (" " + json.dumps(extra, ensure_ascii=False) if extra is not None else ""))
    if not cond:
        results["ok"] = False

tmp = tempfile.mkdtemp(prefix="v4-insight-")
os.environ["HJ_STORAGE"] = tmp
os.environ["HJ_PUBLIC_FILES"] = str(WHITELIST)
for key in ("LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL"):
    os.environ.pop(key, None)

from fastapi import FastAPI
from fastapi.testclient import TestClient
from insight_service import install_insight

class Principal:
    def __init__(self, user_id=7, guest=False):
        self.user_id = user_id
        self.is_guest = guest
        self.is_anonymous_session = False

class Svc:
    def __init__(self, guest=False):
        self.guest = guest
    def principal_for_token(self, token):
        return Principal(guest=self.guest)

def make_client(guest=False):
    app = FastAPI()
    install_insight(app, Svc(guest=guest), ORIGIN)
    client = TestClient(app, base_url=ORIGIN)
    client.cookies.set("hj3_sid", TOKEN)
    return client

write_headers = {"origin": ORIGIN, "x-workspace": hashlib.sha256(("v3-write:" + TOKEN).encode()).hexdigest()}

client = make_client()

# 1) 材料列表包含库内论文（与阅读器同一白名单）
r = client.get("/insight/documents")
check("GET /insight/documents 200", r.status_code == 200, {"status": r.status_code})
docs = r.json().get("documents", [])
library = [d for d in docs if d.get("public") is True]
ids = sorted(d["document_id"] for d in library)
check("库内论文进入材料列表", ids == ["public/demo-lora", "public/demo-qlora", "public/demo-transformer"], ids)
check("库内论文标记 ready 且带阅读器文件名", all(d["parse_status"] == "ready" and d["reader_filename"].endswith(".pdf") for d in library),
      [d["reader_filename"] for d in library])

# 2) 直接用库内论文发起分析（无模型配置 -> 走到模型边界 503，说明 PDF 已被正确读取解析）
r = client.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "对比三篇论文的方法与实验条件", "document_ids": ["public/demo-transformer"]})
detail = r.json().get("detail") if r.headers.get("content-type", "").startswith("application/json") else None
check("库内单篇材料被接受并到达模型边界", r.status_code == 503 and isinstance(detail, dict) and detail.get("code") == "model_not_configured",
      {"status": r.status_code, "detail": detail})

r = client.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "对比三篇论文的方法与实验条件", "document_ids": ["public/demo-transformer", "public/demo-lora", "public/demo-qlora"]})
detail = r.json().get("detail")
check("库内三篇材料被接受并到达模型边界", r.status_code == 503 and isinstance(detail, dict) and detail.get("code") == "model_not_configured",
      {"status": r.status_code, "detail": detail})

# 3) 非法 id 仍拒绝
r = client.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "x", "document_ids": ["not-a-material"]})
check("非法材料 ID 返回 422", r.status_code == 422, {"status": r.status_code, "body": r.text[:120]})

# 4) 原有「本人上传」路径回归
upload_id = "a" * 32
storage = Path(tmp)
(storage / "reader2-pdfs").mkdir(exist_ok=True)
src_pdf = DEMO / "demo-pdfs" / "1706.03762v7.pdf"
shutil.copyfile(src_pdf, storage / "reader2-pdfs" / (upload_id + ".pdf"))
conn = sqlite3.connect(storage / "reader2-documents.sqlite3")
conn.execute("CREATE TABLE IF NOT EXISTS reader2_documents(id TEXT PRIMARY KEY, owner INTEGER NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, pages INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL)")
conn.execute("INSERT INTO reader2_documents VALUES(?,?,?,?,?,?,?)", (upload_id, 7, "我的上传.pdf", src_pdf.stat().st_size, 15, "deadbeef", 1))
conn.commit(); conn.close()

r = client.get("/insight/documents")
own = [d for d in r.json()["documents"] if d["document_id"] == upload_id]
check("本人上传材料仍列出", len(own) == 1 and own[0]["parse_status"] == "ready" and own[0]["pages"] == 15, own[0] if own else None)

r = client.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "x", "document_ids": [upload_id]})
check("本人上传材料仍可达模型边界", r.status_code == 503 and r.json()["detail"].get("code") == "model_not_configured", r.status_code)

# 5) 混合选择（库内 + 上传）
r = client.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "x", "document_ids": [upload_id, "public/demo-lora"]})
check("库内与上传混合选择可达模型边界", r.status_code == 503 and r.json()["detail"].get("code") == "model_not_configured", r.status_code)

# 6) 游客仍被拒绝
guest_client = make_client(guest=True)
r = guest_client.get("/insight/documents")
check("游客访问材料列表被拒 401/403", r.status_code in (401, 403), r.status_code)

# 7) 未配置白名单时退回原行为
os.environ.pop("HJ_PUBLIC_FILES", None)
plain = make_client()
r = plain.get("/insight/documents")
check("未配置白名单时列表无库内论文", r.status_code == 200 and not any(d.get("public") for d in r.json()["documents"]), r.status_code)
r = plain.post("/insight/analyze", headers=write_headers, json={"project_id": "v4-check", "goal": "x", "document_ids": ["public/demo-lora"]})
check("未配置白名单时 public id 被拒 422", r.status_code == 422, r.status_code)

Path(__file__).with_name("insight-api-results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
shutil.rmtree(tmp, ignore_errors=True)
print("ALL PASS" if results["ok"] else "SOME FAILED")
sys.exit(0 if results["ok"] else 1)
