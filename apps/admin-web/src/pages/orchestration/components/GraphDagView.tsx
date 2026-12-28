/**
 * P4-C 只读 DAG 视图：节点按 kind 着色，运行状态按语义着色，边显示分支键与脱敏条件摘要。
 * 支持画布缩放/适配（Ctrl/⌘+滚轮与右上角工具条）、方向键空间导航与 Esc 清除选中。
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { GraphEdge, GraphNode, NodeRun } from '../api';
import {
  aggregateNodeRuns,
  edgeConditionText,
  layoutDag,
  NODE_HEIGHT,
  NODE_WIDTH,
  type PositionedEdge,
  type PositionedNode,
} from '../dag';
import { NODE_KIND_CLASS, useT } from '../view';
import { RunStateLabel } from './Labels';

type NodeKind = GraphNode['nodeType'];
type ArrowDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.75;
const BUTTON_ZOOM_STEP = 0.25;
const WHEEL_ZOOM_STEP = 0.1;
const NODE_TEXT_PADDING_X = 12;
const NODE_CLIP_WIDTH = NODE_WIDTH - NODE_TEXT_PADDING_X * 2;
const NODE_TITLE_MAX_UNITS = 17.5;
const EMPTY_NODE_RUNS: readonly NodeRun[] = [];

interface GraphDagViewProps {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  nodeRuns?: readonly NodeRun[];
  selectedNodeId?: string;
  onSelectNode: (node: GraphNode) => void;
  onClearSelection?: () => void;
}

function clampZoom(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rounded));
}

/** 近似字符宽度（13px semibold），用于配合节点级 <clipPath> 生成干净的省略号截断。 */
function charVisualWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code > 0x2e7f) return 1.7;
  if ("ilIjtfr1|.,:;'-_".includes(ch)) return 0.65;
  if ('MWQO@%#'.includes(ch)) return 1.3;
  return 1.0;
}

function truncateNodeKey(key: string, maxUnits = NODE_TITLE_MAX_UNITS): string {
  let total = 0;
  for (const ch of key) total += charVisualWidth(ch);
  if (total <= maxUnits) return key;
  const budget = maxUnits - 1.1;
  let acc = 0;
  let out = '';
  for (const ch of key) {
    const w = charVisualWidth(ch);
    if (acc + w > budget) break;
    out += ch;
    acc += w;
  }
  return `${out.trimEnd()}…`;
}

/** 在已布局的节点坐标系中按方向键挑选空间上最近的目标节点。 */
function findSpatialNeighbor(
  items: readonly PositionedNode[],
  current: PositionedNode,
  direction: ArrowDirection,
): PositionedNode | undefined {
  let best: PositionedNode | undefined;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of items) {
    if (candidate.node.id === current.node.id) continue;
    let primary: number;
    let secondary: number;
    if (direction === 'ArrowRight') {
      if (candidate.x <= current.x) continue;
      primary = candidate.x - current.x;
      secondary = Math.abs(candidate.y - current.y);
    } else if (direction === 'ArrowLeft') {
      if (candidate.x >= current.x) continue;
      primary = current.x - candidate.x;
      secondary = Math.abs(candidate.y - current.y);
    } else if (direction === 'ArrowDown') {
      if (candidate.y <= current.y) continue;
      primary = candidate.y - current.y;
      secondary = Math.abs(candidate.x - current.x);
    } else {
      if (candidate.y >= current.y) continue;
      primary = current.y - candidate.y;
      secondary = Math.abs(candidate.x - current.x);
    }

    const weightedSecondary = secondary * 1.6;
    const score = primary * primary + weightedSecondary * weightedSecondary;
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function isArrowDirection(key: string): key is ArrowDirection {
  return (
    key === 'ArrowLeft' ||
    key === 'ArrowRight' ||
    key === 'ArrowUp' ||
    key === 'ArrowDown'
  );
}

function useKindLabels() {
  const t = useT();
  return {
    agent_run: t('orch.node.kind.agent_run'),
    employee_node: t('orch.node.kind.employee_node'),
    human_approval: t('orch.node.kind.human_approval'),
    script: t('orch.node.kind.script'),
    sop: t('orch.node.kind.sop'),
    wait_event: t('orch.node.kind.wait_event'),
    merge_decision: t('orch.node.kind.merge_decision'),
  } satisfies Record<NodeKind, string>;
}

function edgePath(item: PositionedEdge): string {
  const x1 = item.from.x + NODE_WIDTH;
  const y1 = item.from.y + NODE_HEIGHT / 2;
  const x2 = item.to.x;
  const y2 = item.to.y + NODE_HEIGHT / 2;
  const bend = Math.max(24, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

export default function GraphDagView({
  nodes,
  edges,
  nodeRuns = EMPTY_NODE_RUNS,
  selectedNodeId,
  onSelectNode,
  onClearSelection,
}: GraphDagViewProps) {
  const t = useT();
  const kindLabels = useKindLabels();
  const dagId = useId();
  const safeDagId = dagId.replace(/[^a-zA-Z0-9_-]/g, '');
  const arrowId = `acf-orch-arrow-${safeDagId}`;
  const clipPrefix = `acf-orch-clip-${safeDagId}`;
  const layout = useMemo(() => layoutDag(nodes, edges), [nodes, edges]);
  // 多 attempt 聚合：状态按 nodeId 折叠（running 优先 / failed 结算 / pending），
  // 不依赖 nodeRuns 的数组顺序；聚合只叠加状态，节点与边集合仍只来自图定义。
  const aggregates = useMemo(() => aggregateNodeRuns(nodeRuns), [nodeRuns]);
  const defaultBranch = t('orch.edge.default');

  const [zoom, setZoom] = useState(1);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Map<string, SVGGElement>>(new Map());

  // 非 passive 滚轮监听：仅在按住 Ctrl / ⌘（含触控板双指捏合）时缩放画布，
  // 普通滚动仍交还浏览器原样滚动画布或页面。
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      setZoom((prev) => clampZoom(prev + step));
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, []);

  const handleZoomOut = () => setZoom((prev) => clampZoom(prev - BUTTON_ZOOM_STEP));
  const handleZoomIn = () => setZoom((prev) => clampZoom(prev + BUTTON_ZOOM_STEP));
  const handleResetZoom = () => setZoom(1);

  const handleFit = () => {
    const viewport = viewportRef.current;
    if (!viewport || layout.width <= 0 || layout.height <= 0 || viewport.clientWidth <= 0) {
      setZoom(1);
      return;
    }
    const availWidth = Math.max(120, viewport.clientWidth - 16);
    const maxHeight =
      typeof window !== 'undefined' && window.innerHeight > 0
        ? Math.max(240, Math.min(window.innerHeight * 0.62, 540))
        : 480;
    const fitScale = Math.min(availWidth / layout.width, maxHeight / layout.height, 1);
    setZoom(clampZoom(fitScale));
    viewport.scrollTo?.({ left: 0, top: 0 });
  };

  const handleKey = (event: KeyboardEvent<SVGGElement>, item: PositionedNode) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelectNode(item.node);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onClearSelection?.();
      event.currentTarget.blur();
      return;
    }
    if (isArrowDirection(event.key)) {
      event.preventDefault();
      const neighbor = findSpatialNeighbor(layout.nodes, item, event.key);
      if (neighbor) {
        const targetEl = nodeRefs.current.get(neighbor.node.id);
        targetEl?.focus();
        targetEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }
    }
  };

  const handleCanvasKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && (selectedNodeId || onClearSelection)) {
      onClearSelection?.();
    }
  };

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      className="acf-orch-canvas"
      data-testid="orch-dag"
      onKeyDown={handleCanvasKeyDown}
    >
      <div
        className="acf-orch-canvas__controls"
        role="toolbar"
        aria-label="Canvas zoom controls"
        data-testid="orch-dag-controls"
      >
        <button
          type="button"
          className="acf-orch-canvas__ctrl-btn"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={zoom <= MIN_ZOOM}
          onClick={handleZoomOut}
          data-testid="orch-dag-zoom-out"
        >
          -
        </button>
        <button
          type="button"
          className="acf-orch-canvas__ctrl-btn acf-orch-canvas__ctrl-pct"
          aria-label="Reset zoom to 100%"
          title="Reset zoom to 100%"
          onClick={handleResetZoom}
          data-testid="orch-dag-zoom-reset"
        >
          {`${zoomPercent}%`}
        </button>
        <button
          type="button"
          className="acf-orch-canvas__ctrl-btn"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={zoom >= MAX_ZOOM}
          onClick={handleZoomIn}
          data-testid="orch-dag-zoom-in"
        >
          +
        </button>
        <span className="acf-orch-canvas__ctrl-sep" aria-hidden="true" />
        <button
          type="button"
          className="acf-orch-canvas__ctrl-btn acf-orch-canvas__ctrl-fit"
          aria-label="Fit graph to view"
          title="Fit graph to view"
          onClick={handleFit}
          data-testid="orch-dag-zoom-fit"
        >
          Fit
        </button>
      </div>

      <div ref={viewportRef} className="acf-orch-canvas__viewport">
        <div
          className="acf-orch-canvas__stage"
          style={{
            width: Math.ceil(layout.width * zoom),
            height: Math.ceil(layout.height * zoom),
          }}
        >
          <svg
            className="acf-orch-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            style={{ transform: `scale(${zoom})` }}
            role="img"
            aria-label={t('orch.detail.section.graph')}
          >
            <defs>
              <marker
                id={arrowId}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" className="acf-orch-edge__arrow" />
              </marker>
              {layout.nodes.map((item, index) => (
                <clipPath key={item.node.id} id={`${clipPrefix}-${index}`}>
                  <rect
                    x={item.x + NODE_TEXT_PADDING_X}
                    y={item.y + 4}
                    width={NODE_CLIP_WIDTH}
                    height={NODE_HEIGHT - 8}
                  />
                </clipPath>
              ))}
            </defs>
            <g data-testid="orch-edges">
              {layout.edges.map((item, index) => {
                const branch = item.edge.branchKey || defaultBranch;
                const condition = edgeConditionText(item.edge.condition);
                const label = condition ? `${branch} · ${condition}` : branch;
                const midX = (item.from.x + NODE_WIDTH + item.to.x) / 2;
                const midY = (item.from.y + item.to.y) / 2 + NODE_HEIGHT / 2;
                return (
                  <g key={item.edge.id ?? `edge-${index}`} className="acf-orch-edge">
                    <path
                      data-testid="orch-edge"
                      data-branch-key={item.edge.branchKey ?? ''}
                      d={edgePath(item)}
                      className="acf-orch-edge__line"
                      markerEnd={`url(#${arrowId})`}
                    />
                    <text
                      data-testid="orch-edge-label"
                      x={midX}
                      y={midY - 6}
                      className="acf-orch-edge__label"
                      textAnchor="middle"
                    >
                      {label}
                    </text>
                    <title>{label}</title>
                  </g>
                );
              })}
            </g>
            <g data-testid="orch-nodes">
              {layout.nodes.map((item, index) => {
                const kindLabel = kindLabels[item.node.nodeType];
                const aggregate = aggregates.get(item.node.id);
                const state = aggregate?.state;
                const stateId = state ? `${dagId}-state-${item.node.id}` : undefined;
                const clipId = `${clipPrefix}-${index}`;
                const isSelected = item.node.id === selectedNodeId;
                const displayKey = truncateNodeKey(item.node.nodeKey);
                return (
                  <g
                    key={item.node.id}
                    ref={(el) => {
                      if (el) nodeRefs.current.set(item.node.id, el);
                      else nodeRefs.current.delete(item.node.id);
                    }}
                    data-testid="orch-node"
                    data-node-key={item.node.nodeKey}
                    data-kind={item.node.nodeType}
                    data-state={state}
                    data-attempts={aggregate ? aggregate.attempts : undefined}
                    data-latest-attempt={aggregate ? aggregate.attempt : undefined}
                    className={`acf-orch-node ${NODE_KIND_CLASS[item.node.nodeType]}${isSelected ? ' is-selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${t('orch.node.detail.title')}: ${item.node.nodeKey} (${kindLabel})`}
                    aria-describedby={stateId}
                    aria-pressed={isSelected}
                    onClick={() => onSelectNode(item.node)}
                    onKeyDown={(event) => handleKey(event, item)}
                  >
                    <title>{`${item.node.nodeKey} · ${kindLabel}${aggregate && aggregate.attempts > 1 ? ` · #${aggregate.attempt}` : ''}`}</title>
                    <rect
                      x={item.x}
                      y={item.y}
                      width={NODE_WIDTH}
                      height={NODE_HEIGHT}
                      rx={8}
                      className="acf-orch-node__box"
                    />
                    {state === 'running' ? (
                      <rect
                        x={item.x - 3}
                        y={item.y - 3}
                        width={NODE_WIDTH + 6}
                        height={NODE_HEIGHT + 6}
                        rx={11}
                        className="acf-orch-node__halo"
                        aria-hidden="true"
                      />
                    ) : null}
                    <g clipPath={`url(#${clipId})`}>
                      <text
                        x={item.x + NODE_TEXT_PADDING_X}
                        y={item.y + 25}
                        className="acf-orch-node__title"
                      >
                        {displayKey}
                      </text>
                      <text
                        x={item.x + NODE_TEXT_PADDING_X}
                        y={item.y + 45}
                        className="acf-orch-node__subtitle"
                      >
                        {kindLabel}
                      </text>
                      {state ? (
                        <text
                          id={stateId}
                          x={item.x + NODE_WIDTH - NODE_TEXT_PADDING_X}
                          y={item.y + 45}
                          className="acf-orch-node__state"
                          textAnchor="end"
                        >
                          <RunStateLabel state={state} />
                          {aggregate && aggregate.attempts > 1 ? ` ×${aggregate.attempts}` : ''}
                        </text>
                      ) : null}
                    </g>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
