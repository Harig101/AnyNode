// 默认 workflow 示例：参考视频 + 新商品 → 新视频脚本 → 视频生成
import type { Node, Edge } from '@xyflow/react';

export const defaultNodes: Node[] = [
  // ── 输入层 ────────────────────────────────
  {
    id: 'video_in',
    type: 'video_input',
    position: { x: 40, y: 200 },
    data: { label: '参考视频', url: '' },
  },
  {
    id: 'product_in',
    type: 'image_input',
    position: { x: 40, y: 440 },
    data: { label: '商品图', url: '' },
  },

  // ── 截帧 ──────────────────────────────────
  {
    id: 'ffmpeg',
    type: 'ffmpeg_extract',
    position: { x: 320, y: 120 },
    data: { label: 'FFmpeg 截帧', timestamp: 0 },
  },

  // ── Gemini 视频分析（专用节点，自动上传本地视频）────────────
  {
    id: 'gemini_video',
    type: 'gemini_video_analysis',
    position: { x: 320, y: 260 },
    data: {
      label: 'Gemini 视频分析',
      model: 'gemini-3.1-pro-preview',
      thinking: true,
    },
  },

  // ── 商品分析 prompt ───────────────────────
  {
    id: 'product_prompt',
    type: 'prompt_template',
    position: { x: 40, y: 600 },
    data: {
      label: '商品分析 Prompt',
      content: `你是一位专业的电商产品分析师。请仔细分析这张商品图片，提取以下信息并以JSON格式返回：
{
  "product_name": "产品名称",
  "category": "产品类别",
  "key_features": ["核心特点1", "核心特点2", "核心特点3"],
  "target_audience": "目标受众",
  "selling_points": ["卖点1", "卖点2", "卖点3"],
  "visual_elements": "视觉元素描述（颜色、材质、外观）",
  "usage_scenario": "使用场景"
}
请确保提取的信息准确、具体，有助于后续视频脚本创作。`,
    },
  },

  // ── Gemini 分析商品 ───────────────────────
  {
    id: 'gemini_product',
    type: 'gemini',
    position: { x: 320, y: 500 },
    data: {
      label: 'Gemini 分析商品',
      model: 'gemini-3.1-pro-preview',
      thinking: false,
    },
  },

  // ── 脚本生成 prompt ───────────────────────
  {
    id: 'script_prompt',
    type: 'prompt_template',
    position: { x: 580, y: 580 },
    data: {
      label: '脚本生成 Prompt',
      content: `你是一位专业的电商口播视频导演。

【如果提供了参考视频脚本】：
将参考视频的拍摄结构和口播风格完整保留，只将商品相关内容替换为新商品。
- 保留原视频的分镜数量和时长节奏
- 台词风格、语气、感染力保持一致
- 将所有涉及原商品的视觉描述和台词替换为新商品

【如果没有参考视频脚本】：
根据商品信息直接创作一个3-5个分镜的电商口播视频脚本。
- 突出商品核心卖点
- 台词自然、有感染力
- 每个分镜包含视觉描述和口播台词

要求：
- 确保种族/人物形象与商品目标受众匹配
- 输出格式：分镜编号 + 视觉描述 + 口播台词

请直接输出完整脚本，不需要解释。`,
    },
  },

  // ── Gemini 生成新脚本 ─────────────────────
  {
    id: 'gemini_script',
    type: 'gemini',
    position: { x: 620, y: 300 },
    data: {
      label: 'Gemini 生成新脚本',
      model: 'gemini-3.1-pro-preview',
      thinking: true,
      ctx1_label: '参考视频脚本',
      ctx2_label: '新商品信息',
    },
  },

  // ── 视频生成 ──────────────────────────────
  {
    id: 'video_gen',
    type: 'video_generate',
    position: { x: 900, y: 260 },
    data: {
      label: '视频生成',
      provider: 'kling-v2-6',
      duration: '10',
      aspect_ratio: '9:16',
    },
  },

  // ── 预览 ──────────────────────────────────
  {
    id: 'preview',
    type: 'preview',
    position: { x: 1160, y: 260 },
    data: { label: '结果预览' },
  },
];

export const defaultEdges: Edge[] = [
  // 视频 → FFmpeg截帧（首帧用于生成参考图）
  { id: 'e1', source: 'video_in', sourceHandle: 'video', target: 'ffmpeg', targetHandle: 'video' },
  // 视频 → Gemini视频分析（自动上传本地视频到OSS）
  { id: 'e2', source: 'video_in', sourceHandle: 'video', target: 'gemini_video', targetHandle: 'video' },
  // 商品图 → Gemini分析商品 (作为媒体输入)
  { id: 'e3', source: 'product_in', sourceHandle: 'image', target: 'gemini_product', targetHandle: 'media' },
  // 商品分析prompt → Gemini分析商品
  { id: 'e4', source: 'product_prompt', sourceHandle: 'prompt', target: 'gemini_product', targetHandle: 'prompt' },
  // Gemini视频输出 → Gemini生成脚本 (上下文①: 参考视频脚本)
  { id: 'e5', source: 'gemini_video', sourceHandle: 'output', target: 'gemini_script', targetHandle: 'context_1' },
  // Gemini商品输出 → Gemini生成脚本 (上下文②: 新商品信息)
  { id: 'e6', source: 'gemini_product', sourceHandle: 'output', target: 'gemini_script', targetHandle: 'context_2' },
  // 脚本生成prompt → Gemini生成脚本
  { id: 'e7', source: 'script_prompt', sourceHandle: 'prompt', target: 'gemini_script', targetHandle: 'prompt' },
  // 首帧图片 → 视频生成
  { id: 'e8', source: 'ffmpeg', sourceHandle: 'image', target: 'video_gen', targetHandle: 'image' },
  // 新脚本 → 视频生成
  { id: 'e9', source: 'gemini_script', sourceHandle: 'output', target: 'video_gen', targetHandle: 'prompt' },
  // 视频生成 → 预览
  { id: 'e10', source: 'video_gen', sourceHandle: 'video', target: 'preview', targetHandle: 'data' },
];
