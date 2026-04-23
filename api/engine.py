"""Workflow execution engine + node implementations.

AnyNode delegates all model calls to a user-configured HTTP backend ("API base").
The base URL and API key are supplied per run from the frontend Settings panel
(or via env vars ANYNODE_API_BASE / ANYNODE_API_KEY as fallback defaults).
No endpoint is hardcoded in this module.

Expected backend contract (see README for full payload shapes):
  POST {base}/image/google/toText        — Gemini text/vision/video analysis
  POST {base}/image/generate/google      — Image generation (Gemini/Nano-Banana style)
  POST {base}/api/video/generate/{vendor}— Submit video generation job
  GET  {base}/api/video/query/{vendor}/{task_id} — Poll job status
  POST {base}/image/upload               — Upload image, returns hosted URL
  POST {base}/oss/uploadLargeFile        — Upload large media, returns hosted URL

Any OpenAI-compatible-ish proxy that implements these routes will work.
"""
import asyncio, json, subprocess, tempfile, os, re, traceback
from pathlib import Path
from typing import Any, Callable
import httpx

# Env fallbacks (used only if the frontend doesn't send settings with the run request)
DEFAULT_API_BASE = os.environ.get("ANYNODE_API_BASE", "")
DEFAULT_API_KEY  = os.environ.get("ANYNODE_API_KEY", "")

FFMPEG = None

def find_ffmpeg():
    global FFMPEG
    if FFMPEG:
        return FFMPEG
    # Look for a vendored ffmpeg in common local spots, then fall back to system PATH.
    candidates = [
        Path(__file__).resolve().parent.parent / "ffmpeg_bin" / "ffmpeg.exe",
        Path(__file__).resolve().parent.parent / "ffmpeg_bin" / "ffmpeg",
    ]
    for c in candidates:
        if c.exists():
            FFMPEG = str(c)
            return FFMPEG
    FFMPEG = "ffmpeg"
    return FFMPEG


# ── Runtime settings passed from the frontend per run ────────
class RuntimeSettings:
    """API configuration threaded through every node for a given run."""
    __slots__ = ("api_base", "api_key")

    def __init__(self, api_base: str = "", api_key: str = ""):
        self.api_base = (api_base or DEFAULT_API_BASE or "").rstrip("/")
        self.api_key  = api_key  or DEFAULT_API_KEY or ""

    def require_base(self, caller: str) -> str:
        if not self.api_base:
            raise RuntimeError(
                f"{caller}: 未配置 API Base URL。点击右上角 Settings 填入你的代理地址，"
                "或设置环境变量 ANYNODE_API_BASE。"
            )
        return self.api_base

    def headers(self) -> dict:
        h = {}
        if self.api_key:
            h["Authorization"] = f"Bearer {self.api_key}"
        return h


# ── Base Node ────────────────────────────────────────────────
class BaseNode:
    node_type: str = ""
    label: str = ""
    category: str = ""
    inputs: list[dict] = []
    outputs: list[dict] = []
    params: list[dict] = []

    # Injected by WorkflowEngine before execute()
    _settings: RuntimeSettings
    _event_cb: Callable | None = None
    _node_id:  str | None = None

    async def execute(self, inputs: dict[str, Any], config: dict) -> dict[str, Any]:
        raise NotImplementedError


# ── Input Nodes ──────────────────────────────────────────────
class VideoInputNode(BaseNode):
    node_type = "video_input"
    label = "视频输入"
    category = "input"
    outputs = [{"id": "video", "label": "视频", "type": "VIDEO"}]
    params = [{"id": "url", "label": "视频 URL", "type": "text"}]

    async def execute(self, inputs, config):
        url = config.get("url", "")
        if not url:
            raise ValueError("VideoInput: 未提供视频 URL")
        if url.startswith("/uploads/"):
            url = str(Path(__file__).resolve().parent.parent / "uploads" / url.split("/uploads/", 1)[1])
        return {"video": url}


class ImageInputNode(BaseNode):
    node_type = "image_input"
    label = "图片输入"
    category = "input"
    outputs = [{"id": "image", "label": "图片", "type": "IMAGE"}]
    params = [{"id": "url", "label": "图片 URL", "type": "text"}]

    async def execute(self, inputs, config):
        url = config.get("url", "")
        if not url:
            raise ValueError("ImageInput: 未提供图片 URL")
        if url.startswith("/uploads/"):
            url = str(Path(__file__).resolve().parent.parent / "uploads" / url.split("/uploads/", 1)[1])
        return {"image": url}


# ── Processing Nodes ─────────────────────────────────────────
class FFmpegExtractNode(BaseNode):
    node_type = "ffmpeg_extract"
    label = "FFmpeg 截帧"
    category = "processing"
    inputs = [{"id": "video", "label": "视频", "type": "VIDEO"}]
    outputs = [{"id": "image", "label": "首帧图片", "type": "IMAGE"}]
    params = [{"id": "timestamp", "label": "时间戳(秒)", "type": "number", "default": 0}]

    async def execute(self, inputs, config):
        video = inputs.get("video", "")
        ts = config.get("timestamp", 0)
        ffmpeg = find_ffmpeg()
        tmp = tempfile.mktemp(suffix=".jpg")

        local_video = video
        if video.startswith("http"):
            dl_tmp = tempfile.mktemp(suffix=".mp4")
            async with httpx.AsyncClient(trust_env=False, timeout=120) as c:
                r = await c.get(video)
                with open(dl_tmp, "wb") as f:
                    f.write(r.content)
            local_video = dl_tmp

        proc = await asyncio.create_subprocess_exec(
            ffmpeg, "-y", "-ss", str(ts), "-i", local_video,
            "-frames:v", "1", "-q:v", "2", tmp,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        await proc.wait()
        if not Path(tmp).exists():
            raise RuntimeError("FFmpeg 截帧失败")

        oss_url = await upload_to_oss(tmp, self._settings)
        return {"image": oss_url}


# ── AI Nodes ─────────────────────────────────────────────────
# Default model IDs exposed in the UI. Swap/extend to match whatever IDs your backend accepts.
# The first option is the default selection.
GEMINI_MODEL_OPTIONS = [
    "gemini-3.1-pro-preview",
    "gemini-3-flash",
    "gemini-3.1-flash-lite",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
]


class GeminiNode(BaseNode):
    node_type = "gemini"
    label = "Gemini"
    category = "ai"
    inputs = [
        {"id": "media",     "label": "媒体(图/视频)", "type": "MEDIA"},
        {"id": "prompt",    "label": "提示词",        "type": "TEXT"},
        {"id": "context_1", "label": "上下文①",      "type": "TEXT"},
        {"id": "context_2", "label": "上下文②",      "type": "TEXT"},
    ]
    outputs = [{"id": "output", "label": "输出文本", "type": "TEXT"}]
    params = [
        {"id": "model", "label": "模型", "type": "select", "options": GEMINI_MODEL_OPTIONS},
        {"id": "thinking", "label": "启用思考", "type": "boolean", "default": True},
        {"id": "ctx1_label", "label": "上下文①标签", "type": "text", "default": "参考视频脚本"},
        {"id": "ctx2_label", "label": "上下文②标签", "type": "text", "default": "新商品信息"},
    ]

    async def execute(self, inputs, config):
        base = self._settings.require_base("Gemini")
        model = config.get("model", "gemini-3.1-pro-preview")
        thinking = config.get("thinking", True)
        media = inputs.get("media", "")
        prompt_text = inputs.get("prompt", "") or config.get("prompt", "")
        ctx1 = inputs.get("context_1", "").strip()
        ctx2 = inputs.get("context_2", "").strip()
        ctx1_label = config.get("ctx1_label", "参考视频脚本")
        ctx2_label = config.get("ctx2_label", "新商品信息")

        full_prompt = prompt_text
        sections = []
        if ctx1:
            sections.append(f"【{ctx1_label}】\n{ctx1}")
        if ctx2:
            sections.append(f"【{ctx2_label}】\n{ctx2}")
        if sections:
            full_prompt = f"{prompt_text}\n\n{'='*40}\n" + "\n\n".join(sections)

        if media and not media.startswith("http"):
            ext = Path(media).suffix.lower()
            if ext in ('.mp4', '.mov', '.avi', '.webm', '.mkv'):
                media = await upload_video_to_oss(media, self._settings)
            else:
                media = await upload_to_oss(media, self._settings)

        image_urls = []
        video_urls = []
        if media:
            media_lower = media.lower()
            if any(media_lower.endswith(ext) for ext in ('.mp4', '.mov', '.avi', '.webm', '.mkv')):
                video_urls = [media]
            else:
                image_urls = [media]

        payload = {
            "array": False,
            "arrayIncludeJson": False,
            "imageUrlList": image_urls,
            "mediaResolution": "auto",
            "model": model,
            "thinking": thinking,
            "userPrompt": full_prompt,
            "vedioUrlList": video_urls,
        }
        if thinking:
            payload["thinkingLevel"] = "medium"

        async with httpx.AsyncClient(trust_env=False, timeout=300) as client:
            r = await client.post(
                f"{base}/image/google/toText",
                json=payload,
                headers=self._settings.headers(),
            )
            raw = r.json()

        if raw.get("code") not in (200, 0, "200", "0"):
            raise RuntimeError(f"Gemini 调用失败 (code={raw.get('code')}): {raw.get('msg') or raw}")

        text = _extract_gemini_text(raw)
        return {"output": text}


def _extract_gemini_text(data: dict) -> str:
    """Robustly extract text from various response shapes."""
    d = data.get("data")
    if isinstance(d, str) and d:
        return d
    if isinstance(d, dict):
        for key in ("text", "content", "result", "output", "response"):
            if d.get(key):
                return str(d[key])
        return json.dumps(d, ensure_ascii=False, indent=2)
    for key in ("text", "content", "result", "output", "response"):
        if data.get(key):
            return str(data[key])
    return json.dumps(data, ensure_ascii=False, indent=2)


def _parse_structured_json(text: str) -> dict:
    """Parse a JSON object from an LLM response, tolerating markdown fences and surrounding prose."""
    if not text or not text.strip():
        raise RuntimeError("vision_structured 无法解析 JSON: 响应为空")

    cleaned = text.strip()
    fence = re.match(r"^```(?:json)?\s*\n?(.*?)\n?\s*```\s*$", cleaned, re.DOTALL)
    if fence:
        cleaned = fence.group(1).strip()

    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    brace = re.search(r"\{[\s\S]*\}", cleaned)
    if brace:
        try:
            return json.loads(brace.group(0))
        except json.JSONDecodeError:
            pass

    raise RuntimeError(f"vision_structured 无法解析 JSON: {text[:500]}…")


# ── Gemini Video Analysis Node ───────────────────────────────
_DEFAULT_VIDEO_ANALYSIS_PROMPT = """你是一位专业的电商视频分析师。请仔细分析这段视频，提取以下信息：

1. 视频整体结构：分镜数量、每个分镜时长和顺序
2. 每个分镜的视觉描述：场景、人物、动作、构图、运镜
3. 口播台词：逐字记录每个分镜的台词内容
4. 视频节奏与风格：剪辑风格、情绪基调、感染力手法
5. 商品信息：视频中展示的商品类别、特点、使用场景

请以结构化格式输出，方便后续参考使用。"""

_VIDEO_EXTS = ('.mp4', '.mov', '.avi', '.webm', '.mkv')


class GeminiVideoAnalysisNode(BaseNode):
    node_type = "gemini_video_analysis"
    label = "Gemini 视频分析"
    category = "ai"
    inputs  = [{"id": "video", "label": "视频", "type": "VIDEO"}]
    outputs = [{"id": "output", "label": "分析结果", "type": "TEXT"}]
    params  = [
        {"id": "model",    "label": "模型",     "type": "select", "options": GEMINI_MODEL_OPTIONS},
        {"id": "thinking", "label": "启用思考", "type": "boolean", "default": True},
        {"id": "prompt",   "label": "分析提示词", "type": "textarea",
         "default": _DEFAULT_VIDEO_ANALYSIS_PROMPT},
    ]

    async def execute(self, inputs, config):
        base = self._settings.require_base("Gemini 视频分析")
        video    = inputs.get("video", "")
        model    = config.get("model") or "gemini-3.1-pro-preview"
        thinking = bool(config.get("thinking", True))
        prompt   = config.get("prompt") or _DEFAULT_VIDEO_ANALYSIS_PROMPT

        if not video:
            raise ValueError("未提供视频：连一个 “视频输入” 节点到此节点的 video 口。")

        if not video.startswith("http"):
            p = Path(video)
            ext = p.suffix.lower()
            if ext not in _VIDEO_EXTS:
                raise ValueError(
                    f"视频输入收到了非视频文件 (ext={ext or '无后缀'!r})。"
                    "支持 .mp4 / .mov / .avi / .webm / .mkv。"
                )
            if not p.exists():
                raise FileNotFoundError(f"本地视频文件不存在: {video}")
            size_mb = p.stat().st_size / (1024 * 1024)
            print(f"[Gemini 视频分析] uploading: {p.name} ({size_mb:.1f} MB) …", flush=True)
            video = await upload_video_to_oss(str(p), self._settings)
            print(f"[Gemini 视频分析] hosted url: {video}", flush=True)

        body = {
            "array":            False,
            "arrayIncludeJson": False,
            "imageUrlList":     [],
            "mediaResolution":  "auto",
            "model":            model,
            "thinking":         thinking,
            "thinkingLevel":    "high",
            "userPrompt":       prompt,
            "vedioUrlList":     [video],
        }
        print(f"[Gemini 视频分析] POST {base}/image/google/toText "
              f"| model={model} thinking={thinking} | video={video}", flush=True)

        async with httpx.AsyncClient(trust_env=False, timeout=600) as client:
            resp = await client.post(
                f"{base}/image/google/toText",
                json=body,
                headers=self._settings.headers(),
            )

        resp.raise_for_status()
        result = resp.json()
        if result.get("code") not in (200, "200", 0, "0"):
            print(f"[Gemini 视频分析] backend full response: {json.dumps(result, ensure_ascii=False)[:800]}", flush=True)
            raise RuntimeError(f"后端错误 (code={result.get('code')}): {result.get('msg')}")

        text = result.get("data", {}).get("text", "")
        if not text:
            print(f"[Gemini 视频分析] Empty text. Full response: {json.dumps(result, ensure_ascii=False)[:800]}", flush=True)
            raise RuntimeError(f"后端返回 code=success 但 data.text 为空: {json.dumps(result, ensure_ascii=False)[:300]}")

        print(f"[Gemini 视频分析] ✓ {len(text)} chars", flush=True)
        return {"output": text}


# ── Vision Structured Analysis Node ──────────────────────────
_DEFAULT_VISION_STRUCTURED_PROMPT = """你是一位专业的电商视频分析师。请分析这段视频，输出严格符合下述 Schema 的 JSON：

{
  "hook_type": "question|contrast|pain_point|curiosity_gap|demo",
  "overall_style": "UGC素人/模特商业/cinematic/生活化 等",
  "target_emotion": "轻松/兴奋/信任/急迫/温馨 等",
  "product_category": "如 美妆·口红",
  "selling_points": ["卖点1", "卖点2"],
  "shots": [
    {
      "index": 0,
      "time_range": [0.0, 2.3],
      "shot_type": "hook|build_up|product_detail|usage_scene|social_proof|cta",
      "description": "场景+主体+动作的一句话中文描述",
      "camera_movement": "推/拉/摇/跟/固定/手持晃动 等",
      "composition": "extreme_close_up|close_up|medium|wide",
      "lighting": "光质+色调，中文自由描述",
      "dialogue": "口播台词原文，无则空字符串",
      "selling_point": "该镜头承载的卖点，无则空字符串"
    }
  ]
}

规则：
1. 只输出 JSON 对象本体，不要 markdown 代码块，不要任何解释性文字
2. 枚举字段（hook_type / shot_type / composition）必须从给定枚举值中选一个
3. 自由文本字段一律用简体中文
4. shots 按 time_range 起始时间升序排列
5. selling_points 是所有 shots 中 selling_point 的去重聚合
6. 没有口播/没有卖点的字段填空字符串，不要省略键"""


class VisionStructuredNode(BaseNode):
    node_type = "vision_structured"
    label = "Vision 结构化分析"
    category = "ai"
    inputs  = [{"id": "video", "label": "视频", "type": "VIDEO"}]
    outputs = [{"id": "output", "label": "结构化 JSON", "type": "TEXT"}]
    params  = [
        {"id": "model",    "label": "模型",     "type": "select", "options": GEMINI_MODEL_OPTIONS},
        {"id": "thinking", "label": "启用思考", "type": "boolean", "default": True},
        {"id": "prompt",   "label": "分析提示词", "type": "textarea",
         "default": _DEFAULT_VISION_STRUCTURED_PROMPT},
    ]

    async def execute(self, inputs, config):
        base = self._settings.require_base("Vision 结构化分析")
        video    = inputs.get("video", "")
        model    = config.get("model", "gemini-3.1-pro-preview")
        thinking = config.get("thinking", True)
        prompt   = config.get("prompt") or _DEFAULT_VISION_STRUCTURED_PROMPT

        if not video:
            raise ValueError("未提供视频")

        if not video.startswith("http"):
            ext = Path(video).suffix.lower()
            if ext in ('.mp4', '.mov', '.avi', '.webm', '.mkv'):
                video = await upload_video_to_oss(video, self._settings)
            else:
                raise ValueError(f"不支持的媒体格式: {ext}")

        payload: dict = {
            "array": False,
            "arrayIncludeJson": False,
            "imageUrlList": [],
            "mediaResolution": "auto",
            "model": model,
            "thinking": thinking,
            "userPrompt": prompt,
            "vedioUrlList": [video],
        }
        if thinking:
            payload["thinkingLevel"] = "medium"

        async with httpx.AsyncClient(trust_env=False, timeout=300) as client:
            r = await client.post(
                f"{base}/image/google/toText",
                json=payload,
                headers=self._settings.headers(),
            )
            raw = r.json()

        if raw.get("code") not in (200, 0, "200", "0"):
            raise RuntimeError(f"Vision 结构化分析失败 (code={raw.get('code')}): {raw.get('msg') or raw}")

        text = _extract_gemini_text(raw)
        obj  = _parse_structured_json(text)

        if not isinstance(obj.get("shots"), list):
            raise RuntimeError(f"vision_structured: shots 字段缺失或不是数组。原始输出: {text[:300]}…")

        return {"output": json.dumps(obj, ensure_ascii=False)}


# ── Template Nodes ───────────────────────────────────────────
class PromptTemplateNode(BaseNode):
    node_type = "prompt_template"
    label = "提示词模板"
    category = "template"
    outputs = [{"id": "prompt", "label": "提示词", "type": "TEXT"}]
    params = [{"id": "content", "label": "内容", "type": "textarea", "default": ""}]

    async def execute(self, inputs, config):
        return {"prompt": config.get("content", "")}


# ── Output Nodes ─────────────────────────────────────────────
class ImageGenerateNode(BaseNode):
    node_type = "image_generate"
    label = "图片生成"
    category = "output"
    inputs = [
        {"id": "prompt",    "label": "提示词",  "type": "TEXT"},
        {"id": "ref_image", "label": "参考图",  "type": "IMAGE"},
    ]
    outputs = [{"id": "image", "label": "生成图片", "type": "IMAGE"}]
    params = [
        {"id": "model",        "label": "模型",  "type": "select",
         "options": ["gemini-3-pro-image-preview", ""]},
        {"id": "aspect_ratio", "label": "比例",  "type": "select",
         "options": ["1:1", "3:4", "4:3", "9:16", "16:9"]},
        {"id": "resolution",   "label": "分辨率", "type": "select",
         "options": ["1K", "2K", "4K"]},
    ]

    async def execute(self, inputs, config):
        base = self._settings.require_base("图片生成")
        prompt    = (inputs.get("prompt", "").strip()
                     or config.get("prompt", "").strip())
        ref_image = inputs.get("ref_image", "").strip()
        model     = config.get("model", "gemini-3-pro-image-preview")
        aspect    = config.get("aspect_ratio", "1:1")
        resolution = config.get("resolution", "2K")

        payload: dict = {
            "prompt": prompt,
            "model": model,
        }
        if aspect:
            payload["aspectRatio"] = aspect
        if model != "":
            payload["resolution"] = resolution
        if ref_image:
            payload["imageList"] = [await _to_base64_obj(ref_image)]

        print(f"[ImageGen] payload keys={list(payload.keys())} model={payload.get('model')!r} has_imageList={('imageList' in payload)}")
        async with httpx.AsyncClient(trust_env=False, timeout=180) as client:
            r = await client.post(
                f"{base}/image/generate/google",
                json=payload,
                headers=self._settings.headers(),
            )
            try:
                data = r.json()
            except Exception:
                data = json.loads(r.content.decode("gbk", errors="replace"))
        print(f"[ImageGen] response code={data.get('code')} msg={data.get('msg')!r}")

        if data.get("code") not in (200, 0, "200", "0"):
            raise RuntimeError(f"图片生成失败: {data.get('msg') or data}")

        urls = (data.get("data") or {}).get("imageList") or []
        if not urls:
            raise RuntimeError(f"图片生成无结果: {data}")
        return {"image": urls[0]}


class VideoGenerateNode(BaseNode):
    node_type = "video_generate"
    label = "视频生成"
    category = "output"
    inputs = [
        {"id": "image", "label": "参考图", "type": "IMAGE"},
        {"id": "prompt", "label": "脚本", "type": "TEXT"},
    ]
    outputs = [{"id": "video", "label": "视频", "type": "VIDEO"}]
    params = [
        {"id": "provider", "label": "模型", "type": "select",
         "options": ["kling-v2-6", "kling-v3", "vidu-q3-pro", "vidu-q2-pro", "minimax",
                     "wan", "seedance-2", "seedance", "doubao"]},
        {"id": "duration", "label": "时长(秒)", "type": "select", "options": ["5", "10", "15"]},
        {"id": "aspect_ratio", "label": "比例", "type": "select",
         "options": ["9:16", "16:9", "1:1", "3:4"]},
    ]

    async def execute(self, inputs, config):
        base = self._settings.require_base("视频生成")
        image_url = inputs.get("image", "")
        prompt = inputs.get("prompt", "") or config.get("prompt", "")
        provider = config.get("provider", "kling-v2-6")
        duration = int(config.get("duration", 10))
        aspect = config.get("aspect_ratio", "9:16")

        if image_url and not image_url.startswith("http"):
            image_url = await upload_to_oss(image_url, self._settings)

        params = build_video_params(provider, prompt, image_url, duration, aspect)
        api_provider = get_api_provider(provider)

        async with httpx.AsyncClient(trust_env=False, timeout=60) as client:
            r = await client.post(
                f"{base}/api/video/generate/{api_provider}",
                json=params,
                headers=self._settings.headers(),
            )
            data = r.json()

        task_id = None
        d = data.get("data", {})
        if isinstance(d, dict):
            task_id = d.get("taskId") or d.get("task_id") or d.get("id")
        if not task_id:
            raise RuntimeError(f"提交视频生成失败: {data}")

        video_url = await poll_video(
            api_provider, task_id, self._settings,
            event_cb=getattr(self, "_event_cb", None),
            node_id=getattr(self, "_node_id", None),
        )
        return {"video": video_url}


class PreviewNode(BaseNode):
    node_type = "preview"
    label = "预览"
    category = "display"
    inputs = [{"id": "data", "label": "数据", "type": "ANY"}]
    outputs = []
    params = []

    async def execute(self, inputs, config):
        return {"display": inputs.get("data", "")}


# ── Helpers ──────────────────────────────────────────────────
def _ensure_local_file(value: str, caller: str) -> None:
    """Fail fast if `value` clearly isn't a local file path — typically this means
       text (e.g. a prompt) got wired into an image/media port by mistake."""
    if "\n" in value or "\r" in value or len(value) > 260:
        snippet = value.replace("\n", " ").replace("\r", " ")[:120]
        raise RuntimeError(
            f"{caller}: 入参看起来是文本而不是文件路径（含换行或过长）。"
            f"多半是 TEXT 被连到了 image/media 口。内容前 120 字: {snippet!r}"
        )
    p = Path(value)
    if not p.is_file():
        raise RuntimeError(
            f"{caller}: 找不到本地文件 {value!r}。"
            "如果这是 TEXT 内容，说明某条连线把文本连到了需要文件路径/URL 的口上。"
        )


async def upload_to_oss(file_path: str, settings: "RuntimeSettings") -> str:
    """Upload a local image via POST {base}/image/upload (base64 JSON), return hosted URL."""
    import mimetypes, base64
    base = settings.require_base("upload_to_oss")
    _ensure_local_file(file_path, "upload_to_oss")
    p = Path(file_path)
    mime = mimetypes.guess_type(str(p))[0] or "image/jpeg"
    b64 = base64.standard_b64encode(p.read_bytes()).decode()
    payload = {"base64": b64, "mimeType": mime, "filename": p.name}
    async with httpx.AsyncClient(trust_env=False, timeout=300) as client:
        r = await client.post(f"{base}/image/upload", json=payload, headers=settings.headers())
        data = r.json()
    url = data.get("url") or (data.get("data") or {}).get("url") or ""
    if not url:
        raise RuntimeError(f"图片上传失败: {data}")
    return url


async def _to_base64_obj(image: str) -> dict:
    """Convert a local path or HTTP URL to {base64, mimeType} for image generation API."""
    import mimetypes, base64
    image = image.strip()
    if image.startswith("http"):
        async with httpx.AsyncClient(trust_env=False, timeout=60) as client:
            r = await client.get(image)
            raw = r.content
        mime = r.headers.get("content-type", "image/jpeg").split(";")[0]
    else:
        _ensure_local_file(image, "_to_base64_obj")
        raw = Path(image).read_bytes()
        mime = mimetypes.guess_type(image)[0] or "image/jpeg"
    return {"base64": base64.standard_b64encode(raw).decode(), "mimeType": mime}


async def upload_video_to_oss(file_path: str, settings: "RuntimeSettings") -> str:
    """Upload a local video via POST {base}/oss/uploadLargeFile (multipart), return hosted URL."""
    import mimetypes
    base = settings.require_base("upload_video_to_oss")
    _ensure_local_file(file_path, "upload_video_to_oss")
    p = Path(file_path)
    mime = mimetypes.guess_type(str(p))[0] or "video/mp4"
    async with httpx.AsyncClient(trust_env=False, timeout=600) as client:
        with open(file_path, "rb") as f:
            r = await client.post(
                f"{base}/oss/uploadLargeFile",
                files={"file": (p.name, f, mime)},
                headers=settings.headers(),
            )
        data = r.json()
    d = data.get("data")
    url = (d.get("url") or d.get("fileUrl") or d.get("path") or "") if isinstance(d, dict) else (data.get("url") or data.get("fileUrl") or "")
    if not url:
        raise RuntimeError(f"视频上传失败: {data}")
    return url


_KLING_MODELS = {"kling-v2-6", "kling-v3", "kling-v2-5-turbo"}
_VIDU_MODEL_MAP = {"vidu-q3-pro": "viduq3-pro", "vidu-q2-pro": "viduq2-pro", "vidu-q2-turbo": "viduq2-turbo"}


def get_api_provider(model: str) -> str:
    """Return the endpoint provider segment for /api/video/generate/{provider}."""
    if model in _KLING_MODELS or model.startswith("kling"):
        return "kling"
    if model in _VIDU_MODEL_MAP or model.startswith("vidu"):
        return "vidu"
    return model


def build_video_params(model: str, prompt: str, image_url: str, duration: int, aspect: str) -> dict:
    gen_mode = "image2video" if image_url else "text2video"
    base = {"prompt": prompt}

    if model in _KLING_MODELS or model.startswith("kling"):
        base.update({
            "generationMode": gen_mode,
            "modelName": model,
            "isPro": True,
            "duration": duration,
            "sound": "off",
        })
        if gen_mode == "text2video":
            base["aspectRatio"] = aspect
        if image_url:
            base["image"] = image_url

    elif model in _VIDU_MODEL_MAP or model.startswith("vidu"):
        base.update({
            "generationMode": gen_mode,
            "model": _VIDU_MODEL_MAP.get(model, model),
            "duration": duration,
        })
        if image_url:
            base["image"] = image_url

    elif "seedance" in model:
        base.update({
            "generationMode": gen_mode,
            "duration": duration,
            "ratio": aspect,
            "generateAudio": False,
        })
        if image_url:
            base["firstFrameUrl"] = image_url

    else:
        base["duration"] = duration
        if image_url:
            base["image"] = image_url

    return base


async def poll_video(
    provider: str,
    task_id: str,
    settings: "RuntimeSettings",
    interval: int = 10,
    expected: int = 600,
    hard_max: int = 3600,
    event_cb: Callable | None = None,
    node_id: str | None = None,
) -> str:
    """Poll the video-generate task until it succeeds, fails, or hits hard_max.
       Crossing `expected` seconds emits a single `node_notice` event."""
    base = settings.require_base("poll_video")
    elapsed = 0
    notice_sent = False
    async with httpx.AsyncClient(trust_env=False, timeout=30) as client:
        while elapsed < hard_max:
            await asyncio.sleep(interval)
            elapsed += interval

            try:
                r = await client.get(
                    f"{base}/api/video/query/{provider}/{task_id}",
                    headers=settings.headers(),
                )
                data = r.json().get("data", {}) or {}
            except Exception as ex:
                print(f"[poll_video] {provider}/{task_id} query error @ {elapsed}s: {ex!r}", flush=True)
                continue

            status = str(data.get("status", "")).lower()
            print(f"[poll_video] {provider}/{task_id} elapsed={elapsed}s status={status!r}", flush=True)

            if status in ("succeeded", "succeed", "completed", "complete", "success"):
                url = (data.get("videoUrl") or data.get("video_url") or
                       (data.get("videos", [{}])[0].get("url") if data.get("videos") else None) or
                       (data.get("creations", [{}])[0].get("url") if data.get("creations") else None))
                if url:
                    return url
                raise RuntimeError(f"视频生成完成但未找到 URL: {data}")
            if status in ("failed", "error"):
                raise RuntimeError(f"视频生成失败: {data}")

            if not notice_sent and elapsed >= expected:
                msg = f"⏳ 已等待 {elapsed}s，通常来说生成速度会更快一些。继续等待中…"
                print(f"[poll_video] {provider}/{task_id} {msg}", flush=True)
                if event_cb and node_id:
                    event_cb({"type": "node_notice", "nodeId": node_id, "message": msg})
                notice_sent = True

    raise TimeoutError(
        f"视频生成超出硬上限 ({hard_max}s ≈ {hard_max // 60}min)。"
        "这通常意味着任务卡在服务端了，建议直接重试。"
    )


# ── Node Registry ────────────────────────────────────────────
NODE_CLASSES: list[type[BaseNode]] = [
    VideoInputNode, ImageInputNode, FFmpegExtractNode,
    GeminiNode, GeminiVideoAnalysisNode, VisionStructuredNode, PromptTemplateNode,
    ImageGenerateNode, VideoGenerateNode, PreviewNode,
]
NODE_MAP = {cls.node_type: cls for cls in NODE_CLASSES}


# ── Workflow Engine ──────────────────────────────────────────
class WorkflowEngine:
    def get_node_defs(self):
        defs = []
        for cls in NODE_CLASSES:
            defs.append({
                "type": cls.node_type,
                "label": cls.label,
                "category": cls.category,
                "inputs": cls.inputs,
                "outputs": cls.outputs,
                "params": cls.params,
            })
        return defs

    async def execute(
        self,
        nodes: list[dict],
        edges: list[dict],
        event_cb: Callable,
        settings: RuntimeSettings | None = None,
    ):
        settings = settings or RuntimeSettings()
        node_map = {n["id"]: n for n in nodes}
        in_edges: dict[str, list[dict]] = {n["id"]: [] for n in nodes}
        out_degree: dict[str, set] = {n["id"]: set() for n in nodes}
        for e in edges:
            in_edges[e["target"]].append(e)
            out_degree[e["source"]].add(e["target"])

        in_count = {n["id"]: 0 for n in nodes}
        for e in edges:
            in_count[e["target"]] += 1
        queue = [nid for nid, cnt in in_count.items() if cnt == 0]
        order = []
        while queue:
            nid = queue.pop(0)
            order.append(nid)
            for e in edges:
                if e["source"] == nid:
                    in_count[e["target"]] -= 1
                    if in_count[e["target"]] == 0:
                        queue.append(e["target"])

        if len(order) != len(nodes):
            raise ValueError("Workflow 中存在循环依赖")

        results: dict[str, dict[str, Any]] = {}

        for nid in order:
            node = node_map[nid]
            node_type = node.get("type", "")
            config = node.get("data", {})
            cls = NODE_MAP.get(node_type)
            if not cls:
                event_cb({"type": "node_skip", "nodeId": nid, "reason": f"未知节点类型: {node_type}"})
                continue

            inputs: dict[str, Any] = {}
            for e in in_edges[nid]:
                src = e["source"]
                src_handle = e.get("sourceHandle", "output")
                tgt_handle = e.get("targetHandle", "input")
                val = results.get(src, {}).get(src_handle, "")
                existing = inputs.get(tgt_handle)
                if (existing is not None
                        and isinstance(existing, str) and isinstance(val, str)
                        and not existing.startswith("http") and not existing.startswith("/")):
                    inputs[tgt_handle] = existing + "\n\n" + val
                else:
                    inputs[tgt_handle] = val

            event_cb({"type": "node_start", "nodeId": nid, "label": config.get("label", cls.label)})

            try:
                instance = cls()
                instance._settings = settings
                instance._event_cb = event_cb
                instance._node_id  = nid
                result = await instance.execute(inputs, config)
                results[nid] = result
                event_cb({"type": "node_done", "nodeId": nid, "outputs": result})
            except Exception as ex:
                tb = traceback.format_exc()
                print(f"\n=== NODE ERROR [{nid}] type={node_type} ===\n{tb}", flush=True)
                event_cb({"type": "node_error", "nodeId": nid, "message": str(ex)})
                results[nid] = {}
