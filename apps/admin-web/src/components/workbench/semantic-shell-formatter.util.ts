// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1002 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Semantic Shell Command Formatter & Safety Tokenizer (zero dependencies).
 *
 * Splits chained shell pipelines (`&&`, `||`, `|`, `|&`, `;`, newlines) onto
 * readable multi-line segments while respecting quotes and subshells, classifies
 * each segment into `read | neutral | edit` to spotlight mutating operations,
 * and visibly escapes ANSI control sequences and Unicode Bidi Trojan-Source
 * override/isolate characters (`U+202A–U+202E`, `U+2066–U+2069`) as `\uXXXX`
 * badge tokens.
 */

export type ShellSegmentKind = 'read' | 'neutral' | 'edit';
export type ShellChainConnector = '&&' | '||' | '|' | '|&' | ';' | '\n';
export type ShellSecurityFlag = 'ansi_escape' | 'bidi_override';

export interface ShellDisplayToken {
  kind: 'text' | 'ansi' | 'bidi';
  /** Safe visible text (`\u202E`, `\u001B[31m`, or plain text). */
  text: string;
  /** Original raw substring from input. */
  raw: string;
  /** Canonical code point badge hint for security tokens (`U+202E`, `U+001B`). */
  codePoint?: string;
}

export interface RawShellSegment {
  connector: ShellChainConnector | null;
  raw: string;
}

export interface ShellSegmentClassification {
  kind: ShellSegmentKind;
  command: string | null;
  reasons: string[];
}

export interface FormattedShellSegment {
  index: number;
  connector: ShellChainConnector | null;
  raw: string;
  /** Single-line command text with ANSI escapes and Bidi overrides made visible. */
  escaped: string;
  /** Structured tokens for badge-aware UI rendering. */
  tokens: ShellDisplayToken[];
  kind: ShellSegmentKind;
  /** Machine-readable reasons explaining the classification. */
  reasons: string[];
  /** Primary executable detected after stripping env assignments and wrappers. */
  command: string | null;
  hasAnsiEscapes: boolean;
  hasBidiOverrides: boolean;
}

export interface FormattedShellCommand {
  raw: string;
  segments: FormattedShellSegment[];
  formattedLines: string[];
  formattedText: string;
  counts: Record<ShellSegmentKind, number>;
  highestRisk: ShellSegmentKind;
  hasMutatingOps: boolean;
  hasAnsiEscapes: boolean;
  hasBidiOverrides: boolean;
  securityFlags: ShellSecurityFlag[];
}

const ESC_CODE = 0x1b;
const BEL_CODE = 0x07;

/**
 * Returns true if `codePoint` is a Unicode Bidirectional override/embedding/isolate
 * control character associated with Trojan-Source visual spoofing:
 * `U+202A..U+202E` (LRE, RLE, PDF, LRO, RLO) and `U+2066..U+2069` (LRI, RLI, FSI, PDI).
 */
export function isBidiTrojanCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069)
  );
}

function formatUnicodeEscape(codePoint: number): string {
  return `\\u${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

function formatCodePointLabel(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Matches an ANSI escape sequence starting at `index` where `input.charCodeAt(index) === 0x1b`. */
function matchAnsiSequenceAt(input: string, index: number): number {
  const len = input.length;
  if (index + 1 >= len) return 1;
  const next = input.charCodeAt(index + 1);

  // CSI sequence: ESC [ <param bytes 0x30-0x3F>* <intermediate 0x20-0x2F>* <final 0x40-0x7E>
  if (next === 0x5b /* '[' */) {
    let j = index + 2;
    while (j < len && input.charCodeAt(j) >= 0x30 && input.charCodeAt(j) <= 0x3f) {
      j += 1;
    }
    while (j < len && input.charCodeAt(j) >= 0x20 && input.charCodeAt(j) <= 0x2f) {
      j += 1;
    }
    if (j < len && input.charCodeAt(j) >= 0x40 && input.charCodeAt(j) <= 0x7e) {
      return j - index + 1;
    }
    return Math.min(2, len - index);
  }

  // OSC sequence: ESC ] ... (BEL | ESC \)
  if (next === 0x5d /* ']' */) {
    let j = index + 2;
    while (j < len) {
      const code = input.charCodeAt(j);
      if (code === BEL_CODE) {
        return j - index + 1;
      }
      if (code === ESC_CODE && j + 1 < len && input.charCodeAt(j + 1) === 0x5c /* '\\' */) {
        return j - index + 2;
      }
      j += 1;
    }
    return len - index;
  }

  // 2-byte Fe / Fp / Fs sequence: ESC + 0x40..0x7E
  if (next >= 0x40 && next <= 0x7e) {
    return 2;
  }

  return 1;
}

function escapeControlBytesInAnsi(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === ESC_CODE || code === BEL_CODE || code < 0x20 || code === 0x7f) {
      out += formatUnicodeEscape(code);
    } else if (isBidiTrojanCodePoint(code)) {
      out += formatUnicodeEscape(code);
    } else {
      out += raw[i];
    }
  }
  return out;
}

/**
 * Tokenizes a shell string into visible display tokens, turning ANSI escape
 * sequences and Unicode Bidi Trojan-Source characters into explicit `\uXXXX`
 * badge tokens so invisible control sequences can never spoof command display.
 */
export function tokenizeShellSafety(input: string): {
  tokens: ShellDisplayToken[];
  escaped: string;
  hasAnsiEscapes: boolean;
  hasBidiOverrides: boolean;
} {
  const tokens: ShellDisplayToken[] = [];
  let textBuffer = '';
  let hasAnsiEscapes = false;
  let hasBidiOverrides = false;

  const flushText = () => {
    if (textBuffer.length > 0) {
      tokens.push({ kind: 'text', text: textBuffer, raw: textBuffer });
      textBuffer = '';
    }
  };

  let i = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);

    if (code === ESC_CODE) {
      flushText();
      const seqLen = matchAnsiSequenceAt(input, i);
      const raw = input.slice(i, i + seqLen);
      const visible = escapeControlBytesInAnsi(raw);
      hasAnsiEscapes = true;
      tokens.push({
        kind: 'ansi',
        text: visible,
        raw,
        codePoint: formatCodePointLabel(ESC_CODE),
      });
      i += seqLen;
      continue;
    }

    if (isBidiTrojanCodePoint(code)) {
      flushText();
      const raw = input[i];
      hasBidiOverrides = true;
      tokens.push({
        kind: 'bidi',
        text: formatUnicodeEscape(code),
        raw,
        codePoint: formatCodePointLabel(code),
      });
      i += 1;
      continue;
    }

    textBuffer += input[i];
    i += 1;
  }

  flushText();
  const escaped = tokens.map((token) => token.text).join('');
  return { tokens, escaped, hasAnsiEscapes, hasBidiOverrides };
}

/** Strips ANSI and Bidi sequences for accurate command/flag classification. */
function stripInvisibleForAnalysis(input: string): string {
  const { tokens } = tokenizeShellSafety(input);
  return tokens
    .filter((token) => token.kind === 'text')
    .map((token) => token.raw)
    .join('');
}

/**
 * Splits a shell command line into chained segments along top-level operators
 * (`&&`, `||`, `|&`, `|`, `;`, and unescaped newlines), while respecting single
 * quotes, double quotes, backticks, `$()` subshells, and `${}` expansions.
 */
export function splitShellPipeline(command: string): RawShellSegment[] {
  const normalized = command.replace(/\r\n/g, '\n');
  const segments: RawShellSegment[] = [];

  let current = '';
  let pendingConnector: ShellChainConnector | null = null;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let parenDepth = 0;
  let braceDepth = 0;

  const pushCurrent = (nextConnector: ShellChainConnector | null) => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      segments.push({
        connector: segments.length === 0 ? null : pendingConnector,
        raw: trimmed,
      });
    }
    current = '';
    pendingConnector = nextConnector;
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    const next = i + 1 < normalized.length ? normalized[i + 1] : '';

    // Backslash escape outside single quotes
    if (ch === '\\' && !inSingle) {
      // Backslash + newline is a shell line continuation — fold cleanly to space
      if (next === '\n') {
        current += ' ';
        i += 1;
        continue;
      }
      if (i + 1 < normalized.length) {
        current += ch + next;
        i += 1;
        continue;
      }
    }

    if (inSingle) {
      current += ch;
      if (ch === "'") inSingle = false;
      continue;
    }

    if (inDouble) {
      current += ch;
      if (ch === '"') inDouble = false;
      continue;
    }

    if (inBacktick) {
      current += ch;
      if (ch === '`') inBacktick = false;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }

    if (ch === '`') {
      inBacktick = true;
      current += ch;
      continue;
    }

    if (ch === '$' && next === '(') {
      parenDepth += 1;
      current += '$(';
      i += 1;
      continue;
    }

    if (ch === '$' && next === '{') {
      braceDepth += 1;
      current += '${';
      i += 1;
      continue;
    }

    if (ch === '(') {
      parenDepth += 1;
      current += ch;
      continue;
    }

    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
      continue;
    }

    if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1;
      current += ch;
      continue;
    }

    // Only split at top level outside nested groups
    if (parenDepth === 0 && braceDepth === 0) {
      if (ch === '&' && next === '&') {
        pushCurrent('&&');
        i += 1;
        continue;
      }
      if (ch === '|' && next === '|') {
        pushCurrent('||');
        i += 1;
        continue;
      }
      if (ch === '|' && next === '&') {
        pushCurrent('|&');
        i += 1;
        continue;
      }
      if (ch === '|') {
        pushCurrent('|');
        continue;
      }
      if (ch === ';') {
        pushCurrent(';');
        continue;
      }
      if (ch === '\n') {
        pushCurrent('\n');
        continue;
      }
    }

    current += ch;
  }

  pushCurrent(null);
  return segments;
}

interface ArgToken {
  value: string;
  quoted: boolean;
}

/** Splits a single shell segment into word tokens while recording quoting. */
function tokenizeArgs(segment: string): ArgToken[] {
  const out: ArgToken[] = [];
  let buf = '';
  let hasToken = false;
  let tokenQuoted = false;
  let inSingle = false;
  let inDouble = false;

  const flush = () => {
    if (hasToken) {
      out.push({ value: buf, quoted: tokenQuoted });
      buf = '';
      hasToken = false;
      tokenQuoted = false;
    }
  };

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    const next = i + 1 < segment.length ? segment[i + 1] : '';

    if (ch === '\\' && !inSingle && i + 1 < segment.length) {
      buf += next;
      hasToken = true;
      i += 1;
      continue;
    }

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        buf += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else {
        buf += ch;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      tokenQuoted = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      tokenQuoted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      flush();
      continue;
    }

    buf += ch;
    hasToken = true;
  }

  flush();
  return out;
}

const BENIGN_REDIRECT_TARGET_RE = /^(\/dev\/null|&\d+|&-)$/;

/**
 * Finds unquoted write/append/clobber file redirections (`>`, `>>`, `1>`, `2>`, `&>`),
 * ignoring benign redirections to `/dev/null` or fd duplications (`2>&1`, `>&2`).
 */
function detectWriteRedirections(tokens: readonly ArgToken[]): string[] {
  const hits: string[] = [];
  const redirectTokenRe = /^(\d*|&)(>>|>\|?|<>)(.*)$/;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.quoted) continue;

    const match = redirectTokenRe.exec(tok.value);
    if (!match) continue;

    const op = `${match[1]}${match[2]}`;
    const inlineTarget = match[3];
    const target = inlineTarget || (i + 1 < tokens.length ? tokens[i + 1].value : '');

    if (BENIGN_REDIRECT_TARGET_RE.test(target)) {
      continue;
    }
    hits.push(`file_redirect:${op}`);
  }

  return hits;
}

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

const EDIT_COMMANDS = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'mv',
  'cp',
  'mkdir',
  'touch',
  'chmod',
  'chown',
  'chgrp',
  'ln',
  'truncate',
  'dd',
  'mkfs',
  'mount',
  'umount',
  'install',
  'patch',
  'kill',
  'pkill',
  'killall',
  'reboot',
  'shutdown',
  'poweroff',
  'halt',
  'useradd',
  'userdel',
  'usermod',
  'groupadd',
  'groupdel',
  'passwd',
  'crontab',
  'iptables',
  'ufw',
]);

const READ_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'dir',
  'pwd',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'nl',
  'tac',
  'rev',
  'stat',
  'file',
  'du',
  'df',
  'free',
  'uptime',
  'uname',
  'whoami',
  'id',
  'hostname',
  'date',
  'cal',
  'printenv',
  'which',
  'whereis',
  'type',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'lsblk',
  'lsof',
  'ps',
  'top',
  'htop',
  'pgrep',
  'ss',
  'netstat',
  'dig',
  'nslookup',
  'ping',
  'traceroute',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ripgrep',
  'ag',
  'ack',
  'fd',
  'cut',
  'sort',
  'uniq',
  'tr',
  'jq',
  'yq',
  'xq',
  'diff',
  'cmp',
  'comm',
  'md5sum',
  'sha256sum',
  'shasum',
  'cksum',
  'tree',
  'hexdump',
  'xxd',
  'strings',
  'echo',
  'printf',
  'journalctl',
  'test',
  '[',
]);

const GIT_EDIT_SUBCOMMANDS = new Set([
  'push',
  'commit',
  'reset',
  'rebase',
  'merge',
  'cherry-pick',
  'checkout',
  'switch',
  'clean',
  'rm',
  'mv',
  'apply',
  'am',
  'revert',
  'pull',
  'init',
  'clone',
  'add',
  'restore',
]);

const GIT_READ_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'rev-parse',
  'describe',
  'ls-files',
  'ls-tree',
  'grep',
  'shortlog',
  'reflog',
  'cat-file',
  'version',
]);

const KUBECTL_EDIT_SUBCOMMANDS = new Set([
  'delete',
  'apply',
  'patch',
  'edit',
  'replace',
  'create',
  'scale',
  'drain',
  'cordon',
  'uncordon',
  'taint',
  'label',
  'annotate',
  'set',
  'exec',
  'cp',
  'expose',
  'autoscale',
]);

const KUBECTL_READ_SUBCOMMANDS = new Set([
  'get',
  'describe',
  'logs',
  'explain',
  'top',
  'version',
  'cluster-info',
  'api-resources',
  'api-versions',
]);

const DOCKER_EDIT_SUBCOMMANDS = new Set([
  'rm',
  'rmi',
  'kill',
  'stop',
  'start',
  'restart',
  'prune',
  'push',
  'run',
  'exec',
  'build',
  'create',
  'cp',
  'commit',
  'tag',
  'load',
]);

const DOCKER_READ_SUBCOMMANDS = new Set([
  'ps',
  'images',
  'logs',
  'inspect',
  'stats',
  'top',
  'info',
  'version',
  'history',
  'port',
]);

const PKG_MANAGERS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'pip',
  'pip3',
  'apt',
  'apt-get',
  'brew',
  'yum',
  'dnf',
  'apk',
  'cargo',
  'gem',
  'composer',
]);

const PKG_EDIT_SUBCOMMANDS = new Set([
  'install',
  'i',
  'ci',
  'add',
  'remove',
  'rm',
  'uninstall',
  'purge',
  'upgrade',
  'update',
  'publish',
  'unpublish',
  'link',
  'unlink',
  'autoremove',
]);

const SQL_MUTATING_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE)\b/i;

function basenameCmd(token: string): string {
  const slash = token.lastIndexOf('/');
  return slash >= 0 ? token.slice(slash + 1) : token;
}

/** Strips leading env assignments and transparent command wrappers (sudo, env, xargs, timeout...). */
function unwrapCommandTokens(tokens: readonly ArgToken[]): ArgToken[] {
  let idx = 0;

  while (idx < tokens.length) {
    const val = tokens[idx].value;

    // Skip redirections that appear before the command (`2>/dev/null cmd`)
    if (!tokens[idx].quoted && /^(\d*|&)(>>|>\|?|<>|<)/.test(val)) {
      const hasInline = /^(\d*|&)(>>|>\|?|<>|<).+/.test(val);
      idx += hasInline ? 1 : 2;
      continue;
    }

    if (!tokens[idx].quoted && ENV_ASSIGN_RE.test(val)) {
      idx += 1;
      continue;
    }

    const cmd = basenameCmd(val);

    if (cmd === 'sudo') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value.startsWith('-')) {
        const flag = tokens[idx].value;
        idx += flag === '-u' || flag === '-g' || flag === '-C' || flag === '-p' ? 2 : 1;
      }
      continue;
    }

    if (cmd === 'env') {
      idx += 1;
      while (
        idx < tokens.length &&
        (tokens[idx].value.startsWith('-') || ENV_ASSIGN_RE.test(tokens[idx].value))
      ) {
        const flag = tokens[idx].value;
        idx += flag === '-u' || flag === '-C' ? 2 : 1;
      }
      continue;
    }

    if (cmd === 'command' || cmd === 'nohup' || cmd === 'time') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value.startsWith('-')) {
        idx += 1;
      }
      continue;
    }

    if (cmd === 'nice') {
      idx += 1;
      if (idx < tokens.length && tokens[idx].value === '-n') {
        idx += 2;
      } else if (idx < tokens.length && /^-\d+$/.test(tokens[idx].value)) {
        idx += 1;
      }
      continue;
    }

    if (cmd === 'timeout') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value.startsWith('-')) {
        const flag = tokens[idx].value;
        idx += flag === '-s' || flag === '-k' ? 2 : 1;
      }
      // Skip duration argument
      if (idx < tokens.length) idx += 1;
      continue;
    }

    if (cmd === 'xargs') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value.startsWith('-')) {
        const flag = tokens[idx].value;
        idx += flag === '-I' || flag === '-n' || flag === '-P' || flag === '-d' || flag === '-L'
          ? 2
          : 1;
      }
      continue;
    }

    break;
  }

  return tokens.slice(idx);
}

/** Filters out redirection tokens so argument inspection sees clean command args. */
function stripRedirectionTokens(tokens: readonly ArgToken[]): string[] {
  const args: string[] = [];
  const redirectRe = /^(\d*|&)(>>|>\|?|<>|<)(.*)$/;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok.quoted) {
      const m = redirectRe.exec(tok.value);
      if (m) {
        if (!m[3]) i += 1; // skip target word
        continue;
      }
    }
    args.push(tok.value);
  }
  return args;
}

function hasShortFlag(args: readonly string[], letter: string): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      if (arg.slice(1).includes(letter)) return true;
    }
  }
  return false;
}

/** First non-flag positional subcommand after `args[0]`, skipping common value flags. */
function firstSubcommand(
  args: readonly string[],
  valueFlags: ReadonlySet<string> = new Set(),
): string | null {
  for (let i = 1; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') break;
    if (a.startsWith('-')) {
      if (valueFlags.has(a)) i += 1;
      continue;
    }
    return a;
  }
  return null;
}

/**
 * Classifies a single shell segment as `read`, `neutral`, or `edit`, returning
 * the primary command name and machine-readable reasons.
 */
export function classifyShellSegment(segment: string): ShellSegmentClassification {
  const cleaned = stripInvisibleForAnalysis(segment).trim();
  if (!cleaned) {
    return { kind: 'neutral', command: null, reasons: [] };
  }

  const rawTokens = tokenizeArgs(cleaned);
  const redirectReasons = detectWriteRedirections(rawTokens);
  const unwrapped = unwrapCommandTokens(rawTokens);
  const args = stripRedirectionTokens(unwrapped);

  if (args.length === 0) {
    return {
      kind: redirectReasons.length > 0 ? 'edit' : 'neutral',
      command: null,
      reasons: redirectReasons,
    };
  }

  const cmd = basenameCmd(args[0]);
  const rest = args.slice(1);
  const reasons: string[] = [...redirectReasons];

  // Recursive inspection for inline shell wrappers: `sh -c "..."`, `bash -lc "..."`
  if (cmd === 'sh' || cmd === 'bash' || cmd === 'zsh' || cmd === 'dash') {
    const cIndex = rest.findIndex(
      (a) => a === '-c' || (a.startsWith('-') && !a.startsWith('--') && a.includes('c')),
    );
    if (cIndex >= 0 && rest[cIndex + 1]) {
      const inner = formatSemanticShellCommand(rest[cIndex + 1]);
      if (inner.hasMutatingOps) {
        const innerReasons = inner.segments.flatMap((s) => s.reasons);
        reasons.push(...(innerReasons.length > 0 ? innerReasons : [`inline_shell_edit:${cmd}`]));
        return { kind: 'edit', command: cmd, reasons: Array.from(new Set(reasons)) };
      }
      if (reasons.length > 0) {
        return { kind: 'edit', command: cmd, reasons };
      }
      return { kind: inner.highestRisk, command: cmd, reasons: [] };
    }
  }

  // 1. Direct mutating/destructive commands
  if (EDIT_COMMANDS.has(cmd)) {
    reasons.push(`mutating_cmd:${cmd}`);
  }

  // 2. `tee` writes to files unless every non-flag target is `/dev/null`
  if (cmd === 'tee') {
    const targets = rest.filter((a) => !a.startsWith('-'));
    if (targets.length === 0 || targets.some((t) => t !== '/dev/null')) {
      reasons.push('mutating_cmd:tee');
    }
  }

  // 3. In-place text/stream modifiers (`sed -i`, `perl -i`, `gawk -i inplace`)
  if (cmd === 'sed') {
    const inPlace =
      rest.some((a) => a === '--in-place' || a.startsWith('--in-place=')) ||
      hasShortFlag(rest, 'i');
    if (inPlace) {
      reasons.push('in_place_flag:sed -i');
    }
  } else if (cmd === 'perl') {
    if (hasShortFlag(rest, 'i')) {
      reasons.push('in_place_flag:perl -i');
    }
  } else if (cmd === 'awk' || cmd === 'gawk') {
    const idx = rest.indexOf('-i');
    if ((idx >= 0 && rest[idx + 1] === 'inplace') || rest.includes('--include=inplace')) {
      reasons.push(`in_place_flag:${cmd} -i inplace`);
    }
  }

  // 4. `find` with `-delete` or `-exec` / `-execdir`
  if (cmd === 'find') {
    if (rest.includes('-delete')) {
      reasons.push('destructive_flag:find -delete');
    } else if (rest.includes('-exec') || rest.includes('-execdir')) {
      reasons.push('exec_flag:find -exec');
    }
  }

  // 5. `git` subcommands
  if (cmd === 'git') {
    const sub = firstSubcommand(args, new Set(['-C', '-c', '--git-dir', '--work-tree']));
    if (sub) {
      if (GIT_EDIT_SUBCOMMANDS.has(sub)) {
        reasons.push(`git_mutate:git ${sub}`);
      } else if (sub === 'branch' && (hasShortFlag(rest, 'd') || hasShortFlag(rest, 'D') || hasShortFlag(rest, 'm') || hasShortFlag(rest, 'M') || rest.includes('--delete'))) {
        reasons.push('git_mutate:git branch');
      } else if (sub === 'tag' && (hasShortFlag(rest, 'd') || rest.includes('--delete'))) {
        reasons.push('git_mutate:git tag -d');
      } else if (sub === 'stash' && rest.some((a) => ['drop', 'clear', 'pop', 'apply', 'push', 'save'].includes(a))) {
        reasons.push('git_mutate:git stash');
      } else if (sub === 'config' && !rest.some((a) => a === '--get' || a === '--list' || a === '-l')) {
        reasons.push('git_mutate:git config');
      } else if (reasons.length === 0 && (GIT_READ_SUBCOMMANDS.has(sub) || sub === 'branch' || sub === 'tag' || sub === 'remote')) {
        return { kind: 'read', command: cmd, reasons: [] };
      }
    }
  }

  // 6. `kubectl` / `helm` / `terraform` / `docker` / `systemctl`
  if (cmd === 'kubectl' || cmd === 'oc') {
    const sub = firstSubcommand(args, new Set(['-n', '--namespace', '--context', '--kubeconfig', '-l', '--selector']));
    if (sub) {
      if (KUBECTL_EDIT_SUBCOMMANDS.has(sub)) {
        reasons.push(`k8s_mutate:${cmd} ${sub}`);
      } else if (sub === 'rollout' && rest.some((a) => ['restart', 'undo', 'pause', 'resume'].includes(a))) {
        reasons.push(`k8s_mutate:${cmd} rollout`);
      } else if (reasons.length === 0 && (KUBECTL_READ_SUBCOMMANDS.has(sub) || (sub === 'rollout' && rest.includes('status')))) {
        return { kind: 'read', command: cmd, reasons: [] };
      }
    }
  }

  if (cmd === 'helm') {
    const sub = firstSubcommand(args, new Set(['-n', '--namespace', '--kube-context']));
    if (sub && ['install', 'upgrade', 'uninstall', 'delete', 'rollback'].includes(sub)) {
      reasons.push(`helm_mutate:helm ${sub}`);
    } else if (reasons.length === 0 && sub && ['list', 'ls', 'status', 'get', 'history', 'show', 'search', 'version'].includes(sub)) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  if (cmd === 'terraform' || cmd === 'tofu') {
    const sub = firstSubcommand(args);
    if (sub && ['apply', 'destroy', 'import', 'taint', 'untaint'].includes(sub)) {
      reasons.push(`iac_mutate:${cmd} ${sub}`);
    } else if (sub === 'state' && rest.some((a) => ['rm', 'mv', 'push', 'replace-provider'].includes(a))) {
      reasons.push(`iac_mutate:${cmd} state`);
    } else if (reasons.length === 0 && sub && ['plan', 'show', 'output', 'validate', 'version', 'providers'].includes(sub)) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  if (cmd === 'docker' || cmd === 'podman') {
    const sub = firstSubcommand(args, new Set(['-H', '--host', '--context']));
    if (sub && DOCKER_EDIT_SUBCOMMANDS.has(sub)) {
      reasons.push(`container_mutate:${cmd} ${sub}`);
    } else if (reasons.length === 0 && sub && DOCKER_READ_SUBCOMMANDS.has(sub)) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  if (cmd === 'systemctl' || cmd === 'service') {
    const sub = firstSubcommand(args);
    if (sub && ['start', 'stop', 'restart', 'reload', 'enable', 'disable', 'mask', 'unmask', 'kill'].includes(sub)) {
      reasons.push(`service_mutate:${cmd} ${sub}`);
    } else if (reasons.length === 0 && sub && ['status', 'is-active', 'is-enabled', 'list-units', 'show'].includes(sub)) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  // 7. Package managers (`npm install`, `apt remove`, `pip install`, etc.)
  if (PKG_MANAGERS.has(cmd)) {
    const sub = firstSubcommand(args);
    if (sub && PKG_EDIT_SUBCOMMANDS.has(sub)) {
      reasons.push(`pkg_mutate:${cmd} ${sub}`);
    } else if (reasons.length === 0 && sub && ['list', 'ls', 'info', 'view', 'show', 'outdated', 'audit', 'why', 'search', 'check'].includes(sub)) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  // 8. HTTP clients (`curl` / `wget`) with mutating verbs, payloads, or file output
  if (cmd === 'curl' || cmd === 'wget') {
    const mutatingMethod = rest.some((a, idx) => {
      if (a === '-X' || a === '--request') {
        const method = (rest[idx + 1] ?? '').toUpperCase();
        return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
      }
      if (/^--request=(POST|PUT|PATCH|DELETE)$/i.test(a) || /^-X(POST|PUT|PATCH|DELETE)$/i.test(a)) {
        return true;
      }
      return false;
    });
    const hasWritePayloadOrOutput = rest.some(
      (a) =>
        a === '-d' ||
        a === '--data' ||
        a === '--data-raw' ||
        a === '--data-binary' ||
        a === '--json' ||
        a === '-F' ||
        a === '--form' ||
        a === '-T' ||
        a === '--upload-file' ||
        a === '-o' ||
        a === '-O' ||
        a === '--output' ||
        a === '--remote-name' ||
        a === '--post-data' ||
        a === '--post-file',
    );
    if (mutatingMethod) {
      reasons.push(`http_mutate:${cmd} method`);
    } else if (hasWritePayloadOrOutput) {
      reasons.push(`http_mutate:${cmd} payload_or_output`);
    } else if (reasons.length === 0) {
      return { kind: 'read', command: cmd, reasons: [] };
    }
  }

  // 9. Database CLI inline SQL mutations (`psql -c "DELETE ..."`, `mysql -e "DROP ..."`)
  if (cmd === 'psql' || cmd === 'mysql' || cmd === 'sqlite3') {
    if (rest.some((a) => SQL_MUTATING_RE.test(a))) {
      reasons.push(`db_mutate:${cmd}`);
    }
  }

  if (reasons.length > 0) {
    return {
      kind: 'edit',
      command: cmd,
      reasons: Array.from(new Set(reasons)),
    };
  }

  // Pure read commands (including `sed`/`awk`/`find` when no mutating flags fired)
  if (READ_COMMANDS.has(cmd) || cmd === 'sed' || cmd === 'awk' || cmd === 'gawk' || cmd === 'find') {
    return { kind: 'read', command: cmd, reasons: [] };
  }

  return { kind: 'neutral', command: cmd, reasons: [] };
}

const RISK_RANK: Record<ShellSegmentKind, number> = {
  read: 0,
  neutral: 1,
  edit: 2,
};

/**
 * Splits, classifies, and safely tokenizes a shell command string for semantic
 * workbench display.
 */
export function formatSemanticShellCommand(command: string): FormattedShellCommand {
  const rawSegments = splitShellPipeline(command);
  const counts: Record<ShellSegmentKind, number> = {
    read: 0,
    neutral: 0,
    edit: 0,
  };

  let highestRisk: ShellSegmentKind = 'read';
  let hasAnsiEscapes = false;
  let hasBidiOverrides = false;

  const segments: FormattedShellSegment[] = rawSegments.map((seg, index) => {
    const safety = tokenizeShellSafety(seg.raw);
    const classification = classifyShellSegment(seg.raw);

    counts[classification.kind] += 1;
    if (RISK_RANK[classification.kind] > RISK_RANK[highestRisk]) {
      highestRisk = classification.kind;
    }
    if (safety.hasAnsiEscapes) hasAnsiEscapes = true;
    if (safety.hasBidiOverrides) hasBidiOverrides = true;

    return {
      index,
      connector: seg.connector,
      raw: seg.raw,
      escaped: safety.escaped,
      tokens: safety.tokens,
      kind: classification.kind,
      reasons: classification.reasons,
      command: classification.command,
      hasAnsiEscapes: safety.hasAnsiEscapes,
      hasBidiOverrides: safety.hasBidiOverrides,
    };
  });

  if (segments.length === 0) {
    highestRisk = 'neutral';
  }

  const formattedLines = segments.map((seg) => {
    if (seg.index === 0 || seg.connector === null || seg.connector === '\n') {
      return seg.escaped;
    }
    return `  ${seg.connector} ${seg.escaped}`;
  });

  const securityFlags: ShellSecurityFlag[] = [];
  if (hasAnsiEscapes) securityFlags.push('ansi_escape');
  if (hasBidiOverrides) securityFlags.push('bidi_override');

  return {
    raw: command,
    segments,
    formattedLines,
    formattedText: formattedLines.join('\n'),
    counts,
    highestRisk,
    hasMutatingOps: counts.edit > 0,
    hasAnsiEscapes,
    hasBidiOverrides,
    securityFlags,
  };
}
