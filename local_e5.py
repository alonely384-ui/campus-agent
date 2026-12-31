"""CPU-only local multilingual E5. Cache embeddings by digest, never raw PDF text."""
import hashlib
import threading
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path

MODEL_SHA = "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"
TOKENIZER_SHA = "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"
_lock = threading.Lock()


class E5:
    def __init__(self, directory):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        root = Path(directory)
        for name, expected in (("model_quantized.onnx", MODEL_SHA), ("tokenizer.json", TOKENIZER_SHA)):
            with (root/name).open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                    raise ValueError("invalid E5 model assets")
        self.tokenizer = Tokenizer.from_file(str(root/"tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=512)
        self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
        opts = ort.SessionOptions()
        opts.enable_cpu_mem_arena = False
        opts.enable_mem_pattern = False
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(root/"model_quantized.onnx"), opts,
                                           providers=["CPUExecutionProvider"])
        self.cache = OrderedDict()

    def _batch(self, texts):
        import numpy as np
        tokens = self.tokenizer.encode_batch(texts)
        ids = np.asarray([t.ids for t in tokens], dtype=np.int64)
        mask = np.asarray([t.attention_mask for t in tokens], dtype=np.int64)
        hidden, = self.session.run(None, {"input_ids":ids, "attention_mask":mask,
                                          "token_type_ids":np.zeros_like(ids)})
        vectors = (hidden * mask[..., None].astype(np.float32)).sum(axis=1)
        vectors /= mask.sum(axis=1, keepdims=True)
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        if not np.isfinite(norms).all() or (norms < 1e-8).any():
            raise ValueError("invalid E5 vector")
        return vectors / norms

    def encode(self, texts, query):
        if query:
            return self._batch(["query: " + s for s in texts]).tolist()
        keys = [hashlib.sha256(s.encode()).digest() for s in texts]
        found, missing = {}, {}
        for key, text in zip(keys,texts):
            if key in self.cache:
                self.cache.move_to_end(key)
                found[key] = self.cache[key]
            else:
                missing[key] = text
        from retrieval_runtime import cache
        disk_candidates = tuple(missing)
        cache(missing,found)
        for key in disk_candidates:
            if key in found:
                self.cache[key] = found[key].copy()
                if len(self.cache)>2048:
                    self.cache.popitem(last=False)
        pending = sorted(missing, key=lambda k:len(missing[k]))
        for start in range(0,len(pending),4):
            batch = pending[start:start+4]
            vectors = self._batch(["passage: " + missing[k] for k in batch])
            for key, vector in zip(batch,vectors):
                found[key] = self.cache[key] = vector.copy()
                if len(self.cache)>2048:
                    self.cache.popitem(last=False)
        cache(missing,found,write=True)
        return [found[k].tolist() for k in keys]


@lru_cache(maxsize=1)
def _load(directory):
    return E5(directory)


def encode(directory, texts, *, query):
    with _lock:
        return _load(directory).encode(texts,query)
