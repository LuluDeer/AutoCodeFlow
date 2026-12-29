/**
 * 首轮预检回合（Round8 只读 → Round9 增补 grep / edit）：在 plan 之前让 LLM
 * 先看清工作区（list / read_file / grep），并允许它对已读文件做**精确片段**修改
 * （edit），避免整文件重写带来的截断与漂移。
 *
 * 纪律：
 * - 路径校验完全交给 workspace.ts 的 containment（list / read / write 三道闸）；
 * - grep 只搜 listWorkspaceFiles 返回的文件，>2MB 跳过、每文件 ≤20 命中、总 ≤100；
 * - edit 要求 oldString 在全文恰好出现 1 次，写盘走 agent/workspace.ts 的
 *   writeWorkspaceFile（带 containment），每次写成功即记入 editedPaths；
 * - 工具结果经 runner.ts 的 sanitizeToolText 脱敏 + 截断后再回喂 LLM；
 * - context 累计上限 20KB，超出截断并打标记；末尾追加「不要重发 editedPaths」提示；
 * - 非法工具/路径/正则/写盘失败只回喂错误让 LLM 自纠，不抛断主链；AbortSignal 全程生效。
 * 纯 Node 实现，不依赖 Electron，selftest 可直跑。
 */
import { extractJsonObject, type LlmClient } from '../agent/runtime';
import { isSensitiveWorkspacePath, writeWorkspaceFile } from '../agent/workspace';
import { sanitizeToolText } from './runner';
import {
  createReadFileStateSession,
  readFileStateMatches,
  type ReadFileStateSession,
} from './read-file-state';
import {
  evaluateShellCommandPolicy,
  extractVerifiedCwdFromOutput,
  wrapCommandWithPwdSentinel,
  type ShellPolicyCode,
  type ShellPolicyEvaluation,
  type VerifiedCwdResult,
} from './shell-ast-policy';
import { listWorkspaceFiles, readWorkspaceFile } from './workspace';

/** 预检系统提示词的辨识标记（selftest 用它区分预检回合与主 plan 回合）。 */
export const PREFLIGHT_TAG = 'READONLY_WORKSPACE_PREFLIGHT';

/** 预检步骤的 tool 名，runner 落 step 时用它。 */
export const LOCAL_TOOL_PREFLIGHT = 'local.preflight';

/** 严格 JSON 工具协议：list / read_file / grep / edit / done。 */
export const PREFLIGHT_SYSTEM_PROMPT = [
  `${PREFLIGHT_TAG}：你是本地工作区的预检助手。`,
  '目标：先看清工作区里已有什么，再只改必要片段；不要凭记忆整文件重写。',
  '每一轮只输出一个严格 JSON 对象：不要 Markdown 栅栏、不要解释、不要多余文字。',
  '  {"tool":"list","args":{}}',
  '  {"tool":"read_file","args":{"path":"相对/路径/文件"}}',
  '  {"tool":"grep","args":{"pattern":"子串或正则","path":"可选：只搜这一个文件"}}',
  '  {"tool":"edit","args":{"path":"相对/路径/文件","oldString":"唯一原文片段","newString":"替换后的片段"}}',
  '  {"tool":"done"}',
  '规则：path 必须是工作区内的相对路径（/ 分隔），不得绝对、不得含 ..；不得编造文件名——先 list 再 read_file/grep。',
  '敏感路径（.git/、.acf/、.env 与 .env.*、已知凭据文件）受只读遮罩保护：list/grep/read_file 不返回其内容，edit 一律拒绝；普通隐藏文件（如 .gitignore、.github/config.yml）不受影响。',
  'grep 的 pattern 限 1-200 字符，按行返回 相对路径:行号:行文本；结果进上下文。',
  'edit 只改必要片段：oldString 必须在全文中**恰好出现 1 次**（0 次或多次都会回喂错误让你重选片段），oldString/newString 各 ≤8KB。',
  'edit 写盘成功后该文件会记入上下文末尾的「已由 edit 工具直接修改」清单，后续规划不要在 files 数组里重发这些文件。',
  '看够了就输出 {"tool":"done"}。',
].join('\n');

/** context 累计上限（字节≈字符，UTF-8 下按字符计足够保守）。 */
const CONTEXT_CAP = 20 * 1024;
const TRUNC_MARK = '\n[预检上下文已截断：超过 20KB 上限]';
const DEFAULT_MAX_TURNS = 4;

/** grep / edit 的硬上限。 */
const GREP_PATTERN_MAX = 200;
const GREP_FILE_MAX_BYTES = 2 * 1024 * 1024;
const GREP_PER_FILE_MAX = 20;
const GREP_TOTAL_MAX = 100;
const EDIT_STRING_MAX = 8 * 1024;
/** diff 片段入 step 前的长度上限（2KB ≈ 2048 字符）。 */
const CHANGE_MAX = 2 * 1024;

/** 敏感路径只读遮罩的统一拒绝文案（不回显任何文件内容）。 */
const SENSITIVE_READ_MESSAGE = '读取失败：敏感路径（.git / .acf / .env / 凭据文件）受只读遮罩保护，禁止读取内容';
const SENSITIVE_GREP_MESSAGE = 'grep 失败：敏感路径受只读遮罩保护，禁止检索内容';
const SENSITIVE_EDIT_MESSAGE = 'edit 失败：敏感路径受只读遮罩保护，禁止修改';

export interface PreflightEditApprovalArgs {
  path?: unknown;
  oldString?: unknown;
  newString?: unknown;
}

export interface PreflightShellPolicyDecision {
  allowed: boolean;
  readOnly: boolean;
  destructive: boolean;
  code: ShellPolicyCode;
  reason: string;
  evaluation: ShellPolicyEvaluation;
}

export interface PreflightShellPolicyAlert {
  code: ShellPolicyCode;
  destructive: boolean;
  reason: string;
}

export interface PreflightReadStateAlert {
  path: string;
  kind: 'changed' | 'cap_exceeded';
  tool: 'read_file' | 'grep' | 'edit';
  turn: number;
}

/**
 * Fail-closed AST policy gate for read-only shell inspection commands in preflight.
 * Any non-read-only, unparseable, or destructive command evaluates to `allowed: false`
 * while preserving the `destructive` signal for caller telemetry / escalation.
 */
export function evaluatePreflightShellCommand(command: unknown): PreflightShellPolicyDecision {
  const raw = typeof command === 'string' ? command : '';
  const evaluation = evaluateShellCommandPolicy(raw);
  const allowed = evaluation.readOnly === true && evaluation.destructive === false;
  return {
    allowed,
    readOnly: evaluation.readOnly,
    destructive: evaluation.destructive,
    code: evaluation.code,
    reason: evaluation.reason,
    evaluation,
  };
}

/** Wraps a POSIX command with the persistent `pwd -P` sentinel for containment verification. */
export function wrapPreflightShellCommand(command: string): string {
  return wrapCommandWithPwdSentinel(command);
}

/** Verifies captured `pwd -P` sentinel output stays strictly inside `workspaceRoot`. */
export function verifyPreflightShellCwd(
  stdout: string,
  workspaceRoot: string,
): VerifiedCwdResult {
  return extractVerifiedCwdFromOutput(stdout, workspaceRoot);
}

export interface PreflightOptions {
  llm: LlmClient;
  root: string;
  files: string[];
  maxTurns?: number;
  signal?: AbortSignal;
  /** 是否允许 edit 直接写盘；默认 false（fail-closed），仅由调用方在权限模式允许或经审批后显式放开。 */
  allowEdit?: boolean;
  /** 允许 edit 时可选的写前审批门：返回 true 才执行 editWorkspace，否则拒绝落盘并回喂错误。 */
  approveEdit?: (args: PreflightEditApprovalArgs) => Promise<boolean>;
  /**
   * 可选只读 shell 执行器：仅在命令通过 `evaluateShellCommandPolicy` 且 `readOnly === true`
   * 且 `destructive === false` 时才调用；默认未注入（fail-closed，拒绝所有 shell 调用）。
   */
  runReadOnlyShell?: (input: {
    command: string;
    rawCommand: string;
    cwd: string;
  }) => Promise<string>;
  /** 是否在 POSIX 平台下自动套用 `pwd -P` 哨兵并校验工作目录 containment（默认 true）。 */
  usePwdSentinel?: boolean;
  /** 可选注入已读文件状态会话（测试用）；未注入时每次 runPreflight 独立创建，结束时统一 dispose。 */
  readFileState?: ReadFileStateSession;
}

export interface PreflightResult {
  /** 累积的工作区事实文本（末尾含 edit 文件的覆盖告警），供追加进 sop.bodyMarkdown。 */
  context: string;
  /** 实际执行的工具次数（list / read_file / grep / edit，不含 done）。 */
  toolCalls: number;
  /** 成功 read_file 的文件数，供 summary「读取了 N 个文件」。 */
  readFiles: number;
  /** 经 edit 直接写盘的相对路径（去重），runner 用它仲裁 files 覆盖冲突。 */
  editedPaths: string[];
  /** 每次成功 edit 的替换片段（保序）；失败不记。runner 逐条写入 tool step 的 toolPart.change。 */
  changes?: ToolChange[];
  /** 预检阶段被 AST 策略拒绝的 shell 命令告警（含 destructive 信号）；未触发时省略。 */
  shellPolicyAlerts?: PreflightShellPolicyAlert[];
  /** 已读文件状态拒绝/降级告警（外部改动或达到上限）；未触发时省略。 */
  readStateAlerts?: PreflightReadStateAlert[];
  error?: string;
  truncated?: boolean;
}

/** 单处替换的结构化 diff；before/after 经 sanitizeToolText 脱敏、各 ≤2KB。 */
type ToolChange = { path: string; before: string; after: string };

interface ToolCall {
  tool: 'list' | 'read_file' | 'grep' | 'edit' | 'shell' | 'done';
  path?: unknown;
  pattern?: unknown;
  oldString?: unknown;
  newString?: unknown;
  command?: unknown;
}

function asArgs(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null;
}

function parseToolCall(text: string): ToolCall | null {
  const obj = extractJsonObject(text);
  if (!obj) return null;
  if (obj.tool === 'done') return { tool: 'done' };
  if (obj.tool === 'list') return { tool: 'list' };
  if (obj.tool === 'read_file') {
    return { tool: 'read_file', path: asArgs(obj.args)?.path };
  }
  if (obj.tool === 'grep') {
    const args = asArgs(obj.args);
    return { tool: 'grep', pattern: args?.pattern, path: args?.path };
  }
  if (obj.tool === 'edit') {
    const args = asArgs(obj.args);
    return {
      tool: 'edit',
      path: args?.path,
      oldString: args?.oldString,
      newString: args?.newString,
    };
  }
  if (obj.tool === 'shell') {
    const args = asArgs(obj.args);
    return {
      tool: 'shell',
      command: args?.command,
    };
  }
  return null;
}

/** workspace 抛出的英文错误翻成中文自纠提示（避开脱敏器的 path/file 关键字）。 */
function friendlyReadError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/traversal|absolute|escapes/.test(raw)) return '读取失败：路径越界，只接受工作区内相对路径（禁止 .. 与绝对路径）';
  if (/symbolic link/.test(raw)) return '读取失败：不允许读取符号链接';
  if (/too large/.test(raw)) return '读取失败：文件超过读取上限';
  if (/not found/.test(raw)) return '读取失败：文件不存在，请先 list 确认文件名，不要编造';
  return `读取失败：${raw.slice(0, 160)}`;
}

/** 未通过只读遮罩的敏感路径返回拒绝文案；非敏感路径返回 null。 */
function sensitiveDenial(pathArg: unknown, message: string): string | null {
  return typeof pathArg === 'string' && isSensitiveWorkspacePath(pathArg) ? message : null;
}

/**
 * shell 命令是否引用明确敏感路径（token 级别检查，含 `.env*` / `*.pem` 这类通配前缀）。
 * 只读 AST 已放行 `cat .env` 之类命令，因此这里再补一道只读遮罩。
 */
function commandMentionsSensitivePath(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  const tokens = command.split(/[\s;&|<>()`'"]+/).filter((token) => token.length > 0);
  for (const token of tokens) {
    if (token.startsWith('-')) continue;
    const cleaned = token.replace(/^\.\//, '');
    if (isSensitiveWorkspacePath(cleaned)) return true;
    const wildcardAt = cleaned.search(/[*?[]/);
    if (wildcardAt > 0) {
      const prefix = cleaned.slice(0, wildcardAt).replace(/\/+$/, '');
      if (prefix && isSensitiveWorkspacePath(prefix)) return true;
    } else if (wildcardAt === 0) {
      // `*.pem` / `*.key` 这类后缀型通配：按扩展名命中敏感凭据文件。
      if (isSensitiveWorkspacePath(`probe${cleaned}`)) return true;
    }
  }
  return false;
}

/** 全文字串出现次数（非重叠计数，与 String.replace 的语义一致）。 */
function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    count += 1;
    at += needle.length;
  }
  return count;
}

/** 纯文本子串 / 正则逐行搜索；任何失败只回文本，不抛断主链。 */
function grepWorkspace(
  root: string,
  pattern: unknown,
  onlyPath: unknown,
  readState: ReadFileStateSession,
  turn: number,
  readStateAlerts: PreflightReadStateAlert[],
): string {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > GREP_PATTERN_MAX) {
    return `grep 失败：pattern 必须是 1-${GREP_PATTERN_MAX} 字符的子串或正则`;
  }
  if (typeof onlyPath === 'string' && isSensitiveWorkspacePath(onlyPath)) {
    return SENSITIVE_GREP_MESSAGE;
  }
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'g');
  } catch (err) {
    const why = err instanceof Error ? err.message.slice(0, 120) : 'invalid pattern';
    return `grep 失败：非法正则（${why}）`;
  }

  let files = listWorkspaceFiles(root).filter((file) => !isSensitiveWorkspacePath(file));
  if (onlyPath !== undefined && onlyPath !== null) {
    if (typeof onlyPath !== 'string') return 'grep 失败：可选 path 必须是工作区内文件相对路径';
    try {
      const target = readWorkspaceFile(root, onlyPath, GREP_FILE_MAX_BYTES);
      const prior = readState.get(target.path);
      if (prior && !readFileStateMatches(prior, target.content)) {
        readStateAlerts.push({ path: target.path, kind: 'changed', tool: 'grep', turn });
        return `grep 失败：${target.path} 自上次读取后已被外部改动，已读证据已锁定，拒绝基于旧快照检索（fail-closed）`;
      }
      if (files.includes(target.path)) {
        files = files.filter((f) => f === target.path);
      } else if (target.path.split('/').some((segment) => segment.startsWith('.'))) {
        // 显式指定的非敏感隐藏文件（如 .gitignore / .github/config.yml）不被默认扫描口径遮蔽。
        files = [target.path];
      } else {
        files = files.filter((f) => f === target.path);
      }
    } catch (err) {
      return `grep 失败：${friendlyReadError(err)}`;
    }
  }

  const hits: string[] = [];
  let total = 0;
  let skippedChanged = 0;
  for (const file of files) {
    if (total >= GREP_TOTAL_MAX) break;
    let read: ReturnType<typeof readWorkspaceFile>;
    try {
      read = readWorkspaceFile(root, file, GREP_FILE_MAX_BYTES);
    } catch {
      continue; // 单个竞态/超长文件不拖垮整轮
    }
    const prior = readState.get(read.path);
    if (prior && !readFileStateMatches(prior, read.content)) {
      skippedChanged += 1;
      readStateAlerts.push({ path: read.path, kind: 'changed', tool: 'grep', turn });
      continue; // 外部改动过的文件不再注入任何行，避免证据污染
    }
    const lines = read.content.split(/\r?\n/);
    let perFile = 0;
    for (let i = 0; i < lines.length && perFile < GREP_PER_FILE_MAX && total < GREP_TOTAL_MAX; i += 1) {
      re.lastIndex = 0;
      if (!re.test(lines[i])) continue;
      hits.push(`${file}:${i + 1}:${lines[i].slice(0, 300)}`);
      perFile += 1;
      total += 1;
    }
  }
  if (hits.length === 0) {
    const skippedNote = skippedChanged > 0
      ? `；另有 ${skippedChanged} 个文件自上次读取后发生外部改动，已跳过（已读证据已锁定）`
      : '';
    return `grep 无匹配：pattern="${pattern.slice(0, 60)}"，已搜 ${files.length} 个文件${skippedNote}。`;
  }
  const cap = total >= GREP_TOTAL_MAX ? `（已达总命中上限 ${GREP_TOTAL_MAX}）` : '';
  const skippedNote = skippedChanged > 0
    ? `\n（已跳过 ${skippedChanged} 个自上次读取后发生外部改动的文件，已读证据已锁定）`
    : '';
  return `grep 命中 ${hits.length} 处${cap}，格式 相对路径:行号:行文本\n${hits.join('\n')}${skippedNote}`;
}

/** 精确片段替换：唯一性断言 + containment 写盘；失败全部回文本。 */
function editWorkspace(
  root: string,
  pathArg: unknown,
  oldString: unknown,
  newString: unknown,
  editedPaths: string[],
  changes: ToolChange[],
  readState: ReadFileStateSession,
  turn: number,
  readStateAlerts: PreflightReadStateAlert[],
): string {
  if (typeof pathArg !== 'string' || typeof oldString !== 'string' || typeof newString !== 'string') {
    return 'edit 失败：args 需要 path / oldString / newString 三个字符串';
  }
  if (isSensitiveWorkspacePath(pathArg)) return SENSITIVE_EDIT_MESSAGE;
  if (oldString.length === 0 || oldString.length > EDIT_STRING_MAX || newString.length > EDIT_STRING_MAX) {
    return `edit 失败：oldString 不得为空，oldString/newString 各 ≤${EDIT_STRING_MAX} 字符`;
  }
  let read: ReturnType<typeof readWorkspaceFile>;
  try {
    read = readWorkspaceFile(root, pathArg);
  } catch (err) {
    return friendlyReadError(err).replace(/^读取失败/, 'edit 失败');
  }
  const prior = readState.get(read.path);
  if (prior && !readFileStateMatches(prior, read.content)) {
    readStateAlerts.push({ path: read.path, kind: 'changed', tool: 'edit', turn });
    return `edit 失败：${read.path} 自上次读取后已被外部改动，已读证据已锁定，拒绝基于旧快照修改（fail-closed）`;
  }
  const count = countOccurrences(read.content, oldString);
  if (count === 0) {
    return 'edit 失败：oldString 未在文件中出现（0 次），请先用 grep/read_file 核对原文片段';
  }
  if (count > 1) {
    return `edit 失败：oldString 出现 ${count} 次（要求恰好 1 次），请把上下文加长到唯一`;
  }
  const nextContent = read.content.replace(oldString, newString);
  const written = writeWorkspaceFile(root, read.path, nextContent);
  if (!written.ok) {
    return `edit 写盘失败：${written.error.slice(0, 160)}；文件未改动`;
  }
  readState.recordSelfWrite(read.path, nextContent, turn);
  if (!editedPaths.includes(read.path)) editedPaths.push(read.path);
  // 只有写盘成功这一步才记结构化 diff；任何失败分支都已在上面 return，不产生 change。
  changes.push({
    path: read.path,
    before: sanitizeToolText(oldString, CHANGE_MAX),
    after: sanitizeToolText(newString, CHANGE_MAX),
  });
  return `edit 成功：${read.path} 替换 1 处（原文 ${oldString.length} 字符 → ${newString.length} 字符）`;
}

/** 末尾覆盖告警：让 base.plan 的 LLM 知道这些文件不要出现在 files 数组。 */
function editedNotice(paths: string[]): string {
  if (paths.length === 0) return '';
  const shown = paths.slice(0, 20).map((p) => p.slice(0, 200));
  const extra = paths.length > shown.length ? ' 等' : '';
  return `\n以下文件已由 edit 工具直接修改，规划时 files 数组不要再包含这些文件（否则会覆盖）：${shown.join(', ')}${extra}`;
}

/**
 * 轻量 chat 循环：LLM 出工具调用 → workspace 执行 → 脱敏截断回喂 → 直到 done / maxTurns。
 * 任何异常都收敛进 result.error 返回，不向上抛断主链。
 */
export async function runPreflight(options: PreflightOptions): Promise<PreflightResult> {
  const { llm, root, files, signal } = options;
  const allowEdit = options.allowEdit === true;
  const maxTurns = Math.max(1, Math.min(64, Math.floor(options.maxTurns ?? DEFAULT_MAX_TURNS)));
  const known = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : [];
  const systemPrompt = allowEdit
    ? PREFLIGHT_SYSTEM_PROMPT
    : `${PREFLIGHT_SYSTEM_PROMPT}\n当前预检为只读模式，严禁调用 edit 修改任何文件；请仅使用 list / read_file / grep / done。`;
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];
  let context = '';
  let toolCalls = 0;
  let readFiles = 0;
  let truncated = false;
  const editedPaths: string[] = [];
  const changes: ToolChange[] = [];
  const shellPolicyAlerts: PreflightShellPolicyAlert[] = [];
  const readStateAlerts: PreflightReadStateAlert[] = [];
  const readState = options.readFileState ?? createReadFileStateSession();
  let currentCwd = root;

  const pushContext = (text: string): void => {
    const room = CONTEXT_CAP - TRUNC_MARK.length - context.length;
    if (room <= 0) { truncated = true; return; }
    if (text.length > room) {
      context += text.slice(0, room);
      truncated = true;
    } else {
      context += text;
    }
  };

  const finish = (error?: string): PreflightResult => {
    const notice = editedNotice(editedPaths);
    const budget = Math.max(0, CONTEXT_CAP - notice.length - TRUNC_MARK.length);
    let body = context.length > budget ? context.slice(0, budget) : context;
    if (body.length < context.length) truncated = true;
    body += truncated ? TRUNC_MARK : '';
    body += notice;
    // 会话结束统一清理已读快照（含外部注入的会话，dispose 幂等）。
    readState.dispose();
    return {
      context: body.slice(0, CONTEXT_CAP),
      toolCalls,
      readFiles,
      editedPaths: [...editedPaths],
      ...(changes.length > 0 ? { changes: [...changes] } : {}),
      ...(shellPolicyAlerts.length > 0 ? { shellPolicyAlerts: [...shellPolicyAlerts] } : {}),
      ...(readStateAlerts.length > 0 ? { readStateAlerts: [...readStateAlerts] } : {}),
      ...(error ? { error } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
  };

  for (let turn = 0; turn < maxTurns; turn += 1) {
    if (signal?.aborted) return finish('用户取消（首轮预检中止）');

    let res: { ok: boolean; error?: string; content: string };
    try {
      res = await llm.chat({ messages });
    } catch (err) {
      return finish(`预检 LLM 调用异常：${err instanceof Error ? err.message : String(err)}`);
    }
    if (signal?.aborted) return finish('用户取消（首轮预检中止）');
    if (!res.ok) return finish(`预检 LLM 不可用：${res.error ?? 'unknown'}`);

    const call = parseToolCall(res.content);
    messages.push({ role: 'assistant', content: String(res.content || '').slice(0, 2_000) });
    if (!call) {
      messages.push({
        role: 'user',
        content: allowEdit
          ? '输出不是约定的严格 JSON。请只输出 {"tool":"list"} / {"tool":"read_file","args":{"path":"相对路径"}} / {"tool":"grep","args":{"pattern":"子串或正则"}} / {"tool":"edit","args":{"path":"相对路径","oldString":"唯一片段","newString":"新片段"}} / {"tool":"done"} 之一。'
          : '输出不是约定的严格 JSON。请只输出 {"tool":"list"} / {"tool":"read_file","args":{"path":"相对路径"}} / {"tool":"grep","args":{"pattern":"子串或正则"}} / {"tool":"done"} 之一。',
      });
      continue;
    }
    if (call.tool === 'done') return finish();

    toolCalls += 1;
    let output: string;
    if (call.tool === 'list') {
      // files 由调用方（baseContext 已扫过）透传；空数组时回落到 workspace 实时扫描。
      const rawEntries = known.length > 0 ? known : listWorkspaceFiles(root);
      const entries = rawEntries.filter((entry) => !isSensitiveWorkspacePath(entry));
      const masked = rawEntries.length - entries.length;
      output = `工作区文件列表（${entries.length} 项）：\n${entries.join('\n') || '(空工作区)'}${masked > 0 ? `\n（已遮罩 ${masked} 个敏感路径，不展示内容）` : ''}`;
    } else if (call.tool === 'read_file') {
      const blocked = sensitiveDenial(call.path, SENSITIVE_READ_MESSAGE);
      if (blocked) {
        output = blocked;
      } else {
        try {
          const read = readWorkspaceFile(root, call.path);
          const snap = readState.recordRead(read.path, read.content, turn + 1);
          if (!snap.ok) {
            const kind = snap.status === 'changed' ? 'changed' : 'cap_exceeded';
            readStateAlerts.push({ path: read.path, kind, tool: 'read_file', turn: turn + 1 });
            output = snap.status === 'changed'
              ? `读取失败：${read.path} 自上次读取后已被外部改动，已读证据已锁定，拒绝用新内容覆盖旧快照（fail-closed）；请重新核对工作区现状。`
              : `读取失败：已读文件状态表达到上限，无法记录 ${read.path} 的读取快照，已按 fail-closed 拒绝返回内容。`;
          } else {
            readFiles += 1;
            output = `--- ${read.path} ---\n[已读状态 ${snap.status} digest=${snap.digest} bytes=${snap.byteLength} turn=${snap.turn}]\n${read.content}`;
          }
        } catch (err) {
          output = friendlyReadError(err);
        }
      }
    } else if (call.tool === 'grep') {
      output = grepWorkspace(root, call.pattern, call.path, readState, turn + 1, readStateAlerts);
    } else if (call.tool === 'shell') {
      const decision = evaluatePreflightShellCommand(call.command);
      if (!decision.allowed) {
        shellPolicyAlerts.push({
          code: decision.code,
          destructive: decision.destructive,
          reason: decision.reason,
        });
        output = decision.destructive
          ? `shell 失败：检测到破坏性命令（${decision.code}），只读预检已拒绝执行。`
          : `shell 失败：命令未通过只读 AST 安全策略（${decision.code}），仅允许只读探查命令。`;
      } else if (commandMentionsSensitivePath(call.command)) {
        shellPolicyAlerts.push({
          code: 'unsafe_command_args',
          destructive: false,
          reason: 'sensitive_path_denied',
        });
        output = 'shell 失败：命令引用了敏感路径，预检只读遮罩已拒绝执行（fail-closed）。';
      } else if (typeof options.runReadOnlyShell !== 'function') {
        output = 'shell 失败：当前预检未启用只读 shell 执行器，请改用 list / read_file / grep。';
      } else {
        const rawCommand = String(call.command).trim();
        const useSentinel = options.usePwdSentinel !== false && process.platform !== 'win32';
        try {
          const wrapped = useSentinel ? wrapCommandWithPwdSentinel(rawCommand) : rawCommand;
          const rawOutput = await options.runReadOnlyShell({
            command: wrapped,
            rawCommand,
            cwd: currentCwd,
          });
          if (signal?.aborted) return finish('用户取消（首轮预检中止）');
          if (useSentinel) {
            const verified = extractVerifiedCwdFromOutput(rawOutput, root);
            if (verified.ok && verified.cwd) {
              currentCwd = verified.cwd;
              output = verified.cleanedStdout || '(空输出)';
            } else if (verified.escaped) {
              currentCwd = root;
              output = 'shell 失败：命令执行后工作目录越出工作区边界，已拦截输出。';
            } else {
              currentCwd = root;
              output = 'shell 失败：命令输出缺少工作目录校验哨兵（cwd 未经验证），已按 fail-closed 原则拦截输出并重置工作目录。';
            }
          } else {
            output = rawOutput || '(空输出)';
          }
        } catch (err) {
          if (signal?.aborted) return finish('用户取消（首轮预检中止）');
          output = `shell 执行失败：${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`;
        }
      }
    } else if (sensitiveDenial(call.path, SENSITIVE_EDIT_MESSAGE)) {
      // 敏感路径一律拒绝 edit（先于只读/审批判定，任何权限模式都不能放行）。
      output = SENSITIVE_EDIT_MESSAGE;
    } else if (!allowEdit) {
      output = 'edit 失败：当前为只读预检模式，禁止直接修改工作区文件，请改为只读探查或将修改放入后续计划。';
    } else if (typeof options.approveEdit === 'function') {
      let approved = false;
      try {
        approved = (await options.approveEdit({
          path: call.path,
          oldString: call.oldString,
          newString: call.newString,
        })) === true;
      } catch {
        if (signal?.aborted) return finish('用户取消（首轮预检中止）');
        approved = false;
      }
      if (signal?.aborted) return finish('用户取消（首轮预检中止）');
      output = approved
        ? editWorkspace(root, call.path, call.oldString, call.newString, editedPaths, changes, readState, turn + 1, readStateAlerts)
        : 'edit 失败：用户拒绝直接修改该文件，请停止直接写盘。';
    } else {
      output = editWorkspace(root, call.path, call.oldString, call.newString, editedPaths, changes, readState, turn + 1, readStateAlerts);
    }

    // 脱敏 + 截断后同时回喂 LLM 与累积进 context。
    const safe = sanitizeToolText(output, CONTEXT_CAP);
    messages.push({ role: 'user', content: `<tool result>\n${safe}\n</tool result>` });
    pushContext(`\n${safe}\n`);
  }

  return finish(`预检达到 maxTurns=${maxTurns} 上限，提前结束`);
}
