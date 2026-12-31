"""One telemetry boundary for study SSE routes. Never retain prompts, filenames or excerpts."""
import asyncio
import contextvars
import inspect
import json
import logging
import time
import uuid
from functools import wraps

_current = contextvars.ContextVar("study_trace", default=None)
log = logging.getLogger("hengjian.study")


def attempt(model):
    record = _current.get()
    if record is not None:
        record["attempts"].append(model)


def traced(handler):
    @wraps(handler)
    async def route(body, request):
        start = time.monotonic()
        def elapsed():
            return round((time.monotonic() - start) * 1000)
        trace = dict(trace_id=uuid.uuid4().hex, route=request.scope.get("path","study"), attempts=[],
                     first_ms=None, evidence=[], status="interrupted")
        try:
            response = await handler(body, request)
        except Exception as exc:
            log.info("%s", dict(trace, status=getattr(exc, "status_code", 500), total_ms=elapsed()))
            raise
        trace['versions'] = getattr(request.state, 'study_versions', [])
        stream = response.body_iterator

        async def measured():
            token = _current.set(trace)
            try:
                async for frame in stream:
                    event, _, raw = frame.partition("\ndata: ")
                    data = json.loads(raw)
                    if event == "event: meta":
                        trace["retrieval"] = data.get("retrieval_mode") or ("legacy" if "source" in data else "unspecified")
                    if event == "event: evidence":
                        trace["evidence"].extend((item.get("id"), item.get("page"))
                                                 for item in data.get("items", []))
                    if event in ("event: delta", "event: matrix") and trace["first_ms"] is None:
                        trace["first_ms"] = elapsed()
                    if event in ("event: done", "event: error"):
                        trace["status"] = data.get("code", event[7:])
                        trace["total_ms"] = elapsed()
                        data["trace"] = {k:v for k,v in trace.items() if k != "evidence"}
                        frame = event + "\ndata: " + json.dumps(data, ensure_ascii=False) + "\n\n"
                    yield frame
            except (asyncio.CancelledError, GeneratorExit):
                if hasattr(stream,"athrow"):
                    try:
                        await stream.athrow(asyncio.CancelledError())
                    except (StopAsyncIteration, asyncio.CancelledError):
                        pass
                raise
            finally:
                _current.reset(token)
                trace["total_ms"] = elapsed()
                log.info("%s", json.dumps(trace))
        response.body_iterator = measured()
        response.headers["X-Study-Trace"] = trace["trace_id"]
        return response
    route.__signature__ = inspect.signature(handler, eval_str=True)
    return route
