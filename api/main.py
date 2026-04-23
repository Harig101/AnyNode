"""AnyNode - 可视化 Workflow 执行引擎"""
import asyncio, json, uuid, os, shutil
from pathlib import Path
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import StreamingResponse, HTMLResponse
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
else:
    # No production bundle — show a landing page that explains how to reach the UI.
    _LANDING_HTML = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>AnyNode - API only</title>
<style>
  body { font-family: -apple-system, Segoe UI, sans-serif; background: #0c0c0e; color: #e5e5ea;
         display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; padding:24px; }
  .card { max-width: 640px; background: #141418; border: 1px solid #2a2a30; border-radius: 12px; padding: 32px; }
  h1 { margin: 0 0 8px; font-size: 22px; color: #a855f7; }
  h2 { font-size: 14px; color: #8a8a92; margin: 24px 0 8px; text-transform: uppercase; letter-spacing: 1px; }
  p  { line-height: 1.6; color: #cfcfd4; margin: 6px 0; }
  code, pre { background: #0c0c0f; border: 1px solid #26262c; border-radius: 4px;
              font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; }
  code { padding: 2px 6px; }
  pre  { padding: 12px; overflow-x: auto; white-space: pre; }
  a { color: #a855f7; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .ok { color: #22c55e; }
</style></head><body><div class="card">
<h1>AnyNode backend is running <span class="ok">✓</span></h1>
<p>API 在 <code>http://localhost:8500</code>，但还没有前端可服务。你有两个选择：</p>

<h2>选项 1 · 启动前端开发服务器（推荐）</h2>
<pre>cd web
npm install      # 首次运行
npm run dev</pre>
<p>然后打开 <a href="http://localhost:5173">http://localhost:5173</a>。</p>

<h2>选项 2 · 构建生产包，由此后端一起托管</h2>
<pre>cd web
npm install
npm run build</pre>
<p>重启 <code>python api/main.py</code>，再访问此 URL。</p>

<h2>一键脚本</h2>
<p>直接运行 <code>start.command</code>（macOS/Linux）或 <code>start.bat</code>（Windows）可同时启动前后端。</p>

<p style="margin-top:24px; color:#55555c; font-size:12px;">
  Available API endpoints: <code>/api/run</code>, <code>/api/stream/{job_id}</code>,
  <code>/api/upload</code>, <code>/api/workflows</code>, <code>/api/node-types</code>
</p>
</div></body></html>"""

    @app.get("/", response_class=HTMLResponse)
    async def landing():
        return _LANDING_HTML

    @app.get("/favicon.ico")
    async def favicon():
        return HTMLResponse(status_code=204)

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
