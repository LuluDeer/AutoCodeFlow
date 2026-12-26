/**
 * INNOV-12 · Smart Approval Focus Filter 独立自测。
 *
 * 覆盖：
 * 1. 三档专注模式（all / critical_only / silent_digest）
 * 2. 四大高危穿透规则（P0 生产发布 / dangerous 工具 / <10m 临期审批 / 全局 Kill-Switch）及精确边界
 * 3. 定时专注窗口（30m / 60m / 120m）倒计时格式化与到期自动恢复 all
 * 4. 静默摘要聚合去重与容量上限
 * 5. 本地持久化容错（坏 JSON / 脏字段 / 未知版本 / 过期自愈 / SecurityError / QuotaExceededError）
 * 6. FocusFilterPill 组件一键三档切换、定时选择、角标展示、到期自动恢复与设计系统守卫
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = resolve(here, 'utils/approval-focus-filter.ts');
const PILL_PATH = resolve(here, 'components/FocusFilterPill.tsx');

function loadTsModule(filePath, deps = {}) {
  const source = readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`approval-focus-filter.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

const engine = loadTsModule(ENGINE_PATH);
const {
  FOCUS_FILTER_STORAGE_KEY,
  FOCUS_FILTER_STORAGE_VERSION,
  FOCUS_FILTER_MODES,
  FOCUS_DURATION_PRESETS,
  DEFAULT_EXPIRING_SOON_THRESHOLD_MS,
  MAX_FOCUS_WINDOW_MS,
  FOCUS_MODE_COPY,
  createDefaultFocusFilterConfig,
  normalizeFocusFilterConfig,
  resolveEffectiveFocusConfig,
  startFocusWindow,
  applyFocusMode,
  cycleFocusMode,
  evaluateNotificationBreakthrough,
  createEmptySilentDigestState,
  appendSilentDigestItem,
  formatFocusCountdown,
  formatSuppressedBadgeCount,
  loadFocusFilterConfig,
  saveFocusFilterConfig,
  clearFocusFilterConfig,
} = engine;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const BASE_NOW = Date.parse('2026-12-26T12:00:00.000Z');
const MIN_MS = 60 * 1000;

// ── ① 三档专注模式基础判定 ────────────────────────────────────────────────────

test('all 模式: 普通通知与审批全部正常弹出 (bucket=popup)', () => {
  const cfg = createDefaultFocusFilterConfig(BASE_NOW);
  assert.deepEqual([...FOCUS_FILTER_MODES], ['all', 'critical_only', 'silent_digest']);

  const infoRes = evaluateNotificationBreakthrough(
    { id: 'n1', kind: 'info', title: '构建完成' },
    cfg,
    BASE_NOW,
  );
  assert.equal(infoRes.shouldPopup, true);
  assert.equal(infoRes.reason, 'mode_all');
  assert.equal(infoRes.bucket, 'popup');
  assert.equal(infoRes.effectiveMode, 'all');
  assert.equal(infoRes.expiredRecovered, false);

  const approvalRes = evaluateNotificationBreakthrough(
    { id: 'a1', kind: 'approval', toolTier: 'write', expiresAt: BASE_NOW + 45 * MIN_MS },
    cfg,
    BASE_NOW,
  );
  assert.equal(approvalRes.shouldPopup, true);
  assert.equal(approvalRes.reason, 'mode_all');
  assert.equal(approvalRes.bucket, 'popup');
});

test('critical_only 模式: 普通通知/常规审批/非生产 P0/生产 P1 均静默聚合进角标', () => {
  const cfg = startFocusWindow(null, 'critical_only', 60, BASE_NOW);

  const routineEvents = [
    { id: 'r1', kind: 'proactive', title: '日报已生成' },
    { id: 'r2', kind: 'summary', title: '任务摘要' },
    { id: 'r3', kind: 'approval', toolTier: 'write', expiresAt: BASE_NOW + 30 * MIN_MS },
    { id: 'r4', kind: 'release', priority: 'P0', environment: 'staging' },
    { id: 'r5', kind: 'release', priority: 'P1', environment: 'production' },
    { id: 'r6', kind: 'release', priority: 'P0', environment: 'production', isProduction: false },
    { id: 'r7', kind: 'kill_switch', killSwitchScope: 'project' },
  ];

  for (const event of routineEvents) {
    const res = evaluateNotificationBreakthrough(event, cfg, BASE_NOW + 5 * MIN_MS);
    assert.equal(res.shouldPopup, false, `事件 ${event.id} 不应打断专注`);
    assert.equal(res.reason, 'filtered_non_critical');
    assert.equal(res.bucket, 'silent_digest');
    assert.equal(res.effectiveMode, 'critical_only');
    assert.equal(res.matchedCriticalReasons.length, 0);
  }
});

test('silent_digest 模式: 窗口期内全静默聚合（即使高危也不弹窗，但保留高危标记供角标提示）', () => {
  const cfg = startFocusWindow(null, 'silent_digest', 30, BASE_NOW);

  const normal = evaluateNotificationBreakthrough(
    { id: 's1', kind: 'info', title: '普通进度' },
    cfg,
    BASE_NOW + 10 * MIN_MS,
  );
  assert.equal(normal.shouldPopup, false);
  assert.equal(normal.reason, 'silent_digest_active');
  assert.equal(normal.bucket, 'silent_digest');
  assert.deepEqual([...normal.matchedCriticalReasons], []);

  const critical = evaluateNotificationBreakthrough(
    {
      id: 's2',
      kind: 'release',
      priority: 'P0',
      environment: 'production',
      dangerous: true,
    },
    cfg,
    BASE_NOW + 10 * MIN_MS,
  );
  assert.equal(critical.shouldPopup, false);
  assert.equal(critical.reason, 'silent_digest_active');
  assert.equal(critical.bucket, 'silent_digest');
  assert.equal(critical.effectiveMode, 'silent_digest');
  assert.deepEqual([...critical.matchedCriticalReasons], [
    'p0_production_release',
    'dangerous_tool',
  ]);
});

// ── ② 四大高危穿透规则与边界 ──────────────────────────────────────────────────

test('P0 生产发布穿透: 支持 production/prod/isProduction/tags 与大小写归一', () => {
  const cfg = applyFocusMode(null, 'critical_only', { durationMinutes: 60, nowMs: BASE_NOW });

  const cases = [
    { id: 'p1', kind: 'release', priority: 'P0', environment: 'production' },
    { id: 'p2', kind: 'approval', priority: ' p0 ', environment: 'PROD' },
    { id: 'p3', priority: 'P0', isProduction: true },
    { id: 'p4', priority: 'P0', tags: ['canary', 'production-release'] },
    { id: 'p5', isP0ProductionRelease: true },
  ];

  for (const event of cases) {
    const res = evaluateNotificationBreakthrough(event, cfg, BASE_NOW + MIN_MS);
    assert.equal(res.shouldPopup, true, `P0 生产事件 ${event.id} 必须穿透`);
    assert.equal(res.reason, 'p0_production_release');
    assert.equal(res.bucket, 'critical_popup');
  }
});

test('dangerous 级工具与全局 Kill-Switch 穿透及多规则优先级排序', () => {
  const cfg = applyFocusMode(null, 'critical_only', { durationMinutes: null, nowMs: BASE_NOW });

  const d1 = evaluateNotificationBreakthrough(
    { id: 'd1', kind: 'approval', toolTier: 'dangerous' },
    cfg,
    BASE_NOW,
  );
  assert.equal(d1.shouldPopup, true);
  assert.equal(d1.reason, 'dangerous_tool');
  assert.equal(d1.bucket, 'critical_popup');

  const d2 = evaluateNotificationBreakthrough(
    { id: 'd2', kind: 'approval', riskLevel: 'DANGEROUS' },
    cfg,
    BASE_NOW,
  );
  assert.equal(d2.shouldPopup, true);
  assert.equal(d2.reason, 'dangerous_tool');

  const d3 = evaluateNotificationBreakthrough(
    { id: 'd3', dangerous: true },
    cfg,
    BASE_NOW,
  );
  assert.equal(d3.shouldPopup, true);
  assert.equal(d3.reason, 'dangerous_tool');

  const ks1 = evaluateNotificationBreakthrough(
    { id: 'ks1', kind: 'kill_switch' },
    cfg,
    BASE_NOW,
  );
  assert.equal(ks1.shouldPopup, true);
  assert.equal(ks1.reason, 'global_kill_switch');
  assert.equal(ks1.bucket, 'critical_popup');

  const ks2 = evaluateNotificationBreakthrough(
    { id: 'ks2', kind: 'system', killSwitchScope: 'global' },
    cfg,
    BASE_NOW,
  );
  assert.equal(ks2.shouldPopup, true);
  assert.equal(ks2.reason, 'global_kill_switch');

  // 同时命中全部 4 条规则时按最高紧急度优先：global_kill_switch > p0 > dangerous > expiring_soon
  const multi = evaluateNotificationBreakthrough(
    {
      id: 'multi',
      kind: 'approval',
      isGlobalKillSwitch: true,
      priority: 'P0',
      environment: 'production',
      toolTier: 'dangerous',
      remainingMs: 3 * MIN_MS,
    },
    cfg,
    BASE_NOW,
  );
  assert.equal(multi.shouldPopup, true);
  assert.equal(multi.reason, 'global_kill_switch');
  assert.deepEqual([...multi.matchedCriticalReasons], [
    'global_kill_switch',
    'p0_production_release',
    'dangerous_tool',
    'expiring_soon_approval',
  ]);
});

test('临近超时审批穿透 (<10 分钟严格边界、ISO 解析、终态豁免、畸形值容错)', () => {
  const cfg = startFocusWindow(null, 'critical_only', 60, BASE_NOW);
  assert.equal(cfg.expiringSoonThresholdMs, DEFAULT_EXPIRING_SOON_THRESHOLD_MS);

  // 9m59s → 必须穿透
  const almostExpired = evaluateNotificationBreakthrough(
    { id: 'e1', kind: 'approval', remainingMs: 10 * MIN_MS - 1000 },
    cfg,
    BASE_NOW,
  );
  assert.equal(almostExpired.shouldPopup, true);
  assert.equal(almostExpired.reason, 'expiring_soon_approval');
  assert.equal(almostExpired.bucket, 'critical_popup');
  assert.equal(almostExpired.remainingApprovalMs, 10 * MIN_MS - 1000);

  // ISO 字符串剩余 4 分钟 → 必须穿透
  const isoExpiring = evaluateNotificationBreakthrough(
    { id: 'e2', kind: 'approval', expiresAt: new Date(BASE_NOW + 4 * MIN_MS).toISOString() },
    cfg,
    BASE_NOW,
  );
  assert.equal(isoExpiring.shouldPopup, true);
  assert.equal(isoExpiring.reason, 'expiring_soon_approval');
  assert.equal(isoExpiring.remainingApprovalMs, 4 * MIN_MS);

  // 恰好 10m00s → 严格 <10 分钟，不应穿透
  const exactTenMin = evaluateNotificationBreakthrough(
    { id: 'e3', kind: 'approval', remainingMs: 10 * MIN_MS },
    cfg,
    BASE_NOW,
  );
  assert.equal(exactTenMin.shouldPopup, false);
  assert.equal(exactTenMin.reason, 'filtered_non_critical');
  assert.equal(exactTenMin.bucket, 'silent_digest');

  // 已过期（<=0）或终态审批（granted/expired/denied）不再以临期名义穿透
  for (const closedEvent of [
    { id: 'c1', kind: 'approval', remainingMs: 0 },
    { id: 'c2', kind: 'approval', remainingMs: -5000 },
    { id: 'c3', kind: 'approval', remainingMs: 2 * MIN_MS, status: 'granted' },
    { id: 'c4', kind: 'approval', remainingMs: 2 * MIN_MS, status: 'expired' },
    { id: 'c5', kind: 'approval', remainingMs: 2 * MIN_MS, status: 'denied' },
    { id: 'c6', kind: 'summary', remainingMs: 2 * MIN_MS },
    { id: 'c7', kind: 'approval', expiresAt: 'not-a-valid-date' },
    { id: 'c8', kind: 'approval', remainingMs: Number.NaN },
  ]) {
    const res = evaluateNotificationBreakthrough(closedEvent, cfg, BASE_NOW);
    assert.equal(res.shouldPopup, false, `事件 ${closedEvent.id} 不应命中临期穿透`);
    assert.equal(res.bucket, 'silent_digest');
  }
});

// ── ③ 定时专注窗口（30m / 60m / 120m）与到期自动恢复 ─────────────────────────

test('定时专注窗口 30m / 60m / 120m 精确计时、倒计时格式化与到期自动恢复 all', () => {
  assert.deepEqual([...FOCUS_DURATION_PRESETS], [30, 60, 120]);

  for (const minutes of FOCUS_DURATION_PRESETS) {
    const cfg = startFocusWindow(null, 'silent_digest', minutes, BASE_NOW);
    assert.equal(cfg.mode, 'silent_digest');
    assert.equal(cfg.durationMinutes, minutes);
    assert.equal(cfg.expiresAtMs, BASE_NOW + minutes * MIN_MS);

    // 到期前 1ms 仍处于 silent_digest
    const beforeEnd = evaluateNotificationBreakthrough(
      { id: `before-${minutes}`, kind: 'info', title: '常规消息' },
      cfg,
      cfg.expiresAtMs - 1,
    );
    assert.equal(beforeEnd.shouldPopup, false);
    assert.equal(beforeEnd.reason, 'silent_digest_active');
    assert.equal(beforeEnd.expiredRecovered, false);

    // 恰好到期时刻（nowMs === expiresAtMs）自动恢复 all
    const atEnd = evaluateNotificationBreakthrough(
      { id: `at-${minutes}`, kind: 'info', title: '常规消息' },
      cfg,
      cfg.expiresAtMs,
    );
    assert.equal(atEnd.shouldPopup, true);
    assert.equal(atEnd.reason, 'focus_window_expired');
    assert.equal(atEnd.bucket, 'popup');
    assert.equal(atEnd.effectiveMode, 'all');
    assert.equal(atEnd.expiredRecovered, true);

    const resolved = resolveEffectiveFocusConfig(cfg, cfg.expiresAtMs + 1000);
    assert.equal(resolved.expiredRecovered, true);
    assert.equal(resolved.recoveredFromMode, 'silent_digest');
    assert.equal(resolved.config.mode, 'all');
    assert.equal(resolved.config.expiresAtMs, null);
    assert.equal(resolved.config.durationMinutes, null);
    assert.equal(resolved.remainingWindowMs, 0);
  }

  // 倒计时格式化覆盖 >=1h / <1h / 边界
  assert.equal(formatFocusCountdown(120 * MIN_MS), '2h 00m');
  assert.equal(formatFocusCountdown(60 * MIN_MS), '1h 00m');
  assert.equal(formatFocusCountdown(30 * MIN_MS), '30:00');
  assert.equal(formatFocusCountdown(9 * MIN_MS + 5 * 1000), '09:05');
  assert.equal(formatFocusCountdown(500), '00:01');
  assert.equal(formatFocusCountdown(0), '00:00');
  assert.equal(formatFocusCountdown(-100), '00:00');
  assert.equal(formatFocusCountdown(null), null);

  assert.equal(formatSuppressedBadgeCount(0), '0');
  assert.equal(formatSuppressedBadgeCount(-3), '0');
  assert.equal(formatSuppressedBadgeCount(12), '12');
  assert.equal(formatSuppressedBadgeCount(100), '99+');

  // 过期后再一键循环：先视为恢复 all，再切入 critical_only（不会误跳 silent_digest）
  const expiredCritical = startFocusWindow(null, 'critical_only', 30, BASE_NOW);
  const cycledAfterExpiry = cycleFocusMode(expiredCritical, BASE_NOW + 31 * MIN_MS, 60);
  assert.equal(cycledAfterExpiry.mode, 'critical_only');
  assert.equal(cycledAfterExpiry.durationMinutes, 60);
  assert.equal(cycledAfterExpiry.expiresAtMs, BASE_NOW + 31 * MIN_MS + 60 * MIN_MS);
});

// ── ④ 静默摘要聚合去重与容量上限 ──────────────────────────────────────────────

test('静默摘要聚合器: 仅收集 silent_digest 桶、按 id 去重并遵守容量上限', () => {
  const silentCfg = startFocusWindow(null, 'silent_digest', 60, BASE_NOW);
  const allCfg = createDefaultFocusFilterConfig(BASE_NOW);
  let digest = createEmptySilentDigestState();

  // popup 桶不入静默摘要
  const popupDecision = evaluateNotificationBreakthrough({ id: 'a', kind: 'info' }, allCfg, BASE_NOW);
  digest = appendSilentDigestItem(digest, { id: 'a', kind: 'info', title: '不入静默' }, popupDecision, BASE_NOW, 2);
  assert.equal(digest.totalSuppressed, 0);

  // 普通静默项
  const e1 = { id: 'm1', kind: 'proactive', title: '巡检完成' };
  const d1 = evaluateNotificationBreakthrough(e1, silentCfg, BASE_NOW + 1000);
  digest = appendSilentDigestItem(digest, e1, d1, BASE_NOW + 1000, 2);
  assert.equal(digest.totalSuppressed, 1);
  assert.equal(digest.criticalSuppressed, 0);

  // 同 id 升级为高危时去重更新，不重复累加总数，但修正高危计数
  const e1Upgraded = { id: 'm1', kind: 'approval', title: '巡检升级高危', dangerous: true };
  const d1Upgraded = evaluateNotificationBreakthrough(e1Upgraded, silentCfg, BASE_NOW + 2000);
  digest = appendSilentDigestItem(digest, e1Upgraded, d1Upgraded, BASE_NOW + 2000, 2);
  assert.equal(digest.totalSuppressed, 1);
  assert.equal(digest.criticalSuppressed, 1);
  assert.equal(digest.items[0].criticalReason, 'dangerous_tool');

  // 超过 maxItems=2 时保留最新 2 条，总数保持精确
  const e2 = { id: 'm2', kind: 'info', title: '第 2 条' };
  const e3 = { id: 'm3', kind: 'info', title: '第 3 条' };
  digest = appendSilentDigestItem(
    digest,
    e2,
    evaluateNotificationBreakthrough(e2, silentCfg, BASE_NOW + 3000),
    BASE_NOW + 3000,
    2,
  );
  digest = appendSilentDigestItem(
    digest,
    e3,
    evaluateNotificationBreakthrough(e3, silentCfg, BASE_NOW + 4000),
    BASE_NOW + 4000,
    2,
  );
  assert.equal(digest.items.length, 2);
  assert.equal(digest.items[0].id, 'm3');
  assert.equal(digest.items[1].id, 'm2');
  assert.equal(digest.totalSuppressed, 3);
});

// ── ⑤ 持久化容错 ──────────────────────────────────────────────────────────────

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test('持久化容错: 正常往返、读取时自动恢复过期窗口、脏数据/坏 JSON/版本冲突/异常存储全安全降级', () => {
  // 1) 正常保存与读取
  const mem = createMemoryStorage();
  const active = startFocusWindow(null, 'critical_only', 60, BASE_NOW);
  assert.equal(saveFocusFilterConfig(active, mem, BASE_NOW), true);

  const rawSaved = JSON.parse(mem.getItem(FOCUS_FILTER_STORAGE_KEY));
  assert.equal(rawSaved.version, FOCUS_FILTER_STORAGE_VERSION);
  assert.equal(rawSaved.mode, 'critical_only');

  const loadedActive = loadFocusFilterConfig(mem, BASE_NOW + 10 * MIN_MS);
  assert.equal(loadedActive.mode, 'critical_only');
  assert.equal(loadedActive.durationMinutes, 60);
  assert.equal(loadedActive.expiresAtMs, BASE_NOW + 60 * MIN_MS);

  // 2) 到期后读取自动恢复为 all
  const loadedExpired = loadFocusFilterConfig(mem, BASE_NOW + 61 * MIN_MS);
  assert.equal(loadedExpired.mode, 'all');
  assert.equal(loadedExpired.expiresAtMs, null);
  assert.equal(loadedExpired.durationMinutes, null);

  // 3) 各类损坏/恶意/越界载荷全部安全回落
  const corruptPayloads = [
    '',
    '{bad json',
    'null',
    '123',
    '[]',
    JSON.stringify({ version: 999, mode: 'silent_digest', expiresAtMs: BASE_NOW + 30 * MIN_MS }),
    JSON.stringify({ version: 1, mode: 'turbo_mode', expiresAtMs: BASE_NOW + 30 * MIN_MS }),
  ];
  for (const payload of corruptPayloads) {
    const s = createMemoryStorage({ [FOCUS_FILTER_STORAGE_KEY]: payload });
    const cfg = loadFocusFilterConfig(s, BASE_NOW);
    assert.equal(cfg.mode, 'all', `损坏载荷 ${payload} 必须回落 all`);
    assert.equal(cfg.expiresAtMs, null);
  }

  // 4) 超长未来 expiresAtMs 被安全钳位至 MAX_FOCUS_WINDOW_MS，非法 durationMinutes 归 null
  const farFuture = normalizeFocusFilterConfig(
    {
      mode: 'critical_only',
      expiresAtMs: BASE_NOW + 365 * 24 * 60 * MIN_MS,
      durationMinutes: 999,
      expiringSoonThresholdMs: -10,
    },
    BASE_NOW,
  );
  assert.equal(farFuture.expiresAtMs, BASE_NOW + MAX_FOCUS_WINDOW_MS);
  assert.equal(farFuture.durationMinutes, null);
  assert.equal(farFuture.expiringSoonThresholdMs, DEFAULT_EXPIRING_SOON_THRESHOLD_MS);

  // 5) 存储抛异常（隐私模式 / 配额满 / null 存储）永不抛错
  const brokenStorage = {
    getItem() {
      throw new Error('SecurityError: storage denied');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  assert.equal(loadFocusFilterConfig(brokenStorage, BASE_NOW).mode, 'all');
  assert.equal(loadFocusFilterConfig(null, BASE_NOW).mode, 'all');
  assert.equal(saveFocusFilterConfig(active, brokenStorage, BASE_NOW), false);
  assert.equal(saveFocusFilterConfig(active, null, BASE_NOW), false);
  assert.equal(clearFocusFilterConfig(brokenStorage), false);
  assert.equal(clearFocusFilterConfig(null), false);

  // 6) 正常 clear
  assert.equal(clearFocusFilterConfig(mem), true);
  assert.equal(mem.getItem(FOCUS_FILTER_STORAGE_KEY), null);
});

// ── ⑥ FocusFilterPill 组件行为与设计系统守卫 ──────────────────────────────────

function createReactStub() {
  let stateIndex = 0;
  let memoIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let states = [];
  let memos = [];
  let refs = [];
  let effects = [];
  let pendingEffects = [];

  const depsChanged = (prevDeps, nextDeps) => {
    if (!prevDeps || !nextDeps) return true;
    if (prevDeps.length !== nextDeps.length) return true;
    for (let i = 0; i < prevDeps.length; i += 1) {
      if (!Object.is(prevDeps[i], nextDeps[i])) return true;
    }
    return false;
  };

  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props || {}),
          children: children.length <= 1 ? children[0] : children,
        },
      };
    },
    Fragment: Symbol.for('react.fragment'),
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useMemo(factory, deps) {
      const idx = memoIndex++;
      const prev = memos[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        memos[idx] = { value: factory(), deps };
      }
      return memos[idx].value;
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps);
    },
    useRef(initial) {
      const idx = refIndex++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
  };
  react.default = react;

  function render(Component, props) {
    stateIndex = 0;
    memoIndex = 0;
    refIndex = 0;
    effectIndex = 0;
    pendingEffects = [];
    const tree = Component(props);
    for (const item of pendingEffects.splice(0)) {
      if (typeof effects[item.idx]?.cleanup === 'function') {
        effects[item.idx].cleanup();
      }
      const cleanup = item.fn();
      effects[item.idx] = {
        deps: item.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : null,
      };
    }
    return tree;
  }

  function reset() {
    for (const eff of effects) {
      if (eff && typeof eff.cleanup === 'function') eff.cleanup();
    }
    states = [];
    memos = [];
    refs = [];
    effects = [];
    pendingEffects = [];
  }

  return { react, render, reset };
}

function walkTree(node, visitor) {
  if (node == null || typeof node === 'boolean') return;
  if (Array.isArray(node)) {
    for (const item of node) walkTree(item, visitor);
    return;
  }
  if (typeof node !== 'object') return;
  if (typeof node.type === 'function') {
    walkTree(node.type(node.props || {}), visitor);
    return;
  }
  visitor(node);
  if (node.props && 'children' in node.props) {
    walkTree(node.props.children, visitor);
  }
}

function findByTestId(tree, testId) {
  const hits = [];
  walkTree(tree, (node) => {
    if (node.props && node.props['data-testid'] === testId) {
      hits.push(node);
    }
  });
  return hits;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props || {}));
    return textOf(node.props?.children);
  }
  return '';
}

test('FocusFilterPill 组件: 一键三档循环、倒计时、静默角标、定时档位、到期自动恢复与双语校验', () => {
  const stub = createReactStub();
  let currentLocale = 'zh';

  const lucideStub = new Proxy(
    {},
    {
      get(_target, prop) {
        return function IconStub(props) {
          return stub.react.createElement('svg', { ...props, 'data-icon': String(prop) });
        };
      },
    },
  );

  const uiStub = {
    cn: (...parts) => parts.flat(Infinity).filter(Boolean).join(' '),
    Badge: (props) =>
      stub.react.createElement('span', { ...props, 'data-ui': 'badge', 'data-tone': props.tone }, props.children),
    Button: (props) =>
      stub.react.createElement('button', { ...props, 'data-ui': 'button' }, props.children),
    StatusDot: (props) =>
      stub.react.createElement('span', { 'data-ui': 'status-dot', 'data-tone': props.tone }),
    Popover: (props) =>
      stub.react.createElement('div', { 'data-ui': 'popover', 'data-open': String(Boolean(props.open)) }, props.children),
    PopoverTrigger: (props) =>
      stub.react.createElement('span', { 'data-ui': 'popover-trigger' }, props.children),
    PopoverContent: (props) =>
      stub.react.createElement('div', { ...props, 'data-ui': 'popover-content' }, props.children),
  };

  const pillMod = loadTsModule(PILL_PATH, {
    react: stub.react,
    'lucide-react': lucideStub,
    '../i18n': { getRendererLocale: () => currentLocale },
    '../ui': uiStub,
    '../utils/approval-focus-filter': engine,
  });

  const Pill = pillMod.FocusFilterPill;

  // 双语文案键位严格一致
  assert.deepEqual(
    Object.keys(pillMod.FOCUS_FILTER_PILL_TEXTS.zh).sort(),
    Object.keys(pillMod.FOCUS_FILTER_PILL_TEXTS.en).sort(),
    'FocusFilterPill 双语文案键位必须严格一致',
  );
  assert.deepEqual(
    Object.keys(FOCUS_MODE_COPY.zh).sort(),
    Object.keys(FOCUS_MODE_COPY.en).sort(),
    'FOCUS_MODE_COPY 双语模式键位必须严格一致',
  );

  const storage = createMemoryStorage();
  const changes = [];
  let openedDigest = 0;

  const baseProps = {
    storage,
    nowMs: BASE_NOW,
    tickIntervalMs: 0,
    suppressedCount: 0,
    onConfigChange: (next, meta) => changes.push({ next, meta }),
    onOpenDigest: () => {
      openedDigest += 1;
    },
  };

  // 1) 初始 all 态：无倒计时、无 0 值角标
  let tree = stub.render(Pill, baseProps);
  assert.equal(findByTestId(tree, 'focus-filter-pill')[0].props['data-mode'], 'all');
  assert.match(textOf(findByTestId(tree, 'focus-filter-mode-label')[0]), /全部提醒/);
  assert.equal(findByTestId(tree, 'focus-filter-countdown').length, 0);
  assert.equal(findByTestId(tree, 'focus-filter-digest-badge').length, 0);

  // 2) 一键点击切换 → critical_only（默认 60m → 显示 1h 00m 倒计时并持久化）
  findByTestId(tree, 'focus-filter-cycle-btn')[0].props.onClick();
  tree = stub.render(Pill, { ...baseProps, suppressedCount: 5 });
  assert.equal(findByTestId(tree, 'focus-filter-pill')[0].props['data-mode'], 'critical_only');
  assert.match(textOf(findByTestId(tree, 'focus-filter-mode-label')[0]), /高危穿透/);
  assert.equal(textOf(findByTestId(tree, 'focus-filter-countdown')[0]), '1h 00m');
  assert.equal(textOf(findByTestId(tree, 'focus-filter-digest-badge')[0]), '5');
  assert.equal(changes.at(-1).meta.source, 'cycle');
  assert.equal(changes.at(-1).meta.previousMode, 'all');
  assert.equal(loadFocusFilterConfig(storage, BASE_NOW).mode, 'critical_only');

  // 点击静默角标触发 onOpenDigest
  findByTestId(tree, 'focus-filter-digest-badge')[0].props.onClick();
  assert.equal(openedDigest, 1);

  // 3) 再次一键切换 → silent_digest；验证 99+ 与高危红标
  findByTestId(tree, 'focus-filter-cycle-btn')[0].props.onClick();
  tree = stub.render(Pill, { ...baseProps, suppressedCount: 120, suppressedCriticalCount: 2 });
  assert.equal(findByTestId(tree, 'focus-filter-pill')[0].props['data-mode'], 'silent_digest');
  assert.match(textOf(findByTestId(tree, 'focus-filter-mode-label')[0]), /全静默/);
  const badgeWrap = findByTestId(tree, 'focus-filter-digest-badge')[0];
  assert.equal(textOf(badgeWrap), '99+');
  let badgeToneFound = null;
  walkTree(badgeWrap, (n) => {
    if (n.props && n.props['data-ui'] === 'badge') badgeToneFound = n.props['data-tone'];
  });
  assert.equal(badgeToneFound, 'danger', '静默队列含高危项时角标应升为 danger 语义色');

  // 4) 在 Popover 中选择 30 分钟定时档位
  findByTestId(tree, 'focus-duration-30')[0].props.onClick();
  tree = stub.render(Pill, { ...baseProps, nowMs: BASE_NOW + 10 * MIN_MS });
  assert.equal(textOf(findByTestId(tree, 'focus-filter-countdown')[0]), '20:00');
  assert.equal(changes.at(-1).meta.source, 'select_duration');

  // 5) 时钟推进超过 30m → 自动恢复 all 并上报 timer_expired
  tree = stub.render(Pill, { ...baseProps, nowMs: BASE_NOW + 31 * MIN_MS });
  assert.equal(findByTestId(tree, 'focus-filter-pill')[0].props['data-mode'], 'all');
  assert.equal(findByTestId(tree, 'focus-filter-countdown').length, 0);
  assert.equal(changes.at(-1).meta.source, 'timer_expired');
  assert.equal(changes.at(-1).meta.previousMode, 'silent_digest');
  assert.equal(changes.at(-1).next.mode, 'all');

  // 6) 英文环境回落 getRendererLocale()
  currentLocale = 'en';
  stub.reset();
  const enTree = stub.render(Pill, {
    config: startFocusWindow(null, 'critical_only', 120, BASE_NOW),
    nowMs: BASE_NOW,
    tickIntervalMs: 0,
  });
  assert.match(textOf(findByTestId(enTree, 'focus-filter-mode-label')[0]), /Critical Only/);
  assert.equal(textOf(findByTestId(enTree, 'focus-filter-countdown')[0]), '2h 00m');
});

test('设计系统与渲染守卫静态检查: 零 antd、零 transition-all、零硬编码色值、零 eslint-disable、支持 reduced-motion', () => {
  const pillSrc = readFileSync(PILL_PATH, 'utf8');
  const engineSrc = readFileSync(ENGINE_PATH, 'utf8');

  assert.doesNotMatch(pillSrc, /\b(?:antd|@ant-design\/(?:x|icons))\b/, '严禁引入 antd');
  assert.doesNotMatch(pillSrc, /\btransition-all\b|transition\s*:\s*all\b/i, '严禁使用 transition-all / transition: all');
  assert.doesNotMatch(pillSrc, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/, '严禁硬编码色值，必须使用桌面端语义令牌');
  assert.doesNotMatch(pillSrc, /eslint-disable/, '严禁内联 eslint-disable（noInlineConfig: true）');
  assert.doesNotMatch(engineSrc, /eslint-disable/, '严禁内联 eslint-disable（noInlineConfig: true）');
  assert.doesNotMatch(pillSrc, /\bas\s+any\b|:\s*any\b/, '严禁使用 any 类型');
  assert.doesNotMatch(engineSrc, /\bas\s+any\b|:\s*any\b/, '严禁使用 any 类型');
  assert.match(pillSrc, /motion-reduce:transition-none/, '必须显式兼容 prefers-reduced-motion');
});

console.log(`approval-focus-filter.selftest: all ${passed} test groups passed`);
