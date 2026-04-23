import { useRef, useState } from 'react';
import { Handle, Position, type NodeProps, useReactFlow } from '@xyflow/react';
import { handleColor } from '../nodeDefs';

const API = 'http://localhost:8500';

// ── Shared Helpers ─────────────────────────────────────────────
function statusClass(s?: string) {
  if (s === 'running') return 'running';
  if (s === 'done') return 'done';
  if (s === 'error') return 'error';
  return '';
}

function NodeShell({
  title, icon, category, status, children, output, error, notice,
}: {
  title: string; icon: string; category: string; status?: string;
  children: React.ReactNode; output?: any; error?: string; notice?: string;
}) {
  const preview = output
    ? Object.values(output as Record<string, string>)[0]
    : undefined;

  return (
    <div className={`rf-node cat-${category} ${statusClass(status)}`}>
      <div className="rf-node-header">
        <span className="icon">{icon}</span>
        <span>{title}</span>
        <span className={`status ${status || 'pending'}`} />
      </div>
      <div className="rf-node-body">{children}</div>
      {notice && status !== 'error' && (
        <div className="rf-node-output rf-node-notice">{notice}</div>
      )}
      {status === 'done' && preview && (
        <div className={`rf-node-output ${isUrl(preview) ? 'media' : 'text'}`}>
          {isUrl(preview) ? renderMedia(preview) : String(preview)}
        </div>
      )}
      {status === 'error' && error && (
        <div className="rf-node-output" style={{ color: 'var(--red)' }}>
          ⚠ {error}
        </div>
      )}
    </div>
  );
}

/** True only for URLs we know how to display — avoids Chrome treating "C:\..."
 *  as a URL with scheme "c" and generating file:/// load errors. */
function isUrl(v: string) {
  if (!v) return false;
  if (v.startsWith('http://') || v.startsWith('https://')) return true;
  if (v.startsWith('/uploads/')) return true;
  if (/[\\/]uploads[\\/][^\\/]+$/.test(v)) return true;   // local uploads path
  return false;
}

/** Map any local upload reference (/uploads/x, C:\...\uploads\x) to the backend HTTP URL
 *  so the browser can actually load it in <img>/<video>. HTTP URLs pass through unchanged. */
function normalizeDisplayUrl(url: string): string {
  if (!url) return url;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('/uploads/')) return `${API}${url}`;
  const m = url.match(/[\\/]uploads[\\/]([^\\/]+)$/);
  if (m) return `${API}/uploads/${m[1]}`;
  return url;
}

function renderMedia(url: string) {
  const display = normalizeDisplayUrl(url);
  const lower = display.toLowerCase();
  if (/\.(mp4|mov|webm|avi)/.test(lower))
    return <video src={display} controls style={{ width: '100%', borderRadius: 4, marginTop: 4 }} />;
  if (/\.(jpg|jpeg|png|gif|webp)/.test(lower) || lower.includes('image'))
    return <img src={display} alt="" style={{ width: '100%', borderRadius: 4, marginTop: 4 }} />;
  return <a href={display} target="_blank" rel="noreferrer" style={{ color: 'var(--blue)' }}>{display.slice(0, 60)}…</a>;
}

// ── File Upload Helper ──────────────────────────────────────────
function UploadField({
  label, accept, value, onChange,
}: { label: string; accept: string; value: string; onChange: (url: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const r = await fetch(`${API}/api/upload`, { method: 'POST', body: fd });
    const { url } = await r.json();
    onChange(url);
  };

  return (
    <div>
      <label>{label}</label>
      <div
        className={`upload-area ${value ? 'has-file' : ''}`}
        onClick={() => ref.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) upload(f); }}
      >
        {value ? '✓ ' + value.split('/').pop() : '拖拽或点击上传'}
      </div>
      <input ref={ref} type="file" accept={accept} style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
      <input
        style={{ marginTop: 4 }}
        placeholder="或粘贴 URL"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

// ── Collapsible Prompt Slot ───────────────────────────────────
function PromptSlot({
  label = '默认提示词',
  value,
  placeholder,
  rows = 4,
  onChange,
}: {
  label?: string;
  value: string;
  placeholder?: string;
  rows?: number;
  onChange: (v: string) => void;
}) {
  // Auto-open if saved value exists; stays open once user activates it
  const [activated, setActivated] = useState(false);
  const open = activated || !!value;

  if (!open) {
    return (
      <button
        type="button"
        className="prompt-slot-add"
        onClick={() => setActivated(true)}
      >
        + {label}
      </button>
    );
  }

  return (
    <div className="prompt-slot">
      <div className="prompt-slot-header">
        <label>{label}</label>
        <button
          type="button"
          className="prompt-slot-collapse"
          title="清空并折叠"
          onClick={() => { onChange(''); setActivated(false); }}
        >×</button>
      </div>
      <textarea
        value={value}
        placeholder={placeholder}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        style={{ minWidth: 240, fontSize: 10 }}
      />
    </div>
  );
}

// ── 1. VideoInput Node ─────────────────────────────────────────
export function VideoInputNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="视频输入" icon="🎬" category="input" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <UploadField
        label="参考视频"
        accept="video/*"
        value={d.url || ''}
        onChange={(url) => updateNodeData(id, { url })}
      />
      <Handle type="source" position={Position.Right} id="video" style={{ background: handleColor('VIDEO') }} />
    </NodeShell>
  );
}

// ── 2. ImageInput Node ─────────────────────────────────────────
export function ImageInputNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="图片输入" icon="🖼" category="input" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <UploadField
        label="商品图"
        accept="image/*"
        value={d.url || ''}
        onChange={(url) => updateNodeData(id, { url })}
      />
      <Handle type="source" position={Position.Right} id="image" style={{ background: handleColor('IMAGE') }} />
    </NodeShell>
  );
}

// ── 3. FFmpegExtract Node ──────────────────────────────────────
export function FFmpegExtractNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="FFmpeg 截帧" icon="✂️" category="processing" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>时间戳 (秒)</label>
      <input
        type="number" min={0} value={d.timestamp ?? 0}
        onChange={(e) => updateNodeData(id, { timestamp: parseFloat(e.target.value) })}
      />
      <Handle type="target" position={Position.Left} id="video" style={{ background: handleColor('VIDEO') }} />
      <Handle type="source" position={Position.Right} id="image" style={{ background: handleColor('IMAGE') }} />
    </NodeShell>
  );
}

// ── 4. Gemini Node ─────────────────────────────────────────────
// Kept in sync with GEMINI_MODEL_OPTIONS in api/engine.py.
// value = API id (sent to CDN); label = what user sees in the dropdown.
const GEMINI_MODELS: { value: string; label: string }[] = [
  { value: 'gemini-3.1-pro-preview',  label: 'Gemini 3.1 Pro · 推荐 (高级推理)' },
  { value: 'gemini-3-flash',          label: 'Gemini 3 Flash' },
  { value: 'gemini-3.1-flash-lite',   label: 'Gemini 3.1 Flash-Lite · 快速低价' },
  { value: 'gemini-2.5-pro',          label: 'Gemini 2.5 Pro · 稳定高阶' },
  { value: 'gemini-2.5-flash',        label: 'Gemini 2.5 Flash · 稳定版' },
  { value: 'gemini-2.0-flash',        label: 'Gemini 2.0 Flash' },
];

export function GeminiNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="Gemini" icon="✨" category="ai" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>模型</label>
      <select value={d.model || GEMINI_MODELS[0].value} onChange={(e) => updateNodeData(id, { model: e.target.value })}>
        {GEMINI_MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
        <input type="checkbox" checked={d.thinking ?? true} onChange={(e) => updateNodeData(id, { thinking: e.target.checked })} />
        启用思考
      </label>
      <PromptSlot
        label="默认提示词"
        value={d.prompt ?? ''}
        placeholder="无 prompt 输入时使用"
        onChange={(v) => updateNodeData(id, { prompt: v })}
      />

      {/* Input handles with labels */}
      <Handle type="target" position={Position.Left} id="media"
        style={{ top: '26%', background: handleColor('MEDIA') }} />
      <span className="handle-label left" style={{ top: 'calc(26% - 8px)' }}>媒体</span>

      <Handle type="target" position={Position.Left} id="prompt"
        style={{ top: '46%', background: handleColor('TEXT') }} />
      <span className="handle-label left" style={{ top: 'calc(46% - 8px)' }}>提示词</span>

      <Handle type="target" position={Position.Left} id="context_1"
        style={{ top: '66%', background: handleColor('TEXT') }} />
      <span className="handle-label left" style={{ top: 'calc(66% - 8px)' }}>上下文①</span>

      <Handle type="target" position={Position.Left} id="context_2"
        style={{ top: '84%', background: handleColor('TEXT') }} />
      <span className="handle-label left" style={{ top: 'calc(84% - 8px)' }}>上下文②</span>

      {/* Output handle */}
      <Handle type="source" position={Position.Right} id="output" style={{ background: handleColor('TEXT') }} />
    </NodeShell>
  );
}

// ── 4b. GeminiVideoAnalysis Node ──────────────────────────────
const DEFAULT_VIDEO_ANALYSIS_PROMPT = `你是一位专业的电商视频分析师。请仔细分析这段视频，提取以下信息：

1. 视频整体结构：分镜数量、每个分镜时长和顺序
2. 每个分镜的视觉描述：场景、人物、动作、构图、运镜
3. 口播台词：逐字记录每个分镜的台词内容
4. 视频节奏与风格：剪辑风格、情绪基调、感染力手法
5. 商品信息：视频中展示的商品类别、特点、使用场景

请以结构化格式输出，方便后续参考使用。`;

export function GeminiVideoAnalysisNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="Gemini 视频分析" icon="🎬" category="ai" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>模型</label>
      <select value={d.model || 'gemini-3.1-pro-preview'} onChange={(e) => updateNodeData(id, { model: e.target.value })}>
        {GEMINI_MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
        <input type="checkbox" checked={d.thinking ?? true} onChange={(e) => updateNodeData(id, { thinking: e.target.checked })} />
        启用思考
      </label>
      <PromptSlot
        label="分析提示词"
        value={d.prompt ?? ''}
        placeholder={DEFAULT_VIDEO_ANALYSIS_PROMPT}
        onChange={(v) => updateNodeData(id, { prompt: v })}
      />
      <Handle type="target" position={Position.Left} id="video" style={{ background: handleColor('VIDEO') }} />
      <Handle type="source" position={Position.Right} id="output" style={{ background: handleColor('TEXT') }} />
    </NodeShell>
  );
}

// ── 4c. VisionStructured Node ─────────────────────────────────
const DEFAULT_VISION_STRUCTURED_PROMPT = `你是一位专业的电商视频分析师。请分析这段视频，输出严格符合下述 Schema 的 JSON：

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
6. 没有口播/没有卖点的字段填空字符串，不要省略键`;

export function VisionStructuredNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="Vision 结构化分析" icon="🧠" category="ai" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>模型</label>
      <select value={d.model || 'gemini-3.1-pro-preview'} onChange={(e) => updateNodeData(id, { model: e.target.value })}>
        {GEMINI_MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
        <input type="checkbox" checked={d.thinking ?? true} onChange={(e) => updateNodeData(id, { thinking: e.target.checked })} />
        启用思考
      </label>
      <PromptSlot
        label="分析提示词"
        value={d.prompt ?? ''}
        placeholder={DEFAULT_VISION_STRUCTURED_PROMPT}
        onChange={(v) => updateNodeData(id, { prompt: v })}
      />
      <Handle type="target" position={Position.Left} id="video" style={{ background: handleColor('VIDEO') }} />
      <Handle type="source" position={Position.Right} id="output" style={{ background: handleColor('TEXT') }} />
    </NodeShell>
  );
}

// ── 5. PromptTemplate Node ─────────────────────────────────────
export function PromptTemplateNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="提示词模板" icon="📝" category="template" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>内容</label>
      <textarea
        value={d.content || ''}
        rows={5}
        onChange={(e) => updateNodeData(id, { content: e.target.value })}
        placeholder="在此输入提示词..."
        style={{ minWidth: 240 }}
      />
      <Handle type="source" position={Position.Right} id="prompt" style={{ background: handleColor('TEXT') }} />
    </NodeShell>
  );
}

// ── 6b. ImageGenerate Node ─────────────────────────────────────
const IMAGE_MODELS = [
  { value: 'gemini-3-pro-image-preview', label: 'Imagen Nano Pro' },
  { value: '',                           label: 'Imagen Nano' },
];
const IMAGE_RATIOS = ['1:1', '3:4', '4:3', '9:16', '16:9'];
const IMAGE_RES = ['1K', '2K', '4K'];

export function ImageGenerateNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="图片生成" icon="🖼️" category="image" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>模型</label>
      <select value={d.model ?? 'gemini-3-pro-image-preview'} onChange={(e) => updateNodeData(id, { model: e.target.value })}>
        {IMAGE_MODELS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
      <label>比例</label>
      <select value={d.aspect_ratio || '1:1'} onChange={(e) => updateNodeData(id, { aspect_ratio: e.target.value })}>
        {IMAGE_RATIOS.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>
      {!!(d.model) && (
        <>
          <label>分辨率</label>
          <select value={d.resolution || '2K'} onChange={(e) => updateNodeData(id, { resolution: e.target.value })}>
            {IMAGE_RES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </>
      )}
      {d._status === 'running' && (
        <div style={{ padding: '0 12px 12px' }}>
          <div className="skeleton skeleton-video" />
          <div className="skeleton skeleton-line" style={{ marginTop: 8 }} />
          <div className="skeleton skeleton-line short" />
        </div>
      )}
      <PromptSlot
        label="默认提示词"
        value={d.prompt ?? ''}
        placeholder="无 prompt 输入时使用"
        onChange={(v) => updateNodeData(id, { prompt: v })}
      />
      <Handle type="target" position={Position.Left} id="prompt"
        style={{ top: '35%', background: handleColor('TEXT') }} />
      <span className="handle-label left" style={{ top: 'calc(35% - 8px)' }}>提示词</span>
      <Handle type="target" position={Position.Left} id="ref_image"
        style={{ top: '65%', background: handleColor('IMAGE') }} />
      <span className="handle-label left" style={{ top: 'calc(65% - 8px)' }}>参考图</span>
      <Handle type="source" position={Position.Right} id="image" style={{ background: handleColor('IMAGE') }} />
    </NodeShell>
  );
}

// ── 6. VideoGenerate Node ──────────────────────────────────────
const PROVIDERS = ['kling-v2-6', 'kling-v3', 'vidu-q3-pro', 'vidu-q2-pro', 'minimax', 'wan', 'seedance-2', 'doubao'];
const DURATIONS = ['5', '10', '15'];
const RATIOS = ['9:16', '16:9', '1:1', '3:4'];

export function VideoGenerateNode({ id, data }: NodeProps) {
  const d = data as any;
  const { updateNodeData } = useReactFlow();
  return (
    <NodeShell title="视频生成" icon="🎥" category="output" status={d._status} output={d._output} error={d._error} notice={d._notice}>
      <label>模型</label>
      <select value={d.provider || PROVIDERS[0]} onChange={(e) => updateNodeData(id, { provider: e.target.value })}>
        {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      <label>时长</label>
      <select value={d.duration || '10'} onChange={(e) => updateNodeData(id, { duration: e.target.value })}>
        {DURATIONS.map((dur) => <option key={dur} value={dur}>{dur}s</option>)}
      </select>
      <label>比例</label>
      <select value={d.aspect_ratio || '9:16'} onChange={(e) => updateNodeData(id, { aspect_ratio: e.target.value })}>
        {RATIOS.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>

      {d._status === 'running' && (
        <div style={{ padding: '0 12px 12px' }}>
          <div className="skeleton skeleton-video" />
          <div className="skeleton skeleton-line" style={{ marginTop: 8 }} />
          <div className="skeleton skeleton-line short" />
        </div>
      )}

      <PromptSlot
        label="默认提示词"
        value={d.prompt ?? ''}
        placeholder="无 prompt 输入时使用"
        onChange={(v) => updateNodeData(id, { prompt: v })}
      />

      <Handle type="target" position={Position.Left} id="image"
        style={{ top: '38%', background: handleColor('IMAGE') }} />
      <Handle type="target" position={Position.Left} id="prompt"
        style={{ top: '62%', background: handleColor('TEXT') }} />
      <Handle type="source" position={Position.Right} id="video" style={{ background: handleColor('VIDEO') }} />
    </NodeShell>
  );
}

// ── 7. Preview Node ────────────────────────────────────────────
export function PreviewNode({ data }: NodeProps) {
  const d = data as any;
  const val = d._output?.display || d._output?.data || '';

  return (
    <NodeShell title="预览" icon="👁" category="display" status={d._status} output={undefined}>
      {d._status === 'running' ? (
        <div style={{ padding: '4px 0' }}>
          <div className="skeleton skeleton-video" />
          <div className="skeleton skeleton-line" style={{ marginTop: 8 }} />
          <div className="skeleton skeleton-line short" />
        </div>
      ) : d._status === 'done' && val ? (
        <div style={{ maxWidth: 280, wordBreak: 'break-all' }}>
          {isUrl(String(val)) ? renderMedia(String(val)) : (
            <pre style={{ fontSize: 10, whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto', color: 'var(--text)' }}>
              {String(val)}
            </pre>
          )}
        </div>
      ) : (
        <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>等待输入...</div>
      )}
      <Handle type="target" position={Position.Left} id="data" style={{ background: handleColor('ANY') }} />
    </NodeShell>
  );
}

// ── Node Types Map ─────────────────────────────────────────────
export const nodeTypes = {
  video_input: VideoInputNode,
  image_input: ImageInputNode,
  ffmpeg_extract: FFmpegExtractNode,
  gemini: GeminiNode,
  gemini_video_analysis: GeminiVideoAnalysisNode,
  vision_structured: VisionStructuredNode,
  prompt_template: PromptTemplateNode,
  image_generate: ImageGenerateNode,
  video_generate: VideoGenerateNode,
  preview: PreviewNode,
};
