// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 922 > 900、StructuredPlanExitCard@L482 函数体 548 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Structured Local `ExitPlanMode` Approval Card.
 *
 * Pure renderer component (zero IPC calls, zero main-process runtime imports):
 * - Displays deterministic SHA-256 `planDigest` badge (bit-for-bit identical to
 *   main-process `computeLocalPlanDigest` when `planDigest` prop is omitted).
 * - Per-step Approve / Skip checkboxes that dynamically narrow `allowedScope`.
 * - Inline `allowedScope.pathPrefixes` chip editor with fail-closed validation.
 * - Target mode (`guarded` | `full_access`) accessible radiogroup selector.
 * - Primary **"Approve Scoped Plan"** action invoking
 *   `onApproveScopedPlan({ planDigest, approvedStepIds, targetMode, allowedScope })`.
 * - Strict Tailwind semantic tokens (AA light/dark), targeted `transition-colors` only,
 *   full `motion-reduce:transition-none`, bilingual `zh`/`en`.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { cn } from '../../ui';

export type StructuredPlanExitLocale = 'zh' | 'en';
export type StructuredPlanTargetMode = 'guarded' | 'full_access';

export interface StructuredPlanStepItem {
  id: string;
  text: string;
  tools?: readonly string[];
  pathPrefixes?: readonly string[];
  estimatedSideEffects?: number;
  state?: 'pending' | 'in_progress' | 'completed';
}

export interface StructuredPlanAllowedScope {
  tools: string[];
  pathPrefixes: string[];
  maxSideEffects: number;
}

export interface ScopedPlanApprovalPayload {
  planDigest: string;
  approvedStepIds: string[];
  targetMode: StructuredPlanTargetMode;
  allowedScope: StructuredPlanAllowedScope;
}

export interface StructuredPlanExitCardProps {
  /** Ordered plan steps to review for approval/skip. */
  steps: readonly StructuredPlanStepItem[];
  /** Optional precomputed 64-char SHA-256 plan digest from main process. */
  planDigest?: string;
  /** Optional initial target mode (defaults to `'guarded'`). */
  defaultTargetMode?: StructuredPlanTargetMode;
  /** Optional default tools when steps do not declare explicit tool lists. */
  defaultTools?: readonly string[];
  /** Invoked when the user clicks "Approve Scoped Plan". */
  onApproveScopedPlan: (payload: ScopedPlanApprovalPayload) => void;
  /** Optional dismiss handler to remain in read-only plan mode. */
  onDismiss?: () => void;
  /** Disables interaction while submission is in flight. */
  busy?: boolean;
  /** Optional locale override; defaults to `getRendererLocale()`. */
  locale?: StructuredPlanExitLocale;
  className?: string;
}

const DEFAULT_FALLBACK_TOOLS: readonly string[] = [
  'local.preflight',
  'local.edit',
  'local.trialRun',
];

const PATH_REQUIRED_TOOLS: ReadonlySet<string> = new Set([
  'local.edit',
  'local.write',
  'local.delete',
  'local.gitWrite',
  'edit',
  'write_file',
  'delete_file',
  'apply_patch',
]);

const MAX_SIDE_EFFECTS = 200;
const SAFE_TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Pure synchronous FIPS-180-4 SHA-256 (zero external / Node dependencies)
// ---------------------------------------------------------------------------

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8Encode(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256HexSync(input: string): string {
  const bytes = utf8Encode(input);
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000) >>> 0;
  const bitLenLo = (bytes.length * 8) >>> 0;

  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

// ---------------------------------------------------------------------------
// Scope & Digest Helpers (canonical parity with main-process local-plan-exit)
// ---------------------------------------------------------------------------

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizePlanPrefixInput(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('~') ||
    WINDOWS_DRIVE_RE.test(trimmed)
  ) {
    return null;
  }
  const parts = trimmed.replace(/\\/g, '/').split('/');
  const clean: string[] = [];
  let sawDot = false;
  for (const seg of parts) {
    if (seg === '') continue;
    if (seg === '.') {
      sawDot = true;
      continue;
    }
    if (seg === '..' || seg.includes(':')) return null;
    clean.push(seg);
  }
  if (clean.length === 0) return sawDot ? '.' : null;
  return clean.join('/');
}

function isPrefixWithinParent(candidate: string, parent: string): boolean {
  if (parent === '.') return true;
  if (candidate === '.') return false;
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function normalizeStepSideEffects(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 1;
  return Math.min(Math.floor(value), MAX_SIDE_EFFECTS);
}

/**
 * Computes the canonical SHA-256 `planDigest` matching main-process
 * `computeLocalPlanDigest(steps)` bit-for-bit.
 */
export function computePlanStepsDigest(steps: readonly StructuredPlanStepItem[]): string {
  const canonicalSteps = steps.map((step) => {
    const id = typeof step.id === 'string' ? step.id.trim() : '';
    const text = typeof step.text === 'string' ? step.text.replace(/\r\n?/g, '\n').trim() : '';
    const toolSet = new Set<string>();
    if (Array.isArray(step.tools)) {
      for (const rawTool of step.tools) {
        if (typeof rawTool === 'string') {
          const clean = rawTool.trim();
          if (SAFE_TOOL_NAME_RE.test(clean)) toolSet.add(clean);
        }
      }
    }
    const prefixSet = new Set<string>();
    if (Array.isArray(step.pathPrefixes)) {
      for (const rawPrefix of step.pathPrefixes) {
        const clean = normalizePlanPrefixInput(rawPrefix);
        if (clean) prefixSet.add(clean);
      }
    }
    return {
      id,
      text,
      tools: Array.from(toolSet).sort(compareCodeUnits),
      pathPrefixes: Array.from(prefixSet).sort(compareCodeUnits),
      estimatedSideEffects: normalizeStepSideEffects(step.estimatedSideEffects),
    };
  });
  return sha256HexSync(JSON.stringify({ v: 1, steps: canonicalSteps }));
}

function deriveScopeFromCheckedSteps(
  steps: readonly StructuredPlanStepItem[],
  checkedIds: ReadonlySet<string>,
  fallbackTools: readonly string[],
): {
  tools: string[];
  pathPrefixes: string[];
  maxSideEffects: number;
  hasExplicitPrefixes: boolean;
} {
  const toolSet = new Set<string>();
  const prefixSet = new Set<string>();
  let anyExplicitTools = false;
  let anyExplicitPrefixes = false;
  let maxSideEffects = 0;

  for (const step of steps) {
    if (!checkedIds.has(step.id)) continue;
    if (Array.isArray(step.tools) && step.tools.length > 0) {
      anyExplicitTools = true;
      for (const rawTool of step.tools) {
        const clean = typeof rawTool === 'string' ? rawTool.trim() : '';
        if (SAFE_TOOL_NAME_RE.test(clean)) toolSet.add(clean);
      }
    }
    if (Array.isArray(step.pathPrefixes) && step.pathPrefixes.length > 0) {
      anyExplicitPrefixes = true;
      for (const rawPrefix of step.pathPrefixes) {
        const clean = normalizePlanPrefixInput(rawPrefix);
        if (clean) prefixSet.add(clean);
      }
    }
    maxSideEffects += normalizeStepSideEffects(step.estimatedSideEffects);
  }

  const tools = anyExplicitTools
    ? Array.from(toolSet).sort(compareCodeUnits)
    : Array.from(new Set(fallbackTools.filter((t) => SAFE_TOOL_NAME_RE.test(t)))).sort(compareCodeUnits);

  const pathPrefixes = anyExplicitPrefixes
    ? Array.from(prefixSet).sort(compareCodeUnits)
    : checkedIds.size > 0
      ? ['.']
      : [];

  return {
    tools,
    pathPrefixes,
    maxSideEffects: Math.min(maxSideEffects, MAX_SIDE_EFFECTS),
    hasExplicitPrefixes: anyExplicitPrefixes,
  };
}

// ---------------------------------------------------------------------------
// Bilingual copy table (zh / en strictly paired)
// ---------------------------------------------------------------------------

export type StructuredPlanExitCopyKey =
  | 'title'
  | 'subtitle'
  | 'digestAria'
  | 'stepsHeading'
  | 'selectAll'
  | 'clearAll'
  | 'stepApproved'
  | 'stepSkipped'
  | 'stepCheckboxAria'
  | 'scopeHeading'
  | 'prefixesLabel'
  | 'prefixesEmpty'
  | 'workspaceRootPrefixBadge'
  | 'prefixesRequiredWarning'
  | 'prefixPlaceholder'
  | 'prefixAdd'
  | 'prefixRemoveAria'
  | 'prefixReset'
  | 'prefixInvalidError'
  | 'prefixOutsideStepCeilingError'
  | 'toolsLabel'
  | 'budgetLabel'
  | 'targetModeHeading'
  | 'modeGuarded'
  | 'modeGuardedDesc'
  | 'modeFullAccess'
  | 'modeFullAccessDesc'
  | 'fullAccessNotice'
  | 'noStepsWarning'
  | 'approveCta'
  | 'dismissCta';

export const STRUCTURED_PLAN_EXIT_COPY: Readonly<
  Record<StructuredPlanExitLocale, Readonly<Record<StructuredPlanExitCopyKey, string>>>
> = Object.freeze({
  zh: Object.freeze({
    title: '退出规划模式 · 受限执行授权',
    subtitle: '勾选需要执行的步骤并确认作用域边界；未勾选步骤及其路径/工具权限将自动剔除。',
    digestAria: '计划 SHA-256 摘要',
    stepsHeading: '步骤审批（勾选批准 / 取消跳过）',
    selectAll: '全选',
    clearAll: '全不选',
    stepApproved: '批准',
    stepSkipped: '跳过',
    stepCheckboxAria: '切换步骤批准状态',
    scopeHeading: '允许作用域（allowedScope）',
    prefixesLabel: '允许路径前缀',
    prefixesEmpty: '当前未限定路径前缀（可按需添加相对路径，如 src/main，或使用 "." 表示整个工作区）',
    workspaceRootPrefixBadge: '"." (整个工作区)',
    prefixesRequiredWarning: '已选工具包含写盘操作，请至少保留 1 个允许路径前缀（或添加 "." 表示整个工作区）。',
    prefixPlaceholder: '添加相对路径前缀，如 src/main',
    prefixAdd: '添加',
    prefixRemoveAria: '移除路径前缀',
    prefixReset: '恢复步骤默认',
    prefixInvalidError: '仅允许工作区内相对路径前缀，禁止绝对路径或 ".." 越界。',
    prefixOutsideStepCeilingError: '该路径超出已勾选步骤声明的路径范围（仅允许收窄，禁止放宽）。',
    toolsLabel: '允许工具',
    budgetLabel: '副作用上限',
    targetModeHeading: '退出后目标模式',
    modeGuarded: '受控审批',
    modeGuardedDesc: '按需弹窗确认写操作',
    modeFullAccess: '完全放行',
    modeFullAccessDesc: '作用域内自动放行',
    fullAccessNotice: '完全放行模式将在当前 allowedScope 边界内自动执行副作用动作，超出边界的调用仍会被主进程阻断。',
    noStepsWarning: '请至少勾选 1 个计划步骤后再批准执行。',
    approveCta: '批准受限计划',
    dismissCta: '保持规划模式',
  }),
  en: Object.freeze({
    title: 'Exit Plan Mode · Scoped Approval',
    subtitle: 'Check steps to approve and narrow execution scope. Skipped steps drop their tools, paths, and side-effect budget.',
    digestAria: 'Plan SHA-256 digest',
    stepsHeading: 'Plan Steps (Approve / Skip)',
    selectAll: 'Select all',
    clearAll: 'Clear all',
    stepApproved: 'Approve',
    stepSkipped: 'Skip',
    stepCheckboxAria: 'Toggle step approval',
    scopeHeading: 'Allowed Scope',
    prefixesLabel: 'Allowed Path Prefixes',
    prefixesEmpty: 'No path prefixes set yet (add workspace-relative prefixes such as src/main, or "." for the entire workspace)',
    workspaceRootPrefixBadge: '"." (Entire workspace)',
    prefixesRequiredWarning: 'Selected tools include file mutations; keep at least one allowed path prefix (or add "." for the entire workspace).',
    prefixPlaceholder: 'Add relative path prefix, e.g. src/main',
    prefixAdd: 'Add',
    prefixRemoveAria: 'Remove path prefix',
    prefixReset: 'Reset to steps',
    prefixInvalidError: 'Only workspace-relative prefixes are allowed; absolute paths and ".." traversal are rejected.',
    prefixOutsideStepCeilingError: 'Path falls outside checked step prefixes (scope may only be narrowed, never widened).',
    toolsLabel: 'Allowed Tools',
    budgetLabel: 'Max Side Effects',
    targetModeHeading: 'Target Execution Mode',
    modeGuarded: 'Guarded',
    modeGuardedDesc: 'Prompt before mutations',
    modeFullAccess: 'Full Access',
    modeFullAccessDesc: 'Auto-run within scope',
    fullAccessNotice: 'Full Access auto-approves side effects strictly inside allowedScope; out-of-scope paths or tools remain fail-closed.',
    noStepsWarning: 'Select at least one plan step before approving.',
    approveCta: 'Approve Scoped Plan',
    dismissCta: 'Stay in Plan Mode',
  }),
});

export default function StructuredPlanExitCard({
  steps,
  planDigest,
  defaultTargetMode = 'guarded',
  defaultTools = DEFAULT_FALLBACK_TOOLS,
  onApproveScopedPlan,
  onDismiss,
  busy = false,
  locale,
  className,
}: StructuredPlanExitCardProps): React.JSX.Element | null {
  const safeSteps = useMemo<readonly StructuredPlanStepItem[]>(
    () => (Array.isArray(steps) ? steps.filter((s) => Boolean(s && typeof s.id === 'string' && s.id.trim() !== '')) : []),
    [steps],
  );

  const [checkedIds, setCheckedIds] = useState<string[]>(() => safeSteps.map((s) => s.id));
  const [targetMode, setTargetMode] = useState<StructuredPlanTargetMode>(defaultTargetMode);
  const [customPrefixes, setCustomPrefixes] = useState<string[] | null>(null);
  const [prefixDraft, setPrefixDraft] = useState<string>('');
  const [prefixError, setPrefixError] = useState<string | null>(null);

  const modeRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const resolvedLocale: StructuredPlanExitLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = STRUCTURED_PLAN_EXIT_COPY[resolvedLocale];

  const resolvedPlanDigest = useMemo(() => {
    if (typeof planDigest === 'string' && SHA256_HEX_RE.test(planDigest.trim().toLowerCase())) {
      return planDigest.trim().toLowerCase();
    }
    if (safeSteps.length === 0) return '';
    return computePlanStepsDigest(safeSteps);
  }, [planDigest, safeSteps]);

  const prevPlanDigestRef = useRef<string>(resolvedPlanDigest);
  useEffect(() => {
    if (prevPlanDigestRef.current === resolvedPlanDigest) return; // constant-time-exempt: 计划摘要去重比较（同源计算结果），非秘密
    prevPlanDigestRef.current = resolvedPlanDigest;
    setCheckedIds(safeSteps.map((s) => s.id));
    setCustomPrefixes(null);
    setPrefixDraft('');
    setPrefixError(null);
  }, [resolvedPlanDigest, safeSteps]);

  const checkedSet = useMemo(() => {
    const validIds = new Set(safeSteps.map((s) => s.id));
    const filtered = new Set<string>();
    for (const id of checkedIds) {
      if (validIds.has(id)) filtered.add(id);
    }
    return filtered;
  }, [checkedIds, safeSteps]);

  const derived = useMemo(
    () => deriveScopeFromCheckedSteps(safeSteps, checkedSet, defaultTools),
    [safeSteps, checkedSet, defaultTools],
  );

  const effectivePathPrefixes = useMemo(() => {
    if (customPrefixes === null) return derived.pathPrefixes;
    if (!derived.hasExplicitPrefixes) return customPrefixes;
    // Keep only prefixes still strictly inside remaining checked step ceilings.
    return customPrefixes.filter((p) =>
      derived.pathPrefixes.some((parent) => isPrefixWithinParent(p, parent)),
    );
  }, [customPrefixes, derived]);

  if (safeSteps.length === 0) return null;

  const approvedStepIds = safeSteps.filter((s) => checkedSet.has(s.id)).map((s) => s.id);
  const approvedCount = approvedStepIds.length;
  const totalCount = safeSteps.length;
  const requiresPathPrefixes = derived.tools.some((tool) => PATH_REQUIRED_TOOLS.has(tool));
  const missingRequiredPrefixes =
    approvedCount > 0 && requiresPathPrefixes && effectivePathPrefixes.length === 0;
  const canApprove =
    !busy && approvedCount > 0 && resolvedPlanDigest !== '' && !missingRequiredPrefixes;
  const shortDigest = resolvedPlanDigest.slice(0, 12);

  function toggleStep(stepId: string): void {
    setPrefixError(null);
    setCheckedIds((prev) =>
      prev.includes(stepId) ? prev.filter((id) => id !== stepId) : [...prev, stepId],
    );
  }

  function selectAllSteps(): void {
    setPrefixError(null);
    setCheckedIds(safeSteps.map((s) => s.id));
  }

  function clearAllSteps(): void {
    setPrefixError(null);
    setCheckedIds([]);
  }

  function handleAddPrefix(): void {
    const rawParts = prefixDraft.split(',').map((part) => part.trim()).filter(Boolean);
    if (rawParts.length === 0) return;

    let nextList = [...effectivePathPrefixes];
    for (const rawPart of rawParts) {
      const normalized = normalizePlanPrefixInput(rawPart);
      if (!normalized) {
        setPrefixError(copy.prefixInvalidError);
        return;
      }
      if (
        derived.hasExplicitPrefixes &&
        !derived.pathPrefixes.some((parent) => isPrefixWithinParent(normalized, parent))
      ) {
        setPrefixError(copy.prefixOutsideStepCeilingError);
        return;
      }
      if (normalized !== '.' && nextList.length === 1 && nextList[0] === '.') {
        nextList = [normalized];
      } else if (!nextList.includes(normalized)) {
        nextList.push(normalized);
      }
    }

    nextList.sort(compareCodeUnits);
    setCustomPrefixes(nextList);
    setPrefixDraft('');
    setPrefixError(null);
  }

  function handleRemovePrefix(target: string): void {
    setPrefixError(null);
    setCustomPrefixes(effectivePathPrefixes.filter((p) => p !== target));
  }

  function handleResetPrefixes(): void {
    setPrefixError(null);
    setCustomPrefixes(null);
  }

  function handleModeKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void {
    const modes: readonly StructuredPlanTargetMode[] = ['guarded', 'full_access'];
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward) return;
    event.preventDefault();
    event.stopPropagation();
    const nextIdx = (index + (forward ? 1 : modes.length - 1)) % modes.length;
    setTargetMode(modes[nextIdx]);
    modeRefs.current[nextIdx]?.focus();
  }

  function handleApprove(): void {
    if (!canApprove) return;
    onApproveScopedPlan({
      planDigest: resolvedPlanDigest,
      approvedStepIds,
      targetMode,
      allowedScope: {
        tools: derived.tools,
        pathPrefixes: effectivePathPrefixes,
        maxSideEffects: derived.maxSideEffects,
      },
    });
  }

  const modeOptions: ReadonlyArray<{
    value: StructuredPlanTargetMode;
    label: string;
    desc: string;
  }> = [
    { value: 'guarded', label: copy.modeGuarded, desc: copy.modeGuardedDesc },
    { value: 'full_access', label: copy.modeFullAccess, desc: copy.modeFullAccessDesc },
  ];

  return (
    <section
      data-testid="wb-structured-plan-exit"
      data-locale={resolvedLocale}
      aria-label={copy.title}
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-border-default bg-card p-3.5 text-ui-xs text-fg-primary shadow-xs',
        className,
      )}
    >
      {/* Header: Title + SHA-256 Plan Digest Badge + Step Counter */}
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
            <h3 className="m-0 text-ui-sm font-semibold text-fg-primary">{copy.title}</h3>
          </div>
          <p className="m-0 text-ui-xs text-fg-muted">{copy.subtitle}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span
            data-testid="wb-plan-exit-digest"
            data-digest={resolvedPlanDigest}
            title={`sha256:${resolvedPlanDigest}`}
            aria-label={`${copy.digestAria}: ${shortDigest}`}
            className="inline-flex items-center rounded-md border border-border-subtle bg-subtle px-2 py-0.5 font-mono text-ui-xs tabular-nums text-fg-secondary"
          >
            sha256:{shortDigest}
          </span>
          <span
            data-testid="wb-plan-exit-count"
            className="inline-flex items-center rounded-full bg-subtle px-2 py-0.5 text-ui-xs font-medium tabular-nums text-fg-secondary"
          >
            {approvedCount}/{totalCount}
          </span>
        </div>
      </header>

      {/* Per-step Approve / Skip Checklist */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-fg-secondary">{copy.stepsHeading}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="wb-plan-exit-select-all"
              disabled={busy || approvedCount === totalCount}
              onClick={selectAllSteps}
              className="cursor-pointer rounded px-1.5 py-0.5 text-ui-xs text-fg-secondary transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            >
              {copy.selectAll}
            </button>
            <button
              type="button"
              data-testid="wb-plan-exit-clear-all"
              disabled={busy || approvedCount === 0}
              onClick={clearAllSteps}
              className="cursor-pointer rounded px-1.5 py-0.5 text-ui-xs text-fg-secondary transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            >
              {copy.clearAll}
            </button>
          </div>
        </div>

        <ul className="m-0 max-h-56 list-none space-y-1 overflow-auto rounded-lg border border-border-subtle bg-surface p-1.5 pl-1.5">
          {safeSteps.map((step, index) => {
            const approved = checkedSet.has(step.id);
            const checkboxId = `plan-exit-step-${index}-${step.id}`;
            return (
              <li
                key={step.id}
                data-testid="wb-plan-exit-step"
                data-step-id={step.id}
                data-approved={approved ? 'true' : 'false'}
                className={cn(
                  'rounded-md border px-2 py-1.5 transition-colors duration-fast motion-reduce:transition-none',
                  approved
                    ? 'border-border-subtle bg-card/70'
                    : 'border-transparent bg-subtle/40',
                )}
              >
                <label
                  htmlFor={checkboxId}
                  className="flex cursor-pointer items-start gap-2"
                >
                  <input
                    id={checkboxId}
                    type="checkbox"
                    data-testid="wb-plan-exit-step-checkbox"
                    data-step-id={step.id}
                    checked={approved}
                    disabled={busy}
                    aria-label={`${copy.stepCheckboxAria}: ${step.text}`}
                    onChange={() => toggleStep(step.id)}
                    className="mt-0.5 size-3.5 shrink-0 cursor-pointer accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={cn(
                          'min-w-0 flex-1 break-words text-ui-xs',
                          approved ? 'text-fg-primary' : 'text-fg-muted line-through',
                        )}
                      >
                        <span className="mr-1 font-mono tabular-nums text-fg-muted">
                          {index + 1}.
                        </span>
                        {step.text}
                      </span>
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-1.5 py-0.5 text-ui-xs font-medium',
                          approved
                            ? 'bg-success-soft text-success'
                            : 'bg-subtle text-fg-muted',
                        )}
                      >
                        {approved ? copy.stepApproved : copy.stepSkipped}
                      </span>
                    </div>
                    {(step.pathPrefixes?.length || step.tools?.length) ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {step.pathPrefixes?.map((prefix) => (
                          <span
                            key={`p-${prefix}`}
                            className="rounded bg-subtle px-1.5 py-0.5 font-mono text-ui-xs text-fg-secondary"
                          >
                            {prefix}
                          </span>
                        ))}
                        {step.tools?.map((tool) => (
                          <span
                            key={`t-${tool}`}
                            className="rounded bg-info-soft px-1.5 py-0.5 font-mono text-ui-xs text-info"
                          >
                            {tool}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </label>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Inline allowedScope: Path Prefixes + Tools + Side-effect Budget */}
      <div className="space-y-2 rounded-lg border border-border-subtle bg-surface p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-fg-secondary">{copy.scopeHeading}</span>
          <div className="flex items-center gap-2 text-ui-xs text-fg-muted">
            <span data-testid="wb-plan-exit-budget" className="tabular-nums">
              {copy.budgetLabel}: <strong className="font-semibold text-fg-primary">{derived.maxSideEffects}</strong>
            </span>
            {customPrefixes !== null ? (
              <button
                type="button"
                data-testid="wb-plan-exit-prefix-reset"
                disabled={busy}
                onClick={handleResetPrefixes}
                className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs text-fg-secondary transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring motion-reduce:transition-none"
              >
                <RotateCcw aria-hidden="true" className="size-3" />
                {copy.prefixReset}
              </button>
            ) : null}
          </div>
        </div>

        {/* Path prefix chips + inline input */}
        <div className="space-y-1.5">
          <span className="block text-ui-xs text-fg-muted">{copy.prefixesLabel}</span>
          {effectivePathPrefixes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {effectivePathPrefixes.map((prefix) => {
                const isWorkspaceRoot = prefix === '.';
                return (
                  <span
                    key={prefix}
                    data-testid="wb-plan-exit-prefix-chip"
                    data-prefix={prefix}
                    data-workspace-root={isWorkspaceRoot ? 'true' : undefined}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-ui-xs',
                      isWorkspaceRoot
                        ? 'border-border-default bg-warning-soft text-warning'
                        : 'border-border-subtle bg-subtle text-fg-primary',
                    )}
                  >
                    <span>{isWorkspaceRoot ? copy.workspaceRootPrefixBadge : prefix}</span>
                    <button
                      type="button"
                      data-testid="wb-plan-exit-prefix-remove"
                      data-prefix={prefix}
                      disabled={busy}
                      aria-label={`${copy.prefixRemoveAria}: ${isWorkspaceRoot ? copy.workspaceRootPrefixBadge : prefix}`}
                      onClick={() => handleRemovePrefix(prefix)}
                      className="cursor-pointer rounded p-0.5 text-fg-muted transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring motion-reduce:transition-none"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          ) : (
            <p className="m-0 text-ui-xs text-fg-muted">{copy.prefixesEmpty}</p>
          )}

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              data-testid="wb-plan-exit-prefix-input"
              value={prefixDraft}
              disabled={busy}
              placeholder={copy.prefixPlaceholder}
              aria-label={copy.prefixesLabel}
              onChange={(event) => {
                setPrefixDraft(event.target.value);
                if (prefixError) setPrefixError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddPrefix();
                }
              }}
              className="h-7 min-h-[var(--control-h-sm)] min-w-0 flex-1 rounded-md border border-border-default bg-input px-2 font-mono text-ui-xs text-fg-primary placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
            />
            <button
              type="button"
              data-testid="wb-plan-exit-prefix-add"
              disabled={busy || prefixDraft.trim() === ''}
              onClick={handleAddPrefix}
              className="inline-flex h-7 min-h-[var(--control-h-sm)] shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border-default bg-elevated px-2.5 text-ui-xs font-medium text-fg-primary transition-colors duration-fast hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            >
              <Plus aria-hidden="true" className="size-3.5" />
              {copy.prefixAdd}
            </button>
          </div>

          {prefixError ? (
            <p
              role="alert"
              data-testid="wb-plan-exit-prefix-error"
              className="m-0 rounded-md bg-danger-soft px-2 py-1 text-ui-xs text-danger"
            >
              {prefixError}
            </p>
          ) : null}
        </div>

        {/* Derived allowed tools summary */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2">
          <span className="text-ui-xs text-fg-muted">{copy.toolsLabel}:</span>
          {derived.tools.map((tool) => (
            <span
              key={tool}
              data-testid="wb-plan-exit-tool-chip"
              className="rounded bg-subtle px-1.5 py-0.5 font-mono text-ui-xs text-fg-secondary"
            >
              {tool}
            </span>
          ))}
        </div>
      </div>

      {/* Target Mode Selector (`guarded` | `full_access`) */}
      <div className="space-y-1.5">
        <span className="block font-medium text-fg-secondary">{copy.targetModeHeading}</span>
        <div
          role="radiogroup"
          aria-label={copy.targetModeHeading}
          className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
        >
          {modeOptions.map((option, index) => {
            const selected = targetMode === option.value;
            return (
              <button
                key={option.value}
                ref={(node) => {
                  modeRefs.current[index] = node;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                disabled={busy}
                data-testid={`wb-plan-exit-mode-${option.value}`}
                data-mode={option.value}
                onClick={() => setTargetMode(option.value)}
                onKeyDown={(event) => handleModeKeyDown(event, index)}
                className={cn(
                  'flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
                  selected
                    ? 'border-border-strong bg-elevated text-fg-primary shadow-2xs'
                    : 'border-border-subtle bg-surface text-fg-secondary hover:bg-menu-hover',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                    selected
                      ? 'border-accent bg-accent text-accent-fg'
                      : 'border-border-default bg-transparent text-transparent',
                  )}
                >
                  <Check className="size-2.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-ui-xs font-medium text-fg-primary">
                    {option.label}
                  </span>
                  <span className="block text-ui-xs text-fg-muted">{option.desc}</span>
                </span>
              </button>
            );
          })}
        </div>

        {targetMode === 'full_access' ? (
          <div
            role="note"
            data-testid="wb-plan-exit-full-access-notice"
            className="flex items-start gap-1.5 rounded-md bg-warning-soft px-2.5 py-1.5 text-ui-xs text-warning"
          >
            <ShieldAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>{copy.fullAccessNotice}</span>
          </div>
        ) : null}
      </div>

      {/* Fail-closed empty selection or missing path prefixes warning */}
      {approvedCount === 0 ? (
        <p
          role="alert"
          data-testid="wb-plan-exit-empty-warning"
          className="m-0 rounded-md bg-warning-soft px-2.5 py-1.5 text-ui-xs text-warning"
        >
          {copy.noStepsWarning}
        </p>
      ) : missingRequiredPrefixes ? (
        <p
          role="alert"
          data-testid="wb-plan-exit-prefixes-required-warning"
          className="m-0 rounded-md bg-warning-soft px-2.5 py-1.5 text-ui-xs text-warning"
        >
          {copy.prefixesRequiredWarning}
        </p>
      ) : null}

      {/* Action Footer */}
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-2.5">
        {onDismiss ? (
          <button
            type="button"
            data-testid="wb-plan-exit-dismiss"
            disabled={busy}
            onClick={onDismiss}
            className="cursor-pointer rounded-lg border border-border-subtle bg-transparent px-3 py-1.5 text-ui-xs font-medium text-fg-secondary transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
          >
            {copy.dismissCta}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="wb-plan-exit-approve"
          disabled={!canApprove}
          onClick={handleApprove}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-ui-xs font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
        >
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          {copy.approveCta}
        </button>
      </footer>
    </section>
  );
}
