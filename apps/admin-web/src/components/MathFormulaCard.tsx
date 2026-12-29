/**
 * 轻量公式卡（零第三方依赖）。
 *
 * 设计边界：
 * - 只把受限的常见 LaTeX 子集映射为 Unicode 纯文本 / React 文本节点；
 * - 绝不使用 `innerHTML`、`dangerouslySetInnerHTML` 或 `eval`；
 * - 超长、括号不平衡、未知命令、疑似 HTML 片段一律降级为等宽源码文本，
 *   保证「展示真实内容」而不是猜测或吞掉公式。
 *
 * 该组件由 MarkdownView 的行内 `$...$`、显示 `$$...$$` 与 `math`/`latex`/`tex`
 * 围栏代码块共用；桌面端与中台使用同一份词条与转换口径。
 */
import { memo, useMemo } from 'react';
import { theme } from 'antd';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../theme/tokens';

export const MAX_INLINE_FORMULA_CHARS = 160;
export const MAX_DISPLAY_FORMULA_CHARS = 400;
/** 扫描上限只用于避免在超长正文里反复回溯；超过上限的候选仍作为公式降级展示。 */
const MAX_SCAN_FORMULA_CHARS = 2_000;

export type FormulaFallbackReason =
  | 'empty'
  | 'too-long'
  | 'unbalanced'
  | 'unsupported-command'
  | 'unsafe';

export interface FormulaConversionResult {
  ok: boolean;
  /** 转换后的展示文本；失败时为空串。 */
  text: string;
  reason?: FormulaFallbackReason;
}

const SYMBOLS: Record<string, string> = {
  // 希腊字母
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  // 运算与关系
  times: '×',
  div: '÷',
  cdot: '·',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  propto: '∝',
  ll: '≪',
  gg: '≫',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  sum: '∑',
  prod: '∏',
  coprod: '∐',
  int: '∫',
  iint: '∬',
  iiint: '∭',
  oint: '∮',
  // 箭头
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
  uparrow: '↑',
  downarrow: '↓',
  implies: '⇒',
  iff: '⇔',
  mapsto: '↦',
  // 省略号与点
  ldots: '…',
  cdots: '⋯',
  dots: '…',
  vdots: '⋮',
  ddots: '⋱',
  degree: '°',
  circ: '∘',
  bullet: '•',
  ast: '∗',
  star: '⋆',
  therefore: '∴',
  because: '∵',
  // 集合与逻辑
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  supset: '⊃',
  subseteq: '⊆',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  land: '∧',
  lor: '∨',
  oplus: '⊕',
  otimes: '⊗',
  // 几何与括号
  parallel: '∥',
  perp: '⊥',
  angle: '∠',
  triangle: '△',
  square: '□',
  diamond: '⋄',
  langle: '⟨',
  rangle: '⟩',
  lfloor: '⌊',
  rfloor: '⌋',
  lceil: '⌈',
  rceil: '⌉',
  lvert: '|',
  rvert: '|',
  vert: '|',
  Vert: '‖',
  // 其他常见符号
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
  quad: '  ',
  qquad: '    ',
  '$': '$',
  '%': '%',
  '&': '&',
  '#': '#',
  '_': '_',
  '{': '{',
  '}': '}',
  '|': '‖',
};

/** 函数名映射：尾部空格避免 `\sin x` 变成 `sinx`。 */
const FUNCTION_SYMBOLS: Record<string, string> = {
  sin: 'sin ',
  cos: 'cos ',
  tan: 'tan ',
  cot: 'cot ',
  sec: 'sec ',
  csc: 'csc ',
  arcsin: 'arcsin ',
  arccos: 'arccos ',
  arctan: 'arctan ',
  sinh: 'sinh ',
  cosh: 'cosh ',
  tanh: 'tanh ',
  log: 'log ',
  ln: 'ln ',
  lg: 'lg ',
  exp: 'exp ',
  lim: 'lim ',
  max: 'max ',
  min: 'min ',
  sup: 'sup ',
  inf: 'inf ',
  det: 'det ',
  gcd: 'gcd ',
  mod: ' mod ',
};

const SUPERSCRIPTS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  x: 'ˣ',
  y: 'ʸ',
  a: 'ᵃ',
  b: 'ᵇ',
  c: 'ᶜ',
  d: 'ᵈ',
  e: 'ᵉ',
  f: 'ᶠ',
  g: 'ᵍ',
  h: 'ʰ',
  j: 'ʲ',
  k: 'ᵏ',
  l: 'ˡ',
  m: 'ᵐ',
  o: 'ᵒ',
  p: 'ᵖ',
  r: 'ʳ',
  s: 'ˢ',
  t: 'ᵗ',
  u: 'ᵘ',
  v: 'ᵛ',
  w: 'ʷ',
  z: 'ᶻ',
};

const SUBSCRIPTS: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ',
};

const BLACKBOARD: Record<string, string> = {
  R: 'ℝ',
  N: 'ℕ',
  Z: 'ℤ',
  Q: 'ℚ',
  C: 'ℂ',
  P: 'ℙ',
};

const ACCENTS: Record<string, string> = {
  "'": '\u0301',
  '`': '\u0300',
  '"': '\u0308',
  '^': '\u0302',
  '~': '\u0303',
  '=': '\u0304',
  '.': '\u0307',
};

const COMBINING_OVERLINE = '\u0305';
const COMBINING_MACRON = '\u0304';
const COMBINING_CIRCUMFLEX = '\u0302';
const COMBINING_RIGHT_ARROW = '\u20d7';
const COMBINING_DOT_ABOVE = '\u0307';
const COMBINING_DIAERESIS = '\u0308';

class FormulaParseError extends Error {
  readonly reason: FormulaFallbackReason;

  constructor(reason: FormulaFallbackReason) {
    super(reason);
    this.reason = reason;
  }
}

function fail(reason: FormulaFallbackReason): never {
  throw new FormulaParseError(reason);
}

function skipSpaces(source: string, index: number): number {
  let i = index;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  return i;
}

function readGroup(source: string, index: number): { content: string; end: number } {
  const start = skipSpaces(source, index);
  if (start >= source.length) fail('unbalanced');
  if (source[start] !== '{') {
    // 单 token 参数：\frac12 这类写法。
    if (source[start] === '\\') {
      let end = start + 1;
      while (end < source.length && /[A-Za-z]/.test(source[end])) end += 1;
      if (end === start + 1) end += 1;
      return { content: source.slice(start, end), end };
    }
    return { content: source[start], end: start + 1 };
  }

  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { content: source.slice(start + 1, i), end: i + 1 };
      }
    }
  }
  return fail('unbalanced');
}

function readOptionalBracket(source: string, index: number): { content: string | null; end: number } {
  const start = skipSpaces(source, index);
  if (source[start] !== '[') return { content: null, end: start };
  for (let i = start + 1; i < source.length; i += 1) {
    if (source[i] === ']') {
      return { content: source.slice(start + 1, i), end: i + 1 };
    }
  }
  return fail('unbalanced');
}

function applyScript(source: string, table: Record<string, string>): string | null {
  let out = '';
  for (const ch of source) {
    const mapped = table[ch];
    if (mapped === undefined) return null;
    out += mapped;
  }
  return out;
}

function wrapMathArg(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /^[A-Za-z0-9α-ωΑ-Ω]+$/.test(trimmed) ? trimmed : `(${trimmed})`;
}

function applyCombining(text: string, mark: string): string {
  return Array.from(text)
    .map((ch) => (/\s/.test(ch) ? ch : `${ch}${mark}`))
    .join('');
}

function readCommandArgument(source: string, index: number): { content: string; end: number } {
  return readGroup(source, skipSpaces(source, index));
}

interface ConvertOptions {
  display: boolean;
  depth?: number;
}

function convertSegment(source: string, options: ConvertOptions): string {
  const depth = options.depth ?? 0;
  if (depth > 12) fail('unsupported-command');
  let out = '';
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (ch === '\\') {
      if (i + 1 >= source.length) fail('unbalanced');
      const next = source[i + 1];

      if (next === '\\') {
        out += options.display ? '\n' : ' ';
        i += 2;
        continue;
      }
      if (next === ' ') {
        out += ' ';
        i += 2;
        continue;
      }
      if (!/[A-Za-z]/.test(next)) {
        const mapped = SYMBOLS[next];
        if (mapped === undefined) fail('unsupported-command');
        out += mapped;
        i += 2;
        continue;
      }

      let end = i + 1;
      while (end < source.length && /[A-Za-z]/.test(source[end])) end += 1;
      const name = source.slice(i + 1, end);

      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const numerator = readCommandArgument(source, end);
        const denominator = readCommandArgument(source, numerator.end);
        const top = convertSegment(numerator.content, { ...options, depth: depth + 1 });
        const bottom = convertSegment(denominator.content, { ...options, depth: depth + 1 });
        out += `${wrapMathArg(top)}/${wrapMathArg(bottom)}`;
        i = denominator.end;
        continue;
      }

      if (name === 'sqrt') {
        const optionalIndex = readOptionalBracket(source, end);
        const argument = readGroup(source, optionalIndex.end);
        const inner = convertSegment(argument.content, { ...options, depth: depth + 1 });
        const wrapped = wrapMathArg(inner);
        if (optionalIndex.content) {
          const superscript = applyScript(optionalIndex.content, SUPERSCRIPTS);
          out += superscript ? `${superscript}√${wrapped}` : `√[${optionalIndex.content}]${wrapped}`;
        } else {
          out += `√${wrapped}`;
        }
        i = argument.end;
        continue;
      }

      if (
        name === 'text'
        || name === 'mathrm'
        || name === 'mathbf'
        || name === 'mathit'
        || name === 'mathsf'
        || name === 'texttt'
        || name === 'operatorname'
      ) {
        const argument = readGroup(source, end);
        if (/[<>]/.test(argument.content)) fail('unsafe');
        out += argument.content.replace(/\\([{}%$&#_])/g, '$1');
        i = argument.end;
        continue;
      }

      if (name === 'mathbb') {
        const argument = readGroup(source, end);
        let mapped = '';
        for (const letter of argument.content.trim()) {
          const value = BLACKBOARD[letter];
          if (value === undefined) fail('unsupported-command');
          mapped += value;
        }
        out += mapped;
        i = argument.end;
        continue;
      }

      if (
        name === 'overline'
        || name === 'bar'
        || name === 'hat'
        || name === 'vec'
        || name === 'dot'
        || name === 'ddot'
        || name === 'underline'
      ) {
        const argument = readGroup(source, end);
        const inner = convertSegment(argument.content, { ...options, depth: depth + 1 });
        const mark = name === 'overline' || name === 'bar'
          ? COMBINING_OVERLINE
          : name === 'underline'
            ? COMBINING_MACRON
            : name === 'hat'
              ? COMBINING_CIRCUMFLEX
              : name === 'vec'
                ? COMBINING_RIGHT_ARROW
                : name === 'ddot'
                  ? COMBINING_DIAERESIS
                  : COMBINING_DOT_ABOVE;
        out += applyCombining(inner, mark);
        i = argument.end;
        continue;
      }

      if (name === 'left' || name === 'right') {
        const delimiterStart = skipSpaces(source, end);
        if (delimiterStart >= source.length) fail('unbalanced');
        let delimiter = '';
        let delimiterEnd = delimiterStart + 1;
        if (source[delimiterStart] === '\\') {
          const symbol = SYMBOLS[source[delimiterStart + 1]];
          if (symbol === undefined) fail('unsupported-command');
          delimiter = symbol;
          delimiterEnd = delimiterStart + 2;
        } else if (source[delimiterStart] !== '.') {
          delimiter = source[delimiterStart];
        }
        out += delimiter;
        i = delimiterEnd;
        continue;
      }

      if (name === 'begin' || name === 'end') {
        fail('unsupported-command');
      }

      if (ACCENTS[name] !== undefined) {
        const argument = readGroup(source, end);
        out += applyCombining(argument.content, ACCENTS[name]);
        i = argument.end;
        continue;
      }

      const mapped =
        SYMBOLS[name] !== undefined
          ? SYMBOLS[name]
          : FUNCTION_SYMBOLS[name] !== undefined
            ? FUNCTION_SYMBOLS[name]
            : undefined;
      if (mapped === undefined) fail('unsupported-command');
      out += mapped;
      i = end;
      continue;
    }

    if (ch === '{') {
      const argument = readGroup(source, i);
      out += convertSegment(argument.content, { ...options, depth: depth + 1 });
      i = argument.end;
      continue;
    }
    if (ch === '}') fail('unbalanced');

    if (ch === '^' || ch === '_') {
      const argument = readGroup(source, i + 1);
      const inner = convertSegment(argument.content, { ...options, depth: depth + 1 });
      const superscript = ch === '^';
      const mapped = applyScript(inner, superscript ? SUPERSCRIPTS : SUBSCRIPTS);
      out += mapped ?? `${superscript ? '^' : '_'}(${inner})`;
      i = argument.end;
      continue;
    }

    if (ch === '&') {
      out += ' ';
      i += 1;
      continue;
    }
    if (ch === '~') {
      out += ' ';
      i += 1;
      continue;
    }
    if (ch === '<' || ch === '>') fail('unsafe');
    if (ch === '\u0000') fail('unsafe');
    out += ch;
    i += 1;
  }

  return out;
}

/** 把 LaTeX 子集转换为 Unicode 纯文本；失败时返回可判定的 reason。 */
// eslint-disable-next-line react-refresh/only-export-components -- pure converter exported for reuse and tests
export function convertLatexToUnicode(source: string, options: { display?: boolean } = {}): FormulaConversionResult {
  const display = options.display === true;
  let tex = String(source ?? '').trim();
  if (tex.startsWith('$$') && tex.endsWith('$$') && tex.length >= 4) {
    tex = tex.slice(2, -2).trim();
  } else if (tex.startsWith('$') && tex.endsWith('$') && tex.length >= 2) {
    tex = tex.slice(1, -1).trim();
  }

  if (!tex) return { ok: false, text: '', reason: 'empty' };
  const limit = display ? MAX_DISPLAY_FORMULA_CHARS : MAX_INLINE_FORMULA_CHARS;
  if (tex.length > limit) return { ok: false, text: '', reason: 'too-long' };

  try {
    const text = convertSegment(tex, { display }).trim();
    if (!text) return { ok: false, text: '', reason: 'empty' };
    return { ok: true, text };
  } catch (error) {
    if (error instanceof FormulaParseError) {
      return { ok: false, text: '', reason: error.reason };
    }
    return { ok: false, text: '', reason: 'unsupported-command' };
  }
}

/** 围栏代码块 → 公式源；非公式块返回 null。 */
// eslint-disable-next-line react-refresh/only-export-components -- pure parser exported for MarkdownView and tests
export function extractBlockFormula(lang: string, text: string): string | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const normalizedLang = String(lang ?? '').trim().toLowerCase();
  const mathLang = new Set(['math', 'latex', 'tex', 'katex', 'stex']);
  const delimited = trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length >= 4
    ? trimmed.slice(2, -2).trim()
    : trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length >= 4
      ? trimmed.slice(2, -2).trim()
      : null;
  if (delimited !== null) return delimited || null;
  if (!mathLang.has(normalizedLang)) return null;
  const unwrapped = trimmed.startsWith('$') && trimmed.endsWith('$') && trimmed.length >= 2
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  return unwrapped || null;
}

export type MathTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'formula'; tex: string; display: boolean };

function isAcceptableInlineFormula(content: string): boolean {
  if (!content || content.length > MAX_SCAN_FORMULA_CHARS) return false;
  if (content !== content.trim()) return false;
  if (content.includes('\n') || content.includes('\r')) return false;
  // 货币/纯数字（`$5`、`$5.00`、`$1,200`）不当公式。
  if (/^[\d\s.,，]+$/.test(content)) return false;
  return true;
}

/**
 * 将一段纯文本切分为「普通文本 / 行内公式 / 显示公式」片段。
 *
 * - `\$` 视为转义后的普通 `$`，不参与配对；
 * - `$...$` 不跨行，首尾空白、纯数字/货币内容不做公式；
 * - `$$...$$` 可跨行，交给 MathFormulaCard 按显示公式处理。
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure splitter exported for MarkdownView and tests
export function splitTextByMath(text: string): MathTextSegment[] {
  const source = String(text ?? '');
  if (!source.includes('$')) return [{ kind: 'text', text: source }];

  const segments: MathTextSegment[] = [];
  let buffer = '';
  let i = 0;

  const flush = () => {
    if (buffer) {
      segments.push({ kind: 'text', text: buffer });
      buffer = '';
    }
  };

  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\' && source[i + 1] === '$') {
      buffer += '$';
      i += 2;
      continue;
    }
    if (ch !== '$') {
      buffer += ch;
      i += 1;
      continue;
    }

    const display = source[i + 1] === '$';
    const delimiter = display ? '$$' : '$';
    const contentStart = i + delimiter.length;
    let cursor = contentStart;
    let closed = false;
    while (cursor < source.length) {
      if (source[cursor] === '\\') {
        cursor += 2;
        continue;
      }
      if (display) {
        if (source[cursor] === '$' && source[cursor + 1] === '$') {
          closed = true;
          break;
        }
      } else if (source[cursor] === '$') {
        closed = true;
        break;
      } else if (source[cursor] === '\n' || source[cursor] === '\r') {
        break;
      }
      cursor += 1;
    }

    if (!closed) {
      buffer += ch;
      i += 1;
      continue;
    }

    const content = source.slice(contentStart, cursor);
    const acceptable = display
      ? content.trim().length > 0 && content.length <= MAX_SCAN_FORMULA_CHARS
      : isAcceptableInlineFormula(content);
    if (!acceptable) {
      buffer += ch;
      i += 1;
      continue;
    }

    flush();
    segments.push({ kind: 'formula', tex: content, display });
    i = cursor + delimiter.length;
  }

  flush();
  return segments.length > 0 ? segments : [{ kind: 'text', text: source }];
}

export interface MathFormulaCardProps {
  /** 公式源（不含外层 `$` / `$$`）。 */
  tex: string;
  /** 显示公式（块级视觉）还是行内公式。 */
  display?: boolean;
  className?: string;
}

/** 未通过转换的公式统一按等宽源码展示；调用方不感知失败细节。 */
function formulaFallbackText(tex: string, display: boolean): string {
  return display ? `$$${tex}$$` : `$${tex}$`;
}

const MathFormulaCard = memo(function MathFormulaCard({
  tex,
  display = false,
  className,
}: MathFormulaCardProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const result = useMemo(() => convertLatexToUnicode(tex, { display }), [display, tex]);
  const label = t('markdown.math.formula');
  const sourceLabel = t('markdown.math.source');

  if (!result.ok) {
    const fallbackText = formulaFallbackText(tex, display);
    return (
      <code
        data-testid="math-formula-fallback"
        data-formula-fallback={result.reason ?? 'unsupported-command'}
        data-display={display ? 'true' : 'false'}
        title={`${sourceLabel}: ${fallbackText}`}
        className={className}
        style={{
          display: display ? 'block' : 'inline',
          margin: display ? '8px 0' : undefined,
          padding: display ? '10px 12px' : '1px 4px',
          borderRadius: display ? 8 : 4,
          border: display ? `1px solid ${token.colorBorderSecondary}` : undefined,
          background: token.colorFillQuaternary,
          color: token.colorText,
          fontFamily: FONT_STACKS.mono,
          fontSize: display ? 12.5 : 12,
          lineHeight: 1.6,
          whiteSpace: 'pre-wrap',
          overflowX: display ? 'auto' : undefined,
          wordBreak: 'break-word',
        }}
      >
        {fallbackText}
      </code>
    );
  }

  return (
    <span
      role="math"
      aria-label={`${label}: ${tex}`}
      data-testid="math-formula"
      data-display={display ? 'true' : 'false'}
      className={className}
      style={{
        display: display ? 'block' : 'inline-flex',
        alignItems: display ? undefined : 'center',
        margin: display ? '8px 0' : undefined,
        padding: display ? '10px 14px' : '1px 4px',
        borderRadius: display ? 8 : 4,
        border: display ? `1px solid ${token.colorBorderSecondary}` : undefined,
        background: display ? token.colorFillQuaternary : token.colorFillTertiary,
        color: token.colorText,
        fontFamily: display
          ? 'ui-serif, Georgia, "Times New Roman", serif'
          : 'inherit',
        fontSize: display ? 17 : 13,
        lineHeight: display ? 1.7 : 1.35,
        whiteSpace: display ? 'pre-wrap' : 'normal',
        wordBreak: 'break-word',
        verticalAlign: display ? undefined : 'baseline',
      }}
    >
      {display ? (
        <span
          data-testid="math-formula-label"
          style={{
            display: 'block',
            marginBottom: 2,
            color: token.colorTextTertiary,
            fontFamily: 'inherit',
            fontSize: 11,
            letterSpacing: '0.02em',
          }}
        >
          {label}
        </span>
      ) : null}
      <span data-testid="math-formula-body">{result.text}</span>
    </span>
  );
});

MathFormulaCard.displayName = 'MathFormulaCard';

export default MathFormulaCard;
