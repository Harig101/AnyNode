import { useEffect, useState } from 'react';

export type ApiSettings = {
  api_base: string;
  api_key: string;
};

const LS_KEY = 'anynode-api-settings';

export function loadSettings(): ApiSettings {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { api_base: '', api_key: '' };
    const parsed = JSON.parse(raw);
    return {
      api_base: typeof parsed.api_base === 'string' ? parsed.api_base : '',
      api_key: typeof parsed.api_key === 'string' ? parsed.api_key : '',
    };
  } catch {
    return { api_base: '', api_key: '' };
  }
}

export function saveSettings(s: ApiSettings) {
  localStorage.setItem(LS_KEY, JSON.stringify(s));
}

export function SettingsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: (saved: ApiSettings | null) => void;
}) {
  const [apiBase, setApiBase] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (open) {
      const cur = loadSettings();
      setApiBase(cur.api_base);
      setApiKey(cur.api_key);
      setShowKey(false);
    }
  }, [open]);

  if (!open) return null;

  const handleSave = () => {
    const next = { api_base: apiBase.trim().replace(/\/+$/, ''), api_key: apiKey.trim() };
    saveSettings(next);
    onClose(next);
  };

  return (
    <div className="settings-backdrop" onClick={() => onClose(null)}>
      <div className="settings-dialog" onClick={(e) => e.stopPropagation()}>
        <h3>API 设置</h3>
        <p className="settings-hint">
          配置你的模型 API 代理地址和密钥。所有 AI 节点都会使用这里的设置。
          仅保存在浏览器 localStorage 中，不会上传到服务器。
        </p>

        <label>
          API Base URL
          <input
            type="text"
            placeholder="https://your-proxy.example.com"
            value={apiBase}
            onChange={(e) => setApiBase(e.target.value)}
            autoFocus
          />
          <span className="settings-sublabel">
            后端需实现 <code>/image/google/toText</code>、<code>/image/generate/google</code>、
            <code>/api/video/generate/:vendor</code>、<code>/api/video/query/:vendor/:id</code>、
            <code>/image/upload</code>、<code>/oss/uploadLargeFile</code>。详见 README。
          </span>
        </label>

        <label>
          API Key <span className="settings-sublabel">（可选，若后端需要 Bearer 鉴权）</span>
          <div className="settings-key-row">
            <input
              type={showKey ? 'text' : 'password'}
              placeholder="sk-..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <button type="button" className="btn-ghost" onClick={() => setShowKey((s) => !s)}>
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </label>

        <div className="settings-actions">
          <button className="btn" onClick={() => onClose(null)}>取消</button>
          <button className="btn run" onClick={handleSave}>保存</button>
        </div>
      </div>
    </div>
  );
}
