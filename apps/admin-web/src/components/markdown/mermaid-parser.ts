// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1615 > 900、layoutFlowchart@L792 函数体 464 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 零依赖离线 Mermaid 解析与布局引擎（支持 Flowchart / Graph 与 SequenceDiagram）。
 *
 * 设计原则：
 *  - 100% 离线、零外部 CDN/大包体积依赖，适用于私有化/内网部署；
 *  - 对流式输出中途不完整语法、暂不支持的图表类型（pie/gantt/erDiagram 等）
 *    返回结构化降级原因，绝不抛异常；
 *  - 支持中英文混排节点宽度估算、子图嵌套、环路回边、平行多边与时序组合片段。
 */

export type FlowchartDirection = 'TD' | 'BT' | 'LR' | 'RL';

export type FlowNodeShape =
  | 'rect'
  | 'rounded'
  | 'stadium'
  | 'circle'
  | 'diamond'
  | 'hexagon'
  | 'cylinder'
  | 'subroutine'
  | 'parallelogram';

export type FlowEdgeLineStyle = 'solid' | 'dotted' | 'thick';

export interface FlowNodeLayout {
  id: string;
  labelLines: string[];
  shape: FlowNodeShape;
  subgraphId?: string;
  x: number; // center x
  y: number; // center y
  width: number;
  height: number;
}

export interface FlowEdgeLayout {
  id: string;
  from: string;
  to: string;
  labelLines: string[];
  style: FlowEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  pathD: string;
  labelX: number;
  labelY: number;
  labelWidth: number;
  labelHeight: number;
}

export interface FlowSubgraphLayout {
  id: string;
  label: string;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowchartLayout {
  kind: 'flowchart';
  direction: FlowchartDirection;
  width: number;
  height: number;
  subgraphs: FlowSubgraphLayout[];
  nodes: FlowNodeLayout[];
  edges: FlowEdgeLayout[];
}

export type SequenceArrowStyle = 'solid' | 'dotted';
export type SequenceArrowHead = 'filled' | 'open' | 'cross' | 'async';

export interface SequenceParticipantLayout {
  id: string;
  labelLines: string[];
  kind: 'participant' | 'actor';
  x: number; // center x
  width: number;
  headerHeight: number;
}

export interface SequenceMessageLayout {
  id: string;
  index: number;
  fromId: string;
  toId: string;
  fromX: number;
  toX: number;
  y: number;
  labelLines: string[];
  lineStyle: SequenceArrowStyle;
  head: SequenceArrowHead;
  isSelf: boolean;
}

export interface SequenceNoteLayout {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

export interface SequenceActivationLayout {
  id: string;
  participantId: string;
  x: number;
  yStart: number;
  yEnd: number;
  depth: number;
}

export interface SequenceBlockDivider {
  y: number;
  label: string;
}

export interface SequenceBlockLayout {
  id: string;
  operator: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  dividers: SequenceBlockDivider[];
}

export interface SequenceLayout {
  kind: 'sequence';
  width: number;
  height: number;
  topY: number;
  lifelineTopY: number;
  lifelineBottomY: number;
  bottomBoxY: number;
  participants: SequenceParticipantLayout[];
  blocks: SequenceBlockLayout[];
  activations: SequenceActivationLayout[];
  messages: SequenceMessageLayout[];
  notes: SequenceNoteLayout[];
}

export type MermaidDiagramLayout = FlowchartLayout | SequenceLayout;

export type MermaidParseResult =
  | { ok: true; diagram: MermaidDiagramLayout }
  | {
      ok: false;
      reason: 'empty' | 'streaming' | 'unsupported' | 'syntax';
      detectedType?: string;
    };

// ─────────────────────────────────────────────────────────────────────────────
// 文本排版与宽度估算
// ─────────────────────────────────────────────────────────────────────────────

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

function charDisplayWidth(ch: string, fontSize = 13): number {
  const scale = fontSize / 13;
  if (CJK_RE.test(ch)) return 13.4 * scale;
  if (ch === 'W' || ch === 'M' || ch === '@' || ch === '%') return 9.2 * scale;
  if ('ijlI1|.,:;!\'` '.includes(ch)) return 4.8 * scale;
  if (/[A-Z]/.test(ch)) return 8.2 * scale;
  return 7.3 * scale;
}

function measureLineWidth(line: string, fontSize = 13): number {
  let w = 0;
  for (const ch of line) {
    w += charDisplayWidth(ch, fontSize);
  }
  return w;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|#quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function stripOuterQuotes(s: string): string {
  const t = s.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'")) ||
      (t.startsWith('`') && t.endsWith('`')))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function wrapSingleLine(line: string, maxWidthPx: number, fontSize = 13): string[] {
  if (measureLineWidth(line, fontSize) <= maxWidthPx) return [line];
  const out: string[] = [];
  let current = '';
  let currentW = 0;

  // 若包含空格，优先按词折行；纯 CJK 或无空格长 token 按字符折行
  const tokens = line.includes(' ') ? line.split(/(\s+)/) : Array.from(line);
  for (const tok of tokens) {
    const tokW = measureLineWidth(tok, fontSize);
    if (current && currentW + tokW > maxWidthPx) {
      out.push(current.trimEnd());
      const trimmed = tok.trimStart();
      if (measureLineWidth(trimmed, fontSize) > maxWidthPx) {
        // 单个 token 超宽，逐字切分
        let sub = '';
        let subW = 0;
        for (const ch of trimmed) {
          const cw = charDisplayWidth(ch, fontSize);
          if (sub && subW + cw > maxWidthPx) {
            out.push(sub);
            sub = ch;
            subW = cw;
          } else {
            sub += ch;
            subW += cw;
          }
        }
        current = sub;
        currentW = subW;
      } else {
        current = trimmed;
        currentW = measureLineWidth(trimmed, fontSize);
      }
    } else {
      current += tok;
      currentW += tokW;
    }
  }
  if (current.trim()) out.push(current.trimEnd());
  return out.length > 0 ? out : [line];
}

function normalizeLabelLines(raw: string, maxWidthPx = 210, fontSize = 13): string[] {
  const cleaned = decodeHtmlEntities(stripOuterQuotes(raw))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\n/g, '\n');
  const rawLines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l, idx, arr) => l.length > 0 || (arr.length === 1 && idx === 0));
  const result: string[] = [];
  for (const l of rawLines) {
    if (!l) continue;
    result.push(...wrapSingleLine(l, maxWidthPx, fontSize));
  }
  return result.length > 0 ? result : [''];
}

// ─────────────────────────────────────────────────────────────────────────────
// 预处理与注释剥离
// ─────────────────────────────────────────────────────────────────────────────

function stripLineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === "'" && !inDouble && line[i - 1] !== '\\') inSingle = !inSingle;
    else if (!inDouble && !inSingle && ch === '%' && line[i + 1] === '%') {
      return line.slice(0, i);
    }
  }
  return line;
}

function preprocessLines(source: string): string[] {
  // 去掉多行 %%{init: ...}%% 指令块
  const withoutInit = source.replace(/%%\{[\s\S]*?\}%%/g, '');
  return withoutInit
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => stripLineComment(l).trim())
    .filter((l) => l.length > 0);
}

/** 在引号与配对括号外按分号拆分同行多条语句。 */
function splitStatements(line: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let inDouble = false;
  let depthBracket = 0;
  let depthParen = 0;
  let depthBrace = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inDouble = !inDouble;
      buf += ch;
      continue;
    }
    if (!inDouble) {
      if (ch === '[') depthBracket++;
      else if (ch === ']' && depthBracket > 0) depthBracket--;
      else if (ch === '(') depthParen++;
      else if (ch === ')' && depthParen > 0) depthParen--;
      else if (ch === '{') depthBrace++;
      else if (ch === '}' && depthBrace > 0) depthBrace--;
      else if (ch === ';' && depthBracket === 0 && depthParen === 0 && depthBrace === 0) {
        const trimmed = buf.trim();
        if (trimmed) parts.push(trimmed);
        buf = '';
        continue;
      }
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) parts.push(tail);
  return parts;
}

// ─────────────────────────────────────────────────────────────────────────────
// Flowchart 解析器
// ─────────────────────────────────────────────────────────────────────────────

interface RawFlowNode {
  id: string;
  label: string;
  shape: FlowNodeShape;
  explicit: boolean;
  subgraphId?: string;
  order: number;
}

interface RawFlowEdge {
  from: string;
  to: string;
  label: string;
  style: FlowEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
}

interface RawFlowSubgraph {
  id: string;
  label: string;
  parentId?: string;
  depth: number;
  nodeIds: Set<string>;
}

const SHAPE_PAIRS: ReadonlyArray<{ open: string; close: string; shape: FlowNodeShape }> = [
  { open: '(((', close: ')))', shape: 'circle' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '([', close: '])', shape: 'stadium' },
  { open: '[(', close: ')]', shape: 'cylinder' },
  { open: '[[', close: ']]', shape: 'subroutine' },
  { open: '{{', close: '}}', shape: 'hexagon' },
  { open: '[/', close: '/]', shape: 'parallelogram' },
  { open: '[\\', close: '\\]', shape: 'parallelogram' },
  { open: '[', close: ']', shape: 'rect' },
  { open: '(', close: ')', shape: 'rounded' },
  { open: '{', close: '}', shape: 'diamond' },
  { open: '>', close: ']', shape: 'rect' },
];

const ID_START_RE = /^[A-Za-z0-9_\u4e00-\u9fff]/;
const ID_CONT_RE = /^[A-Za-z0-9_\u4e00-\u9fff]/;

function skipSpaces(s: string, pos: number): number {
  while (pos < s.length && (s[pos] === ' ' || s[pos] === '\t')) pos++;
  return pos;
}

interface ParsedNodeToken {
  id: string;
  label?: string;
  shape?: FlowNodeShape;
  nextPos: number;
  incomplete?: boolean;
}

function readNodeToken(s: string, start: number): ParsedNodeToken | null {
  let pos = skipSpaces(s, start);
  if (pos >= s.length || !ID_START_RE.test(s[pos])) return null;

  const idStart = pos;
  pos++;
  while (pos < s.length) {
    const ch = s[pos];
    if (ID_CONT_RE.test(ch)) {
      pos++;
      continue;
    }
    // 允许节点 ID 中出现单个连字符或点号（如 api-gw / svc.v1），但不吞掉 --> / -.-> / ---
    if ((ch === '-' || ch === '.') && pos + 1 < s.length && ID_CONT_RE.test(s[pos + 1])) {
      pos++;
      continue;
    }
    break;
  }

  const id = s.slice(idStart, pos);
  let label: string | undefined;
  let shape: FlowNodeShape | undefined;

  for (const pair of SHAPE_PAIRS) {
    if (s.startsWith(pair.open, pos)) {
      const contentStart = pos + pair.open.length;
      let scan = contentStart;
      let inDouble = false;
      let foundClose = -1;
      while (scan < s.length) {
        const ch = s[scan];
        if (ch === '"' && s[scan - 1] !== '\\') {
          inDouble = !inDouble;
          scan++;
          continue;
        }
        if (!inDouble && s.startsWith(pair.close, scan)) {
          foundClose = scan;
          break;
        }
        scan++;
      }
      if (foundClose === -1) {
        return { id, nextPos: s.length, incomplete: true };
      }
      label = s.slice(contentStart, foundClose);
      shape = pair.shape;
      pos = foundClose + pair.close.length;
      break;
    }
  }

  // 忽略 class shorthand `:::className`
  if (s.startsWith(':::', pos)) {
    pos += 3;
    while (pos < s.length && /[A-Za-z0-9_-]/.test(s[pos])) pos++;
  }

  return { id, label, shape, nextPos: pos };
}

interface ParsedNodeGroup {
  nodes: ParsedNodeToken[];
  nextPos: number;
  incomplete?: boolean;
}

function readNodeGroup(s: string, start: number): ParsedNodeGroup | null {
  const first = readNodeToken(s, start);
  if (!first) return null;
  if (first.incomplete) return { nodes: [first], nextPos: first.nextPos, incomplete: true };

  const nodes: ParsedNodeToken[] = [first];
  let pos = first.nextPos;
  while (true) {
    const next = skipSpaces(s, pos);
    if (s[next] !== '&') break;
    const afterAmp = readNodeToken(s, next + 1);
    if (!afterAmp) {
      return { nodes, nextPos: s.length, incomplete: true };
    }
    nodes.push(afterAmp);
    pos = afterAmp.nextPos;
    if (afterAmp.incomplete) {
      return { nodes, nextPos: pos, incomplete: true };
    }
  }
  return { nodes, nextPos: pos };
}

interface ParsedEdgeOp {
  label: string;
  style: FlowEdgeLineStyle;
  arrowStart: boolean;
  arrowEnd: boolean;
  nextPos: number;
  incomplete?: boolean;
}

function readEdgeOp(s: string, start: number): ParsedEdgeOp | null {
  let pos = skipSpaces(s, start);
  if (pos >= s.length) return null;
  const rest = s.slice(pos);

  let style: FlowEdgeLineStyle;
  let arrowStart = false;
  let arrowEnd: boolean;
  let inlineLabel = '';
  let matchedLen: number;

  // 1) 内联文本边：`-- text -->` / `-- text ---` / `-. text .->` / `== text ==>`
  const inlineSolid = /^--\s+([^->\n]+?)\s+(--+>|---+)/.exec(rest);
  const inlineDotted = /^-\.\s*([^.\n]+?)\s*\.+(-?>|-)/.exec(rest);
  const inlineThick = /^==\s+([^=>\n]+?)\s+(==+>|===+)/.exec(rest);

  if (inlineSolid) {
    style = 'solid';
    inlineLabel = inlineSolid[1];
    arrowEnd = inlineSolid[2].endsWith('>');
    matchedLen = inlineSolid[0].length;
  } else if (inlineDotted) {
    style = 'dotted';
    inlineLabel = inlineDotted[1];
    arrowEnd = inlineDotted[2].endsWith('>');
    matchedLen = inlineDotted[0].length;
  } else if (inlineThick) {
    style = 'thick';
    inlineLabel = inlineThick[1];
    arrowEnd = inlineThick[2].endsWith('>');
    matchedLen = inlineThick[0].length;
  } else {
    // 2) 标准边操作符
    const opMatch =
      /^(<-+\.+-+>|<-+->|<=+=>|-\.+->|-\.+-|=+>|={3,}|-+>|-+[ox]|[ox]-+[ox]|-{3,})/.exec(
        rest,
      );
    if (!opMatch) return null;
    const op = opMatch[1];
    matchedLen = op.length;
    if (op.includes('.')) style = 'dotted';
    else if (op.includes('=')) style = 'thick';
    else style = 'solid';

    arrowStart = op.startsWith('<');
    arrowEnd = op.endsWith('>') || op.endsWith('o') || op.endsWith('x');
    if (/^-{3,}$|^={3,}$|^-\.+-$/i.test(op)) {
      arrowEnd = false;
    }
  }

  pos += matchedLen;
  const afterOp = skipSpaces(s, pos);
  if (s[afterOp] === '|') {
    let scan = afterOp + 1;
    let inDouble = false;
    let closePipe = -1;
    while (scan < s.length) {
      const ch = s[scan];
      if (ch === '"' && s[scan - 1] !== '\\') {
        inDouble = !inDouble;
        scan++;
        continue;
      }
      if (!inDouble && ch === '|') {
        closePipe = scan;
        break;
      }
      scan++;
    }
    if (closePipe === -1) {
      return {
        label: inlineLabel,
        style,
        arrowStart,
        arrowEnd,
        nextPos: s.length,
        incomplete: true,
      };
    }
    inlineLabel = s.slice(afterOp + 1, closePipe);
    pos = closePipe + 1;
  }

  return {
    label: inlineLabel.trim(),
    style,
    arrowStart,
    arrowEnd,
    nextPos: pos,
  };
}

const FLOW_SKIP_DIRECTIVE_RE =
  /^(?:classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/i;

function parseSubgraphHeader(stmt: string, idx: number): { id: string; label: string } {
  const rest = stmt.replace(/^subgraph\s+/i, '').trim();
  if (!rest) return { id: `sg_${idx}`, label: '' };

  // `subgraph sgId [Subgraph Title]` 或 `subgraph sgId["Title"]`
  const idWithBracket = /^([A-Za-z0-9_.\u4e00-\u9fff-]+)\s*\[(.+)\]\s*$/.exec(rest);
  if (idWithBracket) {
    return {
      id: idWithBracket[1],
      label: decodeHtmlEntities(stripOuterQuotes(idWithBracket[2])),
    };
  }
  const clean = decodeHtmlEntities(stripOuterQuotes(rest));
  return { id: `sg_${idx}_${clean}`, label: clean };
}

function parseFlowchart(
  direction: FlowchartDirection,
  bodyLines: string[],
): MermaidParseResult {
  const nodeMap = new Map<string, RawFlowNode>();
  const edges: RawFlowEdge[] = [];
  const subgraphs: RawFlowSubgraph[] = [];
  const subgraphStack: RawFlowSubgraph[] = [];
  let nodeOrder = 0;
  let hadIncomplete = false;
  let parsedStatements = 0;

  const ensureNode = (tok: ParsedNodeToken) => {
    const currentSg = subgraphStack[subgraphStack.length - 1];
    const existing = nodeMap.get(tok.id);
    if (!existing) {
      const node: RawFlowNode = {
        id: tok.id,
        label: tok.label !== undefined ? tok.label : tok.id,
        shape: tok.shape ?? 'rect',
        explicit: tok.label !== undefined,
        subgraphId: currentSg?.id,
        order: nodeOrder++,
      };
      nodeMap.set(tok.id, node);
      if (currentSg) currentSg.nodeIds.add(tok.id);
      return;
    }
    if (tok.label !== undefined) {
      existing.label = tok.label;
      existing.shape = tok.shape ?? existing.shape;
      existing.explicit = true;
    }
    if (!existing.subgraphId && currentSg) {
      existing.subgraphId = currentSg.id;
      currentSg.nodeIds.add(tok.id);
    }
  };

  for (const rawLine of bodyLines) {
    const statements = splitStatements(rawLine);
    for (const stmt of statements) {
      if (!stmt || FLOW_SKIP_DIRECTIVE_RE.test(stmt)) continue;

      if (/^subgraph(?:\s+|$)/i.test(stmt)) {
        const { id, label } = parseSubgraphHeader(stmt, subgraphs.length);
        const parent = subgraphStack[subgraphStack.length - 1];
        const sg: RawFlowSubgraph = {
          id,
          label,
          parentId: parent?.id,
          depth: subgraphStack.length,
          nodeIds: new Set(),
        };
        subgraphs.push(sg);
        subgraphStack.push(sg);
        continue;
      }

      if (/^end$/i.test(stmt)) {
        if (subgraphStack.length > 0) subgraphStack.pop();
        continue;
      }

      let leftGroup = readNodeGroup(stmt, 0);
      if (!leftGroup) continue;
      if (leftGroup.incomplete) {
        hadIncomplete = true;
        continue;
      }
      for (const n of leftGroup.nodes) ensureNode(n);
      parsedStatements++;

      let pos = leftGroup.nextPos;
      while (pos < stmt.length) {
        const op = readEdgeOp(stmt, pos);
        if (!op) {
          // 残余字符若以未完成的箭头片段结尾（如 `A -` / `A --` / `A ==`），视为流式未完成
          const tail = stmt.slice(pos).trim();
          if (/^[-=.|<]+$/.test(tail)) {
            hadIncomplete = true;
          }
          break;
        }
        if (op.incomplete) {
          hadIncomplete = true;
          break;
        }
        const rightGroup = readNodeGroup(stmt, op.nextPos);
        if (!rightGroup || rightGroup.incomplete) {
          hadIncomplete = true;
          break;
        }
        for (const n of rightGroup.nodes) ensureNode(n);
        for (const u of leftGroup.nodes) {
          for (const v of rightGroup.nodes) {
            edges.push({
              from: u.id,
              to: v.id,
              label: op.label,
              style: op.style,
              arrowStart: op.arrowStart,
              arrowEnd: op.arrowEnd,
            });
          }
        }
        leftGroup = rightGroup;
        pos = rightGroup.nextPos;
      }
    }
  }

  if (nodeMap.size === 0 || parsedStatements === 0) {
    return { ok: false, reason: 'streaming' };
  }
  if (hadIncomplete || subgraphStack.length > 0) {
    return { ok: false, reason: 'streaming' };
  }

  const layout = layoutFlowchart(direction, Array.from(nodeMap.values()), edges, subgraphs);
  return { ok: true, diagram: layout };
}

// ─────────────────────────────────────────────────────────────────────────────
// Flowchart 层次布局与连线路由
// ─────────────────────────────────────────────────────────────────────────────

function measureFlowNode(node: RawFlowNode): {
  labelLines: string[];
  width: number;
  height: number;
} {
  const maxTextW = node.shape === 'diamond' ? 145 : node.shape === 'circle' ? 120 : 210;
  const labelLines = normalizeLabelLines(node.label, maxTextW, 13);
  const textW = Math.max(36, ...labelLines.map((l) => measureLineWidth(l, 13)));
  const textH = labelLines.length * 18;

  switch (node.shape) {
    case 'diamond':
      return {
        labelLines,
        width: Math.max(104, Math.ceil(textW * 1.42 + 34)),
        height: Math.max(64, Math.ceil(textH * 1.5 + 30)),
      };
    case 'circle': {
      const diameter = Math.max(58, Math.ceil(Math.hypot(textW, textH) + 22));
      return { labelLines, width: diameter, height: diameter };
    }
    case 'cylinder':
      return {
        labelLines,
        width: Math.max(94, Math.ceil(textW + 30)),
        height: Math.max(54, Math.ceil(textH + 30)),
      };
    case 'hexagon':
      return {
        labelLines,
        width: Math.max(102, Math.ceil(textW + 46)),
        height: Math.max(44, Math.ceil(textH + 22)),
      };
    case 'parallelogram':
      return {
        labelLines,
        width: Math.max(102, Math.ceil(textW + 44)),
        height: Math.max(42, Math.ceil(textH + 20)),
      };
    case 'subroutine':
      return {
        labelLines,
        width: Math.max(98, Math.ceil(textW + 40)),
        height: Math.max(42, Math.ceil(textH + 20)),
      };
    case 'stadium':
      return {
        labelLines,
        width: Math.max(92, Math.ceil(textW + 38)),
        height: Math.max(40, Math.ceil(textH + 20)),
      };
    default:
      return {
        labelLines,
        width: Math.max(88, Math.ceil(textW + 30)),
        height: Math.max(40, Math.ceil(textH + 20)),
      };
  }
}

function layoutFlowchart(
  direction: FlowchartDirection,
  rawNodes: RawFlowNode[],
  rawEdges: RawFlowEdge[],
  rawSubgraphs: RawFlowSubgraph[],
): FlowchartLayout {
  const sortedRaw = [...rawNodes].sort((a, b) => a.order - b.order);
  const nodeById = new Map(sortedRaw.map((n) => [n.id, n]));

  // 1) DFS 识别回边，构建无环 DAG 用于拓扑分层
  const adjAll = new Map<string, number[]>();
  for (const n of sortedRaw) adjAll.set(n.id, []);
  rawEdges.forEach((e, idx) => {
    adjAll.get(e.from)?.push(idx);
  });

  const visitState = new Map<string, 0 | 1 | 2>();
  const backEdgeIdx = new Set<number>();

  const dfs = (u: string) => {
    visitState.set(u, 1);
    for (const eIdx of adjAll.get(u) ?? []) {
      const e = rawEdges[eIdx];
      if (e.from === e.to) {
        backEdgeIdx.add(eIdx);
        continue;
      }
      const st = visitState.get(e.to) ?? 0;
      if (st === 1) {
        backEdgeIdx.add(eIdx);
      } else if (st === 0) {
        dfs(e.to);
      }
    }
    visitState.set(u, 2);
  };

  for (const n of sortedRaw) {
    if ((visitState.get(n.id) ?? 0) === 0) dfs(n.id);
  }

  // 2) Kahn 拓扑最长路径分层
  const inDegree = new Map<string, number>();
  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, string[]>();
  for (const n of sortedRaw) {
    inDegree.set(n.id, 0);
    dagOut.set(n.id, []);
    dagIn.set(n.id, []);
  }
  rawEdges.forEach((e, idx) => {
    if (backEdgeIdx.has(idx) || e.from === e.to) return;
    dagOut.get(e.from)?.push(e.to);
    dagIn.get(e.to)?.push(e.from);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  });

  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const n of sortedRaw) {
    layerMap.set(n.id, 0);
    if ((inDegree.get(n.id) ?? 0) === 0) queue.push(n.id);
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const uLayer = layerMap.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      if ((layerMap.get(v) ?? 0) < uLayer + 1) {
        layerMap.set(v, uLayer + 1);
      }
      const nextIn = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextIn);
      if (nextIn === 0) queue.push(v);
    }
  }

  const maxLayer = Math.max(0, ...Array.from(layerMap.values()));
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of sortedRaw) {
    layers[layerMap.get(n.id) ?? 0].push(n.id);
  }

  // 3) 层内重心排序（减少交叉并保持同子图邻近）
  const sgRank = new Map<string, number>();
  rawSubgraphs.forEach((sg, idx) => sgRank.set(sg.id, idx + 1));

  const indexInLayer = new Map<string, number>();
  const refreshIndices = () => {
    layers.forEach((layer) => layer.forEach((id, i) => indexInLayer.set(id, i)));
  };
  refreshIndices();

  for (let pass = 0; pass < 3; pass++) {
    // Forward sweep
    for (let l = 1; l < layers.length; l++) {
      layers[l].sort((a, b) => {
        const pa = dagIn.get(a) ?? [];
        const pb = dagIn.get(b) ?? [];
        const ba =
          pa.length > 0
            ? pa.reduce((sum, p) => sum + (indexInLayer.get(p) ?? 0), 0) / pa.length
            : indexInLayer.get(a) ?? 0;
        const bb =
          pb.length > 0
            ? pb.reduce((sum, p) => sum + (indexInLayer.get(p) ?? 0), 0) / pb.length
            : indexInLayer.get(b) ?? 0;
        if (Math.abs(ba - bb) > 0.05) return ba - bb;
        const sa = sgRank.get(nodeById.get(a)?.subgraphId ?? '') ?? 0;
        const sb = sgRank.get(nodeById.get(b)?.subgraphId ?? '') ?? 0;
        if (sa !== sb) return sa - sb;
        return (nodeById.get(a)?.order ?? 0) - (nodeById.get(b)?.order ?? 0);
      });
      refreshIndices();
    }
    // Backward sweep
    for (let l = layers.length - 2; l >= 0; l--) {
      layers[l].sort((a, b) => {
        const ca = dagOut.get(a) ?? [];
        const cb = dagOut.get(b) ?? [];
        const ba =
          ca.length > 0
            ? ca.reduce((sum, c) => sum + (indexInLayer.get(c) ?? 0), 0) / ca.length
            : indexInLayer.get(a) ?? 0;
        const bb =
          cb.length > 0
            ? cb.reduce((sum, c) => sum + (indexInLayer.get(c) ?? 0), 0) / cb.length
            : indexInLayer.get(b) ?? 0;
        if (Math.abs(ba - bb) > 0.05) return ba - bb;
        return (nodeById.get(a)?.order ?? 0) - (nodeById.get(b)?.order ?? 0);
      });
      refreshIndices();
    }
  }

  // 4) 测量节点尺寸
  const measured = new Map<string, { labelLines: string[]; width: number; height: number }>();
  for (const n of sortedRaw) {
    measured.set(n.id, measureFlowNode(n));
  }

  // 5) 分配主轴与交叉轴坐标
  const isHorizontal = direction === 'LR' || direction === 'RL';
  const isReversed = direction === 'BT' || direction === 'RL';
  const orderedLayers = isReversed ? [...layers].reverse() : layers;
  const hasLabeledEdges = rawEdges.some((e) => e.label.length > 0);
  const layerGap = hasLabeledEdges ? 76 : 58;
  const nodeGap = 36;
  const padding = 32;

  const layerThickness = orderedLayers.map((layer) =>
    Math.max(
      40,
      ...layer.map((id) => {
        const m = measured.get(id)!;
        return isHorizontal ? m.width : m.height;
      }),
    ),
  );
  const layerSpans = orderedLayers.map((layer) => {
    const sum = layer.reduce((acc, id) => {
      const m = measured.get(id)!;
      return acc + (isHorizontal ? m.height : m.width);
    }, 0);
    return sum + Math.max(0, layer.length - 1) * nodeGap;
  });

  const maxSpan = Math.max(120, ...layerSpans);
  const positioned = new Map<string, FlowNodeLayout>();

  let primaryCursor = padding;
  orderedLayers.forEach((layer, lIdx) => {
    const thick = layerThickness[lIdx];
    const span = layerSpans[lIdx];
    let crossCursor = padding + (maxSpan - span) / 2;

    for (const id of layer) {
      const raw = nodeById.get(id)!;
      const m = measured.get(id)!;
      const cx = isHorizontal ? primaryCursor + thick / 2 : crossCursor + m.width / 2;
      const cy = isHorizontal ? crossCursor + m.height / 2 : primaryCursor + thick / 2;
      positioned.set(id, {
        id,
        labelLines: m.labelLines,
        shape: raw.shape,
        subgraphId: raw.subgraphId,
        x: Math.round(cx),
        y: Math.round(cy),
        width: m.width,
        height: m.height,
      });
      crossCursor += (isHorizontal ? m.height : m.width) + nodeGap;
    }

    primaryCursor += thick + layerGap;
  });

  // 6) 计算子图包围盒（自底向上支持嵌套）
  const sgBoxes = new Map<string, FlowSubgraphLayout>();
  const sgsByDepthDesc = [...rawSubgraphs].sort((a, b) => b.depth - a.depth);
  const childrenByParent = new Map<string, string[]>();
  for (const sg of rawSubgraphs) {
    if (sg.parentId) {
      const arr = childrenByParent.get(sg.parentId) ?? [];
      arr.push(sg.id);
      childrenByParent.set(sg.parentId, arr);
    }
  }

  for (const sg of sgsByDepthDesc) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const nid of sg.nodeIds) {
      const n = positioned.get(nid);
      if (!n) continue;
      minX = Math.min(minX, n.x - n.width / 2);
      maxX = Math.max(maxX, n.x + n.width / 2);
      minY = Math.min(minY, n.y - n.height / 2);
      maxY = Math.max(maxY, n.y + n.height / 2);
    }
    for (const childId of childrenByParent.get(sg.id) ?? []) {
      const box = sgBoxes.get(childId);
      if (!box) continue;
      minX = Math.min(minX, box.x);
      maxX = Math.max(maxX, box.x + box.width);
      minY = Math.min(minY, box.y);
      maxY = Math.max(maxY, box.y + box.height);
    }

    if (!Number.isFinite(minX)) continue;
    const padX = 18;
    const padTop = sg.label ? 32 : 18;
    const padBottom = 16;
    const labelMinW = sg.label ? measureLineWidth(sg.label, 12) + 28 : 0;
    const boxW = Math.max(maxX - minX + padX * 2, labelMinW);
    const boxX = minX - padX;
    const boxY = minY - padTop;
    const boxH = maxY - minY + padTop + padBottom;

    sgBoxes.set(sg.id, {
      id: sg.id,
      label: sg.label,
      depth: sg.depth,
      x: Math.round(boxX),
      y: Math.round(boxY),
      width: Math.round(boxW),
      height: Math.round(boxH),
    });
  }

  const subgraphsOut = rawSubgraphs
    .map((sg) => sgBoxes.get(sg.id))
    .filter((b): b is FlowSubgraphLayout => Boolean(b))
    .sort((a, b) => a.depth - b.depth);

  // 7) 边路由（含自环、回边外弧、平行边偏移与标签胶囊定位）
  const pairGroups = new Map<string, number[]>();
  rawEdges.forEach((e, idx) => {
    const key = `${e.from}::${e.to}`;
    const arr = pairGroups.get(key) ?? [];
    arr.push(idx);
    pairGroups.set(key, arr);
  });

  const nodesList = Array.from(positioned.values());
  let maxRight = Math.max(...nodesList.map((n) => n.x + n.width / 2), ...subgraphsOut.map((s) => s.x + s.width), 0);
  let maxBottom = Math.max(...nodesList.map((n) => n.y + n.height / 2), ...subgraphsOut.map((s) => s.y + s.height), 0);
  let minLeft = Math.min(...nodesList.map((n) => n.x - n.width / 2), ...subgraphsOut.map((s) => s.x), padding);
  let minTop = Math.min(...nodesList.map((n) => n.y - n.height / 2), ...subgraphsOut.map((s) => s.y), padding);

  let backEdgeLane = 0;
  const edgesOut: FlowEdgeLayout[] = rawEdges.map((e, idx) => {
    const u = positioned.get(e.from)!;
    const v = positioned.get(e.to)!;
    const labelLines = e.label ? normalizeLabelLines(e.label, 150, 11.5) : [];
    const labelWidth =
      labelLines.length > 0
        ? Math.ceil(Math.max(...labelLines.map((l) => measureLineWidth(l, 11.5))) + 14)
        : 0;
    const labelHeight = labelLines.length > 0 ? labelLines.length * 15 + 6 : 0;

    // 7a) 自环边
    if (e.from === e.to) {
      const rx = u.x + u.width / 2;
      const y1 = u.y - Math.min(12, u.height * 0.25);
      const y2 = u.y + Math.min(12, u.height * 0.25);
      const loopW = 46;
      const pathD = `M ${rx} ${y1} C ${rx + loopW} ${y1 - 24}, ${rx + loopW} ${y2 + 24}, ${rx} ${y2}`;
      const lx = rx + loopW + labelWidth / 2 + 2;
      const ly = u.y;
      maxRight = Math.max(maxRight, rx + loopW + labelWidth + 12);
      return {
        id: `edge_${idx}`,
        from: e.from,
        to: e.to,
        labelLines,
        style: e.style,
        arrowStart: e.arrowStart,
        arrowEnd: e.arrowEnd,
        pathD,
        labelX: Math.round(lx),
        labelY: Math.round(ly),
        labelWidth,
        labelHeight,
      };
    }

    // 7b) 回边或同层边
    const uLayer = layerMap.get(e.from) ?? 0;
    const vLayer = layerMap.get(e.to) ?? 0;
    const isBack = backEdgeIdx.has(idx) || vLayer < uLayer;

    if (isBack) {
      backEdgeLane++;
      if (isHorizontal) {
        const laneY = Math.min(minTop, Math.min(u.y - u.height / 2, v.y - v.height / 2)) - 22 - (backEdgeLane - 1) * 26;
        const x1 = u.x;
        const y1 = u.y - u.height / 2;
        const x2 = v.x;
        const y2 = v.y - v.height / 2;
        const pathD = `M ${x1} ${y1} C ${x1} ${laneY}, ${x2} ${laneY}, ${x2} ${y2}`;
        const lx = (x1 + x2) / 2;
        const ly = 0.125 * y1 + 0.75 * laneY + 0.125 * y2;
        minTop = Math.min(minTop, laneY - labelHeight / 2 - 8);
        return {
          id: `edge_${idx}`,
          from: e.from,
          to: e.to,
          labelLines,
          style: e.style,
          arrowStart: e.arrowStart,
          arrowEnd: e.arrowEnd,
          pathD,
          labelX: Math.round(lx),
          labelY: Math.round(ly),
          labelWidth,
          labelHeight,
        };
      }
      const laneX = Math.max(maxRight, Math.max(u.x + u.width / 2, v.x + v.width / 2)) + 26 + (backEdgeLane - 1) * 30;
      const x1 = u.x + u.width / 2;
      const y1 = u.y;
      const x2 = v.x + v.width / 2;
      const y2 = v.y;
      const pathD = `M ${x1} ${y1} C ${laneX} ${y1}, ${laneX} ${y2}, ${x2} ${y2}`;
      const lx = 0.125 * x1 + 0.75 * laneX + 0.125 * x2;
      const ly = (y1 + y2) / 2;
      maxRight = Math.max(maxRight, lx + labelWidth / 2 + 12);
      return {
        id: `edge_${idx}`,
        from: e.from,
        to: e.to,
        labelLines,
        style: e.style,
        arrowStart: e.arrowStart,
        arrowEnd: e.arrowEnd,
        pathD,
        labelX: Math.round(lx),
        labelY: Math.round(ly),
        labelWidth,
        labelHeight,
      };
    }

    // 7c) 正向边（平行边偏移防重叠）
    const group = pairGroups.get(`${e.from}::${e.to}`) ?? [idx];
    const posInGroup = group.indexOf(idx);
    const parallelOffset = (posInGroup - (group.length - 1) / 2) * 26;

    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    let cx1: number;
    let cy1: number;
    let cx2: number;
    let cy2: number;

    if (isHorizontal) {
      const goRight = v.x >= u.x;
      x1 = goRight ? u.x + u.width / 2 : u.x - u.width / 2;
      y1 = u.y + parallelOffset * 0.35;
      x2 = goRight ? v.x - v.width / 2 : v.x + v.width / 2;
      y2 = v.y + parallelOffset * 0.35;
      const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
      const sign = goRight ? 1 : -1;
      cx1 = x1 + sign * dx;
      cy1 = y1 + parallelOffset;
      cx2 = x2 - sign * dx;
      cy2 = y2 + parallelOffset;
    } else {
      const goDown = v.y >= u.y;
      x1 = u.x + parallelOffset * 0.35;
      y1 = goDown ? u.y + u.height / 2 : u.y - u.height / 2;
      x2 = v.x + parallelOffset * 0.35;
      y2 = goDown ? v.y - v.height / 2 : v.y + v.height / 2;
      const dy = Math.max(28, Math.abs(y2 - y1) * 0.45);
      const sign = goDown ? 1 : -1;
      cx1 = x1 + parallelOffset;
      cy1 = y1 + sign * dy;
      cx2 = x2 + parallelOffset;
      cy2 = y2 - sign * dy;
    }

    const pathD = `M ${Math.round(x1)} ${Math.round(y1)} C ${Math.round(cx1)} ${Math.round(cy1)}, ${Math.round(cx2)} ${Math.round(cy2)}, ${Math.round(x2)} ${Math.round(y2)}`;
    // 三次贝塞尔曲线 t=0.5 精确中点
    const lx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
    const ly = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;

    if (labelWidth > 0) {
      minLeft = Math.min(minLeft, lx - labelWidth / 2 - 8);
      maxRight = Math.max(maxRight, lx + labelWidth / 2 + 8);
      minTop = Math.min(minTop, ly - labelHeight / 2 - 8);
      maxBottom = Math.max(maxBottom, ly + labelHeight / 2 + 8);
    }

    return {
      id: `edge_${idx}`,
      from: e.from,
      to: e.to,
      labelLines,
      style: e.style,
      arrowStart: e.arrowStart,
      arrowEnd: e.arrowEnd,
      pathD,
      labelX: Math.round(lx),
      labelY: Math.round(ly),
      labelWidth,
      labelHeight,
    };
  });

  // 8) 若子图或回边越过左上角，则整体平移使画布坐标全部为正且边距均匀
  const shiftX = minLeft < 24 ? Math.ceil(24 - minLeft) : 0;
  const shiftY = minTop < 24 ? Math.ceil(24 - minTop) : 0;

  if (shiftX !== 0 || shiftY !== 0) {
    for (const n of nodesList) {
      n.x += shiftX;
      n.y += shiftY;
    }
    for (const sg of subgraphsOut) {
      sg.x += shiftX;
      sg.y += shiftY;
    }
    for (const e of edgesOut) {
      e.pathD = shiftSvgPath(e.pathD, shiftX, shiftY);
      e.labelX += shiftX;
      e.labelY += shiftY;
    }
  }

  const totalWidth = Math.max(240, Math.ceil(maxRight + shiftX + padding));
  const totalHeight = Math.max(140, Math.ceil(maxBottom + shiftY + padding));

  return {
    kind: 'flowchart',
    direction,
    width: totalWidth,
    height: totalHeight,
    subgraphs: subgraphsOut,
    nodes: nodesList,
    edges: edgesOut,
  };
}

function shiftSvgPath(d: string, dx: number, dy: number): string {
  // 仅处理我们生成的 `M x y C x1 y1, x2 y2, x3 y3` 绝对坐标
  return d.replace(/([MC])\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:\s*,\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?))?/g, (_, cmd: string, ...nums: Array<string | undefined>) => {
    if (cmd === 'M') {
      return `M ${Math.round(Number(nums[0]) + dx)} ${Math.round(Number(nums[1]) + dy)}`;
    }
    return `C ${Math.round(Number(nums[0]) + dx)} ${Math.round(Number(nums[1]) + dy)}, ${Math.round(Number(nums[2]) + dx)} ${Math.round(Number(nums[3]) + dy)}, ${Math.round(Number(nums[4]) + dx)} ${Math.round(Number(nums[5]) + dy)}`;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Sequence Diagram 解析与布局
// ─────────────────────────────────────────────────────────────────────────────

interface RawSeqParticipant {
  id: string;
  label: string;
  kind: 'participant' | 'actor';
}

type RawSeqEvent =
  | {
      type: 'message';
      from: string;
      to: string;
      label: string;
      lineStyle: SequenceArrowStyle;
      head: SequenceArrowHead;
      activateTarget: boolean;
      deactivateSource: boolean;
    }
  | {
      type: 'note';
      placement: 'left' | 'right' | 'over';
      targets: string[];
      text: string;
    }
  | { type: 'activate'; participantId: string }
  | { type: 'deactivate'; participantId: string }
  | { type: 'blockStart'; operator: string; label: string }
  | { type: 'blockDivider'; label: string }
  | { type: 'blockEnd' };

function parseSequenceArrow(rawArrow: string): {
  lineStyle: SequenceArrowStyle;
  head: SequenceArrowHead;
} {
  const lineStyle: SequenceArrowStyle = rawArrow.startsWith('--') ? 'dotted' : 'solid';
  if (rawArrow.endsWith('>>')) return { lineStyle, head: 'filled' };
  if (rawArrow.endsWith('x')) return { lineStyle, head: 'cross' };
  if (rawArrow.endsWith(')')) return { lineStyle, head: 'async' };
  return { lineStyle, head: 'open' };
}

function parseSequenceDiagram(bodyLines: string[]): MermaidParseResult {
  const participantMap = new Map<string, RawSeqParticipant>();
  const participantOrder: string[] = [];
  const events: RawSeqEvent[] = [];
  let autoNumber = false;
  let openBlocks = 0;
  let hadIncomplete = false;

  const ensureParticipant = (
    id: string,
    label?: string,
    kind: 'participant' | 'actor' = 'participant',
  ) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const existing = participantMap.get(cleanId);
    if (!existing) {
      participantMap.set(cleanId, {
        id: cleanId,
        label: label ? decodeHtmlEntities(stripOuterQuotes(label)) : cleanId,
        kind,
      });
      participantOrder.push(cleanId);
    } else if (label) {
      existing.label = decodeHtmlEntities(stripOuterQuotes(label));
      existing.kind = kind;
    }
  };

  for (const line of bodyLines) {
    if (/^autonumber$/i.test(line)) {
      autoNumber = true;
      continue;
    }
    if (/^(?:title|accTitle|accDescr)\b/i.test(line)) {
      continue;
    }

    const partMatch =
      /^(participant|actor)\s+([A-Za-z0-9_\u4e00-\u9fff]+(?:[.-][A-Za-z0-9_\u4e00-\u9fff]+)*)(?:\s+as\s+(.+))?$/i.exec(
        line,
      );
    if (partMatch) {
      const kind = partMatch[1].toLowerCase() === 'actor' ? 'actor' : 'participant';
      ensureParticipant(partMatch[2], partMatch[3], kind);
      continue;
    }

    const actMatch =
      /^(activate|deactivate)\s+([A-Za-z0-9_\u4e00-\u9fff]+(?:[.-][A-Za-z0-9_\u4e00-\u9fff]+)*)$/i.exec(
        line,
      );
    if (actMatch) {
      ensureParticipant(actMatch[2]);
      events.push({
        type: actMatch[1].toLowerCase() === 'activate' ? 'activate' : 'deactivate',
        participantId: actMatch[2],
      });
      continue;
    }

    const noteMatch =
      /^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line);
    if (noteMatch) {
      const rawPlacement = noteMatch[1].toLowerCase();
      const placement =
        rawPlacement === 'left of' ? 'left' : rawPlacement === 'right of' ? 'right' : 'over';
      const targets = noteMatch[2]
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      for (const t of targets) ensureParticipant(t);
      if (targets.length > 0) {
        events.push({
          type: 'note',
          placement,
          targets,
          text: noteMatch[3].trim(),
        });
      }
      continue;
    }

    const blockStartMatch =
      /^(loop|alt|opt|par|critical|break|rect)\b(?:\s+(.*))?$/i.exec(line);
    if (blockStartMatch) {
      openBlocks++;
      events.push({
        type: 'blockStart',
        operator: blockStartMatch[1].toLowerCase(),
        label: (blockStartMatch[2] ?? '').trim(),
      });
      continue;
    }

    const blockDivMatch = /^(else|and|option)\b(?:\s+(.*))?$/i.exec(line);
    if (blockDivMatch && openBlocks > 0) {
      events.push({
        type: 'blockDivider',
        label: (blockDivMatch[2] ?? '').trim(),
      });
      continue;
    }

    if (/^end$/i.test(line)) {
      if (openBlocks > 0) {
        openBlocks--;
        events.push({ type: 'blockEnd' });
      }
      continue;
    }

    const msgMatch =
      /^([A-Za-z0-9_\u4e00-\u9fff]+(?:[.-][A-Za-z0-9_\u4e00-\u9fff]+)*)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([+-])?\s*([A-Za-z0-9_\u4e00-\u9fff]+(?:[.-][A-Za-z0-9_\u4e00-\u9fff]+)*)\s*:\s*(.*)$/.exec(
        line,
      );
    if (msgMatch) {
      const [, from, arrow, actSign, to, text] = msgMatch;
      ensureParticipant(from);
      ensureParticipant(to);
      const { lineStyle, head } = parseSequenceArrow(arrow);
      events.push({
        type: 'message',
        from,
        to,
        label: text.trim(),
        lineStyle,
        head,
        activateTarget: actSign === '+',
        deactivateSource: actSign === '-',
      });
      continue;
    }

    // 流式半截消息检测（例如 `Client->>` 尚未输出目标或冒号）
    if (/^[A-Za-z0-9_.\u4e00-\u9fff-]+\s*-/.test(line)) {
      hadIncomplete = true;
    }
  }

  const hasRenderableEvents = events.some(
    (e) => e.type === 'message' || e.type === 'note',
  );
  if (
    participantOrder.length === 0 ||
    (!hasRenderableEvents && participantOrder.length < 2) ||
    openBlocks > 0 ||
    hadIncomplete
  ) {
    return { ok: false, reason: 'streaming' };
  }

  return {
    ok: true,
    diagram: layoutSequenceDiagram(
      participantOrder.map((id) => participantMap.get(id)!),
      events,
      autoNumber,
    ),
  };
}

function layoutSequenceDiagram(
  rawParticipants: RawSeqParticipant[],
  events: RawSeqEvent[],
  autoNumber: boolean,
): SequenceLayout {
  const paddingX = 32;
  const topY = 20;
  const hasActor = rawParticipants.some((p) => p.kind === 'actor');
  const actorIconOffset = hasActor ? 26 : 0;

  // 1) 测量每个参与者框体宽度
  const partMeasurements = rawParticipants.map((p) => {
    const labelLines = normalizeLabelLines(p.label, 140, 12.5);
    const textW = Math.max(52, ...labelLines.map((l) => measureLineWidth(l, 12.5)));
    return {
      ...p,
      labelLines,
      width: Math.max(96, Math.ceil(textW + 26)),
      headerHeight: Math.max(38, labelLines.length * 17 + 16),
    };
  });

  const maxHeaderH = Math.max(38, ...partMeasurements.map((p) => p.headerHeight));
  const partIndex = new Map(partMeasurements.map((p, idx) => [p.id, idx]));

  // 2) 计算相邻参与者之间的最小列距（确保相邻消息文字不拥挤）
  const colGaps: number[] = [];
  for (let i = 0; i < partMeasurements.length - 1; i++) {
    const minDist =
      partMeasurements[i].width / 2 + partMeasurements[i + 1].width / 2 + 44;
    colGaps.push(Math.max(150, minDist));
  }

  let msgNumPreview = 0;
  for (const ev of events) {
    if (ev.type !== 'message') continue;
    msgNumPreview++;
    const i1 = partIndex.get(ev.from) ?? 0;
    const i2 = partIndex.get(ev.to) ?? 0;
    if (Math.abs(i1 - i2) === 1) {
      const leftIdx = Math.min(i1, i2);
      const display = autoNumber ? `${msgNumPreview}. ${ev.label}` : ev.label;
      const lines = normalizeLabelLines(display, 230, 12);
      const textW = Math.max(0, ...lines.map((l) => measureLineWidth(l, 12)));
      colGaps[leftIdx] = Math.max(colGaps[leftIdx], Math.min(280, Math.ceil(textW + 46)));
    }
  }

  // 3) 分配参与者中心 X
  const participants: SequenceParticipantLayout[] = [];
  let cursorX = paddingX + (partMeasurements[0]?.width ?? 100) / 2;
  partMeasurements.forEach((p, idx) => {
    participants.push({
      id: p.id,
      labelLines: p.labelLines,
      kind: p.kind,
      x: Math.round(cursorX),
      width: p.width,
      headerHeight: maxHeaderH,
    });
    if (idx < colGaps.length) {
      cursorX += colGaps[idx];
    }
  });

  const xOf = (id: string) => participants[partIndex.get(id) ?? 0]?.x ?? paddingX + 50;

  // 4) 沿纵轴步进排布消息、注释、激活条与组合片段框
  const headerBottomY = topY + actorIconOffset + maxHeaderH;
  const lifelineTopY = headerBottomY;
  let cursorY = headerBottomY + 28;

  const messages: SequenceMessageLayout[] = [];
  const notes: SequenceNoteLayout[] = [];
  const activations: SequenceActivationLayout[] = [];
  const openActivations = new Map<string, Array<{ yStart: number; depth: number }>>();
  const blocks: SequenceBlockLayout[] = [];
  const blockStack: Array<{
    operator: string;
    label: string;
    yStart: number;
    dividers: SequenceBlockDivider[];
    minParticipantIdx: number;
    maxParticipantIdx: number;
  }> = [];

  const touchBlockSpan = (pIds: string[]) => {
    if (blockStack.length === 0) return;
    for (const id of pIds) {
      const idx = partIndex.get(id);
      if (idx === undefined) continue;
      for (const b of blockStack) {
        b.minParticipantIdx = Math.min(b.minParticipantIdx, idx);
        b.maxParticipantIdx = Math.max(b.maxParticipantIdx, idx);
      }
    }
  };

  const pushActivation = (pid: string, y: number) => {
    const stack = openActivations.get(pid) ?? [];
    stack.push({ yStart: y, depth: stack.length });
    openActivations.set(pid, stack);
  };

  const popActivation = (pid: string, y: number) => {
    const stack = openActivations.get(pid);
    if (!stack || stack.length === 0) return;
    const item = stack.pop()!;
    activations.push({
      id: `act_${activations.length}`,
      participantId: pid,
      x: xOf(pid),
      yStart: item.yStart,
      yEnd: Math.max(item.yStart + 14, y),
      depth: item.depth,
    });
  };

  let msgIndex = 0;
  let extraRightEdge =
    (participants[participants.length - 1]?.x ?? 100) +
    (participants[participants.length - 1]?.width ?? 100) / 2;
  let extraLeftEdge =
    (participants[0]?.x ?? 60) - (participants[0]?.width ?? 100) / 2;

  for (const ev of events) {
    switch (ev.type) {
      case 'activate':
        pushActivation(ev.participantId, cursorY - 12);
        break;
      case 'deactivate':
        popActivation(ev.participantId, cursorY - 4);
        break;
      case 'blockStart':
        blockStack.push({
          operator: ev.operator,
          label: ev.label,
          yStart: cursorY - 8,
          dividers: [],
          minParticipantIdx: participants.length - 1,
          maxParticipantIdx: 0,
        });
        cursorY += 28;
        break;
      case 'blockDivider': {
        const top = blockStack[blockStack.length - 1];
        if (top) {
          top.dividers.push({ y: cursorY - 4, label: ev.label });
          cursorY += 26;
        }
        break;
      }
      case 'blockEnd': {
        const finished = blockStack.pop();
        if (finished) {
          const minIdx =
            finished.minParticipantIdx <= finished.maxParticipantIdx
              ? finished.minParticipantIdx
              : 0;
          const maxIdx =
            finished.minParticipantIdx <= finished.maxParticipantIdx
              ? finished.maxParticipantIdx
              : participants.length - 1;
          const leftP = participants[minIdx];
          const rightP = participants[maxIdx];
          const nestPad = blockStack.length * 8;
          const bx = Math.round(leftP.x - leftP.width / 2 - 14 - nestPad);
          const bRight = Math.round(rightP.x + rightP.width / 2 + 14 + nestPad);
          blocks.push({
            id: `blk_${blocks.length}`,
            operator: finished.operator,
            label: finished.label,
            x: bx,
            y: Math.round(finished.yStart),
            width: Math.max(120, bRight - bx),
            height: Math.max(36, Math.round(cursorY - finished.yStart + 4)),
            dividers: finished.dividers,
          });
          extraLeftEdge = Math.min(extraLeftEdge, bx);
          extraRightEdge = Math.max(extraRightEdge, bRight);
          cursorY += 16;
        }
        break;
      }
      case 'note': {
        touchBlockSpan(ev.targets);
        const lines = normalizeLabelLines(ev.text, 190, 11.5);
        const w = Math.max(88, Math.ceil(Math.max(...lines.map((l) => measureLineWidth(l, 11.5))) + 24));
        const h = Math.max(30, lines.length * 16 + 14);
        let nx = xOf(ev.targets[0]) - w / 2;
        if (ev.placement === 'right') {
          nx = xOf(ev.targets[0]) + 16;
        } else if (ev.placement === 'left') {
          nx = xOf(ev.targets[0]) - w - 16;
        } else if (ev.targets.length >= 2) {
          const x1 = xOf(ev.targets[0]);
          const x2 = xOf(ev.targets[ev.targets.length - 1]);
          const minX = Math.min(x1, x2);
          const maxX = Math.max(x1, x2);
          const spanW = Math.max(w, maxX - minX + 44);
          nx = (minX + maxX) / 2 - spanW / 2;
          notes.push({
            id: `note_${notes.length}`,
            x: Math.round(nx),
            y: Math.round(cursorY),
            width: Math.round(spanW),
            height: h,
            lines,
          });
          extraLeftEdge = Math.min(extraLeftEdge, nx);
          extraRightEdge = Math.max(extraRightEdge, nx + spanW);
          cursorY += h + 18;
          break;
        }
        notes.push({
          id: `note_${notes.length}`,
          x: Math.round(nx),
          y: Math.round(cursorY),
          width: w,
          height: h,
          lines,
        });
        extraLeftEdge = Math.min(extraLeftEdge, nx);
        extraRightEdge = Math.max(extraRightEdge, nx + w);
        cursorY += h + 18;
        break;
      }
      case 'message': {
        msgIndex++;
        touchBlockSpan([ev.from, ev.to]);
        const fromX = xOf(ev.from);
        const toX = xOf(ev.to);
        const isSelf = ev.from === ev.to;
        const display = autoNumber ? `${msgIndex}. ${ev.label}` : ev.label;
        const labelLines = display ? normalizeLabelLines(display, isSelf ? 170 : 230, 12) : [];
        const extraLinesH = Math.max(0, labelLines.length - 1) * 15;
        const msgY = cursorY + extraLinesH;

        messages.push({
          id: `msg_${msgIndex}`,
          index: msgIndex,
          fromId: ev.from,
          toId: ev.to,
          fromX,
          toX,
          y: Math.round(msgY),
          labelLines,
          lineStyle: ev.lineStyle,
          head: ev.head,
          isSelf,
        });

        if (isSelf) {
          const textW = Math.max(0, ...labelLines.map((l) => measureLineWidth(l, 12)));
          extraRightEdge = Math.max(extraRightEdge, fromX + 46 + textW + 12);
        }

        if (ev.activateTarget) {
          pushActivation(ev.to, msgY);
        }
        if (ev.deactivateSource) {
          popActivation(ev.from, msgY + 2);
        }

        cursorY = msgY + (isSelf ? 54 : 40);
        break;
      }
    }
  }

  // 收尾未显式 deactivate 的激活条
  for (const [pid, stack] of openActivations.entries()) {
    while (stack.length > 0) {
      const item = stack.pop()!;
      activations.push({
        id: `act_${activations.length}`,
        participantId: pid,
        x: xOf(pid),
        yStart: item.yStart,
        yEnd: Math.max(item.yStart + 18, cursorY - 8),
        depth: item.depth,
      });
    }
  }

  const lifelineBottomY = cursorY + 6;
  const bottomBoxY = lifelineBottomY;

  // 若左侧注释/框体超出画布，整体右移
  const shiftX = extraLeftEdge < 20 ? Math.ceil(20 - extraLeftEdge) : 0;
  if (shiftX > 0) {
    for (const p of participants) p.x += shiftX;
    for (const m of messages) {
      m.fromX += shiftX;
      m.toX += shiftX;
    }
    for (const n of notes) n.x += shiftX;
    for (const a of activations) a.x += shiftX;
    for (const b of blocks) b.x += shiftX;
  }

  const width = Math.max(320, Math.ceil(extraRightEdge + shiftX + paddingX));
  const height = Math.ceil(bottomBoxY + maxHeaderH + 22);

  return {
    kind: 'sequence',
    width,
    height,
    topY: topY + actorIconOffset,
    lifelineTopY,
    lifelineBottomY,
    bottomBoxY,
    participants,
    blocks,
    activations,
    messages,
    notes,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 统一入口
// ─────────────────────────────────────────────────────────────────────────────

const UNSUPPORTED_HEADER_RE =
  /^(pie|gantt|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|gitGraph|journey|mindmap|timeline|quadrantChart|xychart-beta|sankey-beta|C4Context|C4Container|C4Component|C4Dynamic|requirementDiagram|block-beta|packet-beta|kanban|architecture-beta)\b/i;

const STREAMING_HEADER_PREFIX_RE = /^(?:flow(?:c(?:h(?:a(?:r)?)?)?)?|gra(?:p)?|seq(?:u(?:e(?:n(?:c(?:e(?:D(?:i(?:a(?:g(?:r(?:a)?)?)?)?)?)?)?)?)?)?)?)$/i;

/**
 * 解析 Mermaid 源码并返回可直接渲染 SVG 的布局模型。
 * 任何不支持类型、空输入或流式残缺语法都返回 `{ ok: false, reason }`，永不抛异常。
 */
export function parseMermaid(source: string): MermaidParseResult {
  const lines = preprocessLines(source);
  if (lines.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const header = lines[0];
  const body = lines.slice(1);

  const flowHeader = /^(?:flowchart|graph)(?:\s+(TD|TB|LR|RL|BT))?\s*;?$/i.exec(header);
  if (flowHeader) {
    const rawDir = (flowHeader[1] ?? 'TD').toUpperCase();
    const dir: FlowchartDirection =
      rawDir === 'TB' ? 'TD' : (rawDir as FlowchartDirection);
    return parseFlowchart(dir, body);
  }

  if (/^sequenceDiagram\s*;?$/i.test(header)) {
    return parseSequenceDiagram(body);
  }

  const unsupported = UNSUPPORTED_HEADER_RE.exec(header);
  if (unsupported) {
    return {
      ok: false,
      reason: 'unsupported',
      detectedType: unsupported[1],
    };
  }

  if (lines.length === 1 && STREAMING_HEADER_PREFIX_RE.test(header)) {
    return { ok: false, reason: 'streaming' };
  }

  return { ok: false, reason: 'syntax' };
}
