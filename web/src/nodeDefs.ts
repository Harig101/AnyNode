export type HandleType = 'VIDEO' | 'IMAGE' | 'TEXT' | 'MEDIA' | 'ANY';

/** Canonical handle color palette — ONE color per data type, applied globally. */
export const TYPE_COLORS: Record<HandleType, string> = {
  VIDEO: '#a855f7',   // purple
  IMAGE: '#22c55e',   // green
  TEXT:  '#f59e0b',   // amber
  MEDIA: '#06b6d4',   // cyan — distinct since it accepts both VIDEO and IMAGE
  ANY:   '#9ca3af',   // neutral gray — accepts anything
};

export function handleColor(type: HandleType): string {
  return TYPE_COLORS[type];
}

export type Category = 'input' | 'processing' | 'ai' | 'template' | 'output' | 'display';

export interface NodeDef {
  type: string;
  label: string;
  icon: string;
  category: Category;
  cat: string;  // Chinese group name shown in the sidebar headers
  inputs:  { id: string; type: HandleType }[];
  outputs: { id: string; type: HandleType }[];
}

export const NODE_DEFS: NodeDef[] = [
  { type: 'video_input',           label: '视频输入',          icon: '🎬', category: 'input',      cat: '输入',
    inputs: [], outputs: [{ id: 'video', type: 'VIDEO' }] },
  { type: 'image_input',           label: '图片输入',          icon: '🖼',  category: 'input',      cat: '输入',
    inputs: [], outputs: [{ id: 'image', type: 'IMAGE' }] },
  { type: 'ffmpeg_extract',        label: 'FFmpeg 截帧',       icon: '✂️', category: 'processing', cat: '处理',
    inputs: [{ id: 'video', type: 'VIDEO' }], outputs: [{ id: 'image', type: 'IMAGE' }] },
  { type: 'gemini',                label: 'Gemini',            icon: '✨', category: 'ai',         cat: 'AI',
    inputs: [
      { id: 'media',     type: 'MEDIA' },
      { id: 'prompt',    type: 'TEXT' },
      { id: 'context_1', type: 'TEXT' },
      { id: 'context_2', type: 'TEXT' },
    ],
    outputs: [{ id: 'output', type: 'TEXT' }] },
  { type: 'gemini_video_analysis', label: 'Gemini 视频分析',   icon: '🎬', category: 'ai',         cat: 'AI',
    inputs: [{ id: 'video', type: 'VIDEO' }], outputs: [{ id: 'output', type: 'TEXT' }] },
  { type: 'vision_structured',     label: 'Vision 结构化分析', icon: '🧠', category: 'ai',         cat: 'AI',
    inputs: [{ id: 'video', type: 'VIDEO' }], outputs: [{ id: 'output', type: 'TEXT' }] },
  { type: 'prompt_template',       label: '提示词模板',        icon: '📝', category: 'template',   cat: '模板',
    inputs: [], outputs: [{ id: 'prompt', type: 'TEXT' }] },
  { type: 'image_generate',        label: '图片生成',          icon: '🖼️', category: 'output',    cat: '输出',
    inputs: [
      { id: 'prompt',    type: 'TEXT' },
      { id: 'ref_image', type: 'IMAGE' },
    ],
    outputs: [{ id: 'image', type: 'IMAGE' }] },
  { type: 'video_generate',        label: '视频生成',          icon: '🎥', category: 'output',     cat: '输出',
    inputs: [
      { id: 'image',  type: 'IMAGE' },
      { id: 'prompt', type: 'TEXT' },
    ],
    outputs: [{ id: 'video', type: 'VIDEO' }] },
  { type: 'preview',               label: '预览',              icon: '👁',  category: 'display',    cat: '展示',
    inputs: [{ id: 'data', type: 'ANY' }], outputs: [] },
];

export function typesCompatible(src: HandleType, dst: HandleType): boolean {
  if (dst === 'ANY') return true;
  if (dst === 'MEDIA' && (src === 'VIDEO' || src === 'IMAGE')) return true;
  return src === dst;
}

export function getNodeDef(nodeType: string): NodeDef | undefined {
  return NODE_DEFS.find((d) => d.type === nodeType);
}

export function getOutputType(nodeType: string, handleId: string | null): HandleType | null {
  if (!handleId) return null;
  const def = getNodeDef(nodeType);
  return def?.outputs.find((o) => o.id === handleId)?.type ?? null;
}

/** First compatible input handle id on target; falls back to first input if none match. */
export function findCompatibleInput(srcType: HandleType, targetType: string): string | null {
  const def = getNodeDef(targetType);
  if (!def) return null;
  const match = def.inputs.find((i) => typesCompatible(srcType, i.type));
  return match?.id ?? def.inputs[0]?.id ?? null;
}

/** True when the target node has at least one input the source type can feed. */
export function canAcceptSource(srcType: HandleType, targetType: string): boolean {
  const def = getNodeDef(targetType);
  return !!def && def.inputs.some((i) => typesCompatible(srcType, i.type));
}
