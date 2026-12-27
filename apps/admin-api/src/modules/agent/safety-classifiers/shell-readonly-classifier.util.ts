// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3793 > 900、lexAndSplitSegments@L237 函数体 530 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { stripInvisibleSmugglingChars } from "../../../common/utils/untrusted-content.util";
import {
  evaluateNonOverridableCommandDeny,
  type NonOverridableDenyCategory,
} from "../boundary/non-overridable-denylist.util";

/**
 * 零 I/O 深度 Argv/Flag 只读 Shell 分类器（fail-closed）。
 *
 * 职责：
 *  1. 预策略硬拒绝接入 `evaluateNonOverridableCommandDeny`（命中即返回 `hard_denied`）；
 *  2. 引号感知地拆分复合管道/链式语句（`&&` / `||` / `|` / `|&` / `;` / 换行），
 *     对子 Shell / 命令替换（`$(...)`、反引号、`<(...)`、`>(...)`、`(...)`）、
 *     未闭合引号、参数展开（`$VAR` / `${VAR}`）与后台执行 `&` 一律 fail-closed；
 *  3. 仅放行 `2>/dev/null` 与 `2>&1`（拒绝 `>` / `>>` / `<>` / `&>` / `<<` 等写或异常重定向）；
 *  4. 拒绝危险环境变量覆写（`PATH` / `LD_PRELOAD` / `LD_LIBRARY_PATH` / `NODE_OPTIONS` /
 *     `PYTHONPATH` / `GIT_SSH_COMMAND` / `BASH_ENV` 及其高危同族前缀）；
 *  5. 剥离安全包装器（`timeout` / `nice` / 仅含安全变量的 `env`）后，对内层真实可执行命令
 *     按逐命令子命令与参数白名单深度判定。
 */

export type ShellReadOnlyVerdict =
  "read_only_safe" | "requires_approval" | "hard_denied";

export interface ShellClassifiedSegment {
  /** 经凭据脱敏后的命令片段原文 */
  raw: string;
  /** 剥离安全包装器后的目标命令名（basename；无法解析时为空串） */
  command: string;
  /** 单段只读分类结论 */
  verdict: ShellReadOnlyVerdict;
  /** 判定依据说明 */
  reason: string;
}

export interface ShellReadOnlyClassificationResult {
  verdict: ShellReadOnlyVerdict;
  segments: ShellClassifiedSegment[];
  summary: string;
  hardDenyCategory?: NonOverridableDenyCategory;
}

export const SHELL_CLASSIFIER_MAX_COMMAND_LENGTH = 16_384;
const MAX_WRAPPER_DEPTH = 8;
const MAX_SUMMARY_LENGTH = 500;
const MAX_RAW_SEGMENT_LENGTH = 512;

/** 显式禁止的危险环境变量键名（大写规范化比较）。 */
export const DANGEROUS_ENV_OVERRIDE_NAMES: ReadonlySet<string> = new Set([
  "PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "LD_CONFIG",
  "LD_DEBUG",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "PYTHONHOME",
  "PYTHONUSERBASE",
  "PERL5OPT",
  "PERL5LIB",
  "RUBYOPT",
  "RUBYLIB",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  "MAVEN_OPTS",
  "GRADLE_OPTS",
  "GIT_SSH_COMMAND",
  "GIT_SSH",
  "GIT_EXEC_PATH",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_EXTERNAL_DIFF",
  "GIT_PAGER",
  "GIT_EDITOR",
  "GIT_SEQUENCE_EDITOR",
  "GIT_ASKPASS",
  "GIT_TEMPLATE_DIR",
  "GIT_PROXY_COMMAND",
  "GIT_UPLOAD_PACK",
  "SSH_ASKPASS",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "CDPATH",
  "IFS",
  "SHELLOPTS",
  "BASHOPTS",
  "PROMPT_COMMAND",
  "PS4",
  "GLOBIGNORE",
  "GCONV_PATH",
  "HOSTALIASES",
  "LOCPATH",
  "TMPDIR",
  "PAGER",
  "EDITOR",
  "VISUAL",
  "KUBECONFIG",
]);

const DANGEROUS_ENV_PREFIXES: readonly string[] = [
  "LD_",
  "DYLD_",
  "BASH_FUNC_",
  "GIT_CONFIG_",
];

/**
 * 只读模式下允许覆写的无副作用区域/色彩/显示环境变量白名单（严格 fail-closed）。
 * 任何不在白名单内的环境变量覆写（含 `TAR_OPTIONS` / `RIPGREP_CONFIG_PATH` /
 * `HOME` / `XDG_CONFIG_HOME` / `GIT_DIR` 等）均拒绝放行，统一要求人工审批。
 */
export const SAFE_READONLY_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_TIME",
  "LC_MESSAGES",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TERM",
  "NO_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "FORCE_COLOR",
  "COLUMNS",
  "LINES",
]);

const STANDARD_SYSTEM_BIN_PREFIXES: readonly string[] = [
  "/bin/",
  "/usr/bin/",
  "/usr/local/bin/",
  "/opt/homebrew/bin/",
];

const ENV_ASSIGN_NAME_RE = /^([A-Za-z_][A-Za-z0-9_]*)=/;
const TIMEOUT_DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/;
const INTEGER_RE = /^[+-]?\d+$/;

/** 允许的 `git` 只读子命令集合。 */
const ALLOWED_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "rev-parse",
  "ls-files",
]);

/** 允许的 `kubectl` 只读子命令集合。 */
const ALLOWED_KUBECTL_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "get",
  "describe",
  "logs",
  "top",
  "explain",
  "version",
]);

interface LexToken {
  kind: "word" | "separator" | "redirect" | "unsafe_op";
  value: string;
  raw: string;
  start: number;
  end: number;
  quoted: boolean;
  /** 键名部分是否未加引号（用于判断是否构成前导 ENV=VALUE 赋值）。 */
  unquotedPrefixBeforeEq: boolean;
  hasSubshell: boolean;
  hasBacktick: boolean;
  hasExpansion: boolean;
  hasAnsiCQuote: boolean;
}

interface LexedSegment {
  raw: string;
  tokens: LexToken[];
  issue: string | null;
}

interface LexResult {
  segments: LexedSegment[];
  globalIssue: string | null;
}

interface ArgCheckResult {
  safe: boolean;
  reason: string;
}

function scrubOutputText(text: string, maxLength: number): string {
  return sanitizeSecrets(text, { preserveDigests: true, maxLength });
}

function isDangerousEnvVarName(name: string): boolean {
  const upper = name.toUpperCase();
  if (DANGEROUS_ENV_OVERRIDE_NAMES.has(upper)) {
    return true;
  }
  return DANGEROUS_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

function isSafeReadOnlyEnvVarName(name: string): boolean {
  return SAFE_READONLY_ENV_ALLOWLIST.has(name);
}

function isExpansionStartAfterDollar(nextChar: string | undefined): boolean {
  if (!nextChar) return false;
  return (
    nextChar === "(" ||
    nextChar === "{" ||
    nextChar === "'" ||
    nextChar === '"' ||
    /[A-Za-z0-9_@*#?$!-]/.test(nextChar)
  );
}

/**
 * 词法分析并按复合操作符拆分命令片段。
 * 保留引号语义：单引号内部完全字面化；双引号与非引号中的 `$(...)`、反引号、
 * 参数展开、进程替换、子 Shell 分组、未闭合引号均做精确标记。
 */
function lexAndSplitSegments(input: string): LexResult {
  const tokens: LexToken[] = [];
  let globalIssue: string | null = null;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    if (ch === "\0") {
      globalIssue = "NUL byte detected in command";
      break;
    }

    if (ch === " " || ch === "\t") {
      i += 1;
      continue;
    }

    if (ch === "\n" || ch === "\r") {
      const start = i;
      i += 1;
      if (ch === "\r" && i < len && input[i] === "\n") {
        i += 1;
      }
      tokens.push({
        kind: "separator",
        value: "\n",
        raw: input.slice(start, i),
        start,
        end: i,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      continue;
    }

    // 未加引号且位于词首的 `#` 为注释，持续到行尾
    if (ch === "#") {
      while (i < len && input[i] !== "\n" && input[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    // 三字符重定向操作符
    const three = input.slice(i, i + 3);
    if (three === "<<<" || three === "&>>") {
      tokens.push({
        kind: "redirect",
        value: three,
        raw: three,
        start: i,
        end: i + 3,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 3;
      continue;
    }

    // 二字符操作符
    const two = input.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === "|&") {
      tokens.push({
        kind: "separator",
        value: two,
        raw: two,
        start: i,
        end: i + 2,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 2;
      continue;
    }
    if (two === ";;" || two === "<(" || two === ">(") {
      tokens.push({
        kind: "unsafe_op",
        value: two,
        raw: two,
        start: i,
        end: i + 2,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: two === "<(" || two === ">(",
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 2;
      continue;
    }
    if (
      two === ">>" ||
      two === "<<" ||
      two === "<>" ||
      two === ">|" ||
      two === ">&" ||
      two === "<&" ||
      two === "&>"
    ) {
      tokens.push({
        kind: "redirect",
        value: two,
        raw: two,
        start: i,
        end: i + 2,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 2;
      continue;
    }

    // 单字符操作符
    if (ch === "|" || ch === ";") {
      tokens.push({
        kind: "separator",
        value: ch,
        raw: ch,
        start: i,
        end: i + 1,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "&") {
      tokens.push({
        kind: "unsafe_op",
        value: ch,
        raw: ch,
        start: i,
        end: i + 1,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: ch === "(" || ch === ")",
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 1;
      continue;
    }
    if (ch === ">" || ch === "<") {
      tokens.push({
        kind: "redirect",
        value: ch,
        raw: ch,
        start: i,
        end: i + 1,
        quoted: false,
        unquotedPrefixBeforeEq: false,
        hasSubshell: false,
        hasBacktick: false,
        hasExpansion: false,
        hasAnsiCQuote: false,
      });
      i += 1;
      continue;
    }

    // 普通 word token
    const start = i;
    let value = "";
    let quoted = false;
    let seenEq = false;
    let quotedBeforeEq = false;
    let hasSubshell = false;
    let hasBacktick = false;
    let hasExpansion = false;
    let hasAnsiCQuote = false;
    let emittedFdRedirect = false;

    while (i < len) {
      const c = input[i];
      if (c === "\0") {
        globalIssue = "NUL byte detected in command";
        break;
      }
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
        // 文件描述符前缀重定向（如 `2>/dev/null`、`2>&1`、`1>>out`）
        if (value.length > 0 && /^\d+$/.test(value) && !quoted) {
          let opLen = 1;
          const nextTwo = input.slice(i, i + 2);
          if (
            nextTwo === ">>" ||
            nextTwo === "<<" ||
            nextTwo === "<>" ||
            nextTwo === ">|" ||
            nextTwo === ">&" ||
            nextTwo === "<&"
          ) {
            opLen = 2;
          }
          const opRaw = value + input.slice(i, i + opLen);
          tokens.push({
            kind: "redirect",
            value: opRaw,
            raw: opRaw,
            start,
            end: i + opLen,
            quoted: false,
            unquotedPrefixBeforeEq: false,
            hasSubshell: false,
            hasBacktick: false,
            hasExpansion: false,
            hasAnsiCQuote: false,
          });
          i += opLen;
          emittedFdRedirect = true;
          break;
        }
        break;
      }

      // 单引号：字面原样读取，不触发任何展开或命令替换
      if (c === "'") {
        quoted = true;
        if (!seenEq) quotedBeforeEq = true;
        i += 1;
        let closed = false;
        while (i < len) {
          if (input[i] === "\0") {
            globalIssue = "NUL byte detected in command";
            break;
          }
          if (input[i] === "'") {
            closed = true;
            i += 1;
            break;
          }
          value += input[i];
          i += 1;
        }
        if (!closed && !globalIssue) {
          globalIssue = "Unclosed single quote in command";
        }
        continue;
      }

      // 双引号：检测 `$(...)`、反引号及 `$VAR` / `${...}` 展开
      if (c === '"') {
        quoted = true;
        if (!seenEq) quotedBeforeEq = true;
        i += 1;
        let closed = false;
        while (i < len) {
          const dc = input[i];
          if (dc === "\0") {
            globalIssue = "NUL byte detected in command";
            break;
          }
          if (dc === '"') {
            closed = true;
            i += 1;
            break;
          }
          if (dc === "\\" && i + 1 < len) {
            const next = input[i + 1];
            if (
              next === '"' ||
              next === "\\" ||
              next === "$" ||
              next === "`" ||
              next === "\n"
            ) {
              if (next !== "\n") {
                value += next;
              }
              i += 2;
              continue;
            }
          }
          if (dc === "$") {
            const next = input[i + 1];
            if (next === "(") {
              hasSubshell = true;
              hasExpansion = true;
              let depth = 1;
              value += "$(";
              i += 2;
              while (i < len && depth > 0) {
                const sc = input[i];
                if (sc === "(") depth += 1;
                else if (sc === ")") depth -= 1;
                value += sc;
                i += 1;
              }
              continue;
            }
            if (isExpansionStartAfterDollar(next)) {
              hasExpansion = true;
            }
          } else if (dc === "`") {
            hasBacktick = true;
            hasSubshell = true;
            hasExpansion = true;
            value += "`";
            i += 1;
            while (i < len) {
              const bc = input[i];
              value += bc;
              i += 1;
              if (bc === "`") break;
            }
            continue;
          }
          value += dc;
          i += 1;
        }
        if (!closed && !globalIssue) {
          globalIssue = "Unclosed double quote in command";
        }
        continue;
      }

      // 反斜杠转义
      if (c === "\\") {
        if (i + 1 < len) {
          const next = input[i + 1];
          if (next === "\n") {
            // 行续接
            i += 2;
            continue;
          }
          quoted = true;
          if (!seenEq) quotedBeforeEq = true;
          value += next;
          i += 2;
          continue;
        }
        if (!globalIssue) {
          globalIssue = "Trailing unescaped backslash in command";
        }
        i += 1;
        continue;
      }

      // 未加引号的 `$...`
      if (c === "$") {
        const next = input[i + 1];
        if (next === "(") {
          hasSubshell = true;
          hasExpansion = true;
          let depth = 1;
          value += "$(";
          i += 2;
          while (i < len && depth > 0) {
            const sc = input[i];
            if (sc === "(") depth += 1;
            else if (sc === ")") depth -= 1;
            value += sc;
            i += 1;
          }
          continue;
        }
        if (next === "'") {
          hasAnsiCQuote = true;
          hasExpansion = true;
          quoted = true;
          if (!seenEq) quotedBeforeEq = true;
          value += "$'";
          i += 2;
          let closed = false;
          while (i < len) {
            const ac = input[i];
            value += ac;
            i += 1;
            if (ac === "\\" && i < len) {
              value += input[i];
              i += 1;
              continue;
            }
            if (ac === "'") {
              closed = true;
              break;
            }
          }
          if (!closed && !globalIssue) {
            globalIssue = "Unclosed ANSI-C quote in command";
          }
          continue;
        }
        if (isExpansionStartAfterDollar(next)) {
          hasExpansion = true;
        }
      }

      // 未加引号的反引号命令替换
      if (c === "`") {
        hasBacktick = true;
        hasSubshell = true;
        hasExpansion = true;
        value += "`";
        i += 1;
        let closed = false;
        while (i < len) {
          const bc = input[i];
          value += bc;
          i += 1;
          if (bc === "\\" && i < len) {
            value += input[i];
            i += 1;
            continue;
          }
          if (bc === "`") {
            closed = true;
            break;
          }
        }
        if (!closed && !globalIssue) {
          globalIssue = "Unclosed backtick command substitution";
        }
        continue;
      }

      if (c === "=" && !seenEq) {
        seenEq = true;
      }
      value += c;
      i += 1;
    }

    if (globalIssue) {
      break;
    }

    if (!emittedFdRedirect && (value.length > 0 || quoted)) {
      tokens.push({
        kind: "word",
        value,
        raw: input.slice(start, i),
        start,
        end: i,
        quoted,
        unquotedPrefixBeforeEq: seenEq && !quotedBeforeEq,
        hasSubshell,
        hasBacktick,
        hasExpansion,
        hasAnsiCQuote,
      });
    }
  }

  // 按 separator 拆分为独立命令段
  const segments: LexedSegment[] = [];
  let currentTokens: LexToken[] = [];
  let prevSeparator: string | null = null;

  const flushSegment = () => {
    if (currentTokens.length === 0) return;
    const rawStart = currentTokens[0].start;
    const rawEnd = currentTokens[currentTokens.length - 1].end;
    segments.push({
      raw: input.slice(rawStart, rawEnd).trim(),
      tokens: currentTokens,
      issue: null,
    });
    currentTokens = [];
  };

  for (const tok of tokens) {
    if (tok.kind === "separator") {
      if (currentTokens.length === 0) {
        // 连续换行或紧随 `;` 后的换行允许忽略；但前导/连续 `&&`、`||`、`|`、`|&` 视为语法异常
        if (tok.value !== "\n" && tok.value !== ";") {
          globalIssue =
            globalIssue ??
            `Unexpected operator '${tok.value}' with empty command segment`;
        }
      } else {
        flushSegment();
      }
      prevSeparator = tok.value;
      continue;
    }
    prevSeparator = null;
    currentTokens.push(tok);
  }
  flushSegment();

  // 尾部悬空 `&&` / `||` / `|` / `|&`
  if (
    prevSeparator &&
    prevSeparator !== ";" &&
    prevSeparator !== "\n" &&
    !globalIssue
  ) {
    globalIssue = `Trailing operator '${prevSeparator}' without following command`;
  }

  return { segments, globalIssue };
}

/**
 * 校验并剔除单段内合法重定向（仅允许 `2>/dev/null` 与 `2>&1`）。
 */
function stripSafeRedirections(tokens: LexToken[]): {
  ok: boolean;
  words: LexToken[];
  reason?: string;
} {
  const words: LexToken[] = [];
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.kind === "unsafe_op") {
      if (tok.value === "<(" || tok.value === ">(") {
        return {
          ok: false,
          words,
          reason: `Process substitution '${tok.value}...)' is not allowed in read-only mode`,
        };
      }
      if (tok.value === "(" || tok.value === ")") {
        return {
          ok: false,
          words,
          reason: "Subshell grouping '(...)' is not allowed in read-only mode",
        };
      }
      if (tok.value === "&") {
        return {
          ok: false,
          words,
          reason: "Background execution '&' is not allowed in read-only mode",
        };
      }
      return {
        ok: false,
        words,
        reason: `Shell control operator '${tok.value}' is not allowed in read-only mode`,
      };
    }

    if (tok.kind === "redirect") {
      const next = tokens[i + 1];
      if (!next || next.kind !== "word") {
        return {
          ok: false,
          words,
          reason: `Redirection '${tok.value}' is missing a valid target`,
        };
      }
      if (next.hasSubshell || next.hasBacktick || next.hasExpansion) {
        return {
          ok: false,
          words,
          reason: `Redirection target contains dynamic expansion or subshell`,
        };
      }
      // 仅允许 `2>/dev/null` 与 `2>&1`
      if (tok.value === "2>" && next.value === "/dev/null") {
        i += 2;
        continue;
      }
      if (tok.value === "2>&" && next.value === "1") {
        i += 2;
        continue;
      }
      return {
        ok: false,
        words,
        reason: `Unsafe redirection '${tok.value}${next.value}' (only 2>/dev/null and 2>&1 are permitted)`,
      };
    }

    // 校验 word 本身是否含命令替换、反引号、参数展开或花括号命令组
    if (tok.hasBacktick) {
      return {
        ok: false,
        words,
        reason:
          "Backtick command substitution is not allowed in read-only mode",
      };
    }
    if (tok.hasSubshell) {
      return {
        ok: false,
        words,
        reason:
          "Subshell command substitution '$(...)' is not allowed in read-only mode",
      };
    }
    if (tok.hasAnsiCQuote) {
      return {
        ok: false,
        words,
        reason: "ANSI-C quoting ($'...') is not allowed in read-only mode",
      };
    }
    if (tok.hasExpansion) {
      return {
        ok: false,
        words,
        reason:
          "Shell parameter expansion ($VAR/${...}) is not allowed in read-only mode",
      };
    }
    if (!tok.quoted && (tok.value === "{" || tok.value === "}")) {
      return {
        ok: false,
        words,
        reason: "Shell brace group '{ ...; }' is not allowed in read-only mode",
      };
    }

    words.push(tok);
    i += 1;
  }

  return { ok: true, words };
}

/** 解析命令可执行名：仅允许裸命令名或标准系统 bin 目录绝对路径，拒绝 `./cmd`、`/tmp/cmd` 等。 */
function resolveExecutableName(rawCmd: string): {
  ok: boolean;
  name: string;
  reason?: string;
} {
  if (!rawCmd) {
    return { ok: false, name: "", reason: "Empty command name" };
  }
  if (!rawCmd.includes("/") && !rawCmd.includes("\\")) {
    return { ok: true, name: rawCmd };
  }
  for (const prefix of STANDARD_SYSTEM_BIN_PREFIXES) {
    if (rawCmd.startsWith(prefix)) {
      const base = rawCmd.slice(prefix.length);
      if (base.length > 0 && !base.includes("/") && !base.includes("\\")) {
        return { ok: true, name: base };
      }
    }
  }
  const lastSlash = Math.max(rawCmd.lastIndexOf("/"), rawCmd.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? rawCmd.slice(lastSlash + 1) : rawCmd;
  return {
    ok: false,
    name: base,
    reason: `Non-standard executable path '${rawCmd}' requires approval`,
  };
}

/**
 * 剥离前导安全环境变量赋值与安全包装器（`timeout` / `nice` / `env`）。
 * 任意危险环境变量（如 `PATH` / `LD_PRELOAD` / `NODE_OPTIONS` 等）或危险包装器标志立即拒绝。
 */
function unwrapSafePrefixesAndWrappers(words: LexToken[]): {
  ok: boolean;
  argv: string[];
  command: string;
  reason?: string;
} {
  let idx = 0;

  for (let depth = 0; depth < MAX_WRAPPER_DEPTH; depth += 1) {
    // 1. 剥离前导内联 ENV=VAL 赋值（严格 fail-closed 白名单）
    while (idx < words.length) {
      const tok = words[idx];
      if (!tok.unquotedPrefixBeforeEq) break;
      const match = ENV_ASSIGN_NAME_RE.exec(tok.value);
      if (!match) break;
      const varName = match[1];
      if (!isSafeReadOnlyEnvVarName(varName)) {
        return {
          ok: false,
          argv: [],
          command: "",
          reason: isDangerousEnvVarName(varName)
            ? `Dangerous environment override '${varName}' is not allowed in read-only mode`
            : `Environment override '${varName}' is not in the read-only safe env allowlist`,
        };
      }
      idx += 1;
    }

    if (idx >= words.length) {
      return {
        ok: false,
        argv: [],
        command: "",
        reason:
          "Command contains only environment assignments without a read-only executable",
      };
    }

    const head = resolveExecutableName(words[idx].value);
    if (!head.ok) {
      return {
        ok: false,
        argv: words.slice(idx).map((w) => w.value),
        command: head.name,
        reason: head.reason,
      };
    }

    const bin = head.name;

    if (bin === "env") {
      let cur = idx + 1;
      let seenEndOfOpts = false;
      while (cur < words.length) {
        const arg = words[cur].value;
        if (!seenEndOfOpts && arg === "--") {
          seenEndOfOpts = true;
          cur += 1;
          continue;
        }
        if (!seenEndOfOpts && arg.startsWith("-") && arg.length > 1) {
          if (arg === "-i" || arg === "--ignore-environment") {
            cur += 1;
            continue;
          }
          if (arg === "-u" || arg === "--unset") {
            if (cur + 1 >= words.length) {
              return {
                ok: false,
                argv: [],
                command: "env",
                reason: "env flag -u/--unset is missing variable name",
              };
            }
            cur += 2;
            continue;
          }
          if (arg.startsWith("--unset=") || arg.startsWith("-u")) {
            cur += 1;
            continue;
          }
          return {
            ok: false,
            argv: [],
            command: "env",
            reason: `Unsafe or unsupported env flag '${arg}'`,
          };
        }
        const assignMatch = ENV_ASSIGN_NAME_RE.exec(arg);
        if (assignMatch) {
          const varName = assignMatch[1];
          if (!isSafeReadOnlyEnvVarName(varName)) {
            return {
              ok: false,
              argv: [],
              command: "env",
              reason: isDangerousEnvVarName(varName)
                ? `Dangerous environment override '${varName}' via env wrapper is not allowed`
                : `Environment override '${varName}' via env wrapper is not in the read-only safe env allowlist`,
            };
          }
          cur += 1;
          continue;
        }
        break;
      }

      if (cur >= words.length) {
        return {
          ok: false,
          argv: [],
          command: "env",
          reason:
            "Bare 'env' without a read-only inner command can expose secrets",
        };
      }
      idx = cur;
      continue;
    }

    if (bin === "timeout") {
      let cur = idx + 1;
      let seenEndOfOpts = false;
      while (cur < words.length) {
        const arg = words[cur].value;
        if (!seenEndOfOpts && arg === "--") {
          seenEndOfOpts = true;
          cur += 1;
          break;
        }
        if (!seenEndOfOpts && arg.startsWith("-") && arg.length > 1) {
          if (
            arg === "--foreground" ||
            arg === "--preserve-status" ||
            arg === "-v" ||
            arg === "--verbose"
          ) {
            cur += 1;
            continue;
          }
          if (
            arg === "-s" ||
            arg === "--signal" ||
            arg === "-k" ||
            arg === "--kill-after"
          ) {
            if (cur + 1 >= words.length) {
              return {
                ok: false,
                argv: [],
                command: "timeout",
                reason: `timeout flag '${arg}' is missing value`,
              };
            }
            cur += 2;
            continue;
          }
          if (arg.startsWith("--signal=") || arg.startsWith("--kill-after=")) {
            cur += 1;
            continue;
          }
          return {
            ok: false,
            argv: [],
            command: "timeout",
            reason: `Unsupported timeout flag '${arg}'`,
          };
        }
        break;
      }

      if (cur >= words.length || !TIMEOUT_DURATION_RE.test(words[cur].value)) {
        return {
          ok: false,
          argv: [],
          command: "timeout",
          reason: "timeout wrapper is missing a valid numeric duration",
        };
      }
      cur += 1;
      if (cur >= words.length) {
        return {
          ok: false,
          argv: [],
          command: "timeout",
          reason: "timeout wrapper is missing an inner command",
        };
      }
      idx = cur;
      continue;
    }

    if (bin === "nice") {
      let cur = idx + 1;
      while (cur < words.length) {
        const arg = words[cur].value;
        if (arg === "--") {
          cur += 1;
          break;
        }
        if (arg === "-n" || arg === "--adjustment") {
          if (
            cur + 1 >= words.length ||
            !INTEGER_RE.test(words[cur + 1].value)
          ) {
            return {
              ok: false,
              argv: [],
              command: "nice",
              reason: "nice -n/--adjustment requires an integer value",
            };
          }
          cur += 2;
          continue;
        }
        if (arg.startsWith("--adjustment=")) {
          const val = arg.slice("--adjustment=".length);
          if (!INTEGER_RE.test(val)) {
            return {
              ok: false,
              argv: [],
              command: "nice",
              reason: "nice --adjustment requires an integer value",
            };
          }
          cur += 1;
          continue;
        }
        if (/^-[+-]?\d+$/.test(arg)) {
          cur += 1;
          continue;
        }
        if (arg.startsWith("-") && arg.length > 1) {
          return {
            ok: false,
            argv: [],
            command: "nice",
            reason: `Unsupported nice flag '${arg}'`,
          };
        }
        break;
      }

      if (cur >= words.length) {
        return {
          ok: false,
          argv: [],
          command: "nice",
          reason: "nice wrapper is missing an inner command",
        };
      }
      idx = cur;
      continue;
    }

    // 到达真实内层命令
    return {
      ok: true,
      argv: words.slice(idx).map((w) => w.value),
      command: bin,
    };
  }

  return {
    ok: false,
    argv: [],
    command: "",
    reason: `Wrapper nesting exceeds maximum depth (${MAX_WRAPPER_DEPTH})`,
  };
}

// ─── 逐命令只读校验器 ───────────────────────────────────────────────────────

const GIT_SAFE_GLOBAL_FLAGS_NO_ARG = new Set([
  "--no-pager",
  "-P",
  "--no-optional-locks",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
]);

const GIT_SUBCMD_SAFE_FLAGS_COMMON_DIFF = new Set([
  "-p",
  "--patch",
  "-u",
  "-s",
  "--no-patch",
  "-q",
  "--quiet",
  "--stat",
  "--numstat",
  "--shortstat",
  "--dirstat",
  "--summary",
  "--patch-with-stat",
  "--name-only",
  "--name-status",
  "--raw",
  "--color",
  "--no-color",
  "--word-diff",
  "--color-words",
  "--check",
  "--exit-code",
  "-w",
  "--ignore-all-space",
  "-b",
  "--ignore-space-change",
  "--ignore-space-at-eol",
  "--ignore-cr-at-eol",
  "--ignore-blank-lines",
  "-M",
  "--find-renames",
  "-C",
  "--find-copies",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--relative",
  "--no-prefix",
  "--histogram",
  "--patience",
  "--minimal",
  "-W",
  "--function-context",
  "--abbrev",
  "--full-index",
  "--binary",
  "-R",
  "--base",
  "--ours",
  "--theirs",
  "-0",
  "-1",
  "-2",
  "-3",
  "--merge-base",
  "--cached",
  "--staged",
  "--no-index",
  "--pickaxe-all",
  "--pickaxe-regex",
  "--ignore-submodules",
]);

const GIT_SUBCMD_VALUE_FLAGS_COMMON_DIFF = new Set([
  "-U",
  "--unified",
  "-S",
  "-G",
  "--diff-filter",
  "--diff-algorithm",
  "--word-diff-regex",
  "--src-prefix",
  "--dst-prefix",
  "--inter-hunk-context",
  "--submodule",
  "--ignore-submodules",
  "--abbrev",
  "--color",
  "--word-diff",
  "--dirstat",
  "--find-renames",
  "--find-copies",
  "--relative",
]);

const GIT_LOG_EXTRA_NO_ARG = new Set([
  "--oneline",
  "--graph",
  "--decorate",
  "--no-decorate",
  "--all",
  "--branches",
  "--tags",
  "--remotes",
  "--first-parent",
  "--merges",
  "--no-merges",
  "--reverse",
  "--abbrev-commit",
  "--no-abbrev-commit",
  "--follow",
  "--cherry",
  "--cherry-pick",
  "--cherry-mark",
  "--left-right",
  "--left-only",
  "--right-only",
  "--ancestry-path",
  "--simplify-by-decoration",
  "--full-history",
  "--dense",
  "--sparse",
  "--no-walk",
  "--show-signature",
  "--notes",
  "--no-notes",
  "-i",
  "--regexp-ignore-case",
  "-E",
  "--extended-regexp",
  "-F",
  "--fixed-strings",
  "-P",
  "--perl-regexp",
  "--date-order",
  "--author-date-order",
  "--topo-order",
]);

const GIT_LOG_EXTRA_VALUE_FLAGS = new Set([
  "-n",
  "--max-count",
  "--format",
  "--pretty",
  "--date",
  "--since",
  "--after",
  "--until",
  "--before",
  "--author",
  "--committer",
  "--grep",
  "-L",
  "--skip",
  "--decorate",
  "--branches",
  "--tags",
  "--remotes",
  "--notes",
]);

const GIT_STATUS_SAFE_FLAGS = new Set([
  "-s",
  "--short",
  "-b",
  "--branch",
  "--show-stash",
  "--porcelain",
  "-z",
  "-u",
  "--untracked-files",
  "--ignored",
  "--ignore-submodules",
  "--column",
  "--no-column",
  "--ahead-behind",
  "--no-ahead-behind",
  "--renames",
  "--no-renames",
  "--find-renames",
  "--long",
  "-v",
  "--verbose",
  "--no-lock-index",
]);

const GIT_BRANCH_SAFE_NO_ARG_FLAGS = new Set([
  "--list",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
  "--merged",
  "--no-merged",
  "--color",
  "--no-color",
  "--abbrev",
  "--no-abbrev",
  "--column",
  "--no-column",
  "-i",
  "--ignore-case",
]);

const GIT_BRANCH_SAFE_VALUE_FLAGS = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
  "--color",
  "--abbrev",
  "--column",
]);

const GIT_REV_PARSE_SAFE_NO_ARG = new Set([
  "--show-toplevel",
  "--show-cdup",
  "--show-prefix",
  "--git-dir",
  "--git-common-dir",
  "--absolute-git-dir",
  "--is-inside-git-dir",
  "--is-inside-work-tree",
  "--is-bare-repository",
  "--is-shallow-repository",
  "--abbrev-ref",
  "--short",
  "--symbolic",
  "--symbolic-full-name",
  "--verify",
  "-q",
  "--quiet",
  "--revs-only",
  "--no-revs",
  "--flags",
  "--no-flags",
  "--all",
  "--branches",
  "--tags",
  "--remotes",
  "--show-superproject-working-tree",
]);

const GIT_REV_PARSE_SAFE_VALUE = new Set([
  "--abbrev-ref",
  "--short",
  "--branches",
  "--tags",
  "--remotes",
  "--glob",
  "--exclude",
  "--path-format",
]);

const GIT_LS_FILES_SAFE_NO_ARG = new Set([
  "-c",
  "--cached",
  "-d",
  "--deleted",
  "-m",
  "--modified",
  "-o",
  "--others",
  "-i",
  "--ignored",
  "-s",
  "--stage",
  "-u",
  "--unmerged",
  "-k",
  "--killed",
  "-z",
  "--directory",
  "--no-empty-directory",
  "--exclude-standard",
  "--error-unmatch",
  "--full-name",
  "--abbrev",
  "--eol",
  "--deduplicate",
  "--sparse",
  "--recurse-submodules",
  "-t",
  "-v",
  "-f",
]);

const GIT_LS_FILES_SAFE_VALUE = new Set([
  "-x",
  "--exclude",
  "-X",
  "--exclude-from",
  "--exclude-per-directory",
  "--abbrev",
  "--format",
]);

function checkGitArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  if (args.length === 0) {
    return {
      safe: false,
      reason: "git requires an allowed read-only subcommand",
    };
  }

  // 解析全局选项，定位子命令
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "--version" || arg === "-v") {
      if (args.length === 1) {
        return {
          safe: true,
          reason: "Allowed read-only git version inspection",
        };
      }
    }
    if (!arg.startsWith("-")) {
      break;
    }
    // 显式拦截高危全局标志
    if (
      arg === "-c" ||
      arg.startsWith("-c") ||
      arg === "--config-env" ||
      arg.startsWith("--config-env=")
    ) {
      return {
        safe: false,
        reason: `git global config override '${arg}' is not allowed in read-only mode`,
      };
    }
    if (arg === "--upload-pack" || arg.startsWith("--upload-pack=")) {
      return {
        safe: false,
        reason: "git --upload-pack is not allowed in read-only mode",
      };
    }
    if (arg === "-C") {
      if (i + 1 >= args.length) {
        return { safe: false, reason: "git -C is missing directory argument" };
      }
      i += 2;
      continue;
    }
    if (GIT_SAFE_GLOBAL_FLAGS_NO_ARG.has(arg)) {
      i += 1;
      continue;
    }
    return {
      safe: false,
      reason: `Disallowed git global option '${arg}'`,
    };
  }

  if (i >= args.length) {
    return {
      safe: false,
      reason: "git is missing an allowed read-only subcommand",
    };
  }

  const subcmd = args[i];
  const subArgs = args.slice(i + 1);

  if (!ALLOWED_GIT_SUBCOMMANDS.has(subcmd)) {
    return {
      safe: false,
      reason: `git subcommand '${subcmd}' is not in the read-only allowlist`,
    };
  }

  // 所有子命令统一拦截 `--upload-pack`、`--output`、`--ext-diff`、`--textconv`
  for (const sa of subArgs) {
    if (sa === "--") break;
    if (sa === "--upload-pack" || sa.startsWith("--upload-pack=")) {
      return {
        safe: false,
        reason: "git --upload-pack is not allowed in read-only mode",
      };
    }
    if (sa === "--output" || sa.startsWith("--output=")) {
      return {
        safe: false,
        reason: `git ${subcmd} --output writes to disk and is not read-only`,
      };
    }
    if (sa === "--ext-diff" || sa === "--textconv") {
      return {
        safe: false,
        reason: `git ${subcmd} ${sa} can invoke external commands`,
      };
    }
  }

  if (subcmd === "status") {
    for (let j = 0; j < subArgs.length; j += 1) {
      const a = subArgs[j];
      if (a === "--") break;
      if (!a.startsWith("-") || a === "-") continue;
      const eqIdx = a.indexOf("=");
      const flag = eqIdx >= 0 ? a.slice(0, eqIdx) : a;
      if (GIT_STATUS_SAFE_FLAGS.has(flag)) {
        continue;
      }
      if (/^-[sbzuv]+$/.test(a) || /^-u(?:no|normal|all)$/.test(a)) {
        continue;
      }
      return { safe: false, reason: `Disallowed git status flag '${a}'` };
    }
    return { safe: true, reason: "Allowed read-only git subcommand 'status'" };
  }

  if (subcmd === "log" || subcmd === "show" || subcmd === "diff") {
    for (let j = 0; j < subArgs.length; j += 1) {
      const a = subArgs[j];
      if (a === "--") break;
      if (!a.startsWith("-") || a === "-") continue;
      if (/^-\d+$/.test(a)) continue; // 如 `git log -20`
      if (/^-n\d+$/.test(a) && subcmd === "log") continue; // 如 `git log -n20`
      if (/^-U\d+$/.test(a)) continue; // 如 `-U3`

      const eqIdx = a.indexOf("=");
      if (eqIdx >= 0) {
        const flag = a.slice(0, eqIdx);
        if (
          GIT_SUBCMD_VALUE_FLAGS_COMMON_DIFF.has(flag) ||
          (subcmd !== "diff" && GIT_LOG_EXTRA_VALUE_FLAGS.has(flag))
        ) {
          continue;
        }
        return {
          safe: false,
          reason: `Disallowed git ${subcmd} flag '${flag}'`,
        };
      }

      if (
        GIT_SUBCMD_SAFE_FLAGS_COMMON_DIFF.has(a) ||
        (subcmd !== "diff" && GIT_LOG_EXTRA_NO_ARG.has(a))
      ) {
        continue;
      }

      if (
        GIT_SUBCMD_VALUE_FLAGS_COMMON_DIFF.has(a) ||
        (subcmd !== "diff" && GIT_LOG_EXTRA_VALUE_FLAGS.has(a))
      ) {
        if (j + 1 >= subArgs.length) {
          return {
            safe: false,
            reason: `git ${subcmd} flag '${a}' is missing a value`,
          };
        }
        j += 1;
        continue;
      }

      return { safe: false, reason: `Disallowed git ${subcmd} flag '${a}'` };
    }
    return {
      safe: true,
      reason: `Allowed read-only git subcommand '${subcmd}'`,
    };
  }

  if (subcmd === "branch") {
    let hasExplicitList = false;
    let positionalCount = 0;

    for (let j = 0; j < subArgs.length; j += 1) {
      const a = subArgs[j];
      if (a === "--") {
        positionalCount += subArgs.length - j - 1;
        break;
      }
      if (!a.startsWith("-") || a === "-") {
        positionalCount += 1;
        continue;
      }
      if (a === "--list") {
        hasExplicitList = true;
        continue;
      }
      const eqIdx = a.indexOf("=");
      if (eqIdx >= 0) {
        const flag = a.slice(0, eqIdx);
        if (GIT_BRANCH_SAFE_VALUE_FLAGS.has(flag)) {
          continue;
        }
        return { safe: false, reason: `Disallowed git branch flag '${flag}'` };
      }
      if (GIT_BRANCH_SAFE_NO_ARG_FLAGS.has(a)) {
        continue;
      }
      if (GIT_BRANCH_SAFE_VALUE_FLAGS.has(a)) {
        if (j + 1 >= subArgs.length) {
          return {
            safe: false,
            reason: `git branch flag '${a}' is missing a value`,
          };
        }
        j += 1;
        continue;
      }
      if (/^-[arvi]+$/.test(a)) {
        continue;
      }
      return {
        safe: false,
        reason: `Disallowed git branch mutating or unknown flag '${a}'`,
      };
    }

    if (positionalCount > 0 && !hasExplicitList) {
      return {
        safe: false,
        reason:
          "git branch with positional arguments requires explicit --list (otherwise it creates a branch)",
      };
    }
    return { safe: true, reason: "Allowed read-only git subcommand 'branch'" };
  }

  if (subcmd === "rev-parse") {
    for (let j = 0; j < subArgs.length; j += 1) {
      const a = subArgs[j];
      if (a === "--") break;
      if (!a.startsWith("-") || a === "-") continue;
      const eqIdx = a.indexOf("=");
      if (eqIdx >= 0) {
        const flag = a.slice(0, eqIdx);
        if (GIT_REV_PARSE_SAFE_VALUE.has(flag)) continue;
        return {
          safe: false,
          reason: `Disallowed git rev-parse flag '${flag}'`,
        };
      }
      if (GIT_REV_PARSE_SAFE_NO_ARG.has(a)) continue;
      if (GIT_REV_PARSE_SAFE_VALUE.has(a)) {
        if (j + 1 >= subArgs.length) {
          return {
            safe: false,
            reason: `git rev-parse flag '${a}' is missing a value`,
          };
        }
        j += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed git rev-parse flag '${a}'` };
    }
    return {
      safe: true,
      reason: "Allowed read-only git subcommand 'rev-parse'",
    };
  }

  // ls-files
  for (let j = 0; j < subArgs.length; j += 1) {
    const a = subArgs[j];
    if (a === "--") break;
    if (!a.startsWith("-") || a === "-") continue;
    const eqIdx = a.indexOf("=");
    if (eqIdx >= 0) {
      const flag = a.slice(0, eqIdx);
      if (GIT_LS_FILES_SAFE_VALUE.has(flag)) continue;
      return { safe: false, reason: `Disallowed git ls-files flag '${flag}'` };
    }
    if (GIT_LS_FILES_SAFE_NO_ARG.has(a)) continue;
    if (GIT_LS_FILES_SAFE_VALUE.has(a)) {
      if (j + 1 >= subArgs.length) {
        return {
          safe: false,
          reason: `git ls-files flag '${a}' is missing a value`,
        };
      }
      j += 1;
      continue;
    }
    if (/^-[cdmoisukztvf]+$/.test(a)) continue;
    return { safe: false, reason: `Disallowed git ls-files flag '${a}'` };
  }
  return { safe: true, reason: "Allowed read-only git subcommand 'ls-files'" };
}

const FIND_ZERO_ARG_PREDICATES = new Set([
  "-print",
  "-print0",
  "-ls",
  "-empty",
  "-readable",
  "-writable",
  "-executable",
  "-true",
  "-false",
  "-depth",
  "-d",
  "-mount",
  "-xdev",
  "-daystart",
  "-follow",
  "-noleaf",
  "-ignore_readdir_race",
  "-noignore_readdir_race",
  "-prune",
  "-quit",
  "-warn",
  "-nowarn",
  "-not",
  "-a",
  "-and",
  "-o",
  "-or",
  "!",
  ",",
  "(",
  ")",
]);

const FIND_ONE_ARG_PREDICATES = new Set([
  "-name",
  "-iname",
  "-path",
  "-ipath",
  "-wholename",
  "-iwholename",
  "-lname",
  "-ilname",
  "-regex",
  "-iregex",
  "-regextype",
  "-type",
  "-xtype",
  "-maxdepth",
  "-mindepth",
  "-size",
  "-mtime",
  "-mmin",
  "-atime",
  "-amin",
  "-ctime",
  "-cmin",
  "-newer",
  "-anewer",
  "-cnewer",
  "-perm",
  "-user",
  "-group",
  "-uid",
  "-gid",
  "-nouser",
  "-nogroup",
  "-inum",
  "-samefile",
  "-links",
  "-fstype",
  "-printf",
]);

const FIND_DANGEROUS_ACTIONS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fls",
]);

function checkFindArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  let i = 0;

  // 允许开头的符号链接选项 -H / -L / -P
  while (
    i < args.length &&
    (args[i] === "-H" || args[i] === "-L" || args[i] === "-P")
  ) {
    i += 1;
  }

  // 允许表达式前的路径参数
  while (
    i < args.length &&
    !args[i].startsWith("-") &&
    args[i] !== "!" &&
    args[i] !== "(" &&
    args[i] !== ")"
  ) {
    i += 1;
  }

  // 逐个解析表达式谓词
  while (i < args.length) {
    const token = args[i];
    if (FIND_DANGEROUS_ACTIONS.has(token) || token.startsWith("-fprint")) {
      return {
        safe: false,
        reason: `find dangerous action '${token}' is not allowed in read-only mode`,
      };
    }
    if (FIND_ZERO_ARG_PREDICATES.has(token)) {
      i += 1;
      continue;
    }
    if (
      FIND_ONE_ARG_PREDICATES.has(token) ||
      /^-newer[aBcm][aBcmt]$/.test(token)
    ) {
      if (i + 1 >= args.length) {
        return {
          safe: false,
          reason: `find predicate '${token}' is missing its argument`,
        };
      }
      i += 2;
      continue;
    }
    return {
      safe: false,
      reason: `Disallowed or unknown find predicate '${token}'`,
    };
  }

  return { safe: true, reason: "Allowed read-only find inspection predicates" };
}

/**
 * 静态解析 `sed` 脚本：拒绝 `w`/`W` 写文件命令、`e` 执行命令、
 * `s///w` 与 `s///e` 替换标志以及未知命令（fail-closed）。
 */
function inspectSedScript(script: string): ArgCheckResult {
  let i = 0;
  const len = script.length;

  const skipDelimitedPattern = (delim: string): boolean => {
    let inBracket = false;
    while (i < len) {
      const c = script[i];
      if (c === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (c === "[" && !inBracket) {
        inBracket = true;
        i += 1;
        if (i < len && script[i] === "^") i += 1;
        if (i < len && script[i] === "]") i += 1;
        continue;
      }
      if (c === "]" && inBracket) {
        inBracket = false;
        i += 1;
        continue;
      }
      if (c === delim && !inBracket) {
        i += 1;
        return true;
      }
      i += 1;
    }
    return false;
  };

  const skipAddress = (): boolean => {
    let consumed = false;
    while (i < len && (script[i] === " " || script[i] === "\t")) i += 1;
    if (i >= len) return false;

    const c = script[i];
    if (c === "$") {
      i += 1;
      consumed = true;
    } else if (c >= "0" && c <= "9") {
      while (i < len && script[i] >= "0" && script[i] <= "9") i += 1;
      if (i < len && script[i] === "~") {
        i += 1;
        while (i < len && script[i] >= "0" && script[i] <= "9") i += 1;
      }
      consumed = true;
    } else if (c === "/") {
      i += 1;
      if (!skipDelimitedPattern("/")) return false;
      while (i < len && (script[i] === "I" || script[i] === "M")) i += 1;
      consumed = true;
    } else if (c === "\\" && i + 1 < len) {
      const delim = script[i + 1];
      i += 2;
      if (!skipDelimitedPattern(delim)) return false;
      while (i < len && (script[i] === "I" || script[i] === "M")) i += 1;
      consumed = true;
    }

    if (consumed) {
      while (i < len && (script[i] === " " || script[i] === "\t")) i += 1;
      if (i < len && script[i] === ",") {
        i += 1;
        while (i < len && (script[i] === " " || script[i] === "\t")) i += 1;
        if (i < len && (script[i] === "+" || script[i] === "~")) {
          i += 1;
          while (i < len && script[i] >= "0" && script[i] <= "9") i += 1;
        } else {
          skipAddress();
        }
      }
      while (
        i < len &&
        (script[i] === " " || script[i] === "\t" || script[i] === "!")
      ) {
        i += 1;
      }
    }
    return consumed;
  };

  while (i < len) {
    while (
      i < len &&
      (script[i] === " " ||
        script[i] === "\t" ||
        script[i] === ";" ||
        script[i] === "\n" ||
        script[i] === "\r" ||
        script[i] === "{" ||
        script[i] === "}")
    ) {
      i += 1;
    }
    if (i >= len) break;

    // 注释行
    if (script[i] === "#") {
      while (i < len && script[i] !== "\n") i += 1;
      continue;
    }

    // 标签 `:label`
    if (script[i] === ":") {
      i += 1;
      while (
        i < len &&
        script[i] !== "\n" &&
        script[i] !== ";" &&
        script[i] !== "}"
      ) {
        i += 1;
      }
      continue;
    }

    skipAddress();
    while (i < len && (script[i] === " " || script[i] === "\t")) i += 1;
    if (i >= len) break;
    if (script[i] === "{" || script[i] === "}" || script[i] === ";") {
      i += 1;
      continue;
    }

    const cmd = script[i];
    i += 1;

    if (cmd === "w" || cmd === "W") {
      return {
        safe: false,
        reason: `sed write command '${cmd}' is not allowed in read-only mode`,
      };
    }
    if (cmd === "e") {
      return {
        safe: false,
        reason: "sed execute command 'e' is not allowed in read-only mode",
      };
    }

    if (cmd === "s") {
      if (i >= len || script[i] === "\n" || script[i] === "\\") {
        return { safe: false, reason: "Malformed sed substitute command" };
      }
      const delim = script[i];
      i += 1;
      if (!skipDelimitedPattern(delim)) {
        return { safe: false, reason: "Unterminated sed substitute pattern" };
      }
      // 跳过 replacement，处理 `\` 转义
      let closedRep = false;
      while (i < len) {
        const rc = script[i];
        if (rc === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (rc === delim) {
          closedRep = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closedRep) {
        return {
          safe: false,
          reason: "Unterminated sed substitute replacement",
        };
      }
      // 检查 substitute 标志位
      while (
        i < len &&
        script[i] !== ";" &&
        script[i] !== "\n" &&
        script[i] !== "\r" &&
        script[i] !== "}" &&
        script[i] !== "#" &&
        script[i] !== " " &&
        script[i] !== "\t"
      ) {
        const fl = script[i];
        if (fl === "e") {
          return {
            safe: false,
            reason:
              "sed substitute execute flag 'e' is not allowed in read-only mode",
          };
        }
        if (fl === "w" || fl === "W") {
          return {
            safe: false,
            reason:
              "sed substitute write flag 'w' is not allowed in read-only mode",
          };
        }
        if (!/[gpiImM0-9]/.test(fl)) {
          return {
            safe: false,
            reason: `Unsupported sed substitute flag '${fl}'`,
          };
        }
        i += 1;
      }
      continue;
    }

    if (cmd === "y") {
      if (i >= len || script[i] === "\n" || script[i] === "\\") {
        return { safe: false, reason: "Malformed sed transliterate command" };
      }
      const delim = script[i];
      i += 1;
      if (!skipDelimitedPattern(delim) || !skipDelimitedPattern(delim)) {
        return {
          safe: false,
          reason: "Unterminated sed transliterate command",
        };
      }
      continue;
    }

    if (
      cmd === "p" ||
      cmd === "P" ||
      cmd === "d" ||
      cmd === "D" ||
      cmd === "n" ||
      cmd === "N" ||
      cmd === "h" ||
      cmd === "H" ||
      cmd === "g" ||
      cmd === "G" ||
      cmd === "x" ||
      cmd === "l" ||
      cmd === "=" ||
      cmd === "z"
    ) {
      continue;
    }

    if (cmd === "q" || cmd === "Q") {
      while (
        i < len &&
        script[i] !== ";" &&
        script[i] !== "\n" &&
        script[i] !== "}"
      ) {
        i += 1;
      }
      continue;
    }

    if (cmd === "b" || cmd === "t" || cmd === "T") {
      while (
        i < len &&
        script[i] !== ";" &&
        script[i] !== "\n" &&
        script[i] !== "}"
      ) {
        i += 1;
      }
      continue;
    }

    if (cmd === "a" || cmd === "i" || cmd === "c") {
      // 仅修改标准输出流（已确保无 -i/--in-place）
      while (i < len && script[i] !== "\n") {
        if (script[i] === "\\" && i + 1 < len && script[i + 1] === "\n") {
          i += 2;
          continue;
        }
        i += 1;
      }
      continue;
    }

    return {
      safe: false,
      reason: `Disallowed or unknown sed command '${cmd}'`,
    };
  }

  return { safe: true, reason: "Allowed read-only sed script" };
}

function checkSedArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  const scripts: string[] = [];
  let hasExplicitScriptFlag = false;
  let seenEndOfOpts = false;
  let positionalStart = -1;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }
    if (!seenEndOfOpts && arg.startsWith("-") && arg.length > 1) {
      if (
        arg === "-i" ||
        arg === "--in-place" ||
        arg.startsWith("--in-place=") ||
        arg.startsWith("-i")
      ) {
        return {
          safe: false,
          reason: "sed in-place editing flag (-i/--in-place) is not read-only",
        };
      }
      if (
        arg === "-f" ||
        arg === "--file" ||
        arg.startsWith("--file=") ||
        arg.startsWith("-f")
      ) {
        return {
          safe: false,
          reason:
            "sed -f/--file loads external script that cannot be statically verified",
        };
      }
      if (arg === "-e" || arg === "--expression") {
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `sed ${arg} is missing script expression`,
          };
        }
        hasExplicitScriptFlag = true;
        scripts.push(args[i + 1]);
        i += 1;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        hasExplicitScriptFlag = true;
        scripts.push(arg.slice("--expression=".length));
        continue;
      }
      if (
        arg === "-n" ||
        arg === "--quiet" ||
        arg === "--silent" ||
        arg === "-E" ||
        arg === "-r" ||
        arg === "--regexp-extended" ||
        arg === "-u" ||
        arg === "--unbuffered" ||
        arg === "-z" ||
        arg === "--null-data" ||
        arg === "--posix"
      ) {
        continue;
      }
      // 检查短参数组合（例如 `-ni`、`-nE`、`-ne`）
      if (!arg.startsWith("--")) {
        const flags = arg.slice(1);
        for (let f = 0; f < flags.length; f += 1) {
          const ch = flags[f];
          if (ch === "i") {
            return {
              safe: false,
              reason: `sed bundled flag '${arg}' contains in-place edit (-i)`,
            };
          }
          if (ch === "f") {
            return {
              safe: false,
              reason: `sed bundled flag '${arg}' loads external script (-f)`,
            };
          }
          if (ch === "e") {
            hasExplicitScriptFlag = true;
            const inlineScript = flags.slice(f + 1);
            if (inlineScript.length > 0) {
              scripts.push(inlineScript);
            } else if (i + 1 < args.length) {
              scripts.push(args[i + 1]);
              i += 1;
            } else {
              return {
                safe: false,
                reason: "sed -e is missing script expression",
              };
            }
            break;
          }
          if (
            ch !== "n" &&
            ch !== "E" &&
            ch !== "r" &&
            ch !== "u" &&
            ch !== "z"
          ) {
            return { safe: false, reason: `Disallowed sed flag '${arg}'` };
          }
        }
        continue;
      }
      return { safe: false, reason: `Disallowed sed flag '${arg}'` };
    }

    if (positionalStart === -1) {
      positionalStart = i;
    }
  }

  if (!hasExplicitScriptFlag) {
    if (positionalStart === -1) {
      return { safe: false, reason: "sed is missing a script expression" };
    }
    scripts.push(args[positionalStart]);
  }

  for (const script of scripts) {
    const res = inspectSedScript(script);
    if (!res.safe) return res;
  }

  return { safe: true, reason: "Allowed read-only sed stream transformation" };
}

const TAR_SAFE_SHORT_CHARS = new Set(["t", "v", "f", "z", "j", "J", "Z", "a"]);
const TAR_SAFE_LONG_NO_ARG = new Set([
  "--list",
  "--verbose",
  "--gzip",
  "--gunzip",
  "--bzip2",
  "--xz",
  "--compress",
  "--zstd",
  "--auto-compress",
  "--full-time",
  "--utc",
  "--numeric-owner",
  "--wildcards",
  "--no-wildcards",
]);
const TAR_SAFE_LONG_WITH_ARG = new Set(["--file", "--exclude"]);

function checkTarArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  if (args.length === 0) {
    return { safe: false, reason: "tar requires -t/--list read-only mode" };
  }

  // 优先拦截最高危外部命令执行选项，确保审计原因精确归因（如 `--checkpoint=1 --checkpoint-action=exec=sh`）
  for (const arg of args) {
    if (arg === "--") break;
    if (
      arg === "--checkpoint-action" ||
      arg.startsWith("--checkpoint-action=")
    ) {
      return {
        safe: false,
        reason: "tar --checkpoint-action can execute arbitrary commands",
      };
    }
    if (arg === "--to-command" || arg.startsWith("--to-command=")) {
      return {
        safe: false,
        reason: "tar --to-command can execute arbitrary commands",
      };
    }
    if (
      arg === "--rsh-command" ||
      arg.startsWith("--rsh-command=") ||
      arg === "--use-compress-program" ||
      arg.startsWith("--use-compress-program=") ||
      arg === "--info-script" ||
      arg.startsWith("--info-script=") ||
      arg === "--new-volume-script" ||
      arg.startsWith("--new-volume-script=")
    ) {
      return {
        safe: false,
        reason: `tar option '${arg}' can execute external commands`,
      };
    }
  }

  let hasListMode = false;
  let seenEndOfOpts = false;
  let i = 0;

  // 支持 BSD 风格首参无短横线组合（如 `tar tvzf archive.tar.gz`）
  if (!args[0].startsWith("-") && /^[A-Za-z]+$/.test(args[0])) {
    const cluster = args[0];
    let needsFileArg = false;
    for (const ch of cluster) {
      if (ch === "x") {
        return {
          safe: false,
          reason: "tar extract mode (-x/--extract) is not read-only",
        };
      }
      if (ch === "c") {
        return {
          safe: false,
          reason: "tar create mode (-c/--create) is not read-only",
        };
      }
      if (ch === "t") {
        hasListMode = true;
      } else if (ch === "f") {
        needsFileArg = true;
      } else if (!TAR_SAFE_SHORT_CHARS.has(ch)) {
        return {
          safe: false,
          reason: `Disallowed tar mode/option '${ch}' in '${cluster}'`,
        };
      }
    }
    i = 1;
    if (needsFileArg) {
      if (i >= args.length) {
        return { safe: false, reason: "tar f option is missing archive file" };
      }
      i += 1;
    }
  }

  for (; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }
    if (seenEndOfOpts || !arg.startsWith("-") || arg === "-") {
      continue;
    }

    if (
      arg === "--checkpoint-action" ||
      arg.startsWith("--checkpoint-action=")
    ) {
      return {
        safe: false,
        reason: "tar --checkpoint-action can execute arbitrary commands",
      };
    }
    if (arg === "--to-command" || arg.startsWith("--to-command=")) {
      return {
        safe: false,
        reason: "tar --to-command can execute arbitrary commands",
      };
    }
    if (
      arg === "--rsh-command" ||
      arg.startsWith("--rsh-command=") ||
      arg === "--use-compress-program" ||
      arg.startsWith("--use-compress-program=") ||
      arg === "--info-script" ||
      arg.startsWith("--info-script=") ||
      arg === "--new-volume-script" ||
      arg.startsWith("--new-volume-script=")
    ) {
      return {
        safe: false,
        reason: `tar option '${arg}' can execute external commands`,
      };
    }
    if (arg === "--extract" || arg === "--get") {
      return {
        safe: false,
        reason: "tar extract mode (-x/--extract) is not read-only",
      };
    }
    if (arg === "--create") {
      return {
        safe: false,
        reason: "tar create mode (-c/--create) is not read-only",
      };
    }
    if (
      arg === "--append" ||
      arg === "--update" ||
      arg === "--delete" ||
      arg === "--catenate" ||
      arg === "--concatenate"
    ) {
      return {
        safe: false,
        reason: `tar mutating mode '${arg}' is not read-only`,
      };
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (TAR_SAFE_LONG_WITH_ARG.has(flag)) continue;
        return { safe: false, reason: `Disallowed tar option '${flag}'` };
      }
      if (arg === "--list") {
        hasListMode = true;
        continue;
      }
      if (TAR_SAFE_LONG_NO_ARG.has(arg)) {
        continue;
      }
      if (TAR_SAFE_LONG_WITH_ARG.has(arg)) {
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `tar option '${arg}' is missing value`,
          };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed tar option '${arg}'` };
    }

    // 短参数或短参数组合（例如 `-tzvf`）
    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (ch === "x") {
        return {
          safe: false,
          reason: "tar extract mode (-x/--extract) is not read-only",
        };
      }
      if (ch === "c") {
        return {
          safe: false,
          reason: "tar create mode (-c/--create) is not read-only",
        };
      }
      if (ch === "I" || ch === "F") {
        return {
          safe: false,
          reason: `tar option '-${ch}' can execute external commands`,
        };
      }
      if (ch === "t") {
        hasListMode = true;
        continue;
      }
      if (ch === "f") {
        // 后续字符若非空则为紧贴文件名，否则消费下一个参数
        if (c + 1 < cluster.length) {
          break;
        }
        if (i + 1 >= args.length) {
          return { safe: false, reason: "tar -f is missing archive file" };
        }
        i += 1;
        break;
      }
      if (!TAR_SAFE_SHORT_CHARS.has(ch)) {
        return { safe: false, reason: `Disallowed tar flag '-${ch}'` };
      }
    }
  }

  if (!hasListMode) {
    return {
      safe: false,
      reason: "tar requires explicit -t/--list read-only listing mode",
    };
  }

  return {
    safe: true,
    reason: "Allowed read-only tar archive listing (-t/--list)",
  };
}

const KUBECTL_SAFE_NO_ARG_FLAGS = new Set([
  "-A",
  "--all-namespaces",
  "--show-labels",
  "--show-kind",
  "--no-headers",
  "--timestamps",
  "--all-containers",
  "-p",
  "--previous",
  "--prefix",
  "--containers",
  "--recursive",
  "--client",
  "--short",
  "--ignore-not-found",
  "--show-managed-fields",
  "--use-protocol-buffers",
  "--no-preserve",
]);

const KUBECTL_SAFE_VALUE_FLAGS = new Set([
  "-n",
  "--namespace",
  "--context",
  "--cluster",
  "-o",
  "--output",
  "-l",
  "--selector",
  "--field-selector",
  "--sort-by",
  "--chunk-size",
  "--tail",
  "--since",
  "--since-time",
  "-c",
  "--container",
  "--limit-bytes",
  "--max-log-requests",
  "--pod-running-timeout",
  "--api-version",
  "--request-timeout",
]);

const KUBECTL_BLOCKED_GLOBAL_FLAGS = new Set([
  "--kubeconfig",
  "--token",
  "--password",
  "--client-key",
  "--server",
  "-s",
  "--as",
  "--as-group",
  "--as-uid",
  "--insecure-skip-tls-verify",
]);

const KUBECTL_TOP_ALLOWED_RESOURCES = new Set([
  "pod",
  "pods",
  "po",
  "node",
  "nodes",
  "no",
]);

function checkKubectlArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  if (args.length === 0) {
    return {
      safe: false,
      reason: "kubectl requires an allowed read-only subcommand",
    };
  }

  let subcmd: string | null = null;
  const positionalsAfterSubcmd: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      return {
        safe: false,
        reason:
          "kubectl command pass-through '--' is not allowed in read-only mode",
      };
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const eqIdx = arg.indexOf("=");
      const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;

      if (KUBECTL_BLOCKED_GLOBAL_FLAGS.has(flag)) {
        return {
          safe: false,
          reason: `kubectl flag '${flag}' is not allowed in read-only mode`,
        };
      }
      if (eqIdx >= 0) {
        if (KUBECTL_SAFE_VALUE_FLAGS.has(flag)) {
          continue;
        }
        return { safe: false, reason: `Disallowed kubectl flag '${flag}'` };
      }
      if (KUBECTL_SAFE_NO_ARG_FLAGS.has(flag)) {
        continue;
      }
      if (KUBECTL_SAFE_VALUE_FLAGS.has(flag)) {
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `kubectl flag '${flag}' is missing value`,
          };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed kubectl flag '${arg}'` };
    }

    if (subcmd === null) {
      subcmd = arg;
      if (!ALLOWED_KUBECTL_SUBCOMMANDS.has(subcmd)) {
        return {
          safe: false,
          reason: `kubectl subcommand '${subcmd}' is not in the read-only allowlist`,
        };
      }
    } else {
      positionalsAfterSubcmd.push(arg);
    }
  }

  if (subcmd === null) {
    return {
      safe: false,
      reason: "kubectl is missing an allowed read-only subcommand",
    };
  }

  if (
    subcmd === "top" &&
    positionalsAfterSubcmd.length > 0 &&
    !KUBECTL_TOP_ALLOWED_RESOURCES.has(positionalsAfterSubcmd[0])
  ) {
    return {
      safe: false,
      reason: `kubectl top target '${positionalsAfterSubcmd[0]}' is not allowed`,
    };
  }

  return {
    safe: true,
    reason: `Allowed read-only kubectl subcommand '${subcmd}'`,
  };
}

function checkSortArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  const safeShortNoArg = new Set([
    "r",
    "n",
    "g",
    "h",
    "M",
    "V",
    "R",
    "u",
    "f",
    "b",
    "d",
    "i",
    "c",
    "C",
    "s",
    "z",
  ]);
  const safeShortWithArg = new Set(["k", "t"]);
  const safeLongNoArg = new Set([
    "--reverse",
    "--numeric-sort",
    "--general-numeric-sort",
    "--human-numeric-sort",
    "--month-sort",
    "--version-sort",
    "--random-sort",
    "--unique",
    "--ignore-case",
    "--ignore-leading-blanks",
    "--dictionary-order",
    "--ignore-nonprinting",
    "--check",
    "--stable",
    "--zero-terminated",
  ]);
  const safeLongWithArg = new Set(["--key", "--field-separator", "--sort"]);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;

    if (arg === "-o" || arg === "--output" || arg.startsWith("--output=")) {
      return {
        safe: false,
        reason:
          "sort output file flag (-o/--output) writes to disk and is not read-only",
      };
    }
    if (arg === "--compress-program" || arg.startsWith("--compress-program=")) {
      return {
        safe: false,
        reason: "sort --compress-program can execute arbitrary programs",
      };
    }
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (safeLongWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed sort flag '${flag}'` };
      }
      if (safeLongNoArg.has(arg)) continue;
      if (safeLongWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return { safe: false, reason: `sort flag '${arg}' is missing value` };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed sort flag '${arg}'` };
    }

    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (ch === "o") {
        return {
          safe: false,
          reason: `sort flag '${arg}' specifies output file (-o) and is not read-only`,
        };
      }
      if (safeShortWithArg.has(ch)) {
        if (c + 1 < cluster.length) break;
        if (i + 1 >= args.length) {
          return { safe: false, reason: `sort flag '-${ch}' is missing value` };
        }
        i += 1;
        break;
      }
      if (!safeShortNoArg.has(ch)) {
        return { safe: false, reason: `Disallowed sort flag '-${ch}'` };
      }
    }
  }

  return { safe: true, reason: "Allowed read-only inspection command 'sort'" };
}

function checkUniqArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  const safeShortNoArg = new Set(["c", "d", "D", "u", "i", "z"]);
  const safeShortWithArg = new Set(["f", "s", "w"]);
  const safeLongNoArg = new Set([
    "--count",
    "--repeated",
    "--all-repeated",
    "--unique",
    "--ignore-case",
    "--zero-terminated",
    "--group",
  ]);
  const safeLongWithArg = new Set([
    "--skip-fields",
    "--skip-chars",
    "--check-chars",
    "--all-repeated",
    "--group",
  ]);

  let positionalCount = 0;
  let seenEndOfOpts = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }
    if (seenEndOfOpts || !arg.startsWith("-") || arg === "-") {
      positionalCount += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (safeLongWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed uniq flag '${flag}'` };
      }
      if (safeLongNoArg.has(arg)) continue;
      if (safeLongWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return { safe: false, reason: `uniq flag '${arg}' is missing value` };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed uniq flag '${arg}'` };
    }

    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (safeShortWithArg.has(ch)) {
        if (c + 1 < cluster.length) break;
        if (i + 1 >= args.length) {
          return { safe: false, reason: `uniq flag '-${ch}' is missing value` };
        }
        i += 1;
        break;
      }
      if (!safeShortNoArg.has(ch)) {
        return { safe: false, reason: `Disallowed uniq flag '-${ch}'` };
      }
    }
  }

  if (positionalCount >= 2) {
    return {
      safe: false,
      reason:
        "uniq with an output file (2+ positional arguments) writes to disk and is not read-only",
    };
  }

  return { safe: true, reason: "Allowed read-only inspection command 'uniq'" };
}

function checkRgArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  const safeShortNoArg = new Set([
    "i",
    "s",
    "S",
    "F",
    "P",
    "w",
    "x",
    "v",
    "n",
    "N",
    "H",
    "I",
    "l",
    "c",
    "o",
    "q",
    "a",
    "z",
    "L",
    "u",
    "0",
    "U",
    ".",
  ]);
  const safeShortWithArg = new Set([
    "e",
    "f",
    "g",
    "t",
    "T",
    "m",
    "A",
    "B",
    "C",
    "d",
    "M",
  ]);
  const safeLongNoArg = new Set([
    "--files",
    "--files-with-matches",
    "--files-without-match",
    "--count",
    "--count-matches",
    "--line-number",
    "--no-line-number",
    "--column",
    "--heading",
    "--no-heading",
    "--with-filename",
    "--no-filename",
    "--only-matching",
    "--smart-case",
    "--ignore-case",
    "--case-sensitive",
    "--fixed-strings",
    "--word-regexp",
    "--line-regexp",
    "--invert-match",
    "--multiline",
    "--multiline-dotall",
    "--hidden",
    "--no-ignore",
    "--no-ignore-vcs",
    "--follow",
    "--json",
    "--stats",
    "--quiet",
    "--pcre2",
    "--trim",
    "--vimgrep",
    "--passthru",
    "--type-list",
    "--null",
    "--null-data",
    "--text",
    "--unrestricted",
    "--no-messages",
  ]);
  const safeLongWithArg = new Set([
    "--glob",
    "--iglob",
    "--type",
    "--type-not",
    "--max-depth",
    "--max-count",
    "--max-columns",
    "--max-filesize",
    "--after-context",
    "--before-context",
    "--context",
    "--color",
    "--sort",
    "--sortr",
    "--regexp",
    "--file",
    "--replace",
    "--encoding",
    "--threads",
  ]);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;

    if (
      arg === "--pre" ||
      arg.startsWith("--pre=") ||
      arg === "--pre-glob" ||
      arg.startsWith("--pre-glob=") ||
      arg === "--hostname-bin" ||
      arg.startsWith("--hostname-bin=")
    ) {
      return {
        safe: false,
        reason: `rg option '${arg}' can execute external commands`,
      };
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (safeLongWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed rg flag '${flag}'` };
      }
      if (safeLongNoArg.has(arg)) continue;
      if (safeLongWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return { safe: false, reason: `rg flag '${arg}' is missing value` };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed rg flag '${arg}'` };
    }

    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (safeShortWithArg.has(ch)) {
        if (c + 1 < cluster.length) break;
        if (i + 1 >= args.length) {
          return { safe: false, reason: `rg flag '-${ch}' is missing value` };
        }
        i += 1;
        break;
      }
      if (!safeShortNoArg.has(ch)) {
        return { safe: false, reason: `Disallowed rg flag '-${ch}'` };
      }
    }
  }

  return { safe: true, reason: "Allowed read-only inspection command 'rg'" };
}

function checkDateArgs(argv: string[]): ArgCheckResult {
  const args = argv.slice(1);
  const safeNoArg = new Set([
    "-u",
    "--utc",
    "--universal",
    "-I",
    "--iso-8601",
    "-R",
    "--rfc-email",
    "--rfc-2822",
    "-j",
  ]);
  const safeWithArg = new Set([
    "-d",
    "--date",
    "-r",
    "--reference",
    "--iso-8601",
    "--rfc-3339",
    "-f",
  ]);

  let seenEndOfOpts = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }
    if (!seenEndOfOpts && arg.startsWith("-") && arg.length > 1) {
      if (
        arg === "-s" ||
        arg === "--set" ||
        arg.startsWith("--set=") ||
        arg.startsWith("-s")
      ) {
        return {
          safe: false,
          reason: "date -s/--set modifies system clock and is not read-only",
        };
      }
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (safeWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed date flag '${flag}'` };
      }
      if (safeNoArg.has(arg)) continue;
      if (safeWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return { safe: false, reason: `date flag '${arg}' is missing value` };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed date flag '${arg}'` };
    }

    // 位置参数仅允许 `+FORMAT`（无 `+` 前缀的位置参数在 BSD date 上会修改系统时间）
    if (!arg.startsWith("+")) {
      return {
        safe: false,
        reason: `date positional argument '${arg}' without '+' format prefix may set system clock`,
      };
    }
  }

  return { safe: true, reason: "Allowed read-only inspection command 'date'" };
}

interface SimpleFlagSpec {
  shortNoArg: ReadonlySet<string>;
  shortWithArg: ReadonlySet<string>;
  longNoArg: ReadonlySet<string>;
  longWithArg: ReadonlySet<string>;
  allowNumericShort?: boolean;
  allowZeroPositionalsOnly?: boolean;
  allowBsdBareFlags?: ReadonlySet<string>;
  twoArgLongFlags?: ReadonlySet<string>;
}

const SIMPLE_INSPECTION_SPECS: Readonly<Record<string, SimpleFlagSpec>> = {
  ls: {
    shortNoArg: new Set([
      "a",
      "A",
      "b",
      "B",
      "c",
      "C",
      "d",
      "f",
      "F",
      "g",
      "G",
      "h",
      "H",
      "i",
      "k",
      "l",
      "L",
      "m",
      "n",
      "N",
      "o",
      "p",
      "q",
      "Q",
      "r",
      "R",
      "s",
      "S",
      "t",
      "u",
      "U",
      "v",
      "x",
      "X",
      "1",
      "Z",
    ]),
    shortWithArg: new Set(["I", "T", "w"]),
    longNoArg: new Set([
      "--all",
      "--almost-all",
      "--human-readable",
      "--reverse",
      "--recursive",
      "--classify",
      "--directory",
      "--color",
      "--full-time",
      "--group-directories-first",
      "--inode",
      "--size",
      "--numeric-uid-gid",
      "--dereference",
      "--si",
    ]),
    longWithArg: new Set([
      "--color",
      "--time-style",
      "--sort",
      "--block-size",
      "--format",
      "--ignore",
      "--hide",
      "--indicator-style",
      "--quoting-style",
    ]),
  },
  cat: {
    shortNoArg: new Set(["A", "b", "e", "E", "n", "s", "t", "T", "u", "v"]),
    shortWithArg: new Set(),
    longNoArg: new Set([
      "--show-all",
      "--number-nonblank",
      "--show-ends",
      "--number",
      "--squeeze-blank",
      "--show-tabs",
      "--show-nonprinting",
    ]),
    longWithArg: new Set(),
  },
  head: {
    shortNoArg: new Set(["q", "v", "z"]),
    shortWithArg: new Set(["n", "c"]),
    longNoArg: new Set([
      "--quiet",
      "--silent",
      "--verbose",
      "--zero-terminated",
    ]),
    longWithArg: new Set(["--lines", "--bytes"]),
    allowNumericShort: true,
  },
  tail: {
    shortNoArg: new Set(["q", "v", "z", "r"]),
    shortWithArg: new Set(["n", "c"]),
    longNoArg: new Set([
      "--quiet",
      "--silent",
      "--verbose",
      "--zero-terminated",
    ]),
    longWithArg: new Set(["--lines", "--bytes"]),
    allowNumericShort: true,
  },
  wc: {
    shortNoArg: new Set(["l", "w", "c", "m", "L"]),
    shortWithArg: new Set(),
    longNoArg: new Set([
      "--lines",
      "--words",
      "--bytes",
      "--chars",
      "--max-line-length",
    ]),
    longWithArg: new Set(),
  },
  grep: {
    shortNoArg: new Set([
      "E",
      "F",
      "G",
      "P",
      "i",
      "v",
      "w",
      "x",
      "c",
      "l",
      "L",
      "n",
      "H",
      "h",
      "o",
      "q",
      "s",
      "r",
      "R",
      "I",
      "a",
      "b",
      "Z",
      "z",
    ]),
    shortWithArg: new Set(["e", "f", "m", "A", "B", "C"]),
    longNoArg: new Set([
      "--extended-regexp",
      "--fixed-strings",
      "--basic-regexp",
      "--perl-regexp",
      "--ignore-case",
      "--invert-match",
      "--word-regexp",
      "--line-regexp",
      "--count",
      "--files-with-matches",
      "--files-without-match",
      "--line-number",
      "--with-filename",
      "--no-filename",
      "--only-matching",
      "--quiet",
      "--silent",
      "--no-messages",
      "--recursive",
      "--dereference-recursive",
      "--null",
      "--null-data",
      "--color",
      "--colour",
      "--text",
    ]),
    longWithArg: new Set([
      "--regexp",
      "--file",
      "--max-count",
      "--after-context",
      "--before-context",
      "--context",
      "--color",
      "--colour",
      "--include",
      "--exclude",
      "--exclude-dir",
      "--binary-files",
    ]),
  },
  jq: {
    shortNoArg: new Set([
      "r",
      "R",
      "c",
      "s",
      "S",
      "e",
      "n",
      "a",
      "C",
      "M",
      "j",
    ]),
    shortWithArg: new Set(),
    longNoArg: new Set([
      "--raw-output",
      "--raw-output0",
      "--raw-input",
      "--compact-output",
      "--slurp",
      "--sort-keys",
      "--exit-status",
      "--null-input",
      "--ascii-output",
      "--color-output",
      "--monochrome-output",
      "--join-output",
      "--tab",
      "--stream",
    ]),
    longWithArg: new Set(["--indent"]),
    twoArgLongFlags: new Set(["--arg", "--argjson"]),
  },
  stat: {
    shortNoArg: new Set(["L", "f", "t", "x", "s", "r", "l", "F"]),
    shortWithArg: new Set(["c"]),
    longNoArg: new Set(["--dereference", "--file-system", "--terse"]),
    longWithArg: new Set(["--format", "--printf"]),
  },
  file: {
    shortNoArg: new Set([
      "b",
      "i",
      "I",
      "L",
      "h",
      "z",
      "Z",
      "s",
      "k",
      "n",
      "0",
    ]),
    shortWithArg: new Set(["F"]),
    longNoArg: new Set([
      "--brief",
      "--mime",
      "--mime-type",
      "--mime-encoding",
      "--dereference",
      "--no-dereference",
      "--uncompress",
      "--keep-going",
    ]),
    longWithArg: new Set(["--separator"]),
  },
  pwd: {
    shortNoArg: new Set(["L", "P"]),
    shortWithArg: new Set(),
    longNoArg: new Set(["--logical", "--physical"]),
    longWithArg: new Set(),
    allowZeroPositionalsOnly: true,
  },
  whoami: {
    shortNoArg: new Set(),
    shortWithArg: new Set(),
    longNoArg: new Set(["--version", "--help"]),
    longWithArg: new Set(),
    allowZeroPositionalsOnly: true,
  },
  uname: {
    shortNoArg: new Set(["a", "s", "n", "r", "v", "m", "p", "i", "o"]),
    shortWithArg: new Set(),
    longNoArg: new Set([
      "--all",
      "--kernel-name",
      "--nodename",
      "--kernel-release",
      "--kernel-version",
      "--machine",
      "--processor",
      "--hardware-platform",
      "--operating-system",
    ]),
    longWithArg: new Set(),
    allowZeroPositionalsOnly: true,
  },
  df: {
    shortNoArg: new Set(["h", "H", "k", "m", "T", "i", "l", "P", "a"]),
    shortWithArg: new Set(["B", "t", "x"]),
    longNoArg: new Set([
      "--human-readable",
      "--si",
      "--print-type",
      "--inodes",
      "--local",
      "--portability",
      "--all",
      "--total",
    ]),
    longWithArg: new Set([
      "--block-size",
      "--type",
      "--exclude-type",
      "--output",
    ]),
  },
  du: {
    shortNoArg: new Set([
      "a",
      "b",
      "c",
      "h",
      "H",
      "k",
      "L",
      "m",
      "P",
      "s",
      "S",
      "x",
      "0",
    ]),
    shortWithArg: new Set(["d", "B"]),
    longNoArg: new Set([
      "--all",
      "--apparent-size",
      "--bytes",
      "--total",
      "--human-readable",
      "--si",
      "--dereference",
      "--no-dereference",
      "--summarize",
      "--separate-dirs",
      "--one-file-system",
      "--null",
      "--time",
    ]),
    longWithArg: new Set([
      "--max-depth",
      "--block-size",
      "--exclude",
      "--threshold",
      "--time",
    ]),
  },
  ps: {
    shortNoArg: new Set([
      "e",
      "A",
      "a",
      "u",
      "x",
      "f",
      "F",
      "l",
      "j",
      "H",
      "w",
      "M",
      "c",
      "r",
      "T",
    ]),
    shortWithArg: new Set(["o", "p", "C", "U", "G", "t", "g"]),
    longNoArg: new Set([
      "--forest",
      "--no-headers",
      "--headers",
      "--deselect",
      "--everyone",
      "--full",
      "--wide",
    ]),
    longWithArg: new Set([
      "--sort",
      "--cols",
      "--columns",
      "--width",
      "--pid",
      "--ppid",
      "--user",
      "--group",
      "--format",
      "--comm",
    ]),
    allowBsdBareFlags: new Set([
      "a",
      "u",
      "x",
      "e",
      "f",
      "w",
      "l",
      "j",
      "H",
      "r",
    ]),
  },
};

function checkSimpleInspectionArgs(
  command: string,
  argv: string[],
  spec: SimpleFlagSpec,
): ArgCheckResult {
  const args = argv.slice(1);
  let seenEndOfOpts = false;
  let positionalCount = 0;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }

    // 支持 `ps aux` / `ps ef` 风格无短横线首参
    if (
      !seenEndOfOpts &&
      i === 0 &&
      spec.allowBsdBareFlags &&
      !arg.startsWith("-") &&
      /^[A-Za-z]+$/.test(arg) &&
      Array.from(arg).every((ch) => spec.allowBsdBareFlags?.has(ch))
    ) {
      continue;
    }

    if (seenEndOfOpts || !arg.startsWith("-") || arg === "-") {
      positionalCount += 1;
      continue;
    }

    if (spec.allowNumericShort && /^-\d+$/.test(arg)) {
      continue;
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx >= 0) {
        const flag = arg.slice(0, eqIdx);
        if (spec.longWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed ${command} flag '${flag}'` };
      }
      if (spec.twoArgLongFlags?.has(arg)) {
        if (i + 2 >= args.length) {
          return {
            safe: false,
            reason: `${command} flag '${arg}' requires 2 arguments`,
          };
        }
        i += 2;
        continue;
      }
      if (spec.longNoArg.has(arg)) continue;
      if (spec.longWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `${command} flag '${arg}' is missing value`,
          };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed ${command} flag '${arg}'` };
    }

    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (spec.shortWithArg.has(ch)) {
        if (c + 1 < cluster.length) break;
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `${command} flag '-${ch}' is missing value`,
          };
        }
        i += 1;
        break;
      }
      if (!spec.shortNoArg.has(ch)) {
        return { safe: false, reason: `Disallowed ${command} flag '-${ch}'` };
      }
    }
  }

  if (spec.allowZeroPositionalsOnly && positionalCount > 0) {
    return {
      safe: false,
      reason: `${command} does not accept positional arguments in read-only mode`,
    };
  }

  return {
    safe: true,
    reason: `Allowed read-only inspection command '${command}'`,
  };
}

const JQ_ENV_DOLLAR_RE = /\$ENV(?![A-Za-z0-9_])/;
const JQ_ENV_BUILTIN_RE =
  /(?:^|[^A-Za-z0-9_$.])env(?![A-Za-z0-9_])|\.\.env(?![A-Za-z0-9_])/;

function jqFilterReferencesEnv(filter: string): boolean {
  return JQ_ENV_DOLLAR_RE.test(filter) || JQ_ENV_BUILTIN_RE.test(filter);
}

/**
 * 校验 `jq` 参数与过滤表达式：
 * - 禁止读取外部脚本文件（`-f` / `--from-file`），避免绕过静态检查；
 * - 拒绝过滤表达式引用进程环境变量内建 `env` 或 `$ENV`（防止经 `jq -n env` 泄露密钥）。
 */
function checkJqArgs(argv: string[]): ArgCheckResult {
  const spec = SIMPLE_INSPECTION_SPECS.jq;
  const args = argv.slice(1);
  let seenEndOfOpts = false;
  let filterExpr: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!seenEndOfOpts && arg === "--") {
      seenEndOfOpts = true;
      continue;
    }

    if (seenEndOfOpts || !arg.startsWith("-") || arg === "-") {
      if (filterExpr === null) {
        filterExpr = arg;
      }
      continue;
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
      if (flag === "--from-file") {
        return {
          safe: false,
          reason:
            "jq external filter file (--from-file) is not allowed in read-only mode",
        };
      }
      if (eqIdx >= 0) {
        if (spec.longWithArg.has(flag)) continue;
        return { safe: false, reason: `Disallowed jq flag '${flag}'` };
      }
      if (spec.twoArgLongFlags?.has(arg)) {
        if (i + 2 >= args.length) {
          return {
            safe: false,
            reason: `jq flag '${arg}' requires 2 arguments`,
          };
        }
        i += 2;
        continue;
      }
      if (spec.longNoArg.has(arg)) continue;
      if (spec.longWithArg.has(arg)) {
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `jq flag '${arg}' is missing value`,
          };
        }
        i += 1;
        continue;
      }
      return { safe: false, reason: `Disallowed jq flag '${arg}'` };
    }

    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      if (ch === "f") {
        return {
          safe: false,
          reason:
            "jq external filter file (-f) is not allowed in read-only mode",
        };
      }
      if (spec.shortWithArg.has(ch)) {
        if (c + 1 < cluster.length) break;
        if (i + 1 >= args.length) {
          return {
            safe: false,
            reason: `jq flag '-${ch}' is missing value`,
          };
        }
        i += 1;
        break;
      }
      if (!spec.shortNoArg.has(ch)) {
        return { safe: false, reason: `Disallowed jq flag '-${ch}'` };
      }
    }
  }

  if (filterExpr !== null && jqFilterReferencesEnv(filterExpr)) {
    return {
      safe: false,
      reason:
        "jq filter referencing process environment (env/$ENV) requires approval",
    };
  }

  return {
    safe: true,
    reason: "Allowed read-only inspection command 'jq'",
  };
}

function classifySingleSegment(seg: LexedSegment): ShellClassifiedSegment {
  const safeRaw = scrubOutputText(seg.raw, MAX_RAW_SEGMENT_LENGTH);

  // 1. 段级不可覆盖黑名单预检
  const segHardDeny = evaluateNonOverridableCommandDeny(seg.raw);
  if (segHardDeny.denied) {
    const reason = scrubOutputText(
      segHardDeny.reason ??
        `Blocked by non-overridable denylist (${segHardDeny.category ?? "unknown"})`,
      MAX_SUMMARY_LENGTH,
    );
    const firstWord = seg.tokens.find((t) => t.kind === "word")?.value ?? "";
    const resolved = resolveExecutableName(firstWord);
    return {
      raw: safeRaw,
      command: resolved.name,
      verdict: "hard_denied",
      reason,
    };
  }

  // 2. 重定向、子 Shell、反引号、参数展开校验
  const redir = stripSafeRedirections(seg.tokens);
  if (!redir.ok) {
    const firstWord = seg.tokens.find((t) => t.kind === "word")?.value ?? "";
    const resolved = resolveExecutableName(firstWord);
    return {
      raw: safeRaw,
      command: resolved.name,
      verdict: "requires_approval",
      reason: scrubOutputText(
        redir.reason ?? "Unsafe shell construct detected",
        MAX_SUMMARY_LENGTH,
      ),
    };
  }

  // 3. 剥离安全前导环境变量与安全包装器（timeout / nice / env）
  const unwrapped = unwrapSafePrefixesAndWrappers(redir.words);
  if (!unwrapped.ok) {
    return {
      raw: safeRaw,
      command: unwrapped.command,
      verdict: "requires_approval",
      reason: scrubOutputText(
        unwrapped.reason ?? "Wrapper or environment override requires approval",
        MAX_SUMMARY_LENGTH,
      ),
    };
  }

  const { command, argv } = unwrapped;

  // 4. 按命令逐项深度校验子命令与参数白名单
  let check: ArgCheckResult;
  switch (command) {
    case "git":
      check = checkGitArgs(argv);
      break;
    case "find":
      check = checkFindArgs(argv);
      break;
    case "sed":
      check = checkSedArgs(argv);
      break;
    case "tar":
      check = checkTarArgs(argv);
      break;
    case "kubectl":
      check = checkKubectlArgs(argv);
      break;
    case "sort":
      check = checkSortArgs(argv);
      break;
    case "uniq":
      check = checkUniqArgs(argv);
      break;
    case "rg":
      check = checkRgArgs(argv);
      break;
    case "date":
      check = checkDateArgs(argv);
      break;
    case "jq":
      check = checkJqArgs(argv);
      break;
    default: {
      const spec = SIMPLE_INSPECTION_SPECS[command];
      if (spec) {
        check = checkSimpleInspectionArgs(command, argv, spec);
      } else {
        check = {
          safe: false,
          reason: `Command '${command}' is not in the read-only allowlist`,
        };
      }
      break;
    }
  }

  return {
    raw: safeRaw,
    command,
    verdict: check.safe ? "read_only_safe" : "requires_approval",
    reason: scrubOutputText(check.reason, MAX_SUMMARY_LENGTH),
  };
}

/**
 * 零 I/O 深度 Argv/Flag 只读 Shell 分类器入口。
 *
 * 严格 fail-closed：任何无法解析、含子 Shell / 不安全重定向 / 危险环境变量覆写 /
 * 非白名单命令或危险标志的片段均判定为 `requires_approval`；命中不可覆盖黑名单的命令
 * 始终返回 `hard_denied`。
 */
export function classifyReadOnlyShellCommand(
  command: string,
): ShellReadOnlyClassificationResult {
  if (typeof command !== "string" || command.trim().length === 0) {
    return {
      verdict: "requires_approval",
      segments: [],
      summary:
        "Empty or whitespace-only command cannot be classified as read-only.",
    };
  }

  if (command.length > SHELL_CLASSIFIER_MAX_COMMAND_LENGTH) {
    return {
      verdict: "requires_approval",
      segments: [],
      summary: `Command exceeds maximum allowed length (${SHELL_CLASSIFIER_MAX_COMMAND_LENGTH} chars).`,
    };
  }

  const cleaned = stripInvisibleSmugglingChars(command);
  const hadInvisibleSmuggling = cleaned !== command;

  // 1. 整条命令先走不可覆盖黑名单（覆盖跨段 pipe-to-shell、fork bomb、嵌套命令替换等）
  const wholeHardDeny = evaluateNonOverridableCommandDeny(cleaned);

  // 2. 词法拆分
  const lexed = lexAndSplitSegments(cleaned);

  // 若词法解析失败（如未闭合引号、悬空操作符、NUL 字节）
  if (lexed.globalIssue) {
    const safeRaw = scrubOutputText(cleaned.trim(), MAX_RAW_SEGMENT_LENGTH);
    if (wholeHardDeny.denied) {
      const reason = scrubOutputText(
        wholeHardDeny.reason ?? "Blocked by non-overridable command denylist",
        MAX_SUMMARY_LENGTH,
      );
      return {
        verdict: "hard_denied",
        segments: [
          {
            raw: safeRaw,
            command: "",
            verdict: "hard_denied",
            reason,
          },
        ],
        summary: `Hard denied (${wholeHardDeny.category ?? "denylist"}): ${reason}`,
        hardDenyCategory: wholeHardDeny.category,
      };
    }
    return {
      verdict: "requires_approval",
      segments: [
        {
          raw: safeRaw,
          command: "",
          verdict: "requires_approval",
          reason: lexed.globalIssue,
        },
      ],
      summary: `Requires approval: ${lexed.globalIssue}`,
    };
  }

  if (lexed.segments.length === 0) {
    if (wholeHardDeny.denied) {
      const reason = scrubOutputText(
        wholeHardDeny.reason ?? "Blocked by non-overridable command denylist",
        MAX_SUMMARY_LENGTH,
      );
      return {
        verdict: "hard_denied",
        segments: [
          {
            raw: scrubOutputText(cleaned.trim(), MAX_RAW_SEGMENT_LENGTH),
            command: "",
            verdict: "hard_denied",
            reason,
          },
        ],
        summary: `Hard denied (${wholeHardDeny.category ?? "denylist"}): ${reason}`,
        hardDenyCategory: wholeHardDeny.category,
      };
    }
    return {
      verdict: "requires_approval",
      segments: [],
      summary:
        "No executable command segments found (comment-only or blank input).",
    };
  }

  // 3. 逐段分类
  const classified: ShellClassifiedSegment[] = lexed.segments.map((seg) =>
    classifySingleSegment(seg),
  );

  // 4. 合并整条命令级不可覆盖黑名单结论（处理跨段模式，如 `curl ... | sh`）
  if (wholeHardDeny.denied) {
    const wholeReason = scrubOutputText(
      wholeHardDeny.reason ?? "Blocked by non-overridable command denylist",
      MAX_SUMMARY_LENGTH,
    );
    const hasSegmentHardDeny = classified.some(
      (s) => s.verdict === "hard_denied",
    );
    if (!hasSegmentHardDeny) {
      // 跨段组合触发（如管道注入解释器）：标记所有非只读段（或全部段）为 hard_denied
      let marked = false;
      for (const seg of classified) {
        if (seg.verdict !== "read_only_safe") {
          seg.verdict = "hard_denied";
          seg.reason = wholeReason;
          marked = true;
        }
      }
      if (!marked) {
        for (const seg of classified) {
          seg.verdict = "hard_denied";
          seg.reason = wholeReason;
        }
      }
    }
    return {
      verdict: "hard_denied",
      segments: classified,
      summary: scrubOutputText(
        `Hard denied (${wholeHardDeny.category ?? "denylist"}): ${wholeReason}`,
        MAX_SUMMARY_LENGTH,
      ),
      hardDenyCategory: wholeHardDeny.category,
    };
  }

  // 5. 若包含零宽/不可见走私字符，即使清洗后看似安全也强制 fail-closed
  if (hadInvisibleSmuggling) {
    for (const seg of classified) {
      if (seg.verdict === "read_only_safe") {
        seg.verdict = "requires_approval";
        seg.reason =
          "Invisible Unicode smuggling characters detected in raw command";
      }
    }
    return {
      verdict: "requires_approval",
      segments: classified,
      summary:
        "Requires approval: invisible Unicode smuggling characters detected in command.",
    };
  }

  // 6. 汇总整条命令结论
  const firstHardDenied = classified.find((s) => s.verdict === "hard_denied");
  if (firstHardDenied) {
    return {
      verdict: "hard_denied",
      segments: classified,
      summary: scrubOutputText(
        `Hard denied: ${firstHardDenied.reason}`,
        MAX_SUMMARY_LENGTH,
      ),
    };
  }

  const firstApprovalIdx = classified.findIndex(
    (s) => s.verdict === "requires_approval",
  );
  if (firstApprovalIdx >= 0) {
    const offender = classified[firstApprovalIdx];
    const cmdLabel = offender.command || "segment";
    return {
      verdict: "requires_approval",
      segments: classified,
      summary: scrubOutputText(
        `Requires approval: segment ${firstApprovalIdx + 1} (${cmdLabel}) — ${offender.reason}`,
        MAX_SUMMARY_LENGTH,
      ),
    };
  }

  const count = classified.length;
  return {
    verdict: "read_only_safe",
    segments: classified,
    summary:
      count === 1
        ? `Read-only safe: ${classified[0].reason}`
        : `All ${count} command segments are read-only safe.`,
  };
}
