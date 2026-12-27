"""Start a local, model-free preview with the included Transformer PDF."""

import os
from pathlib import Path

import uvicorn
from fastapi import FastAPI


def main() -> None:
    root = Path(__file__).resolve().parent
    os.chdir(root)
    storage = root / "local-data" / "demo"
    storage.mkdir(parents=True, exist_ok=True)
    manifest = root / "examples" / "public-files.json"
    if not manifest.is_file() or not (root / "examples" / "1706.03762v7.pdf").is_file():
        raise SystemExit("Extract the complete V3 archive, including examples/, before starting.")

    # site_v3 reads its configuration and opens the database at import time.
    os.environ.update(
        HJ_STORAGE=str(storage),
        HJ_DATABASE=str(storage / "auth.db"),
        HJ_ORIGIN="http://127.0.0.1:18985",
        HJ_PUBLIC_FILES=str(manifest),
        LLM_API_KEY="",
        LLM_BASE_URL="",
        LLM_MODEL="",
    )
    os.environ.pop("INSIGHT_DEMO_MANIFEST", None)
    import site_v3

    server = FastAPI()
    server.mount("/v3", site_v3.app)
    print("Open http://127.0.0.1:18985/v3/ and choose guest access.", flush=True)
    uvicorn.run(server, host="127.0.0.1", port=18985)


if __name__ == "__main__":
    main()
