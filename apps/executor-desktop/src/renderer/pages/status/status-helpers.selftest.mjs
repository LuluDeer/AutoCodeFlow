import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  agentPollingLabelKey,
  appControlVisibility,
  connectionStatusLabelKey,
  formatCopyLiveText,
  formatFailureTime,
  formatFailureTitle,
  formatFullDateTime,
  formatRunningDuration,
  formatRunningMs,
  formatRunningTaskTitle,
  isEditableTarget,
  maskAdminApiUrl,
  normalizeConnectionCenter,
  resolveStatusView,
  statusConfigNumber,
  statusConfigText,
  stopActionGate,
  summarizeToday,
} from './status-helpers.ts';
import { makeStatusLabels, statusHeroCopy } from './status-hero-copy.ts';

// 1. formatFailureTime: 今日只显 HH:mm，跨日补 MM/DD HH:mm
const now = new Date(2026, 10, 23, 14, 30, 0).getTime(); // 2026-11-23 14:30 local
const sameDay = new Date(2026, 10, 23, 9, 5, 0).getTime();
const prevDay = new Date(2026, 10, 20, 11, 27, 0).getTime();
const prevYear = new Date(2025, 11, 31, 23, 59, 0).getTime();

assert.equal(formatFailureTime(sameDay, now), '09:05');
assert.equal(formatFailureTime(prevDay, now), '11/20 11:27');
assert.equal(formatFailureTime(prevYear, now), '12/31 23:59');
assert.equal(formatFailureTime(undefined, now), '—');
assert.equal(formatFailureTime(Number.NaN, now), '—');

// 2. formatFullDateTime & formatFailureTitle
assert.equal(formatFullDateTime(prevDay), '2026-11-20 11:27');
assert.equal(
  formatFailureTitle(
    { startTime: prevDay, taskName: 'Daily Sync', errorMessage: 'Exit code 1' },
    '未命名任务',
    '查看历史',
  ),
  '2026-11-20 11:27 · Daily Sync — Exit code 1',
);
assert.equal(
  formatFailureTitle({ startTime: sameDay, taskName: '' }, 'Unnamed task', 'View history'),
  '2026-11-23 09:05 · Unnamed task',
);
assert.equal(
  formatFailureTitle({ errorMessage: 'Boom' }, 'Unnamed task', 'View history'),
  'Unnamed task — Boom',
);

// 3. formatRunningTaskTitle & formatRunningDuration
assert.equal(formatRunningTaskTitle('Inventory Sync', 'running 26h 12m'), 'Inventory Sync · running 26h 12m');
assert.equal(formatRunningTaskTitle('Inventory Sync', null), 'Inventory Sync');
assert.equal(
  formatRunningDuration(now - 65 * 60_000, (ms) => `${Math.floor(ms / 60_000)}m`, (d) => `running ${d}`, now),
  'running 65m',
);
assert.equal(
  formatRunningDuration(null, (ms) => `${ms}`, (d) => d, now),
  null,
);

// 4. formatCopyLiveText
assert.equal(formatCopyLiveText('idle', 'Copied', 'Failed'), '');
assert.equal(formatCopyLiveText('copied', 'Copied', 'Failed'), 'Copied');
assert.equal(formatCopyLiveText('error', 'Copied', 'Too large'), 'Too large');

// 5. isEditableTarget
assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false }), false);
assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
assert.equal(isEditableTarget(null), false);

// 6. T2 stopActionGate：null(未知) / [] / running 三路必须分开
assert.equal(stopActionGate(null), 'unknown', '读取失败必须 unknown（不得按空任务直接停）');
assert.equal(stopActionGate([]), 'empty', '确认读到空列表才允许直接停');
assert.equal(stopActionGate([{ status: 'success' }]), 'empty', '无 running 记录 → empty');
assert.equal(stopActionGate([{ status: 'failed' }, { status: 'running' }]), 'running', '存在 running 记录 → running');
assert.equal(stopActionGate([null, {}]), 'empty', '脏记录不得误判 running');

// 7. T4 formatRunningMs：<60s 不谎报 1m；≥60s 保留原 Nm / Nh Nm
assert.equal(formatRunningMs(0), '<1m');
assert.equal(formatRunningMs(59_000), '<1m', '59 秒不得显示 1m');
assert.equal(formatRunningMs(59_999), '<1m', '临界值仍不足 1 分钟');
assert.equal(formatRunningMs(60_000), '1m', '整 1 分钟起显示 1m');
assert.equal(formatRunningMs(65_000), '1m');
assert.equal(formatRunningMs(3_600_000), '1h 0m');
assert.equal(formatRunningMs(3_720_000), '1h 2m');
assert.equal(formatRunningMs(Number.NaN), '<1m', '脏值不谎报时长');

// 8. S-STATUS：中台地址脱敏（userinfo / query token / 敏感末段一律不外泄）
for (const [raw, want] of [
  ['https://user:pass@admin.example.com:8443/api/v1?token=abc#frag', 'https://admin.example.com:8443/…/v1'],
  ['http://127.0.0.1:3105/health?access_token=secret', 'http://127.0.0.1:3105/…/health'],
  ['https://admin.example.com/api/secret-token?x=1', 'https://admin.example.com/…/[redacted]'],
  // ST-05：前缀型与 ≥16 位混合字母数字一律脱敏；正常路径/版本号不误伤。
  ['https://api.example.com/tenant/tok_abcdef1234567890', 'https://api.example.com/…/[redacted]'],
  ['https://api.example.com/tenant/sk_proj_abc123', 'https://api.example.com/…/[redacted]'],
  ['https://api.example.com/api/BearerAbc123', 'https://api.example.com/…/[redacted]'],
  ['https://api.example.com/api/abcDEF1234567890', 'https://api.example.com/…/[redacted]'],
  ['https://api.example.com/tenant/v1', 'https://api.example.com/…/v1'],
  ['https://api.example.com/tenant/v1.2.3', 'https://api.example.com/…/v1.2.3'],
  ['https://api.example.com/tenant/1234567890123456', 'https://api.example.com/…/1234567890123456'],
  ['—', null],
  ['', null],
  ['not a url', null],
]) {
  assert.equal(maskAdminApiUrl(raw), want, `脱敏失败：${String(raw)}`);
}

// 9. S-STATUS：连接态归一化——未配置=离线模式；在线/异常/忽略降级各走一条
const offline = normalizeConnectionCenter({
  adminApiUrl: '—',
  panel: { ok: true, report: { health: { heartbeatStatus: 'offline' } } },
  probe: { ok: false, message: 'ignored' },
  agentStatus: { enabled: true, polling: true },
});
assert.equal(offline.offlineMode, true, '未配置中台必须进离线工作台模式');
assert.equal(offline.configured, false);
assert.equal(offline.adminApiMasked, null);
assert.equal(offline.overall, 'unknown', '离线不是异常');
assert.equal(offline.recentError, null, '离线模式不把外部错误贴到面板');

const online = normalizeConnectionCenter({
  adminApiUrl: 'http://127.0.0.1:3105/api/v1?token=abc',
  panel: {
    ok: true,
    report: {
      health: {
        adminRegistration: 'registered',
        heartbeatStatus: 'online',
        heartbeatLastSuccessAt: '2026-11-29T00:00:00.000Z',
      },
    },
  },
  probe: { ok: true, message: 'ok' },
  agentStatus: { enabled: true, polling: true, working: false },
});
assert.equal(online.configured, true);
assert.equal(online.adminApiMasked, 'http://127.0.0.1:3105/…/v1');
assert.equal(online.adminApi, 'ok');
assert.equal(online.adminRegistration, 'ok');
assert.equal(online.heartbeat, 'ok');
assert.equal(online.agentPolling, 'on');
assert.equal(online.heartbeatLastSuccessAt, Date.parse('2026-11-29T00:00:00.000Z'));
assert.equal(online.overall, 'ok');
assert.equal(online.recentError, null);

const failed = normalizeConnectionCenter({
  adminApiUrl: 'https://admin.example.com/api/v1',
  panel: { ok: false, error: 'panel down', report: { health: { heartbeatStatus: 'offline', adminRegistration: 'failed' } } },
  probe: { ok: false, message: 'probe down' },
  agentStatus: { enabled: false, polling: false },
});
assert.equal(failed.adminApi, 'bad');
assert.equal(failed.heartbeat, 'bad');
assert.equal(failed.adminRegistration, 'bad');
assert.equal(failed.agentPolling, 'off');
assert.equal(failed.overall, 'bad');
assert.equal(failed.recentError, 'panel down', '面板错误优先于探针错误');

const warn = normalizeConnectionCenter({
  adminApiUrl: 'https://admin.example.com/api/v1',
  panel: { ok: true, report: { health: { adminRegistration: 'pending', heartbeatStatus: 'ok' } } },
  probe: { ok: true },
  agentStatus: null,
});
assert.equal(warn.adminRegistration, 'warn');
assert.equal(warn.agentPolling, 'unknown', '读不到 Agent 快照时不得谎报未轮询');
assert.equal(warn.overall, 'warn', 'warning 不应被 ok 吞掉');

// 10. S-STATUS：状态文案键与启停按钮可见性判据
assert.equal(connectionStatusLabelKey('bad'), 'status.centerState.bad');
assert.equal(agentPollingLabelKey('off'), 'status.centerPolling.off');
assert.equal(appControlVisibility(null), 'guidance');
assert.equal(appControlVisibility({}), 'guidance');
assert.equal(appControlVisibility({ startApp: () => {} }), 'guidance', '只有 start 时不得放假按钮');
assert.equal(appControlVisibility({ stopApp: () => {} }), 'guidance', '只有 stop 时不得放假按钮');
assert.equal(appControlVisibility({ startApp: () => {}, stopApp: () => {} }), 'buttons');
assert.equal(appControlVisibility({ appStart: () => {}, appStop: () => {} }), 'buttons');

// 11. R3-P1：config 缺失/脏值归一（页面只读归一化值，不再裸读 config.xxx）
assert.equal(statusConfigText(undefined, 'adminApiUrl'), '', '缺 config → 空串');
assert.equal(statusConfigText(null, 'adminApiUrl'), '', 'null config → 空串');
assert.equal(statusConfigText('broken', 'adminApiUrl'), '', '非对象 config → 空串');
assert.equal(statusConfigText({ adminApiUrl: 'http://host' }, 'adminApiUrl'), 'http://host');
assert.equal(statusConfigText({ adminApiUrl: 42 }, 'adminApiUrl'), '', '脏类型 → 默认值');
assert.equal(statusConfigNumber(undefined, 'maxConcurrentTasks'), 0, '缺 config → 上限未知');
assert.equal(statusConfigNumber({ maxConcurrentTasks: NaN }, 'maxConcurrentTasks'), 0, 'NaN → 上限未知');
assert.equal(statusConfigNumber({ maxConcurrentTasks: 6 }, 'maxConcurrentTasks', 8002), 6);
assert.equal(statusConfigNumber({}, 'executorPort', 8002), 8002, '部分字段缺失 → 端口默认值');

// 12. R15 ST-01/02/03/06 + LV-01：状态页单一事实入口的真值表。
function view(patch = {}) {
  return resolveStatusView({
    status: 'online', running: true, statusLoaded: true, statusReadError: null,
    pendingAction: null, centerOverall: 'ok',
    totalLines: 0, loadedLines: 0, ...patch,
  });
}
// ST-01：offline 推送后 running 未知（不是从字符串反推 true），停止钮退场。
const offlinePush = view({ status: 'offline', running: null });
assert.equal(offlinePush.hero, 'offlineUnknown');
assert.equal(offlinePush.control, 'refresh', '未知进程态不能给停止/启动主钮');
// 仅在权威 getStatus 明确 running=true 时才允许「本地进程仍在运行」文案。
assert.equal(view({ status: 'offline', running: true }).hero, 'offlineRunning');
assert.equal(view({ status: 'offline', running: true }).control, 'stop');
// ST-02：读取失败与「未加载」分开，失败只给重试，不回落 stopped/start。
const readFail = view({ status: 'stopped', running: null, statusReadError: 'boom' });
assert.equal(readFail.hero, 'readError');
assert.equal(readFail.control, 'retry');
// ST-03：加载中不预设 stopped/starting。
const loading = view({ status: 'stopped', running: null, statusLoaded: false });
assert.equal(loading.hero, 'reading');
assert.equal(loading.control, 'loading');
// ST-06：中心异常时在线 hero 不宣称「正在接收任务」。
assert.equal(view({ centerOverall: 'bad' }).hero, 'degradedOnline');
assert.equal(view({ centerOverall: 'warn' }).hero, 'degradedOnline');
assert.equal(view({ centerOverall: 'unknown' }).hero, 'normal');
// LV-01：3000→500 是截断；500→500 / 350→350 不是截断。
assert.equal(view({ totalLines: 3000, loadedLines: 500 }).logTruncated, true);
assert.equal(view({ totalLines: 500, loadedLines: 500 }).logTruncated, false);
assert.equal(view({ totalLines: 350, loadedLines: 350 }).logTruncated, false);

// 13. R16 ST-08：running 无 startTime 不再被整条隐藏（概览不得谎报「今日暂无执行记录」）。
const r16Now = new Date(2026, 11, 12, 14, 0, 0); // 2026-12-12 14:00 本地
const r16Today = new Date(2026, 11, 12, 9, 0, 0).getTime();
const r16Yesterday = new Date(2026, 11, 11, 9, 0, 0).getTime();
const runningNoStart = summarizeToday([
  { status: 'running', taskName: '长任务' },
], '未命名任务', r16Now);
assert.equal(runningNoStart.total, 1, 'ST-08: running 无 startTime 必须计入今日总数');
assert.equal(runningNoStart.running, 1);
assert.equal(runningNoStart.runningTasks.length, 1);
assert.equal(runningNoStart.runningTasks[0].since, null);
assert.equal(runningNoStart.runningTasks[0].name, '长任务');
const mixed = summarizeToday([
  { status: 'running', taskName: '长任务' },
  { status: 'success', startTime: r16Today },
  { status: 'failed', startTime: r16Today + 1000, errorMessage: 'boom' },
  { status: 'running', startTime: r16Yesterday, taskName: '昨天遗留' },
], '未命名任务', r16Now);
assert.equal(mixed.total, 3, 'ST-08: 今日 2 条 + 无开始时间 running 1 条；昨天遗留不计总数');
assert.equal(mixed.success, 1);
assert.equal(mixed.failed, 1);
assert.equal(mixed.running, 1);
assert.equal(mixed.runningTasks.length, 2, '运行明细仍收全量（昨天遗留不丢）');
assert.equal(summarizeToday([], '未命名任务', r16Now).total, 0, '真空列表仍是 0（不误报）');

// 14. R16 ST-09：crashed 中文文案 + 状态色 class（颜色本身由 pages.css token 承担）。
const heroText = (key) => ({
  'status.centerState.bad': '异常',
  'status.desc.unknown': '执行器状态未知',
}[key] ?? key);
assert.equal(makeStatusLabels(heroText).crashed, '异常', 'crashed 大字必须复用既有「异常」key');
const crashedCopy = statusHeroCopy(heroText, 'normal', 'crashed');
assert.equal(crashedCopy.label, '异常');
assert.equal(crashedCopy.cls, 'crashed', 'hero-crashed 由 CSS 上色，不再裸色值');
assert.equal(crashedCopy.desc, '执行器状态未知');
assert.equal(statusHeroCopy(heroText, 'normal', 'weird-state').label, 'weird-state', '其他表外状态仍原样透出');

// R388 DK-05：状态页两个次级文字按钮命中高度必须 ≥24px（视觉字号/颜色不变）。
const pagesCssSrc = readFileSync(new URL('../../styles/pages.css', import.meta.url), 'utf8');
const secondaryLinkBlock = pagesCssSrc.match(/\.workbench-secondary-link\s*\{[^}]*\}/s)?.[0] ?? '';
assert.match(secondaryLinkBlock, /min-height:\s*24px/, 'DK-05：workbench-secondary-link 必须 min-height 24px');
assert.match(secondaryLinkBlock, /padding:\s*2px 0/, 'DK-05：只加最小命中高度，不改变原 padding 视觉');

console.log('status-helpers selftest: all assertions passed');
