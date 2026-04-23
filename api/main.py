"""AnyNode - 可视化 Workflow 执行引擎"""
import asyncio, json, uuid, os, shutil
from pathlib import Path
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import StreamingResponse
from engine import WorkflowEngine, RuntimeSettings

app = FastAPI(title="AnyNode")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

BASE = Path(__file__).resolve().parent.parent
UPLOADS = BASE / "uploads"
WORKFLOWS = BASE / "workflows"
UPLOADS.mkdir(exist_ok=True)
WORKFLOWS.mkdir(exist_ok=True)

engine = WorkflowEngine()
jobs: dict[str, dict] = {}

# ── File upload ──────────────────────────────────────────────
@app.post("/api/upload")
async def upload_file(file: UploadFile = File(...)):
    ext = Path(file.filename).suffix
    name = f"{uuid.uuid4().hex[:8]}{ext}"
    dest = UPLOADS / name
    with open(dest, "wb") as f:
        shutil.copyfileobj(file.file, f)
    return {"url": f"/uploads/{name}", "path": str(dest), "name": name}

app.mount("/uploads", StaticFiles(directory=str(UPLOADS)), name="uploads")

# ── Workflow CRUD ────────────────────────────────────────────
@app.get("/api/workflows")
async def list_workflows():
    files = sorted(WORKFLOWS.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    results = []
    for f in files:
        data = json.loads(f.read_text(encoding="utf-8"))
        results.append({"name": f.stem, "label": data.get("label", f.stem)})
    return results

@app.get("/api/workflows/{name}")
async def load_workflow(name: str):
    p = WORKFLOWS / f"{name}.json"
    if not p.exists():
        raise HTTPException(404, "Workflow not found")
    return json.loads(p.read_text(encoding="utf-8"))

@app.post("/api/workflows/{name}")
async def save_workflow(name: str, body: dict):
    p = WORKFLOWS / f"{name}.json"
    p.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True}

# ── Workflow execution ───────────────────────────────────────
@app.post("/api/run")
async def run_workflow(body: dict):
    job_id = uuid.uuid4().hex[:12]
    jobs[job_id] = {"status": "running", "events": asyncio.Queue()}

    # Frontend sends { nodes, edges, settings: {api_base, api_key} } — settings optional.
    raw_settings = body.get("settings") or {}
    settings = RuntimeSettings(
        api_base=raw_settings.get("api_base", ""),
        api_key=raw_settings.get("api_key", ""),
    )

    async def run():
        try:
            await engine.execute(
                body["nodes"], body["edges"],
                event_cb=lambda e: jobs[job_id]["events"].put_nowait(e),
                settings=settings,
            )
            jobs[job_id]["status"] = "done"
            jobs[job_id]["events"].put_nowait({"type": "done"})
        except Exception as ex:
            jobs[job_id]["status"] = "error"
            jobs[job_id]["events"].put_nowait({"type": "error", "message": str(ex)})

    asyncio.create_task(run())
    return {"job_id": job_id}

@app.get("/api/stream/{job_id}")
async def stream_events(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Job not found")
    q = jobs[job_id]["events"]

    async def gen():
        while True:
            try:
                event = await asyncio.wait_for(q.get(), timeout=30)
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event.get("type") in ("done", "error"):
                    break
            except asyncio.TimeoutError:
                yield f"data: {json.dumps({'type': 'ping'})}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream")

# ── Node registry info ───────────────────────────────────────
@app.get("/api/node-types")
async def get_node_types():
    return engine.get_node_defs()

# ── Frontend static files (production bundle) ────────────────
# If a pre-built web/dist exists, serve it as the SPA root. This lets a
# user run the whole app with only Python installed — no npm needed.
DIST = BASE / "web" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=str(DIST), html=True), name="spa")

if __name__ == "__main__":
    import uvicorn, threading, webbrowser, time
    url = "http://localhost:8500"
    if DIST.exists():
        def _open():
            time.sleep(1.2)
            try: webbrowser.open(url)
            except Exception: pass
        threading.Thread(target=_open, daemon=True).start()
        print(f"\n  AnyNode ready → {url}\n")
    else:
        print(f"\n  API only (no web/dist found) → {url}\n")
    uvicorn.run(app, host="0.0.0.0", port=8500)
