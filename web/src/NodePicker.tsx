import { useEffect, useRef, useState } from 'react';
import { NODE_DEFS, canAcceptSource, type HandleType } from './nodeDefs';

interface Props {
  x: number;
  y: number;
  sourceType: HandleType | null;   // null = show all (no type filtering)
  onPick: (nodeType: string) => void;
  onClose: () => void;
}

const PICKER_W = 260;
const PICKER_H = 340;

export function NodePicker({ x, y, sourceType, onPick, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  // Escape closes (mouse-outside closes via the backdrop below)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const filtered = NODE_DEFS.filter((d) => {
    if (sourceType && !canAcceptSource(sourceType, d.type)) return false;
    if (!query) return true;
    const q = query.toLowerCase();
    return d.label.toLowerCase().includes(q) || d.type.toLowerCase().includes(q);
  });

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlighted((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlighted((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = filtered[highlighted];
      if (pick) onPick(pick.type);
    }
  };

  const safeX = Math.min(Math.max(x, 8), window.innerWidth - PICKER_W - 8);
  const safeY = Math.min(Math.max(y, 8), window.innerHeight - PICKER_H - 8);

  return (
    <>
      {/* Invisible full-viewport backdrop: any click off the picker closes it. */}
      <div className="node-picker-backdrop" onMouseDown={onClose} />
      <div
        className="node-picker"
        style={{ left: safeX, top: safeY }}
        onMouseDown={(e) => e.stopPropagation()}  /* prevent backdrop from eating clicks inside */
      >
        <input
          ref={inputRef}
          placeholder="搜索节点…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setHighlighted(0); }}
          onKeyDown={handleKey}
        />
        <div className="node-picker-list">
          {filtered.length === 0 && (
            <div className="node-picker-empty">无匹配节点</div>
          )}
          {filtered.map((d, i) => (
            <div
              key={d.type}
              className={`node-picker-item cat-${d.category} ${i === highlighted ? 'active' : ''}`}
              onMouseEnter={() => setHighlighted(i)}
              onMouseDown={(e) => { e.preventDefault(); onPick(d.type); }}
            >
              <span className="icon">{d.icon}</span>
              <span className="label">{d.label}</span>
              <span className="type">{d.type}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
