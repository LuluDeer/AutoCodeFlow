// ALLOW: Wave 44–58 功能与测试集中本文件（SequenceSvgInner@L336 函数体 303 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Mermaid 布局模型的 React 原生 SVG 渲染画布（零 dangerouslySetInnerHTML，全量 React 转义）。
 * 通过 useId() 隔离每张图的 <marker> ID，防止同页多张图表相互串色或丢失箭头。
 */
import { useId } from 'react';
import type {
  FlowchartLayout,
  FlowNodeLayout,
  MermaidDiagramLayout,
  SequenceLayout,
} from './mermaid-parser';
import {
  cylinderGeometry,
  diamondPoints,
  hexagonPoints,
  nodeColors,
  parallelogramPoints,
  type MermaidThemePalette,
} from './mermaid-svg-serializer';

interface MermaidSvgCanvasProps {
  diagram: MermaidDiagramLayout;
  palette: MermaidThemePalette;
  zoom: number;
}

function MultilineSvgText({
  lines,
  x,
  centerY,
  fontSize,
  lineHeight,
  fill,
  fontWeight = 500,
  anchor = 'middle',
}: {
  lines: string[];
  x: number;
  centerY: number;
  fontSize: number;
  lineHeight: number;
  fill: string;
  fontWeight?: number;
  anchor?: 'middle' | 'start';
}) {
  const totalH = (lines.length - 1) * lineHeight;
  const firstY = centerY - totalH / 2;
  return (
    <text
      x={x}
      y={firstY}
      textAnchor={anchor}
      dominantBaseline="central"
      fontSize={fontSize}
      fontWeight={fontWeight}
      fill={fill}
    >
      {lines.map((line, idx) => (
        <tspan key={idx} x={x} y={firstY + idx * lineHeight}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

function FlowNodeShapeSvg({
  node,
  palette,
}: {
  node: FlowNodeLayout;
  palette: MermaidThemePalette;
}) {
  const { fill, stroke } = nodeColors(node, palette);
  const left = node.x - node.width / 2;
  const top = node.y - node.height / 2;

  switch (node.shape) {
    case 'rounded':
      return (
        <rect
          x={left}
          y={top}
          width={node.width}
          height={node.height}
          rx={10}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'stadium':
      return (
        <rect
          x={left}
          y={top}
          width={node.width}
          height={node.height}
          rx={node.height / 2}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'circle':
      return (
        <circle
          cx={node.x}
          cy={node.y}
          r={node.width / 2}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'diamond':
      return (
        <polygon
          points={diamondPoints(node)}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'hexagon':
      return (
        <polygon
          points={hexagonPoints(node)}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'parallelogram':
      return (
        <polygon
          points={parallelogramPoints(node)}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'cylinder': {
      const cyl = cylinderGeometry(node);
      return (
        <>
          <path d={cyl.bodyPath} fill={fill} stroke={stroke} strokeWidth={1.5} />
          <ellipse
            cx={cyl.cx}
            cy={cyl.topCy}
            rx={cyl.rx}
            ry={cyl.ry}
            fill={fill}
            stroke={stroke}
            strokeWidth={1.5}
          />
        </>
      );
    }
    case 'subroutine':
      return (
        <>
          <rect
            x={left}
            y={top}
            width={node.width}
            height={node.height}
            rx={6}
            fill={fill}
            stroke={stroke}
            strokeWidth={1.5}
          />
          <line
            x1={left + 8}
            y1={top}
            x2={left + 8}
            y2={top + node.height}
            stroke={stroke}
            strokeWidth={1.2}
          />
          <line
            x1={left + node.width - 8}
            y1={top}
            x2={left + node.width - 8}
            y2={top + node.height}
            stroke={stroke}
            strokeWidth={1.2}
          />
        </>
      );
    default:
      return (
        <rect
          x={left}
          y={top}
          width={node.width}
          height={node.height}
          rx={6}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
  }
}

function FlowchartSvgInner({
  diagram,
  palette,
  idPrefix,
}: {
  diagram: FlowchartLayout;
  palette: MermaidThemePalette;
  idPrefix: string;
}) {
  const arrowEndId = `${idPrefix}-arrow-end`;
  const arrowStartId = `${idPrefix}-arrow-start`;

  return (
    <>
      <defs>
        <marker
          id={arrowEndId}
          viewBox="0 0 10 10"
          refX={8.5}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill={palette.edge} />
        </marker>
        <marker
          id={arrowStartId}
          viewBox="0 0 10 10"
          refX={1.5}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto"
        >
          <path d="M 9 1.2 L 0 5 L 9 8.8 z" fill={palette.edge} />
        </marker>
      </defs>

      {diagram.subgraphs.map((sg) => (
        <g key={sg.id} data-mermaid-subgraph={sg.id}>
          <rect
            x={sg.x}
            y={sg.y}
            width={sg.width}
            height={sg.height}
            rx={10}
            fill={palette.subgraphFill}
            stroke={palette.subgraphStroke}
            strokeWidth={1.25}
            strokeDasharray="5 3"
          />
          {sg.label && (
            <text
              x={sg.x + 12}
              y={sg.y + 18}
              fontSize={11.5}
              fontWeight={600}
              fill={palette.subgraphTitle}
            >
              {sg.label}
            </text>
          )}
        </g>
      ))}

      {diagram.edges.map((edge) => (
        <g key={edge.id} data-mermaid-edge={`${edge.from}->${edge.to}`}>
          <path
            d={edge.pathD}
            fill="none"
            stroke={palette.edge}
            strokeWidth={edge.style === 'thick' ? 2.6 : 1.5}
            strokeDasharray={edge.style === 'dotted' ? '5 4' : undefined}
            markerStart={edge.arrowStart ? `url(#${arrowStartId})` : undefined}
            markerEnd={edge.arrowEnd ? `url(#${arrowEndId})` : undefined}
          />
          {edge.labelLines.length > 0 && (
            <g>
              <rect
                x={edge.labelX - edge.labelWidth / 2}
                y={edge.labelY - edge.labelHeight / 2}
                width={edge.labelWidth}
                height={edge.labelHeight}
                rx={5}
                fill={palette.edgeLabelBg}
                stroke={palette.edgeLabelBorder}
                strokeWidth={1}
              />
              <MultilineSvgText
                lines={edge.labelLines}
                x={edge.labelX}
                centerY={edge.labelY}
                fontSize={11.5}
                lineHeight={15}
                fill={palette.textMuted}
                fontWeight={500}
              />
            </g>
          )}
        </g>
      ))}

      {diagram.nodes.map((node) => (
        <g key={node.id} data-mermaid-node={node.id}>
          <FlowNodeShapeSvg node={node} palette={palette} />
          <MultilineSvgText
            lines={node.labelLines}
            x={node.x}
            centerY={node.shape === 'cylinder' ? node.y + 4 : node.y}
            fontSize={13}
            lineHeight={18}
            fill={palette.text}
            fontWeight={500}
          />
        </g>
      ))}
    </>
  );
}

function SequenceSvgInner({
  diagram,
  palette,
  idPrefix,
}: {
  diagram: SequenceLayout;
  palette: MermaidThemePalette;
  idPrefix: string;
}) {
  const filledId = `${idPrefix}-seq-filled`;
  const openId = `${idPrefix}-seq-open`;
  const crossId = `${idPrefix}-seq-cross`;

  return (
    <>
      <defs>
        <marker
          id={filledId}
          viewBox="0 0 10 10"
          refX={8.5}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto"
        >
          <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill={palette.edge} />
        </marker>
        <marker
          id={openId}
          viewBox="0 0 10 10"
          refX={8.5}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto"
        >
          <path
            d="M 1 1.5 L 8.5 5 L 1 8.5"
            fill="none"
            stroke={palette.edge}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </marker>
        <marker
          id={crossId}
          viewBox="0 0 10 10"
          refX={5}
          refY={5}
          markerWidth={8}
          markerHeight={8}
          orient="auto"
        >
          <path
            d="M 2 2 L 8 8 M 8 2 L 2 8"
            fill="none"
            stroke={palette.edge}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </marker>
      </defs>

      {diagram.blocks.map((blk) => {
        const tagW = Math.max(46, blk.operator.length * 8 + 18);
        return (
          <g key={blk.id} data-mermaid-seq-block={blk.operator}>
            <rect
              x={blk.x}
              y={blk.y}
              width={blk.width}
              height={blk.height}
              rx={6}
              fill={palette.blockFill}
              stroke={palette.blockStroke}
              strokeWidth={1.25}
            />
            <polygon
              points={`${blk.x},${blk.y} ${blk.x + tagW},${blk.y} ${blk.x + tagW},${blk.y + 14} ${blk.x + tagW - 8},${blk.y + 21} ${blk.x},${blk.y + 21}`}
              fill={palette.blockBadgeFill}
              stroke={palette.blockStroke}
              strokeWidth={1}
            />
            <text
              x={blk.x + 8}
              y={blk.y + 11}
              dominantBaseline="central"
              fontSize={11}
              fontWeight={700}
              fill={palette.blockBadgeText}
            >
              {blk.operator}
            </text>
            {blk.label && (
              <text
                x={blk.x + tagW + 8}
                y={blk.y + 11}
                dominantBaseline="central"
                fontSize={11.5}
                fontWeight={500}
                fill={palette.textMuted}
              >
                [{blk.label}]
              </text>
            )}
            {blk.dividers.map((div, dIdx) => (
              <g key={dIdx}>
                <line
                  x1={blk.x}
                  y1={div.y}
                  x2={blk.x + blk.width}
                  y2={div.y}
                  stroke={palette.blockStroke}
                  strokeWidth={1.1}
                  strokeDasharray="5 3"
                />
                {div.label && (
                  <text
                    x={blk.x + 10}
                    y={div.y + 13}
                    fontSize={11}
                    fontWeight={500}
                    fill={palette.textMuted}
                  >
                    [{div.label}]
                  </text>
                )}
              </g>
            ))}
          </g>
        );
      })}

      {diagram.participants.map((p) => (
        <line
          key={`ll-${p.id}`}
          x1={p.x}
          y1={diagram.lifelineTopY}
          x2={p.x}
          y2={diagram.lifelineBottomY}
          stroke={palette.lifeline}
          strokeWidth={1.25}
          strokeDasharray="5 4"
        />
      ))}

      {diagram.activations.map((act) => (
        <rect
          key={act.id}
          x={act.x - 5 + act.depth * 4}
          y={act.yStart}
          width={10}
          height={Math.max(12, act.yEnd - act.yStart)}
          rx={2}
          fill={palette.activationFill}
          stroke={palette.activationStroke}
          strokeWidth={1.2}
        />
      ))}

      {diagram.participants.map((p) => {
        const left = p.x - p.width / 2;
        const actorCy = diagram.topY - 18;
        return (
          <g key={p.id} data-mermaid-participant={p.id}>
            {p.kind === 'actor' && (
              <g stroke={palette.decisionStroke} strokeWidth={1.5} fill="none">
                <circle cx={p.x} cy={actorCy - 4} r={5} />
                <line x1={p.x} y1={actorCy + 1} x2={p.x} y2={actorCy + 10} />
                <line x1={p.x - 7} y1={actorCy + 4} x2={p.x + 7} y2={actorCy + 4} />
                <line x1={p.x} y1={actorCy + 10} x2={p.x - 6} y2={actorCy + 15} />
                <line x1={p.x} y1={actorCy + 10} x2={p.x + 6} y2={actorCy + 15} />
              </g>
            )}
            <rect
              x={left}
              y={diagram.topY}
              width={p.width}
              height={p.headerHeight}
              rx={7}
              fill={palette.nodeFill}
              stroke={palette.nodeStroke}
              strokeWidth={1.5}
            />
            <MultilineSvgText
              lines={p.labelLines}
              x={p.x}
              centerY={diagram.topY + p.headerHeight / 2}
              fontSize={12.5}
              lineHeight={17}
              fill={palette.text}
              fontWeight={600}
            />
            <rect
              x={left}
              y={diagram.bottomBoxY}
              width={p.width}
              height={p.headerHeight}
              rx={7}
              fill={palette.nodeFill}
              stroke={palette.nodeStroke}
              strokeWidth={1.5}
            />
            <MultilineSvgText
              lines={p.labelLines}
              x={p.x}
              centerY={diagram.bottomBoxY + p.headerHeight / 2}
              fontSize={12.5}
              lineHeight={17}
              fill={palette.text}
              fontWeight={600}
            />
          </g>
        );
      })}

      {diagram.messages.map((msg) => {
        const markerId =
          msg.head === 'filled' ? filledId : msg.head === 'cross' ? crossId : openId;
        const dash = msg.lineStyle === 'dotted' ? '5 4' : undefined;
        if (msg.isSelf) {
          const d = `M ${msg.fromX} ${msg.y} L ${msg.fromX + 36} ${msg.y} L ${msg.fromX + 36} ${msg.y + 28} L ${msg.fromX + 2} ${msg.y + 28}`;
          return (
            <g key={msg.id} data-mermaid-message={msg.id}>
              <path
                d={d}
                fill="none"
                stroke={palette.edge}
                strokeWidth={1.5}
                strokeDasharray={dash}
                markerEnd={`url(#${markerId})`}
              />
              {msg.labelLines.length > 0 && (
                <MultilineSvgText
                  lines={msg.labelLines}
                  x={msg.fromX + 44}
                  centerY={msg.y + 14}
                  fontSize={12}
                  lineHeight={15}
                  fill={palette.text}
                  fontWeight={500}
                  anchor="start"
                />
              )}
            </g>
          );
        }
        const midX = (msg.fromX + msg.toX) / 2;
        const labelCenterY = msg.y - 10 - (msg.labelLines.length - 1) * 7.5;
        return (
          <g key={msg.id} data-mermaid-message={msg.id}>
            <line
              x1={msg.fromX}
              y1={msg.y}
              x2={msg.toX}
              y2={msg.y}
              stroke={palette.edge}
              strokeWidth={1.5}
              strokeDasharray={dash}
              markerEnd={`url(#${markerId})`}
            />
            {msg.labelLines.length > 0 && (
              <MultilineSvgText
                lines={msg.labelLines}
                x={midX}
                centerY={labelCenterY}
                fontSize={12}
                lineHeight={15}
                fill={palette.text}
                fontWeight={500}
              />
            )}
          </g>
        );
      })}

      {diagram.notes.map((note) => {
        const fold = 10;
        const x2 = note.x + note.width;
        const y2 = note.y + note.height;
        const poly = `${note.x},${note.y} ${x2 - fold},${note.y} ${x2},${note.y + fold} ${x2},${y2} ${note.x},${y2}`;
        return (
          <g key={note.id} data-mermaid-note={note.id}>
            <polygon
              points={poly}
              fill={palette.noteFill}
              stroke={palette.noteStroke}
              strokeWidth={1.25}
            />
            <polyline
              points={`${x2 - fold},${note.y} ${x2 - fold},${note.y + fold} ${x2},${note.y + fold}`}
              fill="none"
              stroke={palette.noteStroke}
              strokeWidth={1.1}
            />
            <MultilineSvgText
              lines={note.lines}
              x={note.x + note.width / 2}
              centerY={note.y + note.height / 2}
              fontSize={11.5}
              lineHeight={16}
              fill={palette.noteText}
              fontWeight={500}
            />
          </g>
        );
      })}
    </>
  );
}

export default function MermaidSvgCanvas({
  diagram,
  palette,
  zoom,
}: MermaidSvgCanvasProps) {
  const rawId = useId();
  const idPrefix = `acf-mmd-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const scaledW = Math.max(120, Math.round(diagram.width * zoom));
  const scaledH = Math.max(80, Math.round(diagram.height * zoom));

  return (
    <svg
      className="acf-md-diagram-svg"
      data-testid="mermaid-svg"
      data-diagram-kind={diagram.kind}
      xmlns="http://www.w3.org/2000/svg"
      width={scaledW}
      height={scaledH}
      viewBox={`0 0 ${diagram.width} ${diagram.height}`}
      role="img"
      aria-label={diagram.kind}
      style={{ fontFamily: palette.fontBody }}
    >
      {diagram.kind === 'flowchart' ? (
        <FlowchartSvgInner diagram={diagram} palette={palette} idPrefix={idPrefix} />
      ) : (
        <SequenceSvgInner diagram={diagram} palette={palette} idPrefix={idPrefix} />
      )}
    </svg>
  );
}
