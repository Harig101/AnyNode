# AnyNode

A visual, node-based workflow editor for AI media pipelines — drag nodes onto a canvas, wire them up, and run. Bring your own API proxy.

Built with **FastAPI + React Flow**. Designed around a pluggable HTTP backend so you can point it at whatever proxy / gateway you run (LiteLLM, one-api, a home-grown aggregator, etc.).

> AnyNode is the public release of an internal tool. It ships without a hosted backend — you configure your own API Base URL and key in the Settings panel.

![screenshot placeholder](web/src/assets/hero.png)

## Features

- **Visual workflow editor** — drag-drop nodes, connect ports by type, run and see per-node status stream in.
- **Built-in nodes**
  - Input: video / image / local upload
  - Processing: FFmpeg frame extraction
  - AI: Gemini (text + vision + video), Vision Structured Analysis (JSON schema)
  - Output: image generation (Gemini/Nano-Banana style), video generation (Kling, Vidu, Minimax, Wan, Seedance, Doubao)
  - Template: prompt templates, preview
- **Runtime API config** — Base URL + API Key live in browser localStorage, threaded through to every node per run.
- **Save / Load workflows** as JSON.
- **Dark / Light themes.**

## Quick Start

### Prerequisites

- Python 3.10+
- Node.js 18+ (for the frontend dev server)
- FFmpeg on `PATH` (or drop a binary into `./ffmpeg_bin/`) — only required if you use the FFmpeg frame-extraction node
- An HTTP API proxy you can point AnyNode at (see [Backend Contract](#backend-contract) below)

### Run

**macOS / Linux:**
```bash
./start.command
```

**Windows:**
```cmd
start.bat
```

Or manually:
```bash
pip install -r requirements.txt
python api/main.py      # backend on :8500

# in another terminal
cd web && npm install && npm run dev    # frontend on :5173
```

Open <http://localhost:5173>, click **Settings** in the top-right, paste your API Base URL + Key, then build a workflow.

## Backend Contract

AnyNode talks to a single HTTP base URL. Every model call uses this shape:

```
POST {base}/image/google/toText          — Gemini text/vision/video analysis
POST {base}/image/generate/google        — Image generation
POST {base}/api/video/generate/{vendor}  — Submit video generation job (vendor = kling|vidu|minimax|wan|seedance|doubao)
GET  {base}/api/video/query/{vendor}/{task_id}  — Poll job status
POST {base}/image/upload                 — Upload image (base64 JSON), returns hosted URL
POST {base}/oss/uploadLargeFile          — Upload large media (multipart), returns hosted URL
```

If an API Key is configured, AnyNode sends it as `Authorization: Bearer <key>`.

### Payload shapes

`POST /image/google/toText` (used by Gemini / Gemini Video Analysis / Vision Structured):
```json
{
  "array": false,
  "arrayIncludeJson": false,
  "imageUrlList": ["https://..."],
  "vedioUrlList": ["https://..."],
  "mediaResolution": "auto",
  "model": "gemini-3.1-pro-preview",
  "thinking": true,
  "thinkingLevel": "medium",
  "userPrompt": "..."
}
```
Expected response: `{"code": 200, "data": {"text": "..."}}` (the engine tolerates several shape variants — see `_extract_gemini_text` in `api/engine.py`).

`POST /image/generate/google`:
```json
{
  "prompt": "...",
  "model": "gemini-3-pro-image-preview",
  "aspectRatio": "1:1",
  "resolution": "2K",
  "imageList": [{"base64": "...", "mimeType": "image/jpeg"}]
}
```
Expected response: `{"code": 200, "data": {"imageList": ["https://..."]}}`

`POST /api/video/generate/{vendor}`: vendor-specific payloads are built by `build_video_params()` in `api/engine.py`. Returns `{"code": 200, "data": {"taskId": "..."}}`. Poll `/api/video/query/{vendor}/{task_id}` until `status` is `succeeded|failed`.

If your proxy uses different shapes, fork `api/engine.py` — every endpoint is in one file and nodes are independent.

### Environment variable fallback

If you don't want to re-enter settings in the browser, set:
```bash
export ANYNODE_API_BASE=https://your-proxy.example.com
export ANYNODE_API_KEY=sk-...
```
Frontend settings override env vars when present.

## Project Layout

```
api/
  main.py       — FastAPI app, upload/run/stream endpoints
  engine.py     — Node implementations + topological workflow executor
web/
  src/
    App.tsx             — React Flow canvas + toolbar
    SettingsDialog.tsx  — API Base URL / Key config
    Sidebar.tsx         — Draggable node palette
    nodes/index.tsx     — Per-node React components
    nodeDefs.ts         — Port type registry (connection validation)
    defaultWorkflow.ts  — Example workflow preloaded on first boot
uploads/      — Local media drop-zone (gitignored)
workflows/    — Saved workflow JSON (gitignored)
```

## Adding a New Node

1. In `api/engine.py`, subclass `BaseNode`, set `node_type` / `label` / `category` / `inputs` / `outputs` / `params`, implement `async def execute(self, inputs, config)`. Use `self._settings.require_base(...)` and `self._settings.headers()` for HTTP calls.
2. Register the class in `NODE_CLASSES`.
3. In `web/src/nodes/index.tsx`, add a React component; register in `nodeTypes` (same file).
4. In `web/src/nodeDefs.ts`, add the node to `NODE_DEFS` (label + category + icon + port types).

Port types currently recognized: `VIDEO`, `IMAGE`, `MEDIA`, `TEXT`, `ANY`. Connection compatibility is validated in `nodeDefs.ts::findCompatibleInput`.

## License

MIT — see [LICENSE](LICENSE).
