/**
 * P4-C 只读 DAG 视图：节点按 kind 着色，边显示分支键与脱敏条件摘要。
 * 无拖拽、无写操作；节点是可聚焦的按钮，Enter/Space 打开详情抽屉。
 */
import { useId, type KeyboardEvent } from 'react';
import type { GraphEdge, GraphNode, NodeRun } from '../api';
import {
  aggregateNodeRuns,
  edgeConditionText,
  layoutDag,
  NODE_HEIGHT,
  NODE_WIDTH,
  type PositionedEdge,
} from '../dag';
import { NODE_KIND_CLASS, useT } from '../view';
import { RunStateLabel } from './Labels';

type NodeKind = GraphNode['nodeType'];

interface GraphDagViewProps {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  nodeRuns?: readonly NodeRun[];
  selectedNodeId?: string;
  onSelectNode: (node: GraphNode) => void;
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
  nodeRuns = [],
  selectedNodeId,
  onSelectNode,
}: GraphDagViewProps) {
  const t = useT();
  const kindLabels = useKindLabels();
  const dagId = useId();
  const layout = layoutDag(nodes, edges);
  // 多 attempt 聚合：状态按 nodeId 折叠（running 优先 / failed 结算 / pending），
  // 不依赖 nodeRuns 的数组顺序；聚合只叠加状态，节点与边集合仍只来自图定义。
  const aggregates = aggregateNodeRuns(nodeRuns);
  const defaultBranch = t('orch.edge.default');

  const handleKey = (event: KeyboardEvent<SVGGElement>, node: GraphNode) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelectNode(node);
    }
  };

  return (
    <div className="acf-orch-canvas" data-testid="orch-dag">
      <svg
        className="acf-orch-svg"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width={layout.width}
        height={layout.height}
        role="img"
        aria-label={t('orch.detail.section.graph')}
      >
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
                  markerEnd="url(#acf-orch-arrow)"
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
        <defs>
          <marker
            id="acf-orch-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" className="acf-orch-edge__arrow" />
          </marker>
        </defs>
        <g data-testid="orch-nodes">
          {layout.nodes.map((item) => {
            const kindLabel = kindLabels[item.node.nodeType];
            const aggregate = aggregates.get(item.node.id);
            const state = aggregate?.state;
            const stateId = state ? `${dagId}-state-${item.node.id}` : undefined;
            const isSelected = item.node.id === selectedNodeId;
            return (
              <g
                key={item.node.id}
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
                onKeyDown={(event) => handleKey(event, item.node)}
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
                <text x={item.x + 12} y={item.y + 25} className="acf-orch-node__title">
                  {item.node.nodeKey}
                </text>
                <text x={item.x + 12} y={item.y + 45} className="acf-orch-node__subtitle">
                  {kindLabel}
                </text>
                {state ? (
                  <text
                    id={stateId}
                    x={item.x + NODE_WIDTH - 10}
                    y={item.y + 45}
                    className="acf-orch-node__state"
                    textAnchor="end"
                  >
                    <RunStateLabel state={state} />
                    {aggregate && aggregate.attempts > 1 ? ` ×${aggregate.attempts}` : ''}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
