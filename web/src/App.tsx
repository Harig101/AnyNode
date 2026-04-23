import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ReactFlow, Background, Controls, MiniMap, Panel,
  useNodesState, useEdgesState, addEdge, useReactFlow,
  type Connection, type Node,
  ReactFlowProvider,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { nodeTypes } from './nodes';
import { Sidebar } from './Sidebar';
import { defaultNodes, defaultEdges } from './defaultWorkflow';
import { NodePicker } from './NodePicker';
import { findCompatibleInput, getOutputType, type HandleType } from './nodeDefs';
import { SettingsDialog, loadSettings } from './SettingsDialog';
import './App.css';

const API = 'http://localhost:8500';

type Theme = 'dark' | 'light';

function Flow() {
  const [nodes, setNodes, onNodesChange] = useNodesState(defaultNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(defaultEdges);
  const [running, setRunning] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(() =>
    (localStorage.getItem('rf-theme') as Theme) || 'dark'
  );
  const idCounter = useRef(100);
  const { screenToFlowPosition } = useReactFlow();

  // Track the handle a user started dragging from, so we can wire up the edge
  // if they release on empty pane and then pick a node from the popover.
  const connectingRef = useRef<{ nodeId: string; handleId: string; nodeType: string } | null>(null);
  const [picker, setPicker] = useState<
    { x: number; y: number; flowX: number; flowY: number; sourceType: HandleType | null } | null
  >(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('rf-theme', theme);
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  const onConnect = useCallback((params: Connection) => {
    setEdges((eds) => addEdge({ ...params, animated: false }, eds));
  }, [setEdges]);

  const onConnectStart = useCallback(
    (_evt: unknown, params: { nodeId: string | null; handleId: string | null; handleType: string | null }) => {
      if (params.handleType === 'source' && params.nodeId) {
        const node = nodes.find((n) => n.id === params.nodeId);
        connectingRef.current = {
          nodeId: params.nodeId,
          handleId: params.handleId || '',
          nodeType: node?.type || '',
        };
      } else {
        connectingRef.current = null;
      }
    },
    [nodes],
  );

  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent) => {
      const src = connectingRef.current;
      if (!src) return;
      const target = (event.target as HTMLElement) || null;
      const onPane = !!target?.classList?.contains('react-flow__pane');
      if (!onPane) {
        connectingRef.current = null;
        return;
      }
      const ev = event as MouseEvent;
      const clientX = ev.clientX;
      const clientY = ev.clientY;
      const flow = screenToFlowPosition({ x: clientX, y: clientY });
      const sourceType = getOutputType(src.nodeType, src.handleId);
      setPicker({ x: clientX, y: clientY, flowX: flow.x, flowY: flow.y, sourceType });
    },
    [screenToFlowPosition],
  );

  const handlePickNode = (targetType: string) => {
    if (!picker || !connectingRef.current) {
      setPicker(null);
      return;
    }
    const src = connectingRef.current;
    const id = `${targetType}_${++idCounter.current}`;
    const newNode: Node = {
      id,
      type: targetType,
      position: { x: picker.flowX, y: picker.flowY },
      data: { label: targetType },
    };
    const targetHandle: string | null = picker.sourceType
      ? findCompatibleInput(picker.sourceType, targetType)
      : null;
    setNodes((nds) => [...nds, newNode]);
    setEdges((eds) =>
      addEdge(
        {
          source: src.nodeId,
          sourceHandle: src.handleId || null,
          target: id,
          targetHandle,
          animated: false,
        },
        eds,
      ),
    );
    setPicker(null);
    connectingRef.current = null;
  };

  const closePicker = () => {
    setPicker(null);
    connectingRef.current = null;
  };

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/reactflow');
    if (!type) return;
    const pos = { x: e.clientX - 250, y: e.clientY - 80 };
    const id = `${type}_${++idCounter.current}`;
    const newNode: Node = { id, type, position: pos, data: { label: type } };
    setNodes((nds) => [...nds, newNode]);
  }, [setNodes]);

  const edgeIdle = { animated: false, style: { strokeWidth: 2, stroke: 'var(--edge-idle)' } };
  const edgeActive = { animated: false, style: { strokeWidth: 2, stroke: 'var(--edge-active)' } };

  const runWorkflow = async () => {
    const settings = loadSettings();
    const needsApi = nodes.some((n) =>
      ['gemini', 'gemini_video_analysis', 'vision_structured', 'image_generate', 'video_generate', 'ffmpeg_extract'].includes(n.type || '')
    );
    if (needsApi && !settings.api_base) {
      const go = confirm('当前 workflow 包含需要调用 API 的节点，但尚未配置 API Base URL。现在打开设置？');
      if (go) setSettingsOpen(true);
      return;
    }

    setRunning(true);
    setNodes((nds) => nds.map((n) => ({ ...n, data: { ...n.data, _status: 'pending', _output: undefined, _notice: undefined, _error: undefined } })));
    setEdges((eds) => eds.map((e) => ({ ...e, ...edgeIdle })));

    try {
      const res = await fetch(`${API}/api/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes, edges, settings }),
      });
      const { job_id } = await res.json();

      const evtSource = new EventSource(`${API}/api/stream/${job_id}`);
      evtSource.onmessage = (e) => {
        const evt = JSON.parse(e.data);
        if (evt.type === 'node_start') {
          setNodes((nds) => nds.map((n) =>
            n.id === evt.nodeId ? { ...n, data: { ...n.data, _status: 'running' } } : n
          ));
        } else if (evt.type === 'node_done') {
          setNodes((nds) => nds.map((n) =>
            n.id === evt.nodeId ? { ...n, data: { ...n.data, _status: 'done', _output: evt.outputs } } : n
          ));
          // activate edges leaving this node
          setEdges((eds) => eds.map((e) =>
            e.source === evt.nodeId ? { ...e, ...edgeActive } : e
          ));
        } else if (evt.type === 'node_notice') {
          // Mid-execution hint (e.g. "generation taking longer than usual"); node stays running.
          setNodes((nds) => nds.map((n) =>
            n.id === evt.nodeId ? { ...n, data: { ...n.data, _notice: evt.message } } : n
          ));
        } else if (evt.type === 'node_error') {
          setNodes((nds) => nds.map((n) =>
            n.id === evt.nodeId ? { ...n, data: { ...n.data, _status: 'error', _error: evt.message } } : n
          ));
          setRunning(false);
          evtSource.close();
        } else if (evt.type === 'done') {
          setRunning(false);
          evtSource.close();
        }
      };
      evtSource.onerror = () => {
        // readyState 2 = CLOSED (server ended stream); 0 = reconnecting — let it retry
        if (evtSource.readyState === EventSource.CLOSED) {
          setRunning(false);
          evtSource.close();
        }
      };
    } catch (err) {
      setRunning(false);
      alert('执行失败: ' + err);
    }
  };

  const saveWorkflow = async () => {
    const name = prompt('Workflow 名称:', 'my_workflow');
    if (!name) return;
    await fetch(`${API}/api/workflows/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: name, nodes, edges }),
    });
  };

  const loadWorkflow = async () => {
    const res = await fetch(`${API}/api/workflows`);
    const list = await res.json();
    if (!list.length) { alert('暂无保存的 workflow'); return; }
    const name = prompt('输入 workflow 名称:\n' + list.map((w: any) => w.name).join('\n'));
    if (!name) return;
    const data = await fetch(`${API}/api/workflows/${name}`).then((r) => r.json());
    setNodes(data.nodes || []);
    setEdges(data.edges || []);
  };

  return (
    <div className="app">
      <Sidebar />
      <div className="canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          onDragOver={onDragOver}
          onDrop={onDrop}
          nodeTypes={nodeTypes}
          fitView
          defaultEdgeOptions={{ animated: false, style: { strokeWidth: 2, stroke: 'var(--edge-idle)' } }}
        >
          <Background gap={20} size={1} />
          <Controls />
          <MiniMap />
          <Panel position="top-right">
            <div className="toolbar">
              <button className="btn run" onClick={runWorkflow} disabled={running}>
                {running ? '执行中...' : '运行'}
              </button>
              <button className="btn" onClick={saveWorkflow}>保存</button>
              <button className="btn" onClick={loadWorkflow}>加载</button>
              <button className="btn" onClick={() => setSettingsOpen(true)} title="配置 API Base URL / Key">
                设置
              </button>
              <button
                className="btn theme-toggle"
                onClick={toggleTheme}
                title={theme === 'dark' ? '切换到浅色画布' : '切换到深色画布'}
              >
                {theme === 'dark' ? '☀' : '☾'}
              </button>
            </div>
          </Panel>
        </ReactFlow>
        {picker && (
          <NodePicker
            x={picker.x}
            y={picker.y}
            sourceType={picker.sourceType}
            onPick={handlePickNode}
            onClose={closePicker}
          />
        )}
        <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Flow />
    </ReactFlowProvider>
  );
}
