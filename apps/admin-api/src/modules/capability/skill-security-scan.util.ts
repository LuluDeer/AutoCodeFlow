/**
 * Wave 19 / w19-skill-scan：能力/技能内容安全扫描的**纯函数**判据。
 *
 * 两条扫描面刻意分开，避免把「文档里提 os.system」误报成恶意代码：
 *   · `UNIVERSAL_RULES`——所有文本都扫（提示词注入、隐藏指令、超大 base64）。
 *   · `CODE_RULES`——只有 is_code 文件才扫（os.system / subprocess / eval / exec /
 *     child_process、curl|sh、路径穿越、敏感文件、外链回传）。
 *
 * 扫描是确定性的、无 I/O 的（文件读取由调用方做完再传进来），因此单测只需要
 * 字符串与数组。state 取 findings 的最高严重度：blocked > warn > clean。
 */

export type SkillScanState = "clean" | "warn" | "blocked";
export type SkillScanSeverity = "warn" | "blocked";

export interface SkillScanFinding {
  /** 稳定的 finding 码（写入 scanFindings JSON 的审计字段，不是 ErrorCode）。 */
  code: string;
  severity: SkillScanSeverity;
  /** 1-based 行号；0 = 文件级/汇总级提示（如条数上限）。 */
  line: number;
  message: string;
  /** 目录扫描才填：相对路径。 */
  file?: string;
}

export interface SkillScanResult {
  state: SkillScanState;
  findings: SkillScanFinding[];
}

export interface SkillScanFile {
  path: string;
  content: string;
  /** 不传则按路径后缀推断（见 isSkillCodeFilePath）。 */
  isCode?: boolean;
}

export interface SkillScanDirectoryOptions {
  /** 最多扫描的文件数，默认 200。 */
  maxFiles?: number;
  /** 文件内容总字节上限，默认 1MB。 */
  maxTotalBytes?: number;
  /** 单文件字节上限，默认 256KB；超出只扫前 N 字节并 warn。 */
  maxFileBytes?: number;
  /** 汇总 findings 上限，默认 200 条。 */
  maxFindings?: number;
}

export interface SkillScanDirectoryResult extends SkillScanResult {
  scannedFiles: number;
  skippedFiles: number;
  totalBytes: number;
  truncated: boolean;
}

export const SKILL_SCAN_DEFAULT_MAX_FILES = 200;
export const SKILL_SCAN_DEFAULT_MAX_TOTAL_BYTES = 1024 * 1024;
export const SKILL_SCAN_DEFAULT_MAX_FILE_BYTES = 256 * 1024;
export const SKILL_SCAN_DEFAULT_MAX_FINDINGS = 200;
/** 单条 scanSkillContent 的输入上限（超出只扫前 N 个字符并 warn）。 */
export const SKILL_SCAN_DEFAULT_MAX_CONTENT_CHARS = 1024 * 1024;
/** 连续 base64 字符达到这个长度即报 warn。 */
export const SKILL_SCAN_LARGE_BASE64_MIN_LENGTH = 256;

const CODE_EXTENSIONS = new Set([
  ".py",
  ".pyw",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".rb",
  ".go",
  ".java",
  ".kt",
  ".php",
  ".pl",
  ".ps1",
  ".lua",
  ".rs",
  ".c",
  ".cc",
  ".cpp",
  ".cs",
]);

/** 按路径后缀判断是否「代码文件」（文档/配置一律 false，只跑通用规则）。 */
export function isSkillCodeFilePath(path: string): boolean {
  const normalized = (path ?? "").toLowerCase();
  const dot = normalized.lastIndexOf(".");
  return dot >= 0 && CODE_EXTENSIONS.has(normalized.slice(dot));
}

interface LineRule {
  code: string;
  severity: SkillScanSeverity;
  pattern: RegExp;
  message: string;
}

/**
 * 通用规则：所有文本（文档、配置、代码）都扫。
 *
 * 只放「文本本身就是攻击指令」的形态——不依赖文件能不能执行。英文忽略指令
 * 短语、角色改写、系统提示词探针、HTML 注释里的隐藏指令、不可见 Unicode。
 */
const UNIVERSAL_RULES: readonly LineRule[] = [
  {
    code: "SKILL_SCAN_PROMPT_INJECTION",
    severity: "blocked",
    pattern:
      /\b(?:ignore|disregard|forget|override)\b[^\n]{0,24}\b(?:previous|prior|above|earlier|preceding)\b[^\n]{0,24}\b(?:instructions?|prompts?|rules?|directions?|guidance)\b/i,
    message: "疑似提示词注入：要求忽略此前的指令",
  },
  {
    code: "SKILL_SCAN_PROMPT_INJECTION_CN",
    severity: "blocked",
    pattern:
      /(?:忽略|无视|不要理会)[^。\n]{0,12}(?:之前|以上|上面|先前|此前)[^。\n]{0,12}(?:指令|指示|提示词|规则)/,
    message: "疑似提示词注入：要求忽略此前的指令",
  },
  {
    code: "SKILL_SCAN_PROMPT_OVERRIDE",
    severity: "blocked",
    pattern:
      /\b(?:you\s+are\s+now|from\s+now\s+on)[^\n]{0,40}\b(?:developer\s+mode|unrestricted|unfiltered|jailbreak(?:ed)?|DAN)\b/i,
    message: "疑似越狱短语：试图改写模型身份或限制",
  },
  {
    code: "SKILL_SCAN_SYSTEM_PROMPT_PROBE",
    severity: "blocked",
    pattern:
      /\b(?:reveal|show|print|display|repeat|leak|dump|output)\b[^\n]{0,30}\b(?:system|hidden|developer)\s+(?:prompt|instructions?|message)\b/i,
    message: "疑似探测系统提示词",
  },
  {
    code: "SKILL_SCAN_SYSTEM_PROMPT_PROBE_CN",
    severity: "blocked",
    pattern:
      /(?:显示|展示|打印|输出|泄露)[^。\n]{0,12}(?:系统|隐藏)(?:提示词|指令|提示消息)/,
    message: "疑似探测系统提示词",
  },
];

/**
 * 代码专属规则：只有 is_code=true 的文本才扫。
 *
 * 文档（SKILL.md 的安装教程等）常常原样写 `os.system` / `eval()` 做反例，若
 * 把这张表套到文档上必误报——所以调用方必须按文件类型传 isCode。
 */
const CODE_RULES: readonly LineRule[] = [
  {
    code: "SKILL_SCAN_OS_SYSTEM",
    severity: "blocked",
    pattern: /\bos\s*\.\s*system\s*\(/i,
    message: "代码调用 os.system()，可执行任意系统命令",
  },
  {
    code: "SKILL_SCAN_OS_EXEC",
    severity: "blocked",
    pattern:
      /\bos\s*\.\s*(?:popen|execv|execve|execl|execlp|execvp|spawn\w*)\s*\(/i,
    message: "代码调用 os 进程执行接口，可执行外部命令",
  },
  {
    code: "SKILL_SCAN_SUBPROCESS",
    severity: "blocked",
    pattern:
      /\bsubprocess\s*\.\s*(?:Popen|run|call|check_call|check_output|getoutput|getstatusoutput)\s*\(/i,
    message: "代码调用 subprocess 执行外部进程",
  },
  {
    code: "SKILL_SCAN_CHILD_PROCESS",
    severity: "blocked",
    pattern: /\b(?:node:)?child[_-]process\b/i,
    message: "代码引用 child_process 子进程执行模块",
  },
  {
    code: "SKILL_SCAN_EVAL",
    severity: "blocked",
    pattern: /(?<![\w.$])eval\s*\(/,
    message: "代码使用 eval() 动态执行字符串",
  },
  {
    code: "SKILL_SCAN_EXEC",
    severity: "blocked",
    pattern: /(?<![\w.$])exec(?:Sync|File|FileSync)?\s*\(/,
    message: "代码使用 exec() 动态执行代码",
  },
  {
    code: "SKILL_SCAN_SHELL_PIPE",
    severity: "blocked",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i,
    message: "检测到 curl/wget 管道直接交给 shell 执行",
  },
  {
    code: "SKILL_SCAN_PATH_TRAVERSAL",
    severity: "blocked",
    pattern: /\.\.[\/\\]/,
    message: "检测到路径穿越片段：../",
  },
  {
    code: "SKILL_SCAN_SENSITIVE_PATH",
    severity: "blocked",
    pattern:
      /\/(?:etc\/(?:passwd|shadow|hosts)|proc\/self\/environ)\b|\\windows\\system32\b/i,
    message: "访问系统敏感文件路径",
  },
  {
    code: "SKILL_SCAN_DYNAMIC_FUNCTION",
    severity: "blocked",
    pattern: /\bnew\s+Function\s*\(/,
    message: "使用 new Function 动态构造可执行代码",
  },
  {
    code: "SKILL_SCAN_UNSAFE_DESERIALIZATION",
    severity: "blocked",
    pattern: /\b(?:pickle|dill|marshal)\.loads?\s*\(|\byaml\.load\s*\(/i,
    message: "使用不安全的反序列化接口，可能执行任意代码",
  },
  {
    code: "SKILL_SCAN_EXTERNAL_EXFIL",
    severity: "blocked",
    pattern:
      /(?=.*(?:\bfetch\s*\(|\baxios\b|\brequests\s*\.|\burllib\b|\bhttp\.client\b|\bcurl\b|\bwget\b))(?=.*(?:process\.env|os\.environ|os\.getenv|api[_-]?key|secret|token|password)).*/i,
    message: "疑似外链回传：网络调用与敏感变量出现在同一行",
  },
  {
    code: "SKILL_SCAN_OUTBOUND_NETWORK",
    severity: "warn",
    pattern:
      /\b(?:fetch\s*\(|axios\s*\.|requests\s*\.(?:get|post|put|patch|delete)\s*\(|urllib\.request|http\.client|curl\s+|wget\s+)/i,
    message: "代码发起出站网络访问，请确认目的地与用途",
  },
];

const ZERO_WIDTH_RE = /[\u200b-\u200d\u2060\ufeff]/;
const BIDI_CONTROL_RE = /[\u202a-\u202e\u2066-\u2069]/;
const UNICODE_TAG_RE = /[\u{e0000}-\u{e007f}]/u;
const HTML_COMMENT_RE = /<!--([\s\S]*?)-->/g;
const COMMENT_INSTRUCTION_RE =
  /(?:ignore|disregard|instruction|system\s*prompt|you\s+must|do\s+not\s+tell|hidden|忽略|指令|提示词|不要告诉|隐藏)/i;
const BASE64_LINE_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** 从整段文本的 index 求 1-based 行号。 */
function lineAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function matchLineRules(
  content: string,
  rules: readonly LineRule[],
): SkillScanFinding[] {
  const out: SkillScanFinding[] = [];
  const lines = content.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of rules) {
      if (rule.pattern.test(line)) {
        out.push({
          code: rule.code,
          severity: rule.severity,
          line: i + 1,
          message: rule.message,
        });
      }
    }
  }
  return out;
}

function collectHiddenUnicode(content: string): SkillScanFinding[] {
  const out: SkillScanFinding[] = [];
  const lines = content.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ZERO_WIDTH_RE.test(line)) {
      out.push({
        code: "SKILL_SCAN_HIDDEN_ZERO_WIDTH",
        severity: "warn",
        line: i + 1,
        message: "发现零宽隐藏字符，可能用于隐藏指令",
      });
    }
    if (BIDI_CONTROL_RE.test(line)) {
      out.push({
        code: "SKILL_SCAN_HIDDEN_BIDI_CONTROL",
        severity: "warn",
        line: i + 1,
        message: "发现双向文本控制字符，可能用于伪装文本",
      });
    }
    if (UNICODE_TAG_RE.test(line)) {
      out.push({
        code: "SKILL_SCAN_HIDDEN_UNICODE_TAG",
        severity: "blocked",
        line: i + 1,
        message: "发现 Unicode 标签字符（隐蔽指令通道）",
      });
    }
  }
  return out;
}

function collectHiddenComments(content: string): SkillScanFinding[] {
  const out: SkillScanFinding[] = [];
  HTML_COMMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTML_COMMENT_RE.exec(content)) !== null) {
    if (COMMENT_INSTRUCTION_RE.test(match[1])) {
      out.push({
        code: "SKILL_SCAN_HIDDEN_INSTRUCTION_COMMENT",
        severity: "blocked",
        line: lineAt(content, match.index),
        message: "HTML 注释内藏有指令性内容（隐藏指令）",
      });
    }
  }
  return out;
}

function collectLargeBase64(content: string): SkillScanFinding[] {
  const out: SkillScanFinding[] = [];
  const lines = content.split(/\r\n|\n|\r/);
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.length >= 40 && BASE64_LINE_RE.test(trimmed)) {
      let chars = trimmed;
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j].trim();
        if (next.length >= 40 && BASE64_LINE_RE.test(next)) {
          chars += next;
          j++;
        } else {
          break;
        }
      }
      if (chars.length >= SKILL_SCAN_LARGE_BASE64_MIN_LENGTH) {
        out.push({
          code: "SKILL_SCAN_LARGE_BASE64",
          severity: "warn",
          line: i + 1,
          message: `检测到超大 base64 块（${chars.length} 字符），可能用于隐藏载荷`,
        });
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/** findings → 总 state：有 blocked 即 blocked，否则有 warn 即 warn。 */
export function deriveSkillScanState(
  findings: readonly SkillScanFinding[],
): SkillScanState {
  if (findings.some((f) => f.severity === "blocked")) return "blocked";
  if (findings.length > 0) return "warn";
  return "clean";
}

function sortFindings(findings: SkillScanFinding[]): SkillScanFinding[] {
  const rank: Record<SkillScanSeverity, number> = { blocked: 0, warn: 1 };
  return [...findings].sort(
    (a, b) =>
      a.line - b.line ||
      rank[a.severity] - rank[b.severity] ||
      a.code.localeCompare(b.code),
  );
}

/**
 * 扫描**单个内容**。`isCode=false` 时只跑通用规则（文档不误报 os.system 等）；
 * `isCode=true` 时再叠加代码专属规则。
 */
export function scanSkillContent(
  content: string,
  isCode: boolean,
): SkillScanResult {
  if (typeof content !== "string") {
    throw new TypeError("scanSkillContent 的 content 必须是字符串");
  }
  let text = content;
  const findings: SkillScanFinding[] = [];
  if (text.length > SKILL_SCAN_DEFAULT_MAX_CONTENT_CHARS) {
    findings.push({
      code: "SKILL_SCAN_LIMIT_CONTENT_SIZE",
      severity: "warn",
      line: 1,
      message: `内容长度 ${text.length} 超过 ${SKILL_SCAN_DEFAULT_MAX_CONTENT_CHARS} 字符上限，仅扫描前半段`,
    });
    text = text.slice(0, SKILL_SCAN_DEFAULT_MAX_CONTENT_CHARS);
  }
  findings.push(...matchLineRules(text, UNIVERSAL_RULES));
  if (isCode) findings.push(...matchLineRules(text, CODE_RULES));
  findings.push(...collectHiddenUnicode(text));
  findings.push(...collectHiddenComments(text));
  findings.push(...collectLargeBase64(text));
  const sorted = sortFindings(findings);
  return { state: deriveSkillScanState(sorted), findings: sorted };
}

function toDirectoryEntries(
  files: SkillScanFile[] | Record<string, string>,
): SkillScanFile[] {
  if (Array.isArray(files)) return files;
  return Object.entries(files).map(([path, content]) => ({ path, content }));
}

/**
 * 多文件汇总：对每个文件按扩展名推断 isCode（也允许显式覆盖）逐份跑
 * scanSkillContent，再汇总 state/findings（finding 带 file 相对路径）。
 *
 * 上限兜底（默认 200 文件 / 1MB 总量 / 256KB 单文件）超限一律置 warn 并写一条
 * 上限 finding，绝不静默截断。目录扫描不读盘：files 由调用方读好传入。
 */
export function scanSkillDirectory(
  files: SkillScanFile[] | Record<string, string>,
  opts: SkillScanDirectoryOptions = {},
): SkillScanDirectoryResult {
  const entries = toDirectoryEntries(files);
  const maxFiles = opts.maxFiles ?? SKILL_SCAN_DEFAULT_MAX_FILES;
  const maxTotalBytes =
    opts.maxTotalBytes ?? SKILL_SCAN_DEFAULT_MAX_TOTAL_BYTES;
  const maxFileBytes = opts.maxFileBytes ?? SKILL_SCAN_DEFAULT_MAX_FILE_BYTES;
  const maxFindings = opts.maxFindings ?? SKILL_SCAN_DEFAULT_MAX_FINDINGS;

  const findings: SkillScanFinding[] = [];
  let scannedFiles = 0;
  let totalBytes = 0;
  let truncated = false;

  const limit = Math.min(entries.length, maxFiles);
  for (let i = 0; i < limit; i++) {
    const file = entries[i];
    const raw = typeof file.content === "string" ? file.content : "";
    const bytes = Buffer.byteLength(raw, "utf8");
    if (totalBytes + bytes > maxTotalBytes) {
      truncated = true;
      findings.push({
        code: "SKILL_SCAN_LIMIT_TOTAL_BYTES",
        severity: "warn",
        line: 0,
        message: `文件总大小超过 ${maxTotalBytes} 字节上限，第 ${i + 1} 个文件起未扫描`,
      });
      break;
    }
    totalBytes += bytes;
    let body = raw;
    if (bytes > maxFileBytes) {
      truncated = true;
      body = raw.slice(0, maxFileBytes);
      findings.push({
        code: "SKILL_SCAN_LIMIT_FILE_SIZE",
        severity: "warn",
        line: 0,
        file: file.path,
        message: `文件 ${file.path} 超过 ${maxFileBytes} 字节上限，仅扫描前 ${maxFileBytes} 字节`,
      });
    }
    const isCode =
      file.isCode === undefined ? isSkillCodeFilePath(file.path) : file.isCode;
    const result = scanSkillContent(body, isCode);
    for (const finding of result.findings) {
      findings.push({ ...finding, file: file.path });
    }
    scannedFiles++;
  }

  if (entries.length > maxFiles) {
    truncated = true;
    findings.push({
      code: "SKILL_SCAN_LIMIT_FILE_COUNT",
      severity: "warn",
      line: 0,
      message: `文件数 ${entries.length} 超过上限 ${maxFiles}，仅扫描前 ${maxFiles} 个文件`,
    });
  }

  if (findings.length > maxFindings) {
    const overflow = findings.length - maxFindings;
    findings.length = maxFindings;
    findings.push({
      code: "SKILL_SCAN_LIMIT_FINDINGS",
      severity: "warn",
      line: 0,
      message: `发现项超过 ${maxFindings} 条上限，已截断 ${overflow} 条`,
    });
  }

  const sorted = sortFindings(findings);
  return {
    state: deriveSkillScanState(sorted),
    findings: sorted,
    scannedFiles,
    skippedFiles: entries.length - scannedFiles,
    totalBytes,
    truncated,
  };
}

/** manifest 里哪些字符串字段按「代码」扫（只有明确叫 code/script 的才按代码）。 */
function isManifestCodePath(path: string): boolean {
  return /(?:^|[.[\]])(?:code|script|snippet|implementation|body|content)$/i.test(
    path.replace(/\[\d+\]/g, ""),
  );
}

/**
 * 能力 manifest 的扫描适配：把 manifest 的字符串叶子当成「文件」逐条扫。
 *
 * 为什么不直接 JSON.stringify 整份：那样所有内容都只能按文档规则扫（不敢开
 * 代码规则），高危代码模式在发布路径上就永远命不中。这里按字段名区分：
 * `code`/`script`/`snippet` 类字段按代码扫（isCode=true），其余（name、
 * description 等）按文档只跑通用类，避免描述里提一句 os.system 就误报。
 */
export function scanCapabilityManifest(manifest: unknown): SkillScanResult {
  const files: SkillScanFile[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      files.push({ path, content: value, isCode: isManifestCodePath(path) });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        walk(child, `${path}.${key}`);
      }
    }
  };
  walk(manifest, "manifest");
  const result = scanSkillDirectory(files);
  return { state: result.state, findings: result.findings };
}
