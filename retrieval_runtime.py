"""Optional CPU reranker and bounded, non-text vector cache."""
import hashlib
import logging
import os
import re
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from functools import lru_cache
from pathlib import Path

log = logging.getLogger(__name__)
_work = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pdf-index")
_slots = threading.BoundedSemaphore(8)
_rank_lock = threading.Lock()


def cache(missing, found, write=False):
    if not missing or not os.getenv("HJ_STORAGE"):
        return
    import numpy as np
    from local_e5 import MODEL_SHA, TOKENIZER_SHA
    path = Path(os.environ["HJ_STORAGE"]) / "e5-v1.sqlite3"
    version = MODEL_SHA + TOKENIZER_SHA + ":passage-mean512-v1"
    if path.is_symlink():
        return
    try:
        if not path.exists():
            path.touch(mode=0o600, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=2)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS vectors (key BLOB PRIMARY KEY, vector BLOB NOT NULL)")
            for k in list(missing):
                key = hashlib.sha256(version.encode()+k).digest()
                if write:
                    db.execute("INSERT OR REPLACE INTO vectors VALUES (?,?)",
                               (key,found[k].astype("<f4").tobytes()))
                else:
                    row = db.execute("SELECT vector FROM vectors WHERE key=?", (key,)).fetchone()
                    if row and len(row[0])==384*4:
                        v = np.frombuffer(row[0],dtype="<f4")
                        if .99 < np.linalg.norm(v) < 1.01:
                            found[k]=v
                            del missing[k]
            if write:
                db.execute("DELETE FROM vectors WHERE rowid IN (SELECT rowid FROM vectors ORDER BY rowid DESC LIMIT -1 OFFSET 25000)")
    except (OSError,sqlite3.Error):
        log.warning("E5 disk cache unavailable; using memory")


def schedule(path):
    directory = os.getenv("HJ_EMBED_DIR")
    if not directory or not (Path(directory)/"model_quantized.onnx").is_file() or not _slots.acquire(False):
        return
    def job():
        try:
            from cloud_study import _extract
            from local_e5 import encode
            chunks = _extract(path)
            for i in range(0,len(chunks),12):
                if not path.is_file():
                    break
                encode(directory,[c["quote"] for c in chunks[i:i+12]],query=False)
        except Exception:
            log.warning("E5 precomputation unavailable; retrieval will retry on demand")
        finally:
            _slots.release()
    try:
        _work.submit(job)
    except RuntimeError:
        _slots.release()


@lru_cache(maxsize=1)
def _load(folder):
    import onnxruntime as ort
    from tokenizers import Tokenizer
    model, tok = Path(folder)/"model.onnx", Path(folder)/"tokenizer.json"
    for f, sha in ((model,"e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe"),
                   (tok,"d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66")):
        with f.open("rb") as stream:
            if hashlib.file_digest(stream,"sha256").hexdigest()!=sha:
                raise ValueError("rerank asset mismatch")
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=2
    opts.enable_cpu_mem_arena=False
    tokenizer=Tokenizer.from_file(str(tok))
    tokenizer.enable_truncation(max_length=512)
    tokenizer.enable_padding()
    return ort.InferenceSession(str(model),opts,providers=["CPUExecutionProvider"]),tokenizer


def rerank(query, chunks, order):
    folder = os.getenv("HJ_RERANK_DIR")
    if not folder or len(order)<2:
        return order,"off"
    # MS MARCO MiniLM is English. Feed lexical expansion, not unknown CJK tokens.
    english=" ".join(re.findall(r"[a-zA-Z][a-zA-Z0-9-]+|\d+",query))
    if not re.search("[a-zA-Z]",english):
        return order,"no_english"
    try:
        import numpy as np
        ranked=order[:16]
        logits=[]
        with _rank_lock:
            session,tok=_load(folder)
            for i in range(0,len(ranked),4):
                batch=tok.encode_batch([(english,chunks[n]["quote"]) for n in ranked[i:i+4]])
                attrs={"input_ids":"ids","attention_mask":"attention_mask","token_type_ids":"type_ids"}
                feeds={x.name:np.asarray([getattr(b,attrs[x.name]) for b in batch],dtype=np.int64) for x in session.get_inputs()}
                logits.extend(session.run(None,feeds)[0].reshape(-1).tolist())
        if len(logits)!=len(ranked) or not np.isfinite(logits).all():
            raise ValueError("invalid logits")
        cross=sorted(ranked,key=dict(zip(ranked,logits)).get,reverse=True)
        # Retain the strongest hybrid hit, then interleave by reciprocal ranks.
        tail=sorted(ranked[1:],key=lambda n:-(1/(5+ranked.index(n))+1.3/(5+cross.index(n))))
        return ranked[:1]+tail+order[len(ranked):],"applied"
    except Exception:
        log.warning("Rerank unavailable; retaining hybrid ranking")
        return order,"fallback"
