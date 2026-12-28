/**
 * Mermaid 布局模型的主题色板、几何辅助函数与独立可下载 SVG XML 序列化器。
 * 渲染端（MermaidSvgCanvas.tsx）与导出端共用同一套色板与几何算法，保证所见即所得。
 */
import {
  DARK_TOKENS,
  DESIGN_TOKENS,
  FONT_STACKS,
  LIGHT_TOKENS,
  SEMANTIC_COLORS,
  SEMANTIC_TEXT,
} from '../../theme/tokens';
import type {
  FlowchartLayout,
  FlowNodeLayout,
  MermaidDiagramLayout,
  SequenceLayout,
} from './mermaid-parser';

export interface MermaidThemePalette {
  bg: string;
  nodeFill: string;
  nodeStroke: string;
  decisionFill: string;
  decisionStroke: string;
  accentFill: string;
  accentStroke: string;
  subgraphFill: string;
  subgraphStroke: string;
  subgraphTitle: string;
  text: string;
  textMuted: string;
  edge: string;
  edgeLabelBg: string;
  edgeLabelBorder: string;
  noteFill: string;
  noteStroke: string;
  noteText: string;
  blockFill: string;
  blockStroke: string;
  blockBadgeFill: string;
  blockBadgeText: string;
  activationFill: string;
  activationStroke: string;
  lifeline: string;
  fontBody: string;
  fontMono: string;
}

export function resolveMermaidPalette(isDark: boolean): MermaidThemePalette {
  if (isDark) {
    return {
      bg: DESIGN_TOKENS.primaryDark,
      nodeFill: DARK_TOKENS.container,
      nodeStroke: '#475569',
      decisionFill: '#192E4C',
      decisionStroke: SEMANTIC_TEXT.info.dark,
      accentFill: '#0F2E22',
      accentStroke: SEMANTIC_TEXT.success.dark,
      subgraphFill: '#111827',
      subgraphStroke: DARK_TOKENS.border,
      subgraphTitle: DARK_TOKENS.textSecondary,
      text: DARK_TOKENS.text,
      textMuted: DARK_TOKENS.textSecondary,
      edge: '#94A3B8',
      edgeLabelBg: DESIGN_TOKENS.primaryDark,
      edgeLabelBorder: DARK_TOKENS.border,
      noteFill: '#2C2210',
      noteStroke: SEMANTIC_COLORS.warning,
      noteText: '#FDE68A',
      blockFill: 'rgba(30, 58, 138, 0.22)',
      blockStroke: SEMANTIC_COLORS.info,
      blockBadgeFill: '#1E3A8A',
      blockBadgeText: '#BFDBFE',
      activationFill: '#1E3A8A',
      activationStroke: SEMANTIC_TEXT.info.dark,
      lifeline: '#475569',
      fontBody: FONT_STACKS.body,
      fontMono: FONT_STACKS.mono,
    };
  }

  return {
    bg: LIGHT_TOKENS.container,
    nodeFill: LIGHT_TOKENS.background,
    nodeStroke: '#94A3B8',
    decisionFill: '#EFF6FF',
    decisionStroke: SEMANTIC_TEXT.info.light,
    accentFill: '#ECFDF5',
    accentStroke: SEMANTIC_TEXT.success.light,
    subgraphFill: '#F1F5F9',
    subgraphStroke: '#CBD5E1',
    subgraphTitle: LIGHT_TOKENS.textSecondary,
    text: LIGHT_TOKENS.text,
    textMuted: LIGHT_TOKENS.textSecondary,
    edge: '#64748B',
    edgeLabelBg: LIGHT_TOKENS.container,
    edgeLabelBorder: LIGHT_TOKENS.border,
    noteFill: '#FFFBEB',
    noteStroke: SEMANTIC_COLORS.warning,
    noteText: '#92400E',
    blockFill: 'rgba(239, 246, 255, 0.52)',
    blockStroke: '#93C5FD',
    blockBadgeFill: '#DBEAFE',
    blockBadgeText: '#1D4ED8',
    activationFill: '#DBEAFE',
    activationStroke: SEMANTIC_TEXT.info.light,
    lifeline: '#CBD5E1',
    fontBody: FONT_STACKS.body,
    fontMono: FONT_STACKS.mono,
  };
}

export function nodeColors(
  node: FlowNodeLayout,
  palette: MermaidThemePalette,
): { fill: string; stroke: string } {
  if (node.shape === 'diamond' || node.shape === 'hexagon') {
    return { fill: palette.decisionFill, stroke: palette.decisionStroke };
  }
  if (node.shape === 'circle' || node.shape === 'stadium') {
    return { fill: palette.accentFill, stroke: palette.accentStroke };
  }
  return { fill: palette.nodeFill, stroke: palette.nodeStroke };
}

export function diamondPoints(n: FlowNodeLayout): string {
  const hw = n.width / 2;
  const hh = n.height / 2;
  return `${n.x},${n.y - hh} ${n.x + hw},${n.y} ${n.x},${n.y + hh} ${n.x - hw},${n.y}`;
}

export function hexagonPoints(n: FlowNodeLayout): string {
  const hw = n.width / 2;
  const hh = n.height / 2;
  const indent = Math.min(18, n.width * 0.18);
  return [
    `${n.x - hw + indent},${n.y - hh}`,
    `${n.x + hw - indent},${n.y - hh}`,
    `${n.x + hw},${n.y}`,
    `${n.x + hw - indent},${n.y + hh}`,
    `${n.x - hw + indent},${n.y + hh}`,
    `${n.x - hw},${n.y}`,
  ].join(' ');
}

export function parallelogramPoints(n: FlowNodeLayout): string {
  const hw = n.width / 2;
  const hh = n.height / 2;
  const skew = 14;
  return [
    `${n.x - hw + skew},${n.y - hh}`,
    `${n.x + hw},${n.y - hh}`,
    `${n.x + hw - skew},${n.y + hh}`,
    `${n.x - hw},${n.y + hh}`,
  ].join(' ');
}

export function cylinderGeometry(n: FlowNodeLayout) {
  const left = n.x - n.width / 2;
  const top = n.y - n.height / 2;
  const rx = n.width / 2;
  const ry = 8;
  const bodyTop = top + ry;
  const bodyBottom = top + n.height - ry;
  const bodyPath = `M ${left} ${bodyTop} L ${left} ${bodyBottom} A ${rx} ${ry} 0 0 0 ${left + n.width} ${bodyBottom} L ${left + n.width} ${bodyTop}`;
  return { cx: n.x, topCy: bodyTop, rx, ry, bodyPath };
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMultilineXmlText(
  lines: string[],
  x: number,
  centerY: number,
  fontSize: number,
  lineHeight: number,
  fill: string,
  fontWeight = 500,
  anchor: 'middle' | 'start' = 'middle',
): string {
  const totalH = (lines.length - 1) * lineHeight;
  const firstY = centerY - totalH / 2;
  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${x}" y="${Math.round((firstY + idx * lineHeight) * 10) / 10}">${escapeXml(line)}</tspan>`,
    )
    .join('');
  return `<text x="${x}" y="${Math.round(firstY * 10) / 10}" text-anchor="${anchor}" dominant-baseline="central" font-size="${fontSize}" font-weight="${fontWeight}" fill="${fill}">${tspans}</text>`;
}

function serializeFlowchart(
  diagram: FlowchartLayout,
  palette: MermaidThemePalette,
): string {
  const parts: string[] = [];
  parts.push(
    `<defs>` +
      `<marker id="acf-arrow-end" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
      `<path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="${palette.edge}" />` +
      `</marker>` +
      `<marker id="acf-arrow-start" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">` +
      `<path d="M 9 1.2 L 0 5 L 9 8.8 z" fill="${palette.edge}" />` +
      `</marker>` +
      `</defs>`,
  );
  parts.push(
    `<rect x="0" y="0" width="${diagram.width}" height="${diagram.height}" rx="8" fill="${palette.bg}" />`,
  );

  // Subgraphs
  for (const sg of diagram.subgraphs) {
    parts.push(
      `<g class="subgraph">` +
        `<rect x="${sg.x}" y="${sg.y}" width="${sg.width}" height="${sg.height}" rx="10" fill="${palette.subgraphFill}" stroke="${palette.subgraphStroke}" stroke-width="1.25" stroke-dasharray="5 3" />` +
        (sg.label
          ? `<text x="${sg.x + 12}" y="${sg.y + 18}" font-size="11.5" font-weight="600" fill="${palette.subgraphTitle}">${escapeXml(sg.label)}</text>`
          : '') +
        `</g>`,
    );
  }

  // Edges
  for (const edge of diagram.edges) {
    const strokeW = edge.style === 'thick' ? 2.6 : 1.5;
    const dash = edge.style === 'dotted' ? ' stroke-dasharray="5 4"' : '';
    const mEnd = edge.arrowEnd ? ' marker-end="url(#acf-arrow-end)"' : '';
    const mStart = edge.arrowStart ? ' marker-start="url(#acf-arrow-start)"' : '';
    parts.push(
      `<path d="${edge.pathD}" fill="none" stroke="${palette.edge}" stroke-width="${strokeW}"${dash}${mStart}${mEnd} />`,
    );
    if (edge.labelLines.length > 0) {
      const rx = edge.labelX - edge.labelWidth / 2;
      const ry = edge.labelY - edge.labelHeight / 2;
      parts.push(
        `<rect x="${rx}" y="${ry}" width="${edge.labelWidth}" height="${edge.labelHeight}" rx="5" fill="${palette.edgeLabelBg}" stroke="${palette.edgeLabelBorder}" stroke-width="1" />`,
      );
      parts.push(
        renderMultilineXmlText(
          edge.labelLines,
          edge.labelX,
          edge.labelY,
          11.5,
          15,
          palette.textMuted,
          500,
        ),
      );
    }
  }

  // Nodes
  for (const node of diagram.nodes) {
    const { fill, stroke } = nodeColors(node, palette);
    const left = node.x - node.width / 2;
    const top = node.y - node.height / 2;
    let shapeSvg: string;
    switch (node.shape) {
      case 'rounded':
        shapeSvg = `<rect x="${left}" y="${top}" width="${node.width}" height="${node.height}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'stadium':
        shapeSvg = `<rect x="${left}" y="${top}" width="${node.width}" height="${node.height}" rx="${node.height / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'circle':
        shapeSvg = `<circle cx="${node.x}" cy="${node.y}" r="${node.width / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'diamond':
        shapeSvg = `<polygon points="${diamondPoints(node)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'hexagon':
        shapeSvg = `<polygon points="${hexagonPoints(node)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'parallelogram':
        shapeSvg = `<polygon points="${parallelogramPoints(node)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      case 'cylinder': {
        const cyl = cylinderGeometry(node);
        shapeSvg =
          `<path d="${cyl.bodyPath}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />` +
          `<ellipse cx="${cyl.cx}" cy="${cyl.topCy}" rx="${cyl.rx}" ry="${cyl.ry}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
      }
      case 'subroutine':
        shapeSvg =
          `<rect x="${left}" y="${top}" width="${node.width}" height="${node.height}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />` +
          `<line x1="${left + 8}" y1="${top}" x2="${left + 8}" y2="${top + node.height}" stroke="${stroke}" stroke-width="1.2" />` +
          `<line x1="${left + node.width - 8}" y1="${top}" x2="${left + node.width - 8}" y2="${top + node.height}" stroke="${stroke}" stroke-width="1.2" />`;
        break;
      default:
        shapeSvg = `<rect x="${left}" y="${top}" width="${node.width}" height="${node.height}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`;
        break;
    }

    const textY = node.shape === 'cylinder' ? node.y + 4 : node.y;
    parts.push(
      `<g>${shapeSvg}${renderMultilineXmlText(node.labelLines, node.x, textY, 13, 18, palette.text, 500)}</g>`,
    );
  }

  return parts.join('');
}

function serializeSequence(
  diagram: SequenceLayout,
  palette: MermaidThemePalette,
): string {
  const parts: string[] = [];
  parts.push(
    `<defs>` +
      `<marker id="acf-seq-filled" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">` +
      `<path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="${palette.edge}" />` +
      `</marker>` +
      `<marker id="acf-seq-open" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">` +
      `<path d="M 1 1.5 L 8.5 5 L 1 8.5" fill="none" stroke="${palette.edge}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />` +
      `</marker>` +
      `<marker id="acf-seq-cross" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto">` +
      `<path d="M 2 2 L 8 8 M 8 2 L 2 8" fill="none" stroke="${palette.edge}" stroke-width="1.6" stroke-linecap="round" />` +
      `</marker>` +
      `</defs>`,
  );
  parts.push(
    `<rect x="0" y="0" width="${diagram.width}" height="${diagram.height}" rx="8" fill="${palette.bg}" />`,
  );

  // Combined fragment blocks
  for (const blk of diagram.blocks) {
    const tagW = Math.max(46, blk.operator.length * 8 + 18);
    parts.push(
      `<rect x="${blk.x}" y="${blk.y}" width="${blk.width}" height="${blk.height}" rx="6" fill="${palette.blockFill}" stroke="${palette.blockStroke}" stroke-width="1.25" />`,
    );
    parts.push(
      `<polygon points="${blk.x},${blk.y} ${blk.x + tagW},${blk.y} ${blk.x + tagW},${blk.y + 14} ${blk.x + tagW - 8},${blk.y + 21} ${blk.x},${blk.y + 21}" fill="${palette.blockBadgeFill}" stroke="${palette.blockStroke}" stroke-width="1" />`,
    );
    parts.push(
      `<text x="${blk.x + 8}" y="${blk.y + 11}" dominant-baseline="central" font-size="11" font-weight="700" fill="${palette.blockBadgeText}">${escapeXml(blk.operator)}</text>`,
    );
    if (blk.label) {
      parts.push(
        `<text x="${blk.x + tagW + 8}" y="${blk.y + 11}" dominant-baseline="central" font-size="11.5" font-weight="500" fill="${palette.textMuted}">[${escapeXml(blk.label)}]</text>`,
      );
    }
    for (const div of blk.dividers) {
      parts.push(
        `<line x1="${blk.x}" y1="${div.y}" x2="${blk.x + blk.width}" y2="${div.y}" stroke="${palette.blockStroke}" stroke-width="1.1" stroke-dasharray="5 3" />`,
      );
      if (div.label) {
        parts.push(
          `<text x="${blk.x + 10}" y="${div.y + 13}" font-size="11" font-weight="500" fill="${palette.textMuted}">[${escapeXml(div.label)}]</text>`,
        );
      }
    }
  }

  // Lifelines
  for (const p of diagram.participants) {
    parts.push(
      `<line x1="${p.x}" y1="${diagram.lifelineTopY}" x2="${p.x}" y2="${diagram.lifelineBottomY}" stroke="${palette.lifeline}" stroke-width="1.25" stroke-dasharray="5 4" />`,
    );
  }

  // Activations
  for (const act of diagram.activations) {
    const ax = act.x - 5 + act.depth * 4;
    parts.push(
      `<rect x="${ax}" y="${act.yStart}" width="10" height="${Math.max(12, act.yEnd - act.yStart)}" rx="2" fill="${palette.activationFill}" stroke="${palette.activationStroke}" stroke-width="1.2" />`,
    );
  }

  // Participant top & bottom boxes
  for (const p of diagram.participants) {
    const left = p.x - p.width / 2;
    if (p.kind === 'actor') {
      const cy = diagram.topY - 18;
      parts.push(
        `<g stroke="${palette.decisionStroke}" stroke-width="1.5" fill="none">` +
          `<circle cx="${p.x}" cy="${cy - 4}" r="5" />` +
          `<line x1="${p.x}" y1="${cy + 1}" x2="${p.x}" y2="${cy + 10}" />` +
          `<line x1="${p.x - 7}" y1="${cy + 4}" x2="${p.x + 7}" y2="${cy + 4}" />` +
          `<line x1="${p.x}" y1="${cy + 10}" x2="${p.x - 6}" y2="${cy + 15}" />` +
          `<line x1="${p.x}" y1="${cy + 10}" x2="${p.x + 6}" y2="${cy + 15}" />` +
          `</g>`,
      );
    }
    const drawBox = (y: number) =>
      `<rect x="${left}" y="${y}" width="${p.width}" height="${p.headerHeight}" rx="7" fill="${palette.nodeFill}" stroke="${palette.nodeStroke}" stroke-width="1.5" />` +
      renderMultilineXmlText(
        p.labelLines,
        p.x,
        y + p.headerHeight / 2,
        12.5,
        17,
        palette.text,
        600,
      );
    parts.push(drawBox(diagram.topY));
    parts.push(drawBox(diagram.bottomBoxY));
  }

  // Messages
  for (const msg of diagram.messages) {
    const dash = msg.lineStyle === 'dotted' ? ' stroke-dasharray="5 4"' : '';
    const markerId =
      msg.head === 'filled'
        ? 'acf-seq-filled'
        : msg.head === 'cross'
          ? 'acf-seq-cross'
          : 'acf-seq-open';
    if (msg.isSelf) {
      const d = `M ${msg.fromX} ${msg.y} L ${msg.fromX + 36} ${msg.y} L ${msg.fromX + 36} ${msg.y + 28} L ${msg.fromX + 2} ${msg.y + 28}`;
      parts.push(
        `<path d="${d}" fill="none" stroke="${palette.edge}" stroke-width="1.5"${dash} marker-end="url(#${markerId})" />`,
      );
      if (msg.labelLines.length > 0) {
        parts.push(
          renderMultilineXmlText(
            msg.labelLines,
            msg.fromX + 44,
            msg.y + 14,
            12,
            15,
            palette.text,
            500,
            'start',
          ),
        );
      }
    } else {
      parts.push(
        `<line x1="${msg.fromX}" y1="${msg.y}" x2="${msg.toX}" y2="${msg.y}" stroke="${palette.edge}" stroke-width="1.5"${dash} marker-end="url(#${markerId})" />`,
      );
      if (msg.labelLines.length > 0) {
        const midX = (msg.fromX + msg.toX) / 2;
        const labelCenterY = msg.y - 10 - (msg.labelLines.length - 1) * 7.5;
        parts.push(
          renderMultilineXmlText(
            msg.labelLines,
            midX,
            labelCenterY,
            12,
            15,
            palette.text,
            500,
          ),
        );
      }
    }
  }

  // Notes
  for (const note of diagram.notes) {
    const fold = 10;
    const x2 = note.x + note.width;
    const y2 = note.y + note.height;
    const poly = `${note.x},${note.y} ${x2 - fold},${note.y} ${x2},${note.y + fold} ${x2},${y2} ${note.x},${y2}`;
    parts.push(
      `<polygon points="${poly}" fill="${palette.noteFill}" stroke="${palette.noteStroke}" stroke-width="1.25" />`,
    );
    parts.push(
      `<polyline points="${x2 - fold},${note.y} ${x2 - fold},${note.y + fold} ${x2},${note.y + fold}" fill="none" stroke="${palette.noteStroke}" stroke-width="1.1" />`,
    );
    parts.push(
      renderMultilineXmlText(
        note.lines,
        note.x + note.width / 2,
        note.y + note.height / 2,
        11.5,
        16,
        palette.noteText,
        500,
      ),
    );
  }

  return parts.join('');
}

/** 序列化为可独立保存/打开的规范 SVG XML 字符串。 */
export function serializeMermaidToSvg(
  diagram: MermaidDiagramLayout,
  palette: MermaidThemePalette,
): string {
  const inner =
    diagram.kind === 'flowchart'
      ? serializeFlowchart(diagram, palette)
      : serializeSequence(diagram, palette);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${diagram.width}" height="${diagram.height}" viewBox="0 0 ${diagram.width} ${diagram.height}" role="img">`,
    `<style>text{font-family:${escapeXml(palette.fontBody)};}</style>`,
    inner,
    '</svg>',
  ].join('');
}
