/**
 * C7（R67）· 执行器包推送相位投影的**行为闸**（node:assert，无框架，同
 * running-count / local-app-control 的 selftest 形态）。
 *
 * 判据来自缺口原文：`/api/update-package/status` 只有布尔 ⇒ 「中台说推了、
 * 设备还是旧版本」时本机没有可读归因。本文件驱动的是**真分支**（注入 fetcher、
 * 真 setTimeout 兜超时），不是源码文本锚点：
 *
 *  ① 相位投影：downloading / verifying / applying（前向兼容）/ failed /
 *     idle（未推送 与 已下载待生效 必须可区分）；
 *  ② 坏形状：字符串布尔、缺 inProgress、未知相位字面量、相位与 inProgress
 *     矛盾 —— 一律 `unknown`，且**行状态必须 unknown、valueKey 必须 null**
 *     （「不显示 0 / 不显示绿」是反证，不是口头约定）；
 *  ③ 超时：fetcher 永不 settle ⇒ 在预算内收敛成 `unknown`（不吊住调用方、
 *     不冒充 idle），且超时后迟到的 reject 不得变成 unhandledRejection；
 *  ④ failed 展开原因：行 detail 带原因文本，终态后仍可读；
 *  ⑤ 文案：zh/en 成对、占位符一致、**逐串反证不出现「已更新/更新成功」**
 *     这类与 download-only 实现矛盾的措辞。
 *
 * Run via: npm run test:main（或 node dist-selftest/executor-update-status.selftest.js）
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  EXECUTOR_UPDATE_TEXTS,
  MISLEADING_UPDATE_TEXT,
  UPDATE_STATUS_TIMEOUT_MS,
  describeUpdateLine,
  formatUpdateText,
  projectUpdateStatus,
  readExecutorUpdateStatus,
  updatePackageRef,
  updateStatusRow,
  type ExecutorUpdateStatus,
  type UpdateStatusFetchResult,
} from './executor-update-status';

/** 一次正常应答（执行器 `buildUpdateStatusPayload` 的形状）。 */
function answer(body: Record<string, unknown>): UpdateStatusFetchResult {
  return { reached: true, ok: true, status: 200, body };
}

const PKG = 'pkg-exec-7';
const VER = '3.2.1';
const STARTED = '2026-12-26T02:55:36.000Z';
const FINISHED = '2026-12-26T02:56:11.000Z';

function downloading(): ExecutorUpdateStatus {
  return projectUpdateStatus(
    answer({
      inProgress: true,
      phase: 'downloading',
      packageId: PKG,
      version: VER,
      startedAt: STARTED,
    }),
  );
}

function failedWithReason(): ExecutorUpdateStatus {
  return projectUpdateStatus(
    answer({
      inProgress: false,
      phase: 'failed',
      packageId: PKG,
      version: VER,
      startedAt: STARTED,
      finishedAt: FINISHED,
      error: '校验和不匹配：期望 aaaa，实际 bbbb',
    }),
  );
}

/** 断言「不可知」的四件套：state、行状态、不显示 0/绿、可归因。 */
function assertUnknown(status: ExecutorUpdateStatus, label: string, reason?: string): void {
  assert.equal(status.state, 'unknown', `${label}: 必须投影成 unknown（不得冒充 idle）`);
  const row = updateStatusRow(status);
  assert.equal(row.state, 'unknown', `${label}: 行状态必须是 unknown（不得是 ok/绿）`);
  assert.equal(row.valueKey, null, `${label}: 不可知的行不得带值（防「0」/「暂无推送」冒充）`);
  assert.deepEqual(row.args, [], `${label}: 不可知的行不得带插值参数`);
  assert.ok(row.detailKey, `${label}: 不可知必须给出可归因的说明键`);
  if (reason) assert.equal(status.unknownReason, reason, `${label}: 归因桶`);
}

async function main(): Promise<void> {
  // ── ① 相位投影 ─────────────────────────────────────────────────────────
  const dl = downloading();
  assert.equal(dl.state, 'running');
  assert.equal(dl.phase, 'downloading');
  assert.equal(dl.phaseReported, true);
  assert.equal(dl.phaseLabel, 'updateDownloading');
  assert.equal(dl.packageId, PKG);
  assert.equal(dl.version, VER);
  assert.equal(dl.startedAt, STARTED);
  assert.equal(dl.finishedAt, null);
  assert.equal(dl.error, null);
  assert.equal(updateStatusRow(dl).state, 'ok', '下载中不是异常：行状态 ok，但值是「正在下载」');
  assert.equal(updateStatusRow(dl).valueKey, 'updateDownloading');
  assert.equal(updateStatusRow(dl).detailKey, 'updateRef', '运行中行要显示在推的是哪个包');
  assert.deepEqual(updateStatusRow(dl).detailArgs, [`${PKG}@${VER}`]);

  const ver = projectUpdateStatus(
    answer({ inProgress: true, phase: 'verifying', packageId: PKG, version: VER, startedAt: STARTED }),
  );
  assert.equal(ver.state, 'running');
  assert.equal(ver.phaseLabel, 'updateVerifying');

  // applying：本仓库执行器**永不发出**（E-43 download-only），但若将来有真
  // apply 的执行器，桌面不能把它的相位读成 unknown（前向兼容是刻意的）。
  const applying = projectUpdateStatus(answer({ inProgress: true, phase: 'applying', packageId: PKG }));
  assert.equal(applying.state, 'running');
  assert.equal(applying.phaseLabel, 'updateApplying');

  // failed：原因保留（执行器把它留在进程内存里，终态后可读）。
  const failed = failedWithReason();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.phaseLabel, 'updateFailed');
  assert.equal(failed.error, '校验和不匹配：期望 aaaa，实际 bbbb');
  assert.equal(failed.finishedAt, FINISHED);
  const failedRow = updateStatusRow(failed);
  assert.equal(failedRow.state, 'bad', '失败必须显红');
  assert.equal(failedRow.valueKey, 'updateFailed');
  assert.equal(failedRow.detailKey, 'updateError', '失败必须展开原因（不只一个红点）');
  assert.deepEqual(failedRow.detailArgs, ['校验和不匹配：期望 aaaa，实际 bbbb']);
  // 渲染层 `t(key, ...args)` 只在值是函数/插值文案时才用 args —— 失败行的
  // zh/en 模板都带 {0}，所以包引用必须放进 args（否则放开失败那一行看不到是哪个包）。
  assert.deepEqual(failedRow.args, [`${PKG}@${VER}`], '失败行的包引用必须进 value 插值位');

  // idle：**未推送过** 与 **已下载待生效** 必须分得开（后者不是「已生效」）。
  const pristine = projectUpdateStatus(answer({ inProgress: false, phase: 'idle' }));
  assert.equal(pristine.state, 'idle');
  assert.equal(pristine.phaseLabel, 'updateIdle');
  assert.equal(pristine.packageId, null);
  assert.equal(updateStatusRow(pristine).state, 'ok');

  const downloaded = projectUpdateStatus(
    answer({
      inProgress: false,
      phase: 'idle',
      packageId: PKG,
      version: VER,
      startedAt: STARTED,
      finishedAt: FINISHED,
    }),
  );
  assert.equal(downloaded.state, 'idle');
  assert.equal(downloaded.phaseLabel, 'updateDownloaded', '下载完只到「已下载待生效」');
  const downloadedRow = updateStatusRow(downloaded);
  assert.equal(
    downloadedRow.state,
    'warn',
    '已下载但未生效必须是 warn：download-only 的执行器不会自己把包应用上去',
  );
  assert.equal(downloadedRow.valueKey, 'updateDownloaded');
  assert.deepEqual(downloadedRow.detailArgs, [`${PKG}@${VER}`]);

  // 旧版本执行器（只回 {inProgress}，协议 executorNodeOnly 里登记的合法旧形状）：
  // 不算坏形状；能表达「在推/没在推」，但**不得**编一个相位。
  const legacyRunning = projectUpdateStatus(answer({ inProgress: true }));
  assert.equal(legacyRunning.state, 'running');
  assert.equal(legacyRunning.phaseReported, false);
  assert.equal(legacyRunning.phaseLabel, null);
  const legacyRunningRow = updateStatusRow(legacyRunning);
  assert.equal(legacyRunningRow.state, 'ok');
  assert.equal(legacyRunningRow.valueKey, null);
  assert.equal(legacyRunningRow.detailKey, 'updateLegacyPhase', '旧版本要说明「未上报相位」');

  const legacyIdle = projectUpdateStatus(answer({ inProgress: false }));
  assert.equal(legacyIdle.state, 'idle');
  assert.equal(legacyIdle.phaseReported, false);
  assert.equal(updateStatusRow(legacyIdle).detailKey, 'updateLegacyPhase');

  // ── ② 坏形状 ⇒ unknown（且不许显示 0/绿）──────────────────────────────
  const badBodies: Array<[string, unknown]> = [
    ['inProgress 是字符串 "false"', { inProgress: 'false', phase: 'idle' }],
    ['缺 inProgress（只有相位）', { phase: 'failed', error: 'x' }],
    ['空对象', {}],
    ['数组', [{ inProgress: false, phase: 'idle' }]],
    ['null', null],
    ['字符串', '{"inProgress":false}'],
    ['未知相位字面量（大小写）', { inProgress: true, phase: 'APPLYING' }],
    ['未知相位字面量（别家口径）', { inProgress: false, phase: 'downloaded' }],
    // 矛盾：读到的不是自洽快照 ⇒ 宁可显式不可知。
    ['失败相位但 inProgress=true', { inProgress: true, phase: 'failed', error: 'x' }],
    ['idle 但 inProgress=true', { inProgress: true, phase: 'idle' }],
    ['verifying 但 inProgress=false', { inProgress: false, phase: 'verifying' }],
  ];
  for (const [label, body] of badBodies) {
    assertUnknown(projectUpdateStatus(answer(body as Record<string, unknown>)), `坏形状：${label}`, 'badShape');
  }

  // 非 200：拿到应答但没读到可信 body —— 也只是 unknown（不把 500 页当 failed 证据）。
  const http500 = projectUpdateStatus({ reached: true, ok: false, status: 500, body: { error: 'boom' } });
  assertUnknown(http500, 'HTTP 500', 'httpError');
  assert.equal(http500.httpStatus, 500);
  assert.equal(updateStatusRow(http500).detailKey, 'updateHttp');
  assert.deepEqual(updateStatusRow(http500).detailArgs, [500]);

  // 连不上（执行器没在跑 / 端口没配）：unknown ≠ idle。
  const unreachable = projectUpdateStatus({ reached: false, ok: false, error: 'ECONNREFUSED' });
  assertUnknown(unreachable, '连不上', 'unreachable');
  assert.equal(updateStatusRow(unreachable).detailKey, 'updateNoAnswer');

  // ── ③ 超时兜底：永不 settle 的 fetcher 必须在预算内收敛 ─────────────────
  const hangBudget = 40;
  const startedAtClock = Date.now();
  const timeoutStatus = await readExecutorUpdateStatus(
    () => new Promise<UpdateStatusFetchResult>(() => {}),
    hangBudget,
  );
  assert.equal(timeoutStatus.state, 'unknown', '超时不得冒充 idle/运行中');
  assert.equal(timeoutStatus.unknownReason, 'timeout');
  assert.equal(updateStatusRow(timeoutStatus).state, 'unknown');
  assert.equal(updateStatusRow(timeoutStatus).valueKey, null);
  assert.ok(
    Date.now() - startedAtClock < 1_000,
    '兜超时必须按预算返回，不得跟着一个不肯 settle 的 fetcher 一起吊住',
  );

  // 迟到 reject：race 已返回，迟到的拒绝不得变成 unhandledRejection（crash-guard 会弹崩框）。
  const lateRejections: unknown[] = [];
  const onLate = (reason: unknown) => lateRejections.push(reason);
  process.on('unhandledRejection', onLate);
  try {
    const lateStatus = await readExecutorUpdateStatus(
      () =>
        new Promise<UpdateStatusFetchResult>((_resolve, reject) => {
          setTimeout(() => reject(new Error('迟到的失败')), 60);
        }),
      20,
    );
    assert.equal(lateStatus.state, 'unknown');
    await new Promise<void>((r) => setTimeout(r, 120));
  } finally {
    process.off('unhandledRejection', onLate);
  }
  assert.deepEqual(lateRejections, [], '超时后 fetcher 的迟到 reject 不得漏成 unhandledRejection');

  // fetcher 同步抛：同样收敛成 unknown（读面永远有答案，不把异常漏给 IPC 层）。
  const thrown = await readExecutorUpdateStatus(() => {
    throw new Error('同步抛错');
  });
  assertUnknown(thrown, 'fetcher 抛错', 'unreachable');

  // 正常路径：注入的 fetcher 直接被采用（不是「永远 unknown」的空壳）。
  const live = await readExecutorUpdateStatus(
    async () =>
      answer({ inProgress: false, phase: 'idle', packageId: PKG, version: VER, finishedAt: FINISHED }),
    1_000,
  );
  assert.equal(live.state, 'idle');
  assert.equal(live.phaseLabel, 'updateDownloaded', '能读到时必须真的读到（判据不是永真的）');

  // ── ④ failed 展开原因（行 + 一行纯文本都要带）─────────────────────────
  const failedZh = describeUpdateLine(failed, 'zh');
  assert.ok(failedZh.includes('推送失败'), `失败行文案要说明是推送失败：${failedZh}`);
  assert.ok(failedZh.includes('校验和不匹配'), `失败行文案必须展开原因：${failedZh}`);
  assert.ok(failedZh.includes(`${PKG}@${VER}`), `失败行文案要说明是哪个包：${failedZh}`);
  const failedEn = describeUpdateLine(failed, 'en');
  assert.ok(failedEn.includes('Reason'), `en 文案也要展开原因：${failedEn}`);
  const unknownZh = describeUpdateLine(timeoutStatus, 'zh');
  assert.ok(
    !unknownZh.includes(EXECUTOR_UPDATE_TEXTS['health.value.updateIdle'].zh),
    `不可知的行不得显示「${EXECUTOR_UPDATE_TEXTS['health.value.updateIdle'].zh}」：${unknownZh}`,
  );
  assert.ok(unknownZh.includes('未响应'), `不可知行要说明未响应：${unknownZh}`);

  // 包引用：缺哪个用哪个，都没有 → null（不拼出 `undefined@undefined`）。
  assert.equal(updatePackageRef(downloaded), `${PKG}@${VER}`);
  assert.equal(updatePackageRef(pristine), null);
  assert.equal(
    updatePackageRef(projectUpdateStatus(answer({ inProgress: false, phase: 'idle', version: VER }))),
    VER,
  );

  // ── ⑤ 文案：zh/en 成对、占位符一致、无「已更新」类措辞 ──────────────────
  const keys = Object.keys(EXECUTOR_UPDATE_TEXTS);
  assert.ok(keys.length >= 13, `文案键数下限（防判据塌成空集合）：${keys.length}`);
  for (const key of keys) {
    const entry = EXECUTOR_UPDATE_TEXTS[key];
    assert.ok(entry.zh && entry.zh.trim() !== '', `${key}: 缺 zh`);
    assert.ok(entry.en && entry.en.trim() !== '', `${key}: 缺 en`);
    const placeholders = (s: string) => (s.match(/\{(\d+)\}/g) ?? []).sort();
    assert.deepEqual(
      placeholders(entry.zh),
      placeholders(entry.en),
      `${key}: zh/en 占位符必须一致（否则另一种语言会少一个参数位）`,
    );
    for (const text of [entry.zh, entry.en]) {
      for (const misleading of MISLEADING_UPDATE_TEXT) {
        assert.ok(
          !text.toLowerCase().includes(misleading.toLowerCase()),
          `${key}: 文案不得声称「${misleading}」（下载完不等于生效）：${text}`,
        );
      }
    }
  }
  // 成功终态的文案必须点明「没生效」：不能只写「已下载」。
  assert.ok(EXECUTOR_UPDATE_TEXTS['health.value.updateDownloaded'].zh.includes('待生效'));
  assert.ok(EXECUTOR_UPDATE_TEXTS['health.value.updateDownloaded'].en.includes('not in effect'));

  // 行里吐出的每个键都必须真的在文案表里（否则渲染层会画出键名本身）。
  const statuses = [pristine, dl, ver, applying, failed, downloaded, legacyRunning, legacyIdle, unreachable, timeoutStatus, http500];
  for (const status of statuses) {
    const row = updateStatusRow(status);
    if (row.valueKey) {
      assert.ok(
        EXECUTOR_UPDATE_TEXTS[`health.value.${row.valueKey}`],
        `行 valueKey ${row.valueKey} 不在文案表里（会渲染成键名）`,
      );
    }
    if (row.detailKey) {
      assert.ok(
        EXECUTOR_UPDATE_TEXTS[`health.detail.${row.detailKey}`],
        `行 detailKey ${row.detailKey} 不在文案表里（会渲染成键名）`,
      );
    }
    assert.ok(
      ['ok', 'warn', 'bad', 'unknown'].includes(row.state),
      `行状态取值必须落在 health-panel 的四态里：${row.state}`,
    );
    assert.ok(
      ['idle', 'running', 'failed', 'unknown'].includes(status.state),
      `状态取值必须落在四态里：${status.state}`,
    );
  }

  // 插值：缺参留空（不把 {1} 原样漏到界面上）。
  assert.equal(formatUpdateText('包 {0}', [PKG]), `包 ${PKG}`);
  assert.equal(formatUpdateText('{0} / {1}', [PKG]), PKG + ' / ');

  // ── ⑥ 结构钉子：本模块不得把 electron / http 拖进纯 node 判据 ───────────
  // 只在仓库内布局（dist-selftest/../src/main）下判：把本文件编到别处的临时产物
  // 不该因为找不到源码而假红——那会让「临时目录里验证一次」变成不可用的动作。
  const selfPath = path.join(__dirname, '..', 'src', 'main', 'executor-update-status.ts');
  if (fs.existsSync(selfPath)) {
    const self = fs.readFileSync(selfPath, 'utf-8');
    assert.ok(!/from\s+'electron'|require\('electron'\)/.test(self), '本模块不得 import electron（selftest 要裸 node 跑）');
    assert.ok(!/from\s+'node:http'|require\('http'\)|from\s+'http'/.test(self), '回环调用由调用方注入，本模块不得自己发 HTTP');
  }
  // 默认读超时与 ipc-handlers 消费本地路由的 5s 同档（两处漂开会让一行面板卡的时长不一致）。
  assert.equal(UPDATE_STATUS_TIMEOUT_MS, 5_000);

  console.log(
    '[selftest] executor-update-status: OK (相位投影 / 坏形状-超时-非200 ⇒ unknown / failed 展开原因 / zh-en 文案与诚实措辞)',
  );
}

main().catch((err: unknown) => {
  // 失败必须让进程退出码非 0（npm run test:main 靠它判红）。
  console.error(err);
  process.exitCode = 1;
});
