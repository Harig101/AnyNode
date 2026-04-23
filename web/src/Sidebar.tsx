import { NODE_DEFS } from './nodeDefs';

export function Sidebar() {
  const onDragStart = (e: React.DragEvent, type: string) => {
    e.dataTransfer.setData('application/reactflow', type);
    e.dataTransfer.effectAllowed = 'move';
  };

  const groups = Array.from(new Set(NODE_DEFS.map((n) => n.cat)));

  return (
    <div className="sidebar">
      <div className="sidebar-title">AnyNode</div>
      <div className="sidebar-hint">拖拽节点到画布</div>
      {groups.map((cat) => (
        <div key={cat} className="sidebar-group">
          <h2>{cat}</h2>
          {NODE_DEFS.filter((n) => n.cat === cat).map((n) => (
            <div
              key={n.type}
              className={`sidebar-node cat-${n.category}`}
              draggable
              onDragStart={(e) => onDragStart(e, n.type)}
            >
              <span className="sidebar-node-icon">{n.icon}</span>
              <span>{n.label}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
