/**
 * SOP 静态校验与编排图校验/导出前端 API 客户端及流程解析工具。
 *
 * 后端来源：
 *  - `POST /api/sop/validate`（apps/admin-api/src/modules/sop/sop-validate.controller.ts）
 *  - `POST /api/orchestration-graphs/validate`（apps/admin-api/src/modules/orchestration/graph-tools/orchestration-graph-tools.controller.ts）
 *  - `GET /api/orchestration-graphs/:id/export`（apps/admin-api/src/modules/orchestration/graph-tools/orchestration-graph-tools.controller.ts）
 *
 * `client` 的 `baseURL` 已包含 `/api`，此处统一使用相对路径。
 * 遵循 `check-web-type-drift` 守卫：全部契约类型定义在 `components/visual-flow/`，
 * 本模块仅通过 `export type` 重导出，零新增顶层手写类型声明。
 */
import { client } from './client';
import type {
  ExportedGraphEdge,
  ExportedGraphMeta,
  ExportedGraphNode,
  FlowEdge,
  FlowNode,
  FlowNodeDiagnostic,
  FlowNodeKind,
  FlowNodeStatus,
  GraphValidationIssue,
  GraphValidationSummary,
  OrchestrationGraphExport,
  OrchestrationJoinPolicyValue,
  OrchestrationNodeTypeValue,
  ValidateGraphEdgeInput,
  ValidateGraphNodeInput,
  ValidateOrchestrationGraphPayload,
  ValidateOrchestrationGraphResult,
} from '../components/visual-flow/InteractiveFlowGraph';
import type {
  SopDiagnosticEntry,
  SopValidateParsedMeta,
  SopValidationErrorItem,
  SopValidationWarningItem,
  ValidateSopPayload,
  ValidateSopResult,
} from '../components/visual-flow/SopValidateDrawer';

export type {
  ExportedGraphEdge,
  ExportedGraphMeta,
  ExportedGraphNode,
  FlowEdge,
  FlowNode,
  FlowNodeDiagnostic,
  FlowNodeKind,
  FlowNodeStatus,
  GraphValidationIssue,
  GraphValidationSummary,
  OrchestrationGraphExport,
  OrchestrationJoinPolicyValue,
  OrchestrationNodeTypeValue,
  ValidateGraphEdgeInput,
  ValidateGraphNodeInput,
  ValidateOrchestrationGraphPayload,
  ValidateOrchestrationGraphResult,
  SopDiagnosticEntry,
  SopValidateParsedMeta,
  SopValidationErrorItem,
  SopValidationWarningItem,
  ValidateSopPayload,
  ValidateSopResult,
};

// ── HTTP API Functions ───────────────────────────────────────────────────────

/** 声明式 SOP 零副作用干跑静态校验（POST /api/sop/validate）。 */
export function validateSopMarkdown(
  payload: ValidateSopPayload,
  signal?: AbortSignal,
): Promise<ValidateSopResult> {
  return client.post<ValidateSopResult>(
    '/sop/validate',
    payload,
    signal ? { signal } : undefined,
  );
}

/** 编排图草稿只读干跑校验（POST /api/orchestration-graphs/validate）。 */
export function validateOrchestrationGraph(
  payload: ValidateOrchestrationGraphPayload,
  signal?: AbortSignal,
): Promise<ValidateOrchestrationGraphResult> {
  return client.post<ValidateOrchestrationGraphResult>(
    '/orchestration-graphs/validate',
    payload,
    signal ? { signal } : undefined,
  );
}

/** 导出声明式编排图 JSON（GET /api/orchestration-graphs/:id/export）。 */
export function exportOrchestrationGraph(
  graphId: string,
  signal?: AbortSignal,
): Promise<OrchestrationGraphExport> {
  return client.get<OrchestrationGraphExport>(
    `/orchestration-graphs/${encodeURIComponent(graphId)}/export`,
    signal ? { signal } : undefined,
  );
}

/** 按图 ID 导出并执行一次只读干跑校验（组合 export + validate 真实接口）。 */
export async function validateOrchestrationGraphById(
  graphId: string,
  signal?: AbortSignal,
): Promise<{
  exported: OrchestrationGraphExport;
  validation: ValidateOrchestrationGraphResult;
}> {
  const exported = await exportOrchestrationGraph(graphId, signal);
  const validation = await validateOrchestrationGraph(
    {
      name: exported.graph.name,
      version: exported.graph.version,
      spec: exported.graph.spec,
      inputSchema: exported.graph.inputSchema,
      nodes: exported.nodes,
      edges: exported.edges,
    },
    signal,
  );
  return { exported, validation };
}

// ── Lightweight Deterministic YAML Serializer for SOP Front-Matter Assembly ──

const YAML_RESERVED_RE =
  /^(?:true|false|null|yes|no|on|off|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|\.inf|-\.inf|\.nan)$/i;
const YAML_UNSAFE_CHARS_RE = /[:#{}[\],&*!|>'"%@`?\\]|[\r\n\t]/;
const YAML_SAFE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatYamlKey(key: string): string {
  return YAML_SAFE_KEY_RE.test(key) && !YAML_RESERVED_RE.test(key)
    ? key
    : JSON.stringify(key);
}

function formatYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  }
  const s = String(value);
  if (
    s.length === 0 ||
    s !== s.trim() ||
    s.startsWith('-') ||
    YAML_RESERVED_RE.test(s) ||
    YAML_UNSAFE_CHARS_RE.test(s)
  ) {
    return JSON.stringify(s);
  }
  return s;
}

function serializeYamlLines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}[]`];
    const lines: string[] = [];
    for (const item of value) {
      if (isPlainRecord(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          lines.push(`${indent}- {}`);
          continue;
        }
        entries.forEach(([k, v], idx) => {
          const prefix = idx === 0 ? `${indent}- ` : `${indent}  `;
          const keyStr = formatYamlKey(k);
          if (Array.isArray(v)) {
            if (v.length === 0) {
              lines.push(`${prefix}${keyStr}: []`);
            } else {
              lines.push(`${prefix}${keyStr}:`);
              lines.push(...serializeYamlLines(v, `${indent}    `));
            }
          } else if (isPlainRecord(v)) {
            const sub = Object.entries(v).filter(([, sv]) => sv !== undefined);
            if (sub.length === 0) {
              lines.push(`${prefix}${keyStr}: {}`);
            } else {
              lines.push(`${prefix}${keyStr}:`);
              lines.push(...serializeYamlLines(v, `${indent}    `));
            }
          } else {
            lines.push(`${prefix}${keyStr}: ${formatYamlScalar(v)}`);
          }
        });
      } else if (Array.isArray(item)) {
        lines.push(`${indent}-`);
        lines.push(...serializeYamlLines(item, `${indent}  `));
      } else {
        lines.push(`${indent}- ${formatYamlScalar(item)}`);
      }
    }
    return lines;
  }

  if (isPlainRecord(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return [`${indent}{}`];
    const lines: string[] = [];
    for (const [k, v] of entries) {
      const keyStr = formatYamlKey(k);
      if (Array.isArray(v)) {
        if (v.length === 0) {
          lines.push(`${indent}${keyStr}: []`);
        } else {
          lines.push(`${indent}${keyStr}:`);
          lines.push(...serializeYamlLines(v, `${indent}  `));
        }
      } else if (isPlainRecord(v)) {
        const sub = Object.entries(v).filter(([, sv]) => sv !== undefined);
        if (sub.length === 0) {
          lines.push(`${indent}${keyStr}: {}`);
        } else {
          lines.push(`${indent}${keyStr}:`);
          lines.push(...serializeYamlLines(v, `${indent}  `));
        }
      } else {
        lines.push(`${indent}${keyStr}: ${formatYamlScalar(v)}`);
      }
    }
    return lines;
  }

  return [`${indent}${formatYamlScalar(value)}`];
}

/** 将分拆的 frontMatterYaml / frontMatterJson 与 bodyMarkdown 组装为完整声明式 SOP Markdown。 */
export function assembleSopMarkdown(input: {
  frontMatterYaml?: string | null;
  frontMatterJson?: Record<string, unknown> | null;
  bodyMarkdown?: string | null;
}): string {
  const body = (input.bodyMarkdown ?? '').replace(/^\uFEFF/, '');
  const rawYaml = input.frontMatterYaml?.trim();
  const yamlBlock =
    rawYaml && rawYaml.length > 0
      ? rawYaml
      : input.frontMatterJson && Object.keys(input.frontMatterJson).length > 0
        ? serializeYamlLines(input.frontMatterJson, '').join('\n')
        : '';

  if (!yamlBlock) return body;
  if (!body.trim()) return `---\n${yamlBlock}\n---\n`;
  return `---\n${yamlBlock}\n---\n\n${body}`;
}

// ── Remediation Suggestion Catalog ───────────────────────────────────────────

export function getSopDiagnosticSuggestion(code: string, isZh = true): string {
  switch (code) {
    case 'SOP_CONTENT_EMPTY':
      return isZh
        ? '补充完整的 YAML front-matter（--- ... ---）与执行步骤正文后重新校验。'
        : 'Add a complete YAML front-matter block (--- ... ---) and step-by-step Markdown body, then re-validate.';
    case 'SOP_FRONTMATTER_MISSING':
      return isZh
        ? '在文档首行添加 --- 作为 YAML front-matter 起始分隔符，声明 target / capabilities / acceptance 等字段。'
        : 'Start line 1 with --- to open a YAML front-matter block defining target, capabilities, and acceptance.';
    case 'SOP_FRONTMATTER_UNCLOSED':
      return isZh
        ? '在 YAML front-matter 末尾补充独占一行的结束分隔符 ---，再编写正文。'
        : 'Add a closing --- fence on its own line after the YAML front-matter before the Markdown body.';
    case 'SOP_FRONTMATTER_YAML_INVALID':
      return isZh
        ? '检查标出行的缩进、冒号空格与引号闭合（含特殊字符的值请用双引号包裹）。'
        : 'Check indentation, colon spacing, and quotes near the reported line (quote strings with special characters).';
    case 'SOP_FRONTMATTER_SCHEMA_INVALID':
      return isZh
        ? '确认 front-matter 仅包含允许字段（target / capabilities / acceptance / constraints / clarification），且发布前至少包含 1 项 acceptance。'
        : 'Ensure front-matter uses only allowed keys (target, capabilities, acceptance, constraints, clarification) and includes at least one acceptance check.';
    case 'SOP_BODY_EMPTY':
      return isZh
        ? '在结束分隔符 --- 下方补充清晰的执行步骤、工具调用说明或人工审批节点。'
        : 'Add clear execution steps, tool instructions, or human approval checkpoints below the closing --- fence.';
    case 'SOP_SCAN_EXEC01':
    case 'SOP_SCAN_EXEC02':
      return isZh
        ? '移除 curl/wget 管道直接执行远程脚本或 base64 解码直入 shell 的指令，改为使用已审核脚本或显式仓库制品。'
        : 'Remove remote pipe-to-shell or decoded-payload execution commands; invoke reviewed local scripts or pinned artifacts instead.';
    case 'SOP_SCAN_EXFIL01':
      return isZh
        ? '避免在正文中将凭据或环境变量外发到未声明地址；若为合法集成，请将目标域名加入 constraints.allowedDomains。'
        : 'Avoid transmitting credentials or env dumps to undeclared endpoints; add legitimate domains to constraints.allowedDomains.';
    case 'SOP_SCAN_LURE01':
    case 'SOP_SCAN_LURE02':
      return isZh
        ? '复核触发安装/前置引导章节中的下载命令，移除不受信任脚本拉取或将其固化为白名单域名资产。'
        : 'Review download commands in setup/prerequisite sections and replace untrusted fetches with allowlisted assets.';
    case 'SOP_SCAN_NET01':
      return isZh
        ? '将正文引用的外部域名补充到 front-matter 的 constraints.allowedDomains 中以消除未声明网络访问告警。'
        : 'Declare external domains referenced in the body inside constraints.allowedDomains in front-matter.';
    case 'SOP_SCAN_SUPPRESS01':
      return isZh
        ? '为 sopscan:allow 抑制标记补充不少于 4 个字符的明确审计理由，否则抑制不会生效。'
        : 'Provide a clear audit reason (at least 4 characters) alongside sopscan:allow so the suppression is valid.';
    case 'SOP_SCAN_SUPPRESSED':
      return isZh
        ? '确认所有 sopscan:allow 显式抑制项均已通过安全复核且附带可追溯理由。'
        : 'Confirm all sopscan:allow suppressions have been security-reviewed with traceable justifications.';
    case 'SOP_CAPABILITY_NETWORK_UNDECLARED':
      return isZh
        ? '在 front-matter 的 capabilities 列表中补充 http 或 browser 能力声明。'
        : 'Add http or browser to the capabilities array in YAML front-matter.';
    case 'SOP_SLUG_INVALID':
      return isZh
        ? 'slug 仅允许小写字母、数字和连字符（例如 daily-report），且长度在 1 到 128 之间。'
        : 'Use lowercase letters, digits, and hyphens only for slug (e.g. daily-report), length 1 to 128.';
    case 'SOP_REMOTE_HASH_MISMATCH':
    case 'SOP_EXPECTED_HASH_MISMATCH':
      return isZh
        ? '当前内容与远端/期望哈希不一致，请先拉取最新 SOP 版本确认差异后再提交或发布。'
        : 'Content hash differs from remote/expected hash; fetch the latest SOP version and reconcile diffs before publishing.';
    case 'SOP_REMOTE_NOT_FOUND':
      return isZh
        ? '远端尚未找到该 slug 对应的已发布或可见 SOP；若为新建 SOP，可忽略此提示并正常保存草稿。'
        : 'No visible remote SOP found for this slug; safe to ignore when authoring a brand-new SOP.';
    case 'SOP_REMOTE_LOOKUP_FAILED':
      return isZh
        ? '远端哈希查询暂时不可用，静态校验结论依然有效，可稍后重试远端一致性比对。'
        : 'Remote hash lookup is temporarily unavailable; static validation remains valid — retry later to verify sync.';
    default:
      return isZh
        ? '根据错误码与源码行号检查对应 SOP 段落，修复后点击“重新校验”验证通过。'
        : 'Inspect the referenced SOP section and line number, apply the fix, and click Re-validate.';
  }
}

// ── SOP Markdown → Interactive Flow Graph Parser ─────────────────────────────

const FRONT_MATTER_OPEN_RE = /^---\s*$/;
const FRONT_MATTER_CLOSE_RE = /^(?:---|\.\.\.)\s*$/;
const CODE_FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const ORDERED_STEP_RE = /^\s*(\d+)[.)]\s+(.+)$/;

const APPROVAL_KW_RE =
  /审批|人工确认|人工复核|人工介入|批准|人工审批|闸门|approval|approve|human[\s-]?review|sign[\s-]?off|escalat/i;
const CONDITION_KW_RE =
  /条件|分支|判断|分流|如果|若.+则|回滚判断|branch|condition|decide|switch|\bif\b|\belse\b|otherwise|fallback/i;
const MERGE_KW_RE = /汇总|汇合|合并结果|归并|merge|aggregate|consolidat/i;
const EMPLOYEE_KW_RE =
  /数字员工|智能体|委派|协同|澄清|center-agent|employee|agent|delegate|clarif/i;
const WAIT_KW_RE = /等待|轮询|回调|休眠|webhook|wait|poll|sleep|timeout/i;
const END_KW_RE = /验收|完成确认|终态检查|acceptance|verify|verification/i;
const SCRIPT_KW_RE =
  /```|curl|wget|bash|sh\b|python|node\b|http|api|sql|cli|browser|脚本|命令|工具|调用|执行/i;

function splitSopSections(raw: string): {
  hasFrontMatter: boolean;
  unclosedFrontMatter: boolean;
  frontMatterEndLine: number;
  bodyStartLine: number;
  lines: string[];
} {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  if (lines.length === 0 || !FRONT_MATTER_OPEN_RE.test(lines[0])) {
    return {
      hasFrontMatter: false,
      unclosedFrontMatter: false,
      frontMatterEndLine: 1,
      bodyStartLine: 1,
      lines,
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (FRONT_MATTER_CLOSE_RE.test(lines[i])) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: true,
      frontMatterEndLine: Math.max(1, lines.length),
      bodyStartLine: lines.length + 1,
      lines,
    };
  }

  return {
    hasFrontMatter: true,
    unclosedFrontMatter: false,
    frontMatterEndLine: closingIdx + 1,
    bodyStartLine: closingIdx + 2,
    lines,
  };
}

function inferStepKind(title: string, excerpt: string): FlowNodeKind {
  const combined = `${title}\n${excerpt}`;
  if (APPROVAL_KW_RE.test(combined)) return 'approval';
  if (CONDITION_KW_RE.test(title)) return 'condition';
  if (MERGE_KW_RE.test(title)) return 'merge';
  if (WAIT_KW_RE.test(title)) return 'wait';
  if (END_KW_RE.test(title)) return 'end';
  if (EMPLOYEE_KW_RE.test(combined)) return 'employee';
  if (CONDITION_KW_RE.test(excerpt)) return 'condition';
  if (SCRIPT_KW_RE.test(combined)) return 'script';
  return 'sop';
}

function extractCodeFences(bodySlice: string[]): string[] {
  const langs: string[] = [];
  let inFence = false;
  for (const line of bodySlice) {
    const trimmed = line.trim();
    if (CODE_FENCE_RE.test(trimmed)) {
      if (!inFence) {
        const lang = trimmed.replace(/^(?:```|~~~)\s*/, '').split(/\s+/)[0];
        if (lang) langs.push(lang);
      }
      inFence = !inFence;
    }
  }
  return [...new Set(langs)];
}

function extractLineFromMessage(msg: string): number | undefined {
  const m = /第\s*(\d+)\s*行|\bline\s+(\d+)\b/i.exec(msg);
  if (!m) return undefined;
  const parsed = Number(m[1] ?? m[2]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

function isContractDiagnosticCode(code: string): boolean {
  return (
    code === 'SOP_CONTENT_EMPTY' ||
    code.startsWith('SOP_FRONTMATTER_') ||
    code.startsWith('SOP_CAPABILITY_') ||
    code.startsWith('SOP_REMOTE_') ||
    code.startsWith('SOP_EXPECTED_HASH_') ||
    code === 'SOP_SLUG_INVALID'
  );
}

/**
 * 将 SOP Markdown 与后端 `POST /api/sop/validate` 结果解析为交互式流程图节点/边与结构化诊断列表。
 * 保证任何错误/告警都会精准落到对应步骤节点（或前端契约节点），支持画布 ↔ 诊断列表双向定位。
 */
export function parseSopMarkdownToFlow(
  markdown: string,
  validation: ValidateSopResult | null,
  isZh = true,
): {
  nodes: FlowNode[];
  edges: FlowEdge[];
  diagnostics: SopDiagnosticEntry[];
} {
  const split = splitSopSections(markdown);
  const meta = validation?.parsedMeta ?? null;

  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];

  // Node 0: Front-Matter & Contract Entry Node
  const targetParts = [meta?.target?.application, meta?.target?.runtime].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
  const contractMeta: Record<string, string | number | boolean | null | undefined> = {};
  if (targetParts.length > 0) contractMeta.target = targetParts.join(' / ');
  if (meta?.capabilities && meta.capabilities.length > 0) {
    contractMeta.capabilities = meta.capabilities.join(', ');
  }
  if (meta?.allowedDomains && meta.allowedDomains.length > 0) {
    contractMeta.allowedDomains = meta.allowedDomains.join(', ');
  }
  if (meta?.maxDurationSec !== null && meta?.maxDurationSec !== undefined) {
    contractMeta.maxDurationSec = `${meta.maxDurationSec}s`;
  }
  if (meta?.clarification?.owner) {
    contractMeta.clarification = `${meta.clarification.owner}${
      meta.clarification.maxRounds ? ` (max ${meta.clarification.maxRounds})` : ''
    }`;
  }
  if (validation?.contentHash) {
    contractMeta.contentHash = validation.contentHash.slice(0, 12);
  }

  const contractNode: FlowNode = {
    id: 'sop-contract',
    label: isZh ? 'SOP 契约 / 触发入口' : 'SOP Contract / Entry',
    subtitle:
      targetParts.length > 0
        ? targetParts.join(' · ')
        : split.hasFrontMatter
          ? isZh
            ? 'YAML front-matter 声明'
            : 'YAML front-matter'
          : isZh
            ? '缺少 YAML front-matter'
            : 'Missing YAML front-matter',
    kind: 'start',
    lineStart: 1,
    lineEnd: split.frontMatterEndLine,
    meta: contractMeta,
    diagnostics: [],
  };
  nodes.push(contractNode);

  // Scan body lines outside code fences for headings and ordered steps.
  const headings: Array<{ level: number; title: string; line: number }> = [];
  const orderedItems: Array<{ num: string; title: string; line: number }> = [];
  let inFence = false;

  for (let lineNo = split.bodyStartLine; lineNo <= split.lines.length; lineNo += 1) {
    const rawLine = split.lines[lineNo - 1] ?? '';
    if (CODE_FENCE_RE.test(rawLine.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hMatch = HEADING_RE.exec(rawLine.trim());
    if (hMatch) {
      headings.push({
        level: hMatch[1].length,
        title: hMatch[2].trim(),
        line: lineNo,
      });
      continue;
    }
    const oMatch = ORDERED_STEP_RE.exec(rawLine);
    if (oMatch) {
      orderedItems.push({
        num: oMatch[1],
        title: oMatch[2].trim(),
        line: lineNo,
      });
    }
  }

  // Decide step anchors: prefer section headings (dropping lone H1 doc title if subheadings exist);
  // fall back to numbered steps when headings are absent or only wrap a single generic "Steps" section.
  let stepAnchors: Array<{ title: string; line: number }> = [];
  const subHeadings = headings.filter((h) => h.level >= 2);
  const candidateHeadings = subHeadings.length > 0 ? subHeadings : headings;

  if (
    candidateHeadings.length >= 2 ||
    (candidateHeadings.length === 1 && orderedItems.length < 2)
  ) {
    stepAnchors = candidateHeadings.map((h) => ({ title: h.title, line: h.line }));
  } else if (orderedItems.length > 0) {
    stepAnchors = orderedItems.map((o) => ({
      title: `${o.num}. ${o.title}`,
      line: o.line,
    }));
  }

  const bodyStepNodes: FlowNode[] = [];
  const totalLines = Math.max(split.bodyStartLine, split.lines.length);

  if (stepAnchors.length > 0) {
    stepAnchors.forEach((anchor, idx) => {
      const nextAnchor = stepAnchors[idx + 1];
      const lineStart = anchor.line;
      const lineEnd = nextAnchor ? Math.max(lineStart, nextAnchor.line - 1) : totalLines;
      const slice = split.lines.slice(lineStart - 1, lineEnd);
      const excerptLines = slice
        .slice(1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !CODE_FENCE_RE.test(l));
      const excerpt = excerptLines.slice(0, 3).join('\n');
      const codeLangs = extractCodeFences(slice);
      const kind = inferStepKind(anchor.title, slice.join('\n'));
      const cleanLabel = anchor.title.replace(/^[\d一二三四五六七八九十]+[.)、\s]+/, '').trim() || anchor.title;

      const stepNode: FlowNode = {
        id: `sop-step-${idx + 1}`,
        label: cleanLabel,
        subtitle:
          codeLangs.length > 0
            ? isZh
              ? `第 ${lineStart} 行 · 工具 ${codeLangs.join('/')}`
              : `Line ${lineStart} · ${codeLangs.join('/')}`
            : isZh
              ? `第 ${lineStart} - ${lineEnd} 行`
              : `Lines ${lineStart}-${lineEnd}`,
        kind,
        lineStart,
        lineEnd,
        description: excerpt || undefined,
        config:
          codeLangs.length > 0
            ? { codeBlocks: codeLangs, lineRange: `L${lineStart}-L${lineEnd}` }
            : { lineRange: `L${lineStart}-L${lineEnd}` },
        diagnostics: [],
      };
      bodyStepNodes.push(stepNode);
    });
  } else {
    const bodyText = split.lines.slice(split.bodyStartLine - 1).join('\n').trim();
    const bodyNode: FlowNode = {
      id: 'sop-body',
      label: isZh ? 'SOP 执行正文' : 'SOP Execution Body',
      subtitle: bodyText
        ? isZh
          ? `第 ${split.bodyStartLine} - ${totalLines} 行`
          : `Lines ${split.bodyStartLine}-${totalLines}`
        : isZh
          ? '正文内容为空'
          : 'Empty body content',
      kind: bodyText ? inferStepKind('', bodyText) : 'sop',
      lineStart: Math.min(split.bodyStartLine, totalLines),
      lineEnd: totalLines,
      description: bodyText ? bodyText.slice(0, 180) : undefined,
      diagnostics: [],
    };
    bodyStepNodes.push(bodyNode);
  }

  for (const stepNode of bodyStepNodes) {
    nodes.push(stepNode);
  }

  // Optional Acceptance Terminal Node when acceptance items are declared and not already an end node.
  const hasEndStep = bodyStepNodes.some((n) => n.kind === 'end');
  if (meta && meta.acceptanceCount > 0 && !hasEndStep) {
    nodes.push({
      id: 'sop-acceptance',
      label: isZh ? '验收门禁' : 'Acceptance Gate',
      subtitle: isZh
        ? `${meta.acceptanceCount} 项发布验收项`
        : `${meta.acceptanceCount} acceptance check(s)`,
      kind: 'end',
      meta: { acceptanceCount: meta.acceptanceCount },
      diagnostics: [],
    });
  }

  // Connect sequential edges (labeling condition/approval transitions cleanly).
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const src = nodes[i];
    const dst = nodes[i + 1];
    let edgeLabel: string | undefined;
    if (src.kind === 'approval') {
      edgeLabel = isZh ? '审批通过' : 'Approved';
    } else if (src.kind === 'condition') {
      edgeLabel = isZh ? '条件满足' : 'Match';
    }
    edges.push({
      id: `edge-${src.id}-${dst.id}`,
      source: src.id,
      target: dst.id,
      label: edgeLabel,
      dashed: src.kind === 'approval' || src.kind === 'condition',
    });
  }

  // Attach validation errors & warnings onto the exact responsible nodes.
  const diagnostics: SopDiagnosticEntry[] = [];
  const findTargetNode = (code: string, line?: number): FlowNode => {
    if (isContractDiagnosticCode(code)) return contractNode;
    if (code === 'SOP_BODY_EMPTY') return bodyStepNodes[0] ?? contractNode;

    if (line !== undefined) {
      if (line <= split.frontMatterEndLine && split.hasFrontMatter) {
        return contractNode;
      }
      const exact = bodyStepNodes.find(
        (n) =>
          n.lineStart !== undefined &&
          n.lineEnd !== undefined &&
          line >= n.lineStart &&
          line <= n.lineEnd,
      );
      if (exact) return exact;

      // Nearest step by line distance
      let best = bodyStepNodes[0] ?? contractNode;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const candidate of bodyStepNodes) {
        const start = candidate.lineStart ?? split.bodyStartLine;
        const dist = Math.abs(start - line);
        if (dist < bestDist) {
          bestDist = dist;
          best = candidate;
        }
      }
      return best;
    }

    return bodyStepNodes[0] ?? contractNode;
  };

  if (validation) {
    validation.errors.forEach((err, idx) => {
      const resolvedLine = err.line ?? extractLineFromMessage(err.message);
      const targetNode = findTargetNode(err.code, resolvedLine);
      const suggestion = getSopDiagnosticSuggestion(err.code, isZh);
      const id = `err-${idx}-${err.code}`;
      diagnostics.push({
        id,
        severity: 'error',
        code: err.code,
        message: err.message,
        line: resolvedLine,
        nodeId: targetNode.id,
        nodeLabel: targetNode.label,
        suggestion,
      });
      targetNode.diagnostics = [
        ...(targetNode.diagnostics ?? []),
        {
          id,
          severity: 'error',
          code: err.code,
          message: err.message,
          line: resolvedLine,
          suggestion,
        },
      ];
    });

    validation.warnings.forEach((warn, idx) => {
      const resolvedLine = extractLineFromMessage(warn.message);
      const targetNode = findTargetNode(warn.code, resolvedLine);
      const suggestion = getSopDiagnosticSuggestion(warn.code, isZh);
      const id = `warn-${idx}-${warn.code}`;
      diagnostics.push({
        id,
        severity: 'warning',
        code: warn.code,
        message: warn.message,
        line: resolvedLine,
        nodeId: targetNode.id,
        nodeLabel: targetNode.label,
        suggestion,
      });
      targetNode.diagnostics = [
        ...(targetNode.diagnostics ?? []),
        {
          id,
          severity: 'warning',
          code: warn.code,
          message: warn.message,
          line: resolvedLine,
          suggestion,
        },
      ];
    });

    // Derive node visual status from attached diagnostics.
    for (const node of nodes) {
      const nodeDiags = node.diagnostics ?? [];
      if (nodeDiags.some((d) => d.severity === 'error')) {
        node.status = 'failed';
      } else if (nodeDiags.some((d) => d.severity === 'warning')) {
        node.status = 'warning';
      } else {
        node.status = 'succeeded';
      }
    }
  }

  return { nodes, edges, diagnostics };
}

// ── Validation Report Formatter (for One-Click Copy) ─────────────────────────

export function formatSopValidationReport(params: {
  title?: string;
  slug?: string;
  result: ValidateSopResult;
  diagnostics: readonly SopDiagnosticEntry[];
  isZh?: boolean;
}): string {
  const { title, slug, result, diagnostics, isZh = true } = params;
  const lines: string[] = [];
  const statusText = result.valid
    ? result.warnings.length > 0
      ? isZh
        ? '通过（含告警）'
        : 'PASSED (with warnings)'
      : isZh
        ? '通过'
        : 'PASSED'
    : isZh
      ? '未通过（存在阻断错误）'
      : 'FAILED (blocking errors)';

  lines.push(isZh ? '# SOP 静态校验报告' : '# SOP Static Validation Report');
  if (title) lines.push(`${isZh ? '- 标题' : '- Title'}: ${title}`);
  if (slug) lines.push(`- Slug: ${slug}`);
  lines.push(`${isZh ? '- 校验结论' : '- Status'}: ${statusText}`);
  lines.push(
    `${isZh ? '- 统计' : '- Summary'}: ${result.errors.length} ${isZh ? '错误' : 'error(s)'}, ${result.warnings.length} ${isZh ? '告警' : 'warning(s)'}`,
  );
  if (result.contentHash) {
    lines.push(`- ContentHash: ${result.contentHash}`);
  }
  if (result.matchesRemoteHash !== undefined) {
    lines.push(`- MatchesRemoteHash: ${String(result.matchesRemoteHash)}`);
  }
  if (result.parsedMeta) {
    lines.push(
      `- Capabilities: ${result.parsedMeta.capabilities.length > 0 ? result.parsedMeta.capabilities.join(', ') : 'none'}`,
    );
    lines.push(`- AcceptanceCount: ${result.parsedMeta.acceptanceCount}`);
    lines.push(`- ScanSummary: ${result.parsedMeta.scanSummary}`);
  }

  if (diagnostics.length > 0) {
    lines.push('');
    lines.push(isZh ? '## 诊断明细' : '## Diagnostics');
    for (const item of diagnostics) {
      const sev = item.severity === 'error' ? 'ERROR' : 'WARN';
      const loc = item.line !== undefined ? ` (L${item.line})` : '';
      lines.push(`- [${sev}] [${item.code}]${loc} [${item.nodeLabel}] ${item.message}`);
      lines.push(`  ${isZh ? '建议' : 'Fix'}: ${item.suggestion}`);
    }
  }

  return lines.join('\n');
}

// ── Orchestration Graph Export → InteractiveFlowGraph Adapter ────────────────

export function mapOrchestrationNodeTypeToFlowKind(nodeType: string): FlowNodeKind {
  switch (nodeType) {
    case 'script':
      return 'script';
    case 'sop':
      return 'sop';
    case 'agent_run':
      return 'agent';
    case 'employee_node':
      return 'employee';
    case 'human_approval':
      return 'approval';
    case 'wait_event':
      return 'wait';
    case 'merge_decision':
      return 'merge';
    default:
      return 'task';
  }
}

function summarizeEdgeCondition(condition: Record<string, unknown> | undefined): string | undefined {
  if (!condition) return undefined;
  const entries = Object.entries(condition);
  if (entries.length === 0) return undefined;
  return entries
    .map(([k, v]) => `${k}=${typeof v === 'object' && v !== null ? '[obj]' : String(v)}`)
    .join(' ');
}

/**
 * 将后端 `GET /api/orchestration-graphs/:id/export` 导出文档（可选叠加干跑校验结果与运行态状态）
 * 转换为 `<InteractiveFlowGraph />` 可直接消费的 `nodes` 与 `edges`。
 */
export function buildFlowGraphFromOrchestrationExport(
  exported: OrchestrationGraphExport,
  validation?: ValidateOrchestrationGraphResult | null,
  nodeStates?: Record<string, FlowNodeStatus>,
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const diagsByNodeIndex = new Map<number, FlowNodeDiagnostic[]>();

  const collectIssues = (
    issues: readonly GraphValidationIssue[] | undefined,
    severity: 'error' | 'warning',
  ) => {
    if (!issues) return;
    for (const issue of issues) {
      const m = /^nodes\[(\d+)\]/.exec(issue.path);
      if (!m) continue;
      const idx = Number(m[1]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= exported.nodes.length) continue;
      const list = diagsByNodeIndex.get(idx) ?? [];
      list.push({
        severity,
        code: issue.code,
        message: `${issue.path}: ${issue.message}`,
      });
      diagsByNodeIndex.set(idx, list);
    }
  };

  collectIssues(validation?.errors, 'error');
  collectIssues(validation?.warnings, 'warning');

  const nodes: FlowNode[] = exported.nodes.map((node, idx) => {
    const diagnostics = diagsByNodeIndex.get(idx) ?? [];
    const runtimeStatus = nodeStates?.[node.nodeKey];
    const hasErr = diagnostics.some((d) => d.severity === 'error');
    const hasWarn = diagnostics.some((d) => d.severity === 'warning');
    const status: FlowNodeStatus | undefined = hasErr
      ? 'failed'
      : hasWarn && runtimeStatus !== 'failed'
        ? 'warning'
        : runtimeStatus;

    const meta: Record<string, string | number | boolean | null | undefined> = {
      nodeKey: node.nodeKey,
      maxAttempts: node.maxAttempts,
    };
    if (node.joinPolicy) meta.joinPolicy = node.joinPolicy;
    if (node.slaMs !== null) meta.slaMs = `${node.slaMs}ms`;

    return {
      id: node.nodeKey,
      label: node.nodeKey,
      subtitle: node.joinPolicy ? `${node.nodeType} · join:${node.joinPolicy}` : node.nodeType,
      kind: mapOrchestrationNodeTypeToFlowKind(node.nodeType),
      status,
      config: node.config,
      meta,
      diagnostics,
    };
  });

  const edges: FlowEdge[] = exported.edges.map((edge, idx) => {
    const targetStatus = nodeStates?.[edge.toNodeKey];
    const sourceStatus = nodeStates?.[edge.fromNodeKey];
    const isRunning = targetStatus === 'running' || (sourceStatus === 'running' && targetStatus === 'pending');
    return {
      id: `orch-edge-${idx}-${edge.fromNodeKey}-${edge.toNodeKey}`,
      source: edge.fromNodeKey,
      target: edge.toNodeKey,
      branchKey: edge.branchKey,
      condition: summarizeEdgeCondition(edge.condition),
      animated: isRunning,
      status: targetStatus,
    };
  });

  return { nodes, edges };
}
