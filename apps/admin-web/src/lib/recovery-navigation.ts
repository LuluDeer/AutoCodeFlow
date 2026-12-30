/**
 * 启动恢复纯函数模型（R12 / R15 / R6 范式对照；不接生产 UI）。
 *
 * 三块互相咬合的 fail-closed 契约：
 *   1. classifyNavigation：用多个独立事实区分 renderer reload 与 cold start，
 *      单一信号不足以触发布局/会话恢复（Navigation Timing API 可能缺失或被伪造）。
 *   2. writeBackupViaStaging：备份先落 staging、回读校验通过后才一次性替换主备份；
 *      校验失败或写入失败都保留原备份并清理 staging。
 *   3. evaluateRecoveryManifest：不可变恢复清单逐条覆盖目标，任一缺失/损坏/未覆盖
 *      都不允许自动当作新会话初始化；权威证据仍在时同样禁止全新初始化。
 *
 * 全部函数无副作用（除显式注入的 StagingStore），可直接单测，不依赖浏览器全局。
 */

export type NavigationKind = 'renderer-reload' | 'cold-start' | 'uncertain';

export interface NavigationFacts {
  /** performance.getEntriesByType('navigation')[0]?.type；API 不可用时应为 null/undefined。 */
  navigationType?: string | null;
  /** Navigation Timing API 本次是否可用（异常或不存在时为 false）。 */
  navigationApiAvailable?: boolean;
  /** 当前 renderer 会话中是否已存在本工作区的恢复标记。 */
  hasSessionMarker?: boolean;
  /** 是否已有活着的会话/工作区上下文（同一登录会话的后续证据）。 */
  hasLiveSessionContext?: boolean;
  /** 显式冷启动事实（登出、切换账号、用户主动重置），优先级最高。 */
  explicitColdStart?: boolean;
}

export interface NavigationDecision {
  kind: NavigationKind;
  /** 独立正向信号的个数；>=2 才可能判为 renderer reload。 */
  positiveSignals: number;
  reasons: readonly string[];
}

/** 只有至少两个独立信号指向刷新时才恢复布局；不确定一律不恢复。 */
export const MIN_RELOAD_SIGNALS = 2;

export function classifyNavigation(facts: NavigationFacts): NavigationDecision {
  const reasons: string[] = [];
  if (facts.explicitColdStart === true) {
    return { kind: 'cold-start', positiveSignals: 0, reasons: ['explicit-cold-start'] };
  }

  const apiAvailable = facts.navigationApiAvailable !== false;
  const type = typeof facts.navigationType === 'string' ? facts.navigationType : null;
  if (apiAvailable && (type === 'navigate' || type === 'back_forward')) {
    reasons.push('navigation-type:' + String(type));
    return { kind: 'cold-start', positiveSignals: 0, reasons };
  }

  const signals: string[] = [];
  if (apiAvailable && type === 'reload') signals.push('navigation-type:reload');
  if (facts.hasSessionMarker === true) signals.push('session-marker');
  if (facts.hasLiveSessionContext === true) signals.push('live-session-context');

  if (signals.length >= MIN_RELOAD_SIGNALS) {
    return { kind: 'renderer-reload', positiveSignals: signals.length, reasons: signals };
  }
  if (signals.length === 0) {
    return { kind: 'cold-start', positiveSignals: 0, reasons: ['no-reload-evidence'] };
  }
  return { kind: 'uncertain', positiveSignals: signals.length, reasons: [...signals, 'insufficient-signals'] };
}

export function isRendererReloadNavigation(facts: NavigationFacts): boolean {
  return classifyNavigation(facts).kind === 'renderer-reload';
}

/** 最小可注入存储面；不假设 localStorage/sessionStorage 一定存在。 */
export interface StagingStore {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

export type StagingFailureReason =
  | 'invalid-candidate'
  | 'staging-readback-failed'
  | 'commit-failed';

export interface StagingWriteResult {
  ok: boolean;
  committed: boolean;
  reason?: StagingFailureReason;
}

function safeRead(store: StagingStore, key: string): string | null {
  try {
    return store.read(key);
  } catch {
    return null;
  }
}

function safeRemove(store: StagingStore, key: string): void {
  try {
    store.remove(key);
  } catch {
    /* staging 清理失败不影响主备份完整性 */
  }
}

/**
 * 先校验候选内容，再写 staging 并回读二次校验，最后一次性替换主备份。
 * 任何一步失败：主备份保持原样，staging 尽力清理，返回明确失败码。
 */
export function writeBackupViaStaging(params: {
  store: StagingStore;
  backupKey: string;
  stagingKey: string;
  candidate: string;
  validate: (raw: string) => boolean;
}): StagingWriteResult {
  const { store, backupKey, stagingKey, candidate, validate } = params;
  if (backupKey === stagingKey) {
    return { ok: false, committed: false, reason: 'commit-failed' };
  }
  if (!validate(candidate)) {
    return { ok: false, committed: false, reason: 'invalid-candidate' };
  }

  try {
    store.write(stagingKey, candidate);
  } catch {
    safeRemove(store, stagingKey);
    return { ok: false, committed: false, reason: 'staging-readback-failed' };
  }

  const staged = safeRead(store, stagingKey);
  if (staged === null || !validate(staged)) {
    safeRemove(store, stagingKey);
    return { ok: false, committed: false, reason: 'staging-readback-failed' };
  }

  try {
    store.write(backupKey, staged);
  } catch {
    safeRemove(store, stagingKey);
    return { ok: false, committed: false, reason: 'commit-failed' };
  }
  safeRemove(store, stagingKey);
  return { ok: true, committed: true };
}

export const RECOVERY_MANIFEST_VERSION = 1 as const;

export interface RecoveryManifest {
  readonly version: typeof RECOVERY_MANIFEST_VERSION;
  readonly runId: string;
  /** 去重、不可变、覆盖全部迁移目标及伴生文件的路径集合。 */
  readonly entries: readonly string[];
}

/** 构造冻结的不可变清单；非法路径或空 runId 直接抛错，不产出半成品清单。 */
export function createRecoveryManifest(params: {
  runId: string;
  paths: readonly string[];
}): RecoveryManifest {
  const runId = params.runId.trim();
  if (!runId) throw new Error('recovery manifest requires a non-empty runId');
  const unique = [...new Set(params.paths.map((p) => p.trim()))].sort();
  if (unique.length === 0 || unique.some((p) => !p.startsWith('/') || p.includes('\0'))) {
    throw new Error('recovery manifest requires non-empty absolute paths');
  }
  return Object.freeze({
    version: RECOVERY_MANIFEST_VERSION,
    runId,
    entries: Object.freeze(unique),
  });
}

export function isImmutableManifest(value: unknown): value is RecoveryManifest {
  if (!value || typeof value !== 'object' || !Object.isFrozen(value)) return false;
  const m = value as Partial<RecoveryManifest>;
  return (
    m.version === RECOVERY_MANIFEST_VERSION &&
    typeof m.runId === 'string' &&
    m.runId.trim().length > 0 &&
    Array.isArray(m.entries) &&
    Object.isFrozen(m.entries) &&
    m.entries.length > 0
  );
}

export interface RecoveryEntryFact {
  path: string;
  status: 'ok' | 'missing' | 'corrupt';
}

export interface RecoveryEvidence {
  /** 权威证据（备份/导出）是否仍在；在则绝不当作全新初始化。 */
  authoritativeEvidencePresent: boolean;
  /** 读取恢复清单本身是否成功。 */
  manifestReadable: boolean;
  /** 计划覆盖的目标及伴生文件的实际事实。 */
  entryFacts: readonly RecoveryEntryFact[];
}

export type RecoveryDecisionKind =
  | 'restore'
  | 'needs-triage'
  | 'authoritative-recovery-required'
  | 'fresh-initialization';

export interface RecoveryDecision {
  kind: RecoveryDecisionKind;
  reasons: readonly string[];
  /** 仅当清单完整且全部 ok 时才允许自动恢复。 */
  autoRestoreAllowed: boolean;
  /** 仅当确认为首次使用（无清单、无权威证据、无损毁现场）时才允许新建会话。 */
  mayInitializeNewSession: boolean;
}

const NEEDS_TRIAGE: Omit<RecoveryDecision, 'reasons' | 'kind'> = {
  autoRestoreAllowed: false,
  mayInitializeNewSession: false,
};
const AUTHORITATIVE_REQUIRED: Omit<RecoveryDecision, 'reasons' | 'kind'> = {
  autoRestoreAllowed: false,
  mayInitializeNewSession: false,
};

function failClosed(evidence: RecoveryEvidence, reasons: string[]): RecoveryDecision {
  return {
    ...(evidence.authoritativeEvidencePresent ? AUTHORITATIVE_REQUIRED : NEEDS_TRIAGE),
    kind: evidence.authoritativeEvidencePresent ? 'authoritative-recovery-required' : 'needs-triage',
    reasons,
  };
}

/**
 * fail-closed 恢复决议：清单不可读、非不可变、条目缺失/损坏/未覆盖/多余，
 * 一律不自动初始化为新会话；权威证据仍在时返回专门的恢复引导分支。
 */
export function evaluateRecoveryManifest(
  manifest: RecoveryManifest | null,
  evidence: RecoveryEvidence,
): RecoveryDecision {
  if (manifest === null) {
    const damaged = evidence.entryFacts.some((f) => f.status !== 'ok');
    if (damaged) return failClosed(evidence, ['scene-damaged-without-manifest']);
    if (evidence.authoritativeEvidencePresent) {
      return {
        ...AUTHORITATIVE_REQUIRED,
        kind: 'authoritative-recovery-required',
        reasons: ['authoritative-evidence-without-manifest'],
      };
    }
    return {
      kind: 'fresh-initialization',
      reasons: ['no-manifest-no-evidence'],
      autoRestoreAllowed: false,
      mayInitializeNewSession: true,
    };
  }

  if (!evidence.manifestReadable || !isImmutableManifest(manifest)) {
    return failClosed(evidence, ['manifest-unreadable-or-mutable']);
  }

  const entries = new Set(manifest.entries);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const fact of evidence.entryFacts) {
    if (!entries.has(fact.path)) {
      problems.push('unlisted:' + fact.path);
      continue;
    }
    if (seen.has(fact.path)) {
      problems.push('duplicate:' + fact.path);
      continue;
    }
    seen.add(fact.path);
    if (fact.status !== 'ok') problems.push(fact.status + ':' + fact.path);
  }
  for (const path of entries) {
    if (!seen.has(path)) problems.push('uncovered:' + path);
  }

  if (problems.length > 0) return failClosed(evidence, problems);

  return {
    kind: 'restore',
    reasons: ['manifest-complete'],
    autoRestoreAllowed: true,
    mayInitializeNewSession: false,
  };
}

