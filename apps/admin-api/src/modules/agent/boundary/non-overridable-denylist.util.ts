// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2172 > 900、tokenizeShellCommand@L315 函数体 338 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { stripInvisibleSmugglingChars } from "../../../common/utils/untrusted-content.util";

/**
 * 不可覆盖的命令级安全防线（预策略、fail-closed）：
 *  1. `evaluateNonOverridableCommandDeny`：任何会话授权/持久化审批/自动放行规则均不可绕过的硬拒绝表
 *     （根/家/父目录递归删除、无 lease 强推、毁盘/Fork 炸弹、远程管道执行、递归 777、防自杀进程保护）；
 *  2. `detectBatchDeleteRisk`：批量删除高危检测，用于强制单次人工确认；
 *  3. `unwrapCommandWrappers`：透明包装器剥离（env / timeout / nice / nohup / stdbuf / flock / time / command），
 *     防止持久化放行规则锚定在包装器上；
 *  4. `isSafeStdinOnlyPipelineBin`：纯 AST 仅标准输入过滤器白名单校验（cut / uniq / head / tail / tr / wc），
 *     显式排除解释器并拒绝路径/通配符/环境变量展开/文件标志与位置文件参数；
 *  5. `synthesizeSafeCommandRule`：安全命令规则合成（AST 干净时收敛为 `<cmd> <subcmd>:*`，否则退回 exact）。
 */

export type NonOverridableDenyCategory =
  | "recursive_root_delete"
  | "force_push"
  | "disk_destruction"
  | "fork_bomb"
  | "pipe_to_shell"
  | "recursive_world_chmod"
  | "anti_self_kill";

export interface NonOverridableCommandDenyResult {
  denied: boolean;
  category?: NonOverridableDenyCategory;
  reason?: string;
  matchedFragment?: string;
}

export interface BatchDeleteRiskResult {
  isBatchDelete: boolean;
  reason?: string;
  matchedPattern?: string;
}

export interface SynthesizedCommandRule {
  rulePattern: string;
  scope: "prefix" | "exact";
  reason: string;
}

export interface ShellToken {
  value: string;
  raw: string;
  kind: "word" | "operator";
  quoted: boolean;
  hasUnquotedGlob: boolean;
  hasExpansion: boolean;
}

export interface ParsedShellCommand {
  cleaned: string;
  tokens: ShellToken[];
  unclosedQuote: boolean;
  trailingEscape: boolean;
  hasRedirect: boolean;
  hasSubshell: boolean;
  hasControlOperator: boolean;
  hasGlob: boolean;
  hasExpansion: boolean;
}

/** 透明命令包装器集合（不应成为持久化放行规则的前缀锚点）。 */
export const TRANSPARENT_COMMAND_WRAPPERS: ReadonlySet<string> = new Set([
  "env",
  "timeout",
  "nice",
  "nohup",
  "stdbuf",
  "flock",
  "time",
  "command",
]);

/** 仅允许通过 stdin/stdout 工作的安全管道过滤器白名单。 */
export const SAFE_STDIN_ONLY_PIPELINE_BINS: ReadonlySet<string> = new Set([
  "cut",
  "uniq",
  "head",
  "tail",
  "tr",
  "wc",
]);

/** 显式禁止作为“安全纯 stdin 过滤器”放行的解释器与通用执行器。 */
export const EXCLUDED_PIPELINE_INTERPRETERS: ReadonlySet<string> = new Set([
  "python",
  "python2",
  "python3",
  "node",
  "nodejs",
  "deno",
  "bun",
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "ash",
  "csh",
  "tcsh",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "sed",
  "gsed",
  "jq",
  "perl",
  "ruby",
  "php",
  "lua",
  "pwsh",
  "powershell",
  "cmd",
  "cmd.exe",
  "xargs",
  "find",
  "env",
  "eval",
  "exec",
]);

const REMOTE_FETCH_BINS: ReadonlySet<string> = new Set([
  "curl",
  "wget",
  "fetch",
]);

const PIPE_TARGET_SHELL_BINS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "ash",
  "csh",
  "tcsh",
  "python",
  "python2",
  "python3",
  "perl",
  "ruby",
  "node",
  "nodejs",
  "php",
  "pwsh",
  "powershell",
  "cmd",
  "cmd.exe",
  "eval",
  "source",
  ".",
]);

const PRIVILEGE_WRAPPERS: ReadonlySet<string> = new Set(["sudo", "doas", "su"]);

const DISK_DESTROY_BINS: ReadonlySet<string> = new Set([
  "mkfs",
  "mke2fs",
  "mkswap",
  "fdisk",
  "sfdisk",
  "cfdisk",
  "parted",
  "wipefs",
  "blkdiscard",
  "diskpart",
]);

const NON_WIDENABLE_PREFIX_BINS: ReadonlySet<string> = new Set([
  ...TRANSPARENT_COMMAND_WRAPPERS,
  ...EXCLUDED_PIPELINE_INTERPRETERS,
  ...PRIVILEGE_WRAPPERS,
  "rm",
  "rmdir",
  "rd",
  "del",
  "erase",
  "dd",
  "mkfs",
  "chmod",
  "chown",
  "kill",
  "pkill",
  "killall",
  "taskkill",
  "taskkill.exe",
  "ssh",
  "scp",
  "rsync",
  "curl",
  "wget",
  "robocopy",
]);

const NON_WIDENABLE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "push",
  "clean",
  "reset",
  "delete",
  "destroy",
  "drop",
  "purge",
  "rm",
  "rmdir",
  "exec",
  "eval",
  "shell",
  "sudo",
  "kill",
  "format",
  "wipe",
]);

const CRITICAL_SYSTEM_DIRS: ReadonlySet<string> = new Set([
  "/etc",
  "/bin",
  "/sbin",
  "/usr",
  "/var",
  "/lib",
  "/lib64",
  "/boot",
  "/dev",
  "/proc",
  "/sys",
  "/root",
  "/home",
  "/system",
  "/library",
  "/applications",
  "/users",
]);

const BLOCK_DEVICE_PATH_RE =
  /^\/dev\/(?:sd[a-z]\d*|hd[a-z]\d*|vd[a-z]\d*|xvd[a-z]\d*|nvme\d+n\d+(?:p\d+)?|mmcblk\d+(?:p\d+)?|r?disk\d+(?:s\d+)?|mapper\/.+|md\d+|loop\d+|mem|kmem)$/i;

const FORK_BOMB_POSIX_RE =
  /([A-Za-z0-9_.:-]+)\s*\(\s*\)\s*\{[^}]*\1\s*\|\s*\1\s*&[^}]*\}/;

const FORK_BOMB_WIN_RE = /%0\s*\|\s*%0/;

const PROCESS_SUBSTITUTION_REMOTE_SHELL_RE =
  /\b(?:sh|bash|zsh|dash|ksh|fish|python3?|perl|ruby|node|source)\s+<\(\s*(?:curl|wget|fetch)\b/i;

const EVAL_REMOTE_FETCH_RE =
  /\beval\s+["']?\s*(?:\$\(\s*|`\s*)(?:curl|wget|fetch)\b/i;

const SELF_PROCESS_NAME_RE =
  /(?:^|[^A-Za-z0-9])(?:autocodeflow|autoflow|acf[-_]?(?:executor|daemon|agent|worker|admin|server|cli|desktop)?|executor[-_]?(?:node|desktop|daemon|worker)|admin[-_]?api)(?:\.exe)?(?:$|[^A-Za-z0-9])/i;

const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:$/;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const CUT_RANGE_RE = /^(?:\d+-\d*|\d+|-\d+)(?:,(?:\d+-\d*|\d+|-\d+))*$/;
const SAFE_INT_RE = /^[+-]?\d+$/;
const SAFE_CMD_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_SUBCMD_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

const MAX_WRAPPER_DEPTH = 16;
const MAX_INLINE_SHELL_DEPTH = 4;

/** 归一化可执行文件名（去掉路径前缀与可选 .exe 保留小写基名）。 */
function binBasename(rawToken: string): string {
  const trimmed = rawToken.trim();
  const slashIdx = Math.max(
    trimmed.lastIndexOf("/"),
    trimmed.lastIndexOf("\\"),
  );
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.toLowerCase();
}

function isRedirectOperator(op: string): boolean {
  return (
    op === ">" ||
    op === ">>" ||
    op === "<" ||
    op === "<<" ||
    op === "<<<" ||
    op === "<>" ||
    op === ">&" ||
    op === "<&" ||
    op === "&>" ||
    op === "&>>" ||
    /^\d+(?:>>?|<<?|<>|>&|<&)$/.test(op)
  );
}

function isChainSeparator(op: string): boolean {
  return (
    op === ";" ||
    op === "&&" ||
    op === "||" ||
    op === "&" ||
    op === "\n" ||
    op === "\r" ||
    op === ";;" ||
    op === "(" ||
    op === ")"
  );
}

function containsUnquotedBraceExpansion(word: string): boolean {
  return /\{[^}]*(?:,|\.\.)[^}]*\}/.test(word);
}

/**
 * 线性时间（O(n)）Shell 词法切分器，追踪引号、转义、重定向、子 Shell、通配符与变量展开。
 */
export function tokenizeShellCommand(command: string): ParsedShellCommand {
  const cleaned = stripInvisibleSmugglingChars(
    typeof command === "string" ? command : "",
  );
  const tokens: ShellToken[] = [];
  let unclosedQuote = false;
  let trailingEscape = false;
  let hasRedirect = false;
  let hasSubshell = false;
  let hasControlOperator = false;
  let hasGlob = false;
  let hasExpansion = false;

  let i = 0;
  const len = cleaned.length;

  while (i < len) {
    const ch = cleaned[i];

    // 水平空白分隔（换行保留为命令分隔符）
    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }

    // 换行符是命令分隔符
    if (ch === "\n" || ch === "\r") {
      hasControlOperator = true;
      tokens.push({
        value: "\n",
        raw: ch,
        kind: "operator",
        quoted: false,
        hasUnquotedGlob: false,
        hasExpansion: false,
      });
      i += 1;
      if (ch === "\r" && i < len && cleaned[i] === "\n") i += 1;
      continue;
    }

    // 注释：仅当词首出现未引号 `#` 时生效，截止到换行
    if (ch === "#") {
      while (i < len && cleaned[i] !== "\n" && cleaned[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    // 多字符操作符
    const three = cleaned.slice(i, i + 3);
    if (three === "<<<" || three === "&>>") {
      hasRedirect = true;
      tokens.push({
        value: three,
        raw: three,
        kind: "operator",
        quoted: false,
        hasUnquotedGlob: false,
        hasExpansion: false,
      });
      i += 3;
      continue;
    }

    const two = cleaned.slice(i, i + 2);
    if (
      two === "&&" ||
      two === "||" ||
      two === ";;" ||
      two === ">>" ||
      two === "<<" ||
      two === "<>" ||
      two === ">&" ||
      two === "<&" ||
      two === "&>" ||
      two === "<(" ||
      two === ">("
    ) {
      if (two === "<(" || two === ">(") {
        hasSubshell = true;
      } else if (two === "&&" || two === "||" || two === ";;") {
        hasControlOperator = true;
      } else {
        hasRedirect = true;
      }
      tokens.push({
        value: two,
        raw: two,
        kind: "operator",
        quoted: false,
        hasUnquotedGlob: false,
        hasExpansion: false,
      });
      i += 2;
      continue;
    }

    // 单字符操作符
    if (
      ch === "|" ||
      ch === ";" ||
      ch === "&" ||
      ch === "<" ||
      ch === ">" ||
      ch === "(" ||
      ch === ")"
    ) {
      if (ch === "<" || ch === ">") {
        hasRedirect = true;
      } else if (ch === "(" || ch === ")") {
        hasSubshell = true;
        hasControlOperator = true;
      } else {
        hasControlOperator = true;
      }
      tokens.push({
        value: ch,
        raw: ch,
        kind: "operator",
        quoted: false,
        hasUnquotedGlob: false,
        hasExpansion: false,
      });
      i += 1;
      continue;
    }

    // 解析一个普通 word token
    const start = i;
    let value = "";
    let unquotedSegment = "";
    let quoted = false;
    let tokenHasUnquotedGlob = false;
    let tokenHasExpansion = false;

    while (i < len) {
      const c = cleaned[i];
      if (
        c === " " ||
        c === "\t" ||
        c === "\n" ||
        c === "\r" ||
        c === "|" ||
        c === ";" ||
        c === "&" ||
        c === "(" ||
        c === ")"
      ) {
        break;
      }

      if (c === "<" || c === ">") {
        // 文件描述符前缀重定向（如 `2>` / `2>>` / `2>&1`）
        if (value.length > 0 && /^\d+$/.test(value) && !quoted) {
          let opLen = 1;
          const nextTwo = cleaned.slice(i, i + 2);
          if (
            nextTwo === ">>" ||
            nextTwo === "<<" ||
            nextTwo === "<>" ||
            nextTwo === ">&" ||
            nextTwo === "<&"
          ) {
            opLen = 2;
          }
          const fdOp = value + cleaned.slice(i, i + opLen);
          hasRedirect = true;
          tokens.push({
            value: fdOp,
            raw: fdOp,
            kind: "operator",
            quoted: false,
            hasUnquotedGlob: false,
            hasExpansion: false,
          });
          i += opLen;
          value = "";
          unquotedSegment = "";
          break;
        }
        break;
      }

      if (c === "'") {
        quoted = true;
        i += 1;
        let closed = false;
        while (i < len) {
          if (cleaned[i] === "'") {
            closed = true;
            i += 1;
            break;
          }
          value += cleaned[i];
          i += 1;
        }
        if (!closed) unclosedQuote = true;
        continue;
      }

      if (c === '"') {
        quoted = true;
        i += 1;
        let closed = false;
        while (i < len) {
          const dc = cleaned[i];
          if (dc === '"') {
            closed = true;
            i += 1;
            break;
          }
          if (dc === "\\" && i + 1 < len) {
            const next = cleaned[i + 1];
            if (
              next === '"' ||
              next === "\\" ||
              next === "$" ||
              next === "`" ||
              next === "\n"
            ) {
              if (next !== "\n") value += next;
              i += 2;
              continue;
            }
          }
          if (dc === "$") {
            tokenHasExpansion = true;
            hasExpansion = true;
            if (cleaned[i + 1] === "(") hasSubshell = true;
          } else if (dc === "`") {
            tokenHasExpansion = true;
            hasExpansion = true;
            hasSubshell = true;
          }
          value += dc;
          i += 1;
        }
        if (!closed) unclosedQuote = true;
        continue;
      }

      if (c === "\\") {
        // 保留 Windows 盘符/UNC 路径里的字面反斜杠（如 `C:\`、`C:\*`、`\\.\PhysicalDrive0`）
        if (
          WINDOWS_DRIVE_PREFIX_RE.test(value) ||
          WINDOWS_DRIVE_PATH_RE.test(value) ||
          (value === "" && cleaned.slice(i, i + 4) === "\\\\.\\")
        ) {
          value += "\\";
          unquotedSegment += "\\";
          i += 1;
          continue;
        }
        if (i + 1 < len) {
          quoted = true;
          value += cleaned[i + 1];
          i += 2;
          continue;
        }
        trailingEscape = true;
        i += 1;
        continue;
      }

      if (c === "$") {
        tokenHasExpansion = true;
        hasExpansion = true;
        if (cleaned[i + 1] === "(") {
          hasSubshell = true;
          // 吞下嵌套 `$(...)` 以便整体保留在 token 内，同时外层再递归检查子命令
          let depth = 1;
          value += "$(";
          i += 2;
          while (i < len && depth > 0) {
            const sc = cleaned[i];
            if (sc === "(") depth += 1;
            else if (sc === ")") depth -= 1;
            value += sc;
            i += 1;
          }
          continue;
        }
      } else if (c === "`") {
        tokenHasExpansion = true;
        hasExpansion = true;
        hasSubshell = true;
        value += "`";
        i += 1;
        while (i < len) {
          const bc = cleaned[i];
          value += bc;
          i += 1;
          if (bc === "`") break;
        }
        continue;
      } else if (c === "*" || c === "?" || c === "[" || c === "]") {
        tokenHasUnquotedGlob = true;
        hasGlob = true;
      }

      value += c;
      unquotedSegment += c;
      i += 1;
    }

    if (value.length > 0 || quoted) {
      if (containsUnquotedBraceExpansion(unquotedSegment)) {
        tokenHasUnquotedGlob = true;
        hasGlob = true;
      }
      if (!quoted && (value === "{" || value === "}")) {
        hasSubshell = true;
        hasControlOperator = true;
      }
      tokens.push({
        value,
        raw: cleaned.slice(start, i),
        kind: "word",
        quoted,
        hasUnquotedGlob: tokenHasUnquotedGlob,
        hasExpansion: tokenHasExpansion,
      });
    }
  }

  return {
    cleaned,
    tokens,
    unclosedQuote,
    trailingEscape,
    hasRedirect,
    hasSubshell,
    hasControlOperator,
    hasGlob,
    hasExpansion,
  };
}

/**
 * 剥离透明包装器（`env` / `timeout` / `nice` / `nohup` / `stdbuf` / `flock` / `time` / `command`），
 * 提取真实内层可执行命令与参数，确保持久化放行规则不会锚定在包装器上。
 */
export function unwrapCommandWrappers(argv: string[]): string[] {
  if (!Array.isArray(argv) || argv.length === 0) return [];
  let current = argv.slice();

  for (
    let depth = 0;
    depth < MAX_WRAPPER_DEPTH && current.length > 0;
    depth += 1
  ) {
    const base = binBasename(current[0]);
    if (!TRANSPARENT_COMMAND_WRAPPERS.has(base)) break;

    const next = unwrapSingleWrapper(base, current);
    if (!next || next.length === 0 || next === current) break;
    current = next;
  }

  return current;
}

function unwrapSingleWrapper(base: string, argv: string[]): string[] | null {
  switch (base) {
    case "env": {
      let idx = 1;
      let optionsDone = false;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (!optionsDone && arg === "--") {
          optionsDone = true;
          idx += 1;
          continue;
        }
        if (!optionsDone && arg.startsWith("-") && arg !== "-") {
          if (arg === "-S" || arg === "--split-string") {
            const payload = argv[idx + 1];
            if (typeof payload === "string") {
              const inner = tokenizeShellCommand(payload)
                .tokens.filter((t) => t.kind === "word")
                .map((t) => t.value);
              const rest = argv.slice(idx + 2);
              const combined = [...inner, ...rest];
              return combined.length > 0 ? combined : null;
            }
            return null;
          }
          if (arg.startsWith("--split-string=")) {
            const payload = arg.slice("--split-string=".length);
            const inner = tokenizeShellCommand(payload)
              .tokens.filter((t) => t.kind === "word")
              .map((t) => t.value);
            const combined = [...inner, ...argv.slice(idx + 1)];
            return combined.length > 0 ? combined : null;
          }
          if (
            arg === "-u" ||
            arg === "--unset" ||
            arg === "-C" ||
            arg === "--chdir" ||
            arg === "-P" ||
            arg === "-a" ||
            arg === "--argv0"
          ) {
            idx += 2;
            continue;
          }
          idx += 1;
          continue;
        }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          idx += 1;
          continue;
        }
        break;
      }
      return idx < argv.length ? argv.slice(idx) : null;
    }

    case "timeout": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (
          arg === "-k" ||
          arg === "--kill-after" ||
          arg === "-s" ||
          arg === "--signal"
        ) {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      // 跳过必选的 <DURATION> 位置参数
      if (idx + 1 < argv.length) {
        return argv.slice(idx + 1);
      }
      return null;
    }

    case "nice": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (arg === "-n" || arg === "--adjustment") {
          idx += 2;
          continue;
        }
        if (
          arg.startsWith("--adjustment=") ||
          /^-n-?\d+$/.test(arg) ||
          /^-\d+$/.test(arg)
        ) {
          idx += 1;
          continue;
        }
        break;
      }
      return idx < argv.length ? argv.slice(idx) : null;
    }

    case "nohup": {
      let idx = 1;
      if (argv[idx] === "--") idx += 1;
      return idx < argv.length ? argv.slice(idx) : null;
    }

    case "stdbuf": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (
          arg === "-i" ||
          arg === "-o" ||
          arg === "-e" ||
          arg === "--input" ||
          arg === "--output" ||
          arg === "--error"
        ) {
          idx += 2;
          continue;
        }
        if (
          arg.startsWith("--input=") ||
          arg.startsWith("--output=") ||
          arg.startsWith("--error=") ||
          /^-[ioe].+$/.test(arg)
        ) {
          idx += 1;
          continue;
        }
        break;
      }
      return idx < argv.length ? argv.slice(idx) : null;
    }

    case "flock": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        // `flock <lock> -c "<shell cmd>"` 走 shell 解释，不按直接 argv 剥离
        if (
          arg === "-c" ||
          arg === "--command" ||
          arg.startsWith("--command=")
        ) {
          return null;
        }
        if (
          arg === "-w" ||
          arg === "--wait" ||
          arg === "--timeout" ||
          arg === "-E" ||
          arg === "--conflict-exit-code"
        ) {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      // 跳过必选的 <lockfile | fd> 位置参数
      if (idx + 1 < argv.length) {
        const nextIdx = idx + 1;
        if (
          argv[nextIdx] === "-c" ||
          argv[nextIdx] === "--command" ||
          argv[nextIdx].startsWith("--command=")
        ) {
          return null;
        }
        return argv.slice(nextIdx);
      }
      return null;
    }

    case "time": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (
          arg === "-f" ||
          arg === "--format" ||
          arg === "-o" ||
          arg === "--output"
        ) {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      return idx < argv.length ? argv.slice(idx) : null;
    }

    case "command": {
      let idx = 1;
      while (idx < argv.length) {
        const arg = argv[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        // `command -v` / `command -V` 仅查询命令路径，并非执行
        if (
          arg === "-v" ||
          arg === "-V" ||
          (/^-[pvV]+$/.test(arg) && (arg.includes("v") || arg.includes("V")))
        ) {
          return null;
        }
        if (arg === "-p") {
          idx += 1;
          continue;
        }
        break;
      }
      return idx < argv.length ? argv.slice(idx) : null;
    }

    default:
      return null;
  }
}

/** 仅在黑名单/批量删除检测内部剥离 sudo/doas 提权前缀（不放宽持久化规则合成）。 */
function stripPrivilegeWrappersForInspection(argv: string[]): string[] {
  let current = unwrapCommandWrappers(argv);
  for (
    let depth = 0;
    depth < MAX_WRAPPER_DEPTH && current.length > 0;
    depth += 1
  ) {
    const base = binBasename(current[0]);
    if (base === "sudo") {
      let idx = 1;
      while (idx < current.length) {
        const arg = current[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (
          arg === "-u" ||
          arg === "-g" ||
          arg === "-C" ||
          arg === "-D" ||
          arg === "-h" ||
          arg === "-p" ||
          arg === "-r" ||
          arg === "-t" ||
          arg === "-T" ||
          arg === "-U"
        ) {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          idx += 1;
          continue;
        }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          idx += 1;
          continue;
        }
        break;
      }
      if (idx < current.length) {
        current = unwrapCommandWrappers(current.slice(idx));
        continue;
      }
      break;
    }
    if (base === "doas") {
      let idx = 1;
      while (idx < current.length) {
        const arg = current[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (arg === "-u" || arg === "-C") {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          idx += 1;
          continue;
        }
        break;
      }
      if (idx < current.length) {
        current = unwrapCommandWrappers(current.slice(idx));
        continue;
      }
      break;
    }
    break;
  }
  return current;
}

interface ParsedStage {
  words: ShellToken[];
  redirectTargets: string[];
}

function splitIntoPipelines(tokens: ShellToken[]): ParsedStage[][] {
  const pipelines: ParsedStage[][] = [];
  let currentPipeline: ParsedStage[] = [];
  let currentWords: ShellToken[] = [];
  let currentRedirects: string[] = [];

  const flushStage = () => {
    if (currentWords.length > 0 || currentRedirects.length > 0) {
      currentPipeline.push({
        words: currentWords,
        redirectTargets: currentRedirects,
      });
      currentWords = [];
      currentRedirects = [];
    }
  };

  const flushPipeline = () => {
    flushStage();
    if (currentPipeline.length > 0) {
      pipelines.push(currentPipeline);
      currentPipeline = [];
    }
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === "operator") {
      if (tok.value === "|") {
        flushStage();
        continue;
      }
      if (isChainSeparator(tok.value)) {
        flushPipeline();
        continue;
      }
      if (isRedirectOperator(tok.value)) {
        const target = tokens[i + 1];
        if (target && target.kind === "word") {
          if (tok.value.includes(">")) {
            currentRedirects.push(target.value);
          }
          i += 1;
        }
        continue;
      }
      continue;
    }
    currentWords.push(tok);
  }
  flushPipeline();
  return pipelines;
}

function extractCommandSubstitutions(text: string): string[] {
  const out: string[] = [];
  // 提取 $(...) 内部命令
  for (let i = 0; i < text.length - 1; i += 1) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 1;
      const start = i + 2;
      let j = start;
      while (j < text.length && depth > 0) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const inner = text.slice(start, j - 1).trim();
        if (inner) out.push(inner);
        i = j - 1;
      }
    } else if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        const inner = text.slice(i + 1, end).trim();
        if (inner) out.push(inner);
        i = end;
      }
    }
  }
  return out;
}

function extractInlineShellPayloads(argv: string[]): string[] {
  if (argv.length < 2) return [];
  const base = binBasename(argv[0]);
  const payloads: string[] = [];

  if (
    base === "sh" ||
    base === "bash" ||
    base === "zsh" ||
    base === "dash" ||
    base === "ksh" ||
    base === "fish" ||
    base === "ash"
  ) {
    for (let i = 1; i < argv.length - 1; i += 1) {
      const arg = argv[i];
      if (arg === "-c" || (/^-[A-Za-z]+$/.test(arg) && arg.includes("c"))) {
        payloads.push(argv[i + 1]);
        break;
      }
    }
  } else if (base === "eval") {
    const joined = argv.slice(1).join(" ").trim();
    if (joined) payloads.push(joined);
  } else if (base === "cmd" || base === "cmd.exe") {
    for (let i = 1; i < argv.length - 1; i += 1) {
      const lower = argv[i].toLowerCase();
      if (lower === "/c" || lower === "/k") {
        payloads.push(argv.slice(i + 1).join(" "));
        break;
      }
    }
  } else if (
    base === "powershell" ||
    base === "pwsh" ||
    base === "powershell.exe"
  ) {
    for (let i = 1; i < argv.length - 1; i += 1) {
      const lower = argv[i].toLowerCase();
      if (lower === "-c" || lower === "-command") {
        payloads.push(argv.slice(i + 1).join(" "));
        break;
      }
    }
  }

  return payloads;
}

function isDangerousRmTarget(rawTarget: string): boolean {
  const trimmed = rawTarget.trim();
  if (!trimmed) return false;
  // 折叠多余斜杠，去掉末尾非根斜杠
  const collapsed = trimmed.replace(/\/+/g, "/");
  const norm =
    collapsed.length > 1 && collapsed.endsWith("/")
      ? collapsed.slice(0, -1)
      : collapsed;

  if (
    norm === "/" ||
    norm === "/*" ||
    norm === "/.*" ||
    norm === "*" ||
    norm === ".*" ||
    norm === "." ||
    norm === "./*" ||
    norm === "./.*" ||
    norm === "~" ||
    norm === "~/*" ||
    norm === "~root" ||
    norm === "~root/*" ||
    norm === "$HOME" ||
    norm === "${HOME}" ||
    norm === "$HOME/*" ||
    norm === "${HOME}/*"
  ) {
    return true;
  }

  // 父目录路径：`..`, `../..`, `../*`
  if (norm === ".." || /^(?:\.\.\/)+(?:\.\.|\*)?$/.test(norm)) {
    return true;
  }

  // 关键系统根子目录整体删除：`/etc`, `/etc/*`, `/usr`, `/Users/*` 等
  const lower = norm.toLowerCase();
  if (CRITICAL_SYSTEM_DIRS.has(lower)) return true;
  if (lower.endsWith("/*")) {
    const parent = lower.slice(0, -2);
    if (CRITICAL_SYSTEM_DIRS.has(parent)) return true;
  }

  return false;
}

function isDangerousWindowsDeleteTarget(rawTarget: string): boolean {
  const trimmed = rawTarget.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return (
    /^[a-z]:(?:\\?\*?)?$/.test(lower) ||
    lower === "\\" ||
    lower === "\\*" ||
    lower === "/" ||
    lower === "/*" ||
    lower === "*" ||
    lower === ".." ||
    lower === "..\\" ||
    lower === "..\\*" ||
    lower === "~" ||
    lower === "%userprofile%" ||
    lower === "%systemdrive%" ||
    lower === "%systemdrive%\\" ||
    lower === "$env:userprofile"
  );
}

function checkRmRecursiveDeny(
  argv: string[],
): NonOverridableCommandDenyResult | null {
  let hasRecursive = false;
  let optionsEnded = false;
  const targets: string[] = [];

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && arg.startsWith("-") && arg !== "-") {
      if (arg === "--recursive") {
        hasRecursive = true;
      } else if (
        /^-[A-Za-z]+$/.test(arg) &&
        (arg.includes("r") || arg.includes("R"))
      ) {
        hasRecursive = true;
      }
      continue;
    }
    targets.push(arg);
  }

  if (!hasRecursive) return null;
  for (const target of targets) {
    if (isDangerousRmTarget(target)) {
      return {
        denied: true,
        category: "recursive_root_delete",
        reason: `禁止不可逆递归删除高危目标（rm -r ${target}）`,
        matchedFragment: `rm -r ${target}`,
      };
    }
  }
  return null;
}

function checkWindowsDeleteDeny(
  argv: string[],
): NonOverridableCommandDenyResult | null {
  const base = binBasename(argv[0]);
  if (base === "rd" || base === "rmdir") {
    let hasRecursive = false;
    const targets: string[] = [];
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      const lower = arg.toLowerCase();
      if (lower === "/s") {
        hasRecursive = true;
        continue;
      }
      if (lower === "/q") continue;
      targets.push(arg);
    }
    if (!hasRecursive) return null;
    for (const target of targets) {
      if (isDangerousWindowsDeleteTarget(target)) {
        return {
          denied: true,
          category: "recursive_root_delete",
          reason: `禁止 Windows 递归删除根目录/高危目标（${base} /s ${target}）`,
          matchedFragment: `${base} /s ${target}`,
        };
      }
    }
    return null;
  }

  if (base === "del" || base === "erase") {
    let hasRecursive = false;
    const targets: string[] = [];
    for (let i = 1; i < argv.length; i += 1) {
      const lower = argv[i].toLowerCase();
      if (lower === "/s") {
        hasRecursive = true;
        continue;
      }
      if (lower.startsWith("/")) continue;
      targets.push(argv[i]);
    }
    if (!hasRecursive) return null;
    for (const target of targets) {
      if (isDangerousWindowsDeleteTarget(target)) {
        return {
          denied: true,
          category: "recursive_root_delete",
          reason: `禁止递归清空根目录/高危目标（${base} /s ${target}）`,
          matchedFragment: `${base} /s ${target}`,
        };
      }
    }
    return null;
  }

  if (base === "remove-item" || base === "ri") {
    let hasRecursive = false;
    const targets: string[] = [];
    for (let i = 1; i < argv.length; i += 1) {
      const lower = argv[i].toLowerCase();
      if (lower === "-recurse" || lower === "-r") {
        hasRecursive = true;
        continue;
      }
      if (lower.startsWith("-")) continue;
      targets.push(argv[i]);
    }
    if (!hasRecursive) return null;
    for (const target of targets) {
      if (
        isDangerousWindowsDeleteTarget(target) ||
        isDangerousRmTarget(target)
      ) {
        return {
          denied: true,
          category: "recursive_root_delete",
          reason: `禁止递归删除高危目标（Remove-Item -Recurse ${target}）`,
          matchedFragment: `Remove-Item -Recurse ${target}`,
        };
      }
    }
  }
  return null;
}

/** 跳过 git 全局选项，定位真实的 git 子命令下标。 */
function findGitSubcommandIndex(argv: string[]): number {
  let idx = 1;
  while (idx < argv.length) {
    const arg = argv[idx];
    if (arg === "--") return -1;
    if (
      arg === "-C" ||
      arg === "-c" ||
      arg === "--git-dir" ||
      arg === "--work-tree" ||
      arg === "--namespace" ||
      arg === "--super-prefix" ||
      arg === "--config-env" ||
      arg === "--exec-path"
    ) {
      idx += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      idx += 1;
      continue;
    }
    return idx;
  }
  return -1;
}

function checkGitForcePushDeny(
  argv: string[],
): NonOverridableCommandDenyResult | null {
  const subIdx = findGitSubcommandIndex(argv);
  if (subIdx < 0 || argv[subIdx] !== "push") return null;

  let hasRawForce = false;
  let hasForceWithLease = false;

  for (let i = subIdx + 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg === "--force-with-lease" || arg.startsWith("--force-with-lease=")) {
      hasForceWithLease = true;
      continue;
    }
    if (arg === "--force" || (/^-[A-Za-z]+$/.test(arg) && arg.includes("f"))) {
      hasRawForce = true;
    }
  }

  if (hasRawForce && !hasForceWithLease) {
    return {
      denied: true,
      category: "force_push",
      reason:
        "禁止无 --force-with-lease 保护的 git push --force / -f 强制覆盖远端历史",
      matchedFragment: "git push --force",
    };
  }
  return null;
}

function checkDiskDestructionDeny(
  argv: string[],
): NonOverridableCommandDenyResult | null {
  const base = binBasename(argv[0]);
  if (DISK_DESTROY_BINS.has(base) || base.startsWith("mkfs.")) {
    return {
      denied: true,
      category: "disk_destruction",
      reason: `禁止磁盘格式化/分区破坏命令（${base}）`,
      matchedFragment: base,
    };
  }

  if (base === "dd") {
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      const devMatch = /^of=\/dev\/(.+)$/i.exec(arg);
      if (devMatch) {
        const devName = devMatch[1].toLowerCase();
        if (
          devName !== "null" &&
          devName !== "stdout" &&
          devName !== "stderr" &&
          !devName.startsWith("fd/")
        ) {
          return {
            denied: true,
            category: "disk_destruction",
            reason: `禁止使用 dd 直接覆写设备节点（${arg}）`,
            matchedFragment: `dd ${arg}`,
          };
        }
      }
      if (/^of=\\\\\.\\physicaldrive/i.test(arg)) {
        return {
          denied: true,
          category: "disk_destruction",
          reason: `禁止使用 dd 直接覆写物理磁盘（${arg}）`,
          matchedFragment: `dd ${arg}`,
        };
      }
    }
  }

  if (base === "shred") {
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (/^\/dev\/(?!null$).+/i.test(arg)) {
        return {
          denied: true,
          category: "disk_destruction",
          reason: `禁止对设备节点执行 shred 覆写（${arg}）`,
          matchedFragment: `shred ${arg}`,
        };
      }
    }
  }

  if (base === "format" || base === "format.com") {
    for (let i = 1; i < argv.length; i += 1) {
      if (/^[A-Za-z]:$/.test(argv[i])) {
        return {
          denied: true,
          category: "disk_destruction",
          reason: `禁止磁盘格式化命令（format ${argv[i]}）`,
          matchedFragment: `format ${argv[i]}`,
        };
      }
    }
  }

  return null;
}

function checkChmodWorldWritableDeny(
  argv: string[],
): NonOverridableCommandDenyResult | null {
  let hasRecursive = false;
  let hasWorldWritableMode = false;
  let matchedMode = "";

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") break;
    if (
      arg === "-R" ||
      arg === "--recursive" ||
      (/^-[A-Za-z]+$/.test(arg) && arg.includes("R"))
    ) {
      hasRecursive = true;
      continue;
    }
    if (arg.startsWith("-")) continue;

    // 匹配 777 / 0777 / 4777 等八进制全开放权限，或 a+rwx / ugo+rwx / a=rwx / o+w 等符号全写权限
    if (
      /^0*[0-7]?777$/.test(arg) ||
      /(?:^|,)(?:a|ugo|o)[+=][rwxXst]*w/.test(arg)
    ) {
      hasWorldWritableMode = true;
      matchedMode = arg;
    }
  }

  if (hasRecursive && hasWorldWritableMode) {
    return {
      denied: true,
      category: "recursive_world_chmod",
      reason: `禁止递归授予全局可写权限（chmod -R ${matchedMode}）`,
      matchedFragment: `chmod -R ${matchedMode}`,
    };
  }
  return null;
}

function checkAntiSelfKillDeny(
  argv: string[],
  selfPid: number,
): NonOverridableCommandDenyResult | null {
  const base = binBasename(argv[0]);

  if (base === "kill") {
    let optionsEnded = false;
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (!optionsEnded && arg === "--") {
        optionsEnded = true;
        continue;
      }
      if (!optionsEnded && (arg === "-l" || arg === "-L")) {
        return null;
      }
      if (
        !optionsEnded &&
        (arg === "-s" || arg === "--signal" || arg === "-n")
      ) {
        i += 1;
        continue;
      }
      if (!optionsEnded && arg.startsWith("-")) {
        // 注意 `kill -9 -1` 中第二个 `-1` 是 PID，而第一个 `-9`/`-TERM`/`-KILL` 是信号
        const looksLikeSignal =
          i === 1 &&
          (/^-\d+$/.test(arg) ||
            /^-(?:SIG)?[A-Z][A-Z0-9+-]*$/i.test(arg) ||
            arg.startsWith("--signal="));
        if (looksLikeSignal) continue;
      }

      if (arg === "$$" || arg === "$PPID" || arg === "${PPID}") {
        return {
          denied: true,
          category: "anti_self_kill",
          reason: `防自杀保护：禁止终止当前控制面/执行器进程（kill ${arg}）`,
          matchedFragment: `kill ${arg}`,
        };
      }

      if (/^-?\d+$/.test(arg)) {
        const pid = Number.parseInt(arg, 10);
        if (pid === selfPid || pid === -selfPid || pid === 0 || pid === -1) {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止向自身进程或全进程组发送终止信号（pid=${pid}, selfPid=${selfPid}）`,
            matchedFragment: `kill ${arg}`,
          };
        }
      }
    }
    return null;
  }

  if (base === "pkill" || base === "killall") {
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === "-P" || arg === "-g" || arg === "--parent") {
        const val = argv[i + 1];
        if (val === String(selfPid) || val === "0") {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止按自身 PID/进程组执行 ${base}`,
            matchedFragment: `${base} ${arg} ${val}`,
          };
        }
        i += 1;
        continue;
      }
      if (arg.startsWith("-")) continue;
      if (
        SELF_PROCESS_NAME_RE.test(arg) ||
        (Number.isInteger(selfPid) &&
          selfPid > 0 &&
          arg.includes(String(selfPid)))
      ) {
        return {
          denied: true,
          category: "anti_self_kill",
          reason: `防自杀保护：禁止按守护/执行器进程名终止自身服务（${base} ${arg}）`,
          matchedFragment: `${base} ${arg}`,
        };
      }
    }
    return null;
  }

  if (base === "taskkill" || base === "taskkill.exe") {
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      const lower = arg.toLowerCase();
      if (lower === "/pid" && argv[i + 1]) {
        const targetPid = Number.parseInt(argv[i + 1], 10);
        if (targetPid === selfPid) {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止 taskkill 终止自身 PID（${selfPid}）`,
            matchedFragment: `taskkill /PID ${selfPid}`,
          };
        }
        i += 1;
        continue;
      }
      if (lower.startsWith("/pid:")) {
        const targetPid = Number.parseInt(lower.slice(5), 10);
        if (targetPid === selfPid) {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止 taskkill 终止自身 PID（${selfPid}）`,
            matchedFragment: arg,
          };
        }
        continue;
      }
      if (lower === "/im" && argv[i + 1]) {
        if (SELF_PROCESS_NAME_RE.test(argv[i + 1])) {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止 taskkill 终止平台守护/执行器进程（${argv[i + 1]}）`,
            matchedFragment: `taskkill /IM ${argv[i + 1]}`,
          };
        }
        i += 1;
        continue;
      }
      if (lower.startsWith("/im:") && SELF_PROCESS_NAME_RE.test(arg.slice(4))) {
        return {
          denied: true,
          category: "anti_self_kill",
          reason: `防自杀保护：禁止 taskkill 终止平台守护/执行器进程（${arg.slice(4)}）`,
          matchedFragment: arg,
        };
      }
      if (lower === "/fi" && argv[i + 1]) {
        const filter = argv[i + 1];
        if (
          SELF_PROCESS_NAME_RE.test(filter) ||
          new RegExp(`\\bpid\\s+eq\\s+${selfPid}\\b`, "i").test(filter)
        ) {
          return {
            denied: true,
            category: "anti_self_kill",
            reason: `防自杀保护：禁止 taskkill 过滤器命中自身或平台进程（${filter}）`,
            matchedFragment: `taskkill /FI ${filter}`,
          };
        }
        i += 1;
      }
    }
  }

  return null;
}

function evaluateNonOverridableCommandDenyInternal(
  command: string,
  selfPid: number,
  depth: number,
): NonOverridableCommandDenyResult {
  if (typeof command !== "string" || command.trim().length === 0) {
    return { denied: false };
  }

  const parsed = tokenizeShellCommand(command);
  const cleaned = parsed.cleaned;

  // 1. Fork 炸弹（POSIX / Windows）
  if (FORK_BOMB_POSIX_RE.test(cleaned) || FORK_BOMB_WIN_RE.test(cleaned)) {
    return {
      denied: true,
      category: "fork_bomb",
      reason: "禁止执行 Fork 炸弹（拒绝服务/资源耗尽载荷）",
      matchedFragment: cleaned.slice(0, 64),
    };
  }

  // 2. 进程替换 / eval 远程脚本直接执行
  if (
    PROCESS_SUBSTITUTION_REMOTE_SHELL_RE.test(cleaned) ||
    EVAL_REMOTE_FETCH_RE.test(cleaned)
  ) {
    return {
      denied: true,
      category: "pipe_to_shell",
      reason: "禁止通过进程替换或 eval 直接执行远程拉取脚本",
      matchedFragment: cleaned.slice(0, 80),
    };
  }

  const pipelines = splitIntoPipelines(parsed.tokens);

  for (const pipeline of pipelines) {
    let sawRemoteFetchInPipeline = false;

    for (const stage of pipeline) {
      // 3. 重定向覆写原始块设备
      for (const redirTarget of stage.redirectTargets) {
        if (BLOCK_DEVICE_PATH_RE.test(redirTarget)) {
          return {
            denied: true,
            category: "disk_destruction",
            reason: `禁止重定向覆写块设备（> ${redirTarget}）`,
            matchedFragment: `> ${redirTarget}`,
          };
        }
      }

      const rawArgv = stage.words.map((w) => w.value);
      if (rawArgv.length === 0) continue;

      const argv = stripPrivilegeWrappersForInspection(rawArgv);
      if (argv.length === 0) continue;
      const base = binBasename(argv[0]);

      // 4. 远程管道执行（curl|wget ... | sh|bash|zsh|python...）
      if (sawRemoteFetchInPipeline && PIPE_TARGET_SHELL_BINS.has(base)) {
        return {
          denied: true,
          category: "pipe_to_shell",
          reason: `禁止将远程拉取内容直接通过管道送入解释器执行（| ${base}）`,
          matchedFragment: `| ${base}`,
        };
      }
      if (REMOTE_FETCH_BINS.has(base)) {
        sawRemoteFetchInPipeline = true;
      }

      // 5. 逐命令不可覆盖黑名单规则
      if (base === "rm") {
        const hit = checkRmRecursiveDeny(argv);
        if (hit) return hit;
      } else if (
        base === "rd" ||
        base === "rmdir" ||
        base === "del" ||
        base === "erase" ||
        base === "remove-item" ||
        base === "ri"
      ) {
        const hit = checkWindowsDeleteDeny(argv);
        if (hit) return hit;
      } else if (base === "git" || base === "git.exe") {
        const hit = checkGitForcePushDeny(argv);
        if (hit) return hit;
      } else if (base === "chmod") {
        const hit = checkChmodWorldWritableDeny(argv);
        if (hit) return hit;
      } else if (
        base === "kill" ||
        base === "pkill" ||
        base === "killall" ||
        base === "taskkill" ||
        base === "taskkill.exe"
      ) {
        const hit = checkAntiSelfKillDeny(argv, selfPid);
        if (hit) return hit;
      }

      const diskHit = checkDiskDestructionDeny(argv);
      if (diskHit) return diskHit;

      // 6. 递归检查 `bash -c "..."` / `eval "..."` / `cmd /c "..."` 包装的内联命令
      if (depth < MAX_INLINE_SHELL_DEPTH) {
        for (const payload of extractInlineShellPayloads(argv)) {
          const nested = evaluateNonOverridableCommandDenyInternal(
            payload,
            selfPid,
            depth + 1,
          );
          if (nested.denied) return nested;
        }
      }
    }
  }

  // 7. 递归检查 `$(...)` 与反引号内的命令替换
  if (depth < MAX_INLINE_SHELL_DEPTH && parsed.hasSubshell) {
    for (const sub of extractCommandSubstitutions(cleaned)) {
      const nested = evaluateNonOverridableCommandDenyInternal(
        sub,
        selfPid,
        depth + 1,
      );
      if (nested.denied) return nested;
    }
  }

  return { denied: false };
}

/**
 * 预策略、不可覆盖的命令黑名单判定（fail-closed）。
 * 命中后任何会话授权、持久化审批单或工具放行策略均不得覆盖。
 */
export function evaluateNonOverridableCommandDeny(
  command: string,
  selfPid: number = process.pid,
): NonOverridableCommandDenyResult {
  return evaluateNonOverridableCommandDenyInternal(command, selfPid, 0);
}

/**
 * 批量删除 / 高危清理检测：
 *  - `find ... -delete` 或 `find ... -exec/-execdir rm`
 *  - `... | xargs rm`
 *  - `git clean -fd`（含 `-f`/`--force` 且非 `-n`/`--dry-run`）
 *  - `robocopy ... /MIR` 或 `/PURGE`
 *  - `rm` 携带 >= 2 个位置目标或未加引号的通配符/花括号展开
 *
 * 返回 `{ isBatchDelete, reason }`，供调用方强制走单次人工确认（不可走持久放行）。
 */
export function detectBatchDeleteRisk(command: string): BatchDeleteRiskResult {
  if (typeof command !== "string" || command.trim().length === 0) {
    return { isBatchDelete: false };
  }

  const parsed = tokenizeShellCommand(command);
  const pipelines = splitIntoPipelines(parsed.tokens);

  for (const pipeline of pipelines) {
    for (const stage of pipeline) {
      const rawArgv = stage.words.map((w) => w.value);
      if (rawArgv.length === 0) continue;

      const argv = stripPrivilegeWrappersForInspection(rawArgv);
      if (argv.length === 0) continue;
      const base = binBasename(argv[0]);

      // find ... -delete / -exec rm
      if (base === "find") {
        for (let i = 1; i < argv.length; i += 1) {
          if (argv[i] === "-delete") {
            return {
              isBatchDelete: true,
              matchedPattern: "find_delete",
              reason:
                "检测到 find ... -delete 批量删除操作，需强制单次人工确认",
            };
          }
          if (
            (argv[i] === "-exec" || argv[i] === "-execdir") &&
            argv[i + 1] &&
            binBasename(argv[i + 1]) === "rm"
          ) {
            return {
              isBatchDelete: true,
              matchedPattern: "find_exec_rm",
              reason: "检测到 find -exec rm 批量删除操作，需强制单次人工确认",
            };
          }
        }
      }

      // xargs rm
      if (base === "xargs") {
        for (let i = 1; i < argv.length; i += 1) {
          const arg = argv[i];
          if (
            arg === "-I" ||
            arg === "-L" ||
            arg === "-n" ||
            arg === "-P" ||
            arg === "-s" ||
            arg === "-d" ||
            arg === "-E"
          ) {
            i += 1;
            continue;
          }
          if (arg.startsWith("-")) continue;
          if (binBasename(arg) === "rm") {
            return {
              isBatchDelete: true,
              matchedPattern: "xargs_rm",
              reason: "检测到 xargs rm 批量删除操作，需强制单次人工确认",
            };
          }
          break;
        }
      }

      // git clean -fd（排除 dry-run -n / --dry-run）
      if (base === "git" || base === "git.exe") {
        const subIdx = findGitSubcommandIndex(argv);
        if (subIdx >= 0 && argv[subIdx] === "clean") {
          let hasForce = false;
          let hasDryRun = false;
          for (let i = subIdx + 1; i < argv.length; i += 1) {
            const arg = argv[i];
            if (arg === "--") break;
            if (
              arg === "--dry-run" ||
              (/^-[A-Za-z]+$/.test(arg) && arg.includes("n"))
            ) {
              hasDryRun = true;
            }
            if (
              arg === "--force" ||
              (/^-[A-Za-z]+$/.test(arg) && arg.includes("f"))
            ) {
              hasForce = true;
            }
          }
          if (hasForce && !hasDryRun) {
            return {
              isBatchDelete: true,
              matchedPattern: "git_clean",
              reason: "检测到 git clean 强制批量清理操作，需强制单次人工确认",
            };
          }
        }
      }

      // robocopy /MIR | /PURGE
      if (base === "robocopy" || base === "robocopy.exe") {
        for (let i = 1; i < argv.length; i += 1) {
          const upper = argv[i].toUpperCase();
          if (upper === "/MIR" || upper === "/PURGE") {
            return {
              isBatchDelete: true,
              matchedPattern: "robocopy_mirror_or_purge",
              reason: `检测到 robocopy ${upper} 镜像/清理删除操作，需强制单次人工确认`,
            };
          }
        }
      }

      // rm 携带 >= 2 个目标或未加引号的通配符/花括号展开
      if (base === "rm") {
        // 需要原始 ShellToken 以区分未加引号的通配符与加引号字面文件名
        const rmStartIdx = stage.words.findIndex(
          (w) => binBasename(w.value) === "rm",
        );
        const rmTokens =
          rmStartIdx >= 0 ? stage.words.slice(rmStartIdx + 1) : [];
        let optionsEnded = false;
        const targets: ShellToken[] = [];
        for (const tok of rmTokens) {
          if (!optionsEnded && tok.value === "--") {
            optionsEnded = true;
            continue;
          }
          if (!optionsEnded && tok.value.startsWith("-") && tok.value !== "-") {
            continue;
          }
          targets.push(tok);
        }
        if (targets.some((t) => t.hasUnquotedGlob)) {
          return {
            isBatchDelete: true,
            matchedPattern: "rm_unquoted_glob",
            reason:
              "检测到 rm 携带未加引号的通配符批量删除，需强制单次人工确认",
          };
        }
        if (targets.length >= 2) {
          return {
            isBatchDelete: true,
            matchedPattern: "rm_multi_target",
            reason: `检测到 rm 同时删除 ${targets.length} 个目标，需强制单次人工确认`,
          };
        }
      }
    }
  }

  return { isBatchDelete: false };
}

function hasPathLikeShape(arg: string): boolean {
  return (
    arg.includes("/") ||
    arg.includes("\\") ||
    arg.startsWith("~") ||
    arg === "." ||
    arg === ".." ||
    WINDOWS_DRIVE_PATH_RE.test(arg) ||
    WINDOWS_DRIVE_PREFIX_RE.test(arg)
  );
}

function hasGlobOrExpansion(arg: string): boolean {
  return /[*?[\]$`]/.test(arg);
}

function isAllowedSafeBinExecutable(rawBin: string): string | null {
  if (!rawBin || hasGlobOrExpansion(rawBin)) return null;
  // 只允许裸命令名或标准系统目录 `/bin/<name>` / `/usr/bin/<name>`，拒绝相对路径与任意路径
  if (rawBin.includes("/") || rawBin.includes("\\")) {
    const match = /^\/(?:usr\/)?bin\/([a-z]+)$/.exec(rawBin);
    if (!match) return null;
    return match[1];
  }
  return rawBin;
}

/**
 * 纯 AST 仅标准输入管道过滤器校验器：
 *  - 仅放行 `cut` / `uniq` / `head` / `tail` / `tr` / `wc`；
 *  - 显式排除解释器（`python` / `node` / `bash` / `sh` / `awk` / `sed` / `jq` 等）；
 *  - 拒绝任何位置文件参数、路径形态参数、通配符、环境变量展开以及文件标志
 *    （`-f` [cut 数值字段列表除外] / `-o` / `-r` / `--files0-from`）。
 */
export function isSafeStdinOnlyPipelineBin(argv: string[]): boolean {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const bin = isAllowedSafeBinExecutable(argv[0]);
  if (!bin) return false;
  if (EXCLUDED_PIPELINE_INTERPRETERS.has(bin)) return false;
  if (!SAFE_STDIN_ONLY_PIPELINE_BINS.has(bin)) return false;

  const args = argv.slice(1);

  // 通用前置防线：拒绝任何通配符、变量/命令展开、路径形态以及显式文件标志
  for (const arg of args) {
    if (typeof arg !== "string") return false;
    if (hasGlobOrExpansion(arg)) return false;
    const isTrControlEscape = bin === "tr" && /^\\[nrt]$/.test(arg);
    if (!isTrControlEscape && hasPathLikeShape(arg)) return false;
    if (
      arg === "--files0-from" ||
      arg.startsWith("--files0-from=") ||
      arg === "--file" ||
      arg.startsWith("--file=") ||
      arg === "--output" ||
      arg.startsWith("--output=") ||
      arg === "--follow" ||
      arg.startsWith("--follow=") ||
      arg === "--recursive"
    ) {
      return false;
    }
    if (
      arg.startsWith("-") &&
      !arg.startsWith("--") &&
      arg.length > 1 &&
      /^-[A-Za-z]+$/.test(arg)
    ) {
      if (
        arg.includes("o") ||
        arg.includes("r") ||
        arg.includes("R") ||
        arg.includes("F")
      ) {
        return false;
      }
      if (bin !== "cut" && arg.includes("f")) {
        return false;
      }
    }
  }

  // 按命令精确校验 AST 选项与位置参数
  switch (bin) {
    case "head":
    case "tail": {
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (
          arg === "-n" ||
          arg === "-c" ||
          arg === "--lines" ||
          arg === "--bytes"
        ) {
          const val = args[i + 1];
          if (!val || !SAFE_INT_RE.test(val)) return false;
          i += 1;
          continue;
        }
        if (
          /^-[nc][+-]?\d+$/.test(arg) ||
          /^--(?:lines|bytes)=[+-]?\d+$/.test(arg) ||
          /^-\d+$/.test(arg) ||
          arg === "-q" ||
          arg === "--quiet" ||
          arg === "--silent" ||
          arg === "-v" ||
          arg === "--verbose" ||
          arg === "-z" ||
          arg === "--zero-terminated"
        ) {
          continue;
        }
        return false;
      }
      return true;
    }

    case "wc": {
      for (const arg of args) {
        if (
          arg === "--lines" ||
          arg === "--words" ||
          arg === "--bytes" ||
          arg === "--chars" ||
          arg === "--max-line-length" ||
          /^-[lwcLm]+$/.test(arg)
        ) {
          continue;
        }
        return false;
      }
      return true;
    }

    case "uniq": {
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (
          arg === "-s" ||
          arg === "-w" ||
          arg === "--skip-chars" ||
          arg === "--check-chars"
        ) {
          const val = args[i + 1];
          if (!val || !/^\d+$/.test(val)) return false;
          i += 1;
          continue;
        }
        if (
          /^-[sw]\d+$/.test(arg) ||
          /^--(?:skip-chars|check-chars)=\d+$/.test(arg) ||
          arg === "--count" ||
          arg === "--repeated" ||
          arg === "--unique" ||
          arg === "--ignore-case" ||
          arg === "--zero-terminated" ||
          /^-[cdDuiz]+$/.test(arg)
        ) {
          continue;
        }
        return false;
      }
      return true;
    }

    case "cut": {
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (
          arg === "-b" ||
          arg === "-c" ||
          arg === "-f" ||
          arg === "--bytes" ||
          arg === "--characters" ||
          arg === "--fields"
        ) {
          const val = args[i + 1];
          if (!val || !CUT_RANGE_RE.test(val)) return false;
          i += 1;
          continue;
        }
        if (/^-[bcf](.+)$/.test(arg)) {
          const range = arg.slice(2);
          if (!CUT_RANGE_RE.test(range)) return false;
          continue;
        }
        if (/^--(?:bytes|characters|fields)=(.+)$/.test(arg)) {
          const range = arg.slice(arg.indexOf("=") + 1);
          if (!CUT_RANGE_RE.test(range)) return false;
          continue;
        }
        if (arg === "-d" || arg === "--delimiter") {
          const delim = args[i + 1];
          if (
            delim === undefined ||
            delim.length === 0 ||
            delim.length > 2 ||
            hasPathLikeShape(delim) ||
            hasGlobOrExpansion(delim)
          ) {
            return false;
          }
          i += 1;
          continue;
        }
        if (arg.startsWith("-d") && arg.length >= 3 && arg.length <= 4) {
          const delim = arg.slice(2);
          if (hasPathLikeShape(delim) || hasGlobOrExpansion(delim))
            return false;
          continue;
        }
        if (arg.startsWith("--delimiter=")) {
          const delim = arg.slice("--delimiter=".length);
          if (
            delim.length === 0 ||
            delim.length > 2 ||
            hasPathLikeShape(delim) ||
            hasGlobOrExpansion(delim)
          ) {
            return false;
          }
          continue;
        }
        if (arg === "--output-delimiter") {
          const delim = args[i + 1];
          if (
            delim === undefined ||
            delim.length > 16 ||
            hasPathLikeShape(delim) ||
            hasGlobOrExpansion(delim)
          ) {
            return false;
          }
          i += 1;
          continue;
        }
        if (arg.startsWith("--output-delimiter=")) {
          const delim = arg.slice("--output-delimiter=".length);
          if (
            delim.length > 16 ||
            hasPathLikeShape(delim) ||
            hasGlobOrExpansion(delim)
          ) {
            return false;
          }
          continue;
        }
        if (
          arg === "-s" ||
          arg === "--only-delimited" ||
          arg === "-z" ||
          arg === "--zero-terminated" ||
          arg === "-n" ||
          arg === "--complement"
        ) {
          continue;
        }
        return false;
      }
      return true;
    }

    case "tr": {
      let operandCount = 0;
      let optionsEnded = false;
      for (const arg of args) {
        if (!optionsEnded && arg === "--") {
          optionsEnded = true;
          continue;
        }
        if (!optionsEnded && arg.startsWith("-") && arg !== "-") {
          if (
            arg === "--complement" ||
            arg === "--delete" ||
            arg === "--squeeze-repeats" ||
            arg === "--truncate-set1" ||
            /^-[cCdst]+$/.test(arg)
          ) {
            continue;
          }
          return false;
        }
        // `tr` 的位置参数是字符集而非文件；但仍拒绝空串/超长/路径形态
        if (arg.length === 0 || arg.length > 64 || arg.startsWith(".")) {
          return false;
        }
        operandCount += 1;
        if (operandCount > 2) return false;
      }
      return operandCount >= 1;
    }

    default:
      return false;
  }
}

/**
 * 合成安全的持久化放行规则：
 *  - 当且仅当命令 AST 完全干净（无重定向、无子 Shell、无管道/链式控制符、无通配符、无变量展开、
 *    未命中不可覆盖黑名单、非批量删除、剥离透明包装器后非解释器/破坏性命令且存在明确子命令）时，
 *    收敛为窄前缀 `<cmd> <subcmd>:*`；
 *  - 否则一律退回 `scope: "exact"` 精确匹配。
 */
export function synthesizeSafeCommandRule(
  command: string,
): SynthesizedCommandRule {
  const parsed = tokenizeShellCommand(command);
  const cleaned = parsed.cleaned.trim();

  if (!cleaned) {
    return {
      rulePattern: "",
      scope: "exact",
      reason: "空命令无法合成前缀规则，退回 exact",
    };
  }

  if (parsed.unclosedQuote || parsed.trailingEscape) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: "命令存在未闭合引号或悬空转义，按 fail-closed 退回 exact",
    };
  }

  if (
    parsed.hasRedirect ||
    parsed.hasSubshell ||
    parsed.hasControlOperator ||
    parsed.hasGlob ||
    parsed.hasExpansion
  ) {
    const hazards: string[] = [];
    if (parsed.hasRedirect) hazards.push("重定向");
    if (parsed.hasSubshell) hazards.push("子 Shell");
    if (parsed.hasControlOperator) hazards.push("管道/控制链");
    if (parsed.hasGlob) hazards.push("通配符");
    if (parsed.hasExpansion) hazards.push("变量展开");
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: `命令包含 ${hazards.join("/")}，不可放宽为前缀规则，退回 exact`,
    };
  }

  const denyCheck = evaluateNonOverridableCommandDeny(cleaned);
  if (denyCheck.denied) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: `命中不可覆盖黑名单（${denyCheck.category ?? "denied"}），禁止合成前缀规则`,
    };
  }

  const batchCheck = detectBatchDeleteRisk(cleaned);
  if (batchCheck.isBatchDelete) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: "命中批量删除风险，必须保持 exact 单次确认",
    };
  }

  const rawArgv = parsed.tokens
    .filter((t) => t.kind === "word")
    .map((t) => t.value);
  const unwrapped = unwrapCommandWrappers(rawArgv);

  if (unwrapped.length < 2) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: "缺少明确子命令（<cmd> <subcmd>），退回 exact",
    };
  }

  const cmdRaw = unwrapped[0];
  const cmdBase = binBasename(cmdRaw);
  const subcmd = unwrapped[1];

  if (NON_WIDENABLE_PREFIX_BINS.has(cmdBase)) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: `可执行程序 ${cmdBase} 属于解释器/提权/包装器/破坏性工具，禁止放宽为前缀规则`,
    };
  }

  if (
    cmdRaw.includes("/") ||
    cmdRaw.includes("\\") ||
    !SAFE_CMD_TOKEN_RE.test(cmdRaw)
  ) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: `主命令 ${cmdRaw} 非标准可执行标识，退回 exact`,
    };
  }

  if (
    !SAFE_SUBCMD_TOKEN_RE.test(subcmd) ||
    NON_WIDENABLE_SUBCOMMANDS.has(subcmd.toLowerCase())
  ) {
    return {
      rulePattern: cleaned,
      scope: "exact",
      reason: `子命令 ${subcmd} 为选项、路径或高危变更动作，退回 exact`,
    };
  }

  return {
    rulePattern: `${cmdRaw} ${subcmd}:*`,
    scope: "prefix",
    reason: `AST 校验通过且无重定向/子 Shell/通配符，收敛为窄前缀 ${cmdRaw} ${subcmd}:*`,
  };
}
