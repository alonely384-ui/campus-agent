# -*- coding: utf-8 -*-
"""V4 writing-survey · 起完整 v3 应用（含本 worktree 代码），跑 insight20 点击路径。"""
import json, os, secrets, shutil, subprocess, sys, tempfile, threading
from pathlib import Path

WT = Path(__file__).resolve().parent.parent
DEMO = Path(os.environ["HJ_DEMO_DIR"])
PUBLIC = WT / "public.json"
PORT = 18985
ORIGIN = f"http://127.0.0.1:{PORT}"

runtime = Path(tempfile.mkdtemp(prefix="v4-rt-"))
for item in list(WT.glob("*.py")) + [WT / "ui", WT / "login.html", WT / "abstract_catalog.json", WT / "restored-metadata.json"]:
    if item.is_dir():
        shutil.copytree(item, runtime / item.name)
    elif item.exists():
        shutil.copy2(item, runtime / item.name)
shutil.copy2(PUBLIC, runtime / "public.json")

storage = Path(tempfile.mkdtemp(prefix="v4-store-"))
sys.path.insert(0, str(runtime))
os.environ.update(
    HJ_DATABASE=str(storage / "auth.db"), HJ_STORAGE=str(storage), HJ_ORIGIN=ORIGIN,
    INSIGHT_DEMO_MANIFEST=str(DEMO / "server-manifest.private.json"),
    HJ_PUBLIC_FILES=str(DEMO / "public-pdf-whitelist.private.json"),
    LLM_API_KEY="", LLM_BASE_URL="", LLM_MODEL="",
)

import uvicorn
from fastapi import FastAPI
import site_v3

password = secrets.token_urlsafe(20)
site_v3.svc.register("qa_v4", password)
app = FastAPI()
app.mount("/v3", site_v3.app)
server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="error"))
worker = threading.Thread(target=server.run, daemon=True)
worker.start()
try:
    env = dict(os.environ, QA_ORIGIN=ORIGIN, QA_USER="qa_v4", QA_PW=password)
    done = subprocess.run(["node", str(Path(__file__).with_name("insight20.e2e.cjs"))], env=env, timeout=120)
    sys.exit(done.returncode)
finally:
    server.should_exit = True
    worker.join(5)
    shutil.rmtree(runtime, ignore_errors=True)
    shutil.rmtree(storage, ignore_errors=True)
