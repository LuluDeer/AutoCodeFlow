#!/usr/bin/env node
/**
 * INNOV-2 工作站情景自动化剧本启动器自检：
 *   ① 4 套内置高价值工程情景剧本结构 + 零 OA + FIPS 180-4 SHA-256 验证
 *   ② 自定义剧本 CRUD、20 条上限淘汰与 localStorage / JSON 损坏容错
 *   ③ 纯状态机 reducePlaybookRunState：成功、失败、重试失败步、一键中止与竞态防护
 *   ④ 异步执行编排器 executePlaybookRun：桥接回调、失败续跑、AbortController 瞬时中止
 *   ⑤ WorkstationPlaybookLauncher.tsx 设计系统守卫（零 antd / 零 transition-all / reduced-motion）与渲染冒烟
 *
 * 运行：node src/renderer/workstation-playbooks.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (got, want, msg) => {
  checks += 1;
  assert.deepEqual(got, want, msg);
};

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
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
    throw new Error(`workstation-playbooks selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function makeFakeStorage(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    raw(key) {
      return store.get(key);
    },
  };
}

const playbooksMod = loadTs('./utils/workstation-playbooks.ts');
const {
  BUILTIN_WORKSTATION_PLAYBOOKS,
  BUILTIN_PLAYBOOK_IDS,
  MAX_CUSTOM_PLAYBOOKS,
  MAX_PLAYBOOK_STEPS,
  WORKSTATION_PLAYBOOKS_STORAGE_KEY,
  computeSha256Hex,
  parseCustomPlaybooksJson,
  loadCustomPlaybooks,
  saveCustomPlaybooks,
  listAllPlaybooks,
  createCustomPlaybook,
  deleteCustomPlaybook,
  addCustomPlaybookToStorage,
  removeCustomPlaybookFromStorage,
  createInitialPlaybookRunState,
  reducePlaybookRunState,
  executePlaybookRun,
} = playbooksMod;

/* ============================================================================
 * ① 4 套内置情景剧本结构校验与 SHA-256 校验向量
 * ========================================================================== */
eq(BUILTIN_WORKSTATION_PLAYBOOKS.length, 4, '内置剧本数量必须为 4 套');
eq(
  BUILTIN_WORKSTATION_PLAYBOOKS.map((p) => p.id),
  ['morning-oncall', 'pre-release-gate', 'incident-warroom', 'eod-handover'],
  '4 套内置剧本 ID 与顺序固定',
);
eq(BUILTIN_PLAYBOOK_IDS.size, 4, 'BUILTIN_PLAYBOOK_IDS 含 4 个 ID');

for (const pb of BUILTIN_WORKSTATION_PLAYBOOKS) {
  ok(pb.builtin === true, `${pb.id} 必须标记 builtin=true`);
  ok(pb.title.length > 0 && pb.subtitle.length > 0 && pb.description.length > 0, `${pb.id} 基础文案完整`);
  ok(pb.tags.length >= 2, `${pb.id} 至少带 2 个工程标签`);
  eq(pb.steps.length, 3, `${pb.id} 固定包含 3 个标准编排步骤`);
  const stepIds = new Set(pb.steps.map((s) => s.id));
  eq(stepIds.size, pb.steps.length, `${pb.id} 步骤 ID 唯一`);
  for (const step of pb.steps) {
    ok(step.label.length > 0 && step.description.length > 0, `${pb.id}/${step.id} 步骤文案完整`);
    ok(step.actionKey.includes('.'), `${pb.id}/${step.id} actionKey 使用分段命名`);
  }
}

// 逐剧本核对核心工程步骤
const byId = Object.fromEntries(BUILTIN_WORKSTATION_PLAYBOOKS.map((p) => [p.id, p]));
ok(byId['morning-oncall'].steps[0].label.includes('24h'), '晨间巡检第 1 步覆盖 24h 运维简报');
ok(byId['morning-oncall'].steps[1].label.includes('审批'), '晨间巡检第 2 步覆盖待审批队列');
ok(byId['morning-oncall'].steps[2].label.includes('本地执行器'), '晨间巡检第 3 步覆盖本地执行器健康');

ok(byId['pre-release-gate'].steps[0].label.includes('SOP'), '发布前门禁第 1 步覆盖 SOP 静态校验');
ok(byId['pre-release-gate'].steps[1].label.includes('数字员工'), '发布前门禁第 2 步覆盖数字员工发布前体检');
ok(byId['pre-release-gate'].steps[2].label.includes('失败'), '发布前门禁第 3 步覆盖近期失败任务对照');

ok(byId['incident-warroom'].steps[0].label.includes('Kill-Switch'), '故障应急第 1 步覆盖 Kill-Switch 状态');
ok(byId['incident-warroom'].steps[1].label.includes('归因'), '故障应急第 2 步覆盖失败执行归因');
ok(byId['incident-warroom'].steps[2].label.includes('数字员工'), '故障应急第 3 步覆盖排障数字员工');

ok(byId['eod-handover'].steps[0].label.includes('交付物'), '交班收尾第 1 步覆盖今日交付物清单');
ok(byId['eod-handover'].steps[1].label.includes('会话'), '交班收尾第 2 步覆盖活跃挂起会话');
ok(byId['eod-handover'].steps[2].label.includes('SHA-256'), '交班收尾第 3 步覆盖 SHA-256 交接单');

// 零 OA 文案检查
const builtinCorpus = JSON.stringify(BUILTIN_WORKSTATION_PLAYBOOKS);
for (const oaWord of ['请假', '报销', '考勤', '打卡', '薪资', '绩效']) {
  ok(!builtinCorpus.includes(oaWord), `内置剧本禁止出现 OA 词汇: ${oaWord}`);
}

// FIPS 180-4 SHA-256 标准向量验证
eq(
  computeSha256Hex('abc'),
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  'SHA-256("abc") 命中 FIPS 180-4 向量',
);
eq(
  computeSha256Hex(''),
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'SHA-256("") 命中 FIPS 180-4 向量',
);

/* ============================================================================
 * ② 自定义剧本 CRUD、20 条上限与 JSON / localStorage 容错
 * ========================================================================== */
eq(MAX_CUSTOM_PLAYBOOKS, 20, '自定义剧本上限为 20 条');

// JSON 容错：坏 JSON / 非数组 / 脏行 / 内置 ID 碰撞 / 重复 ID
eq(parseCustomPlaybooksJson(null), [], 'null 返回 []');
eq(parseCustomPlaybooksJson(''), [], '空字符串返回 []');
eq(parseCustomPlaybooksJson('{broken-json'), [], '损坏 JSON 返回 []');
eq(parseCustomPlaybooksJson('{"not":"array"}'), [], '非数组 JSON 返回 []');
eq(parseCustomPlaybooksJson('12345'), [], '数字 JSON 返回 []');

const dirtyPayload = JSON.stringify([
  null,
  'bad-row',
  { id: 'morning-oncall', title: '企图覆盖内置', steps: [{ label: 'step' }] },
  { id: 'no-steps', title: '空步骤', steps: [] },
  { id: 'blank-title', title: '   ', steps: [{ label: 'step' }] },
  {
    id: 'my-smoke',
    title: '灰度冒烟巡检',
    builtin: true, // 即便持久化脏数据写 true，解析后仍强制为 false
    steps: [
      { label: '检查本地节点', target: 'local-executor', actionKey: 'local.ping' },
      { label: '   ' }, // 空步骤自动过滤
    ],
  },
  {
    id: 'my-smoke', // 重复 ID 自动去重
    title: '重复条目应忽略',
    steps: [{ label: 'dup' }],
  },
]);
const parsedCustom = parseCustomPlaybooksJson(dirtyPayload);
eq(parsedCustom.length, 1, '混合脏 JSON 仅保留 1 条合法自定义剧本');
eq(parsedCustom[0].id, 'my-smoke', '合法 ID 保留');
eq(parsedCustom[0].builtin, false, '自定义剧本强制 builtin=false');
eq(parsedCustom[0].steps.length, 1, '空 label 步骤已过滤');

// createCustomPlaybook 输入校验
{
  const r1 = createCustomPlaybook([], { title: '   ', steps: [{ label: 'a' }] }, 1000);
  eq(r1.created, null, '空标题拒绝创建');
  eq(r1.error, 'empty-title', '返回 empty-title');

  const r2 = createCustomPlaybook([], { title: '有效标题', steps: [{ label: '  ' }] }, 1000);
  eq(r2.created, null, '无有效步骤拒绝创建');
  eq(r2.error, 'empty-steps', '返回 empty-steps');

  const r3 = createCustomPlaybook([], {
    id: 'incident-warroom',
    title: '冲突测试',
    steps: [{ label: 'a' }],
  }, 1000);
  eq(r3.created, null, '保留内置 ID 拒绝创建');
  eq(r3.error, 'reserved-id', '返回 reserved-id');

  // 步骤上限 MAX_PLAYBOOK_STEPS 裁剪
  const manySteps = Array.from({ length: 12 }, (_, i) => ({ label: `步骤 ${i + 1}` }));
  const r4 = createCustomPlaybook([], { title: '多步裁剪', steps: manySteps }, 2000);
  ok(r4.created !== null, '超长步骤列表可创建并自动裁剪');
  eq(r4.created.steps.length, MAX_PLAYBOOK_STEPS, '步骤数裁剪至上限 8');
}

// 20 条上限与最旧淘汰
{
  let list = [];
  for (let i = 1; i <= 25; i += 1) {
    const res = createCustomPlaybook(
      list,
      {
        id: `custom-item-${i}`,
        title: `自定义巡检 ${i}`,
        steps: [{ label: `检查 ${i}`, target: 'local-executor' }],
      },
      10_000 + i,
    );
    ok(res.created !== null, `第 ${i} 条创建成功`);
    if (i <= 20) {
      eq(res.evictedId, undefined, `第 ${i} 条未触发淘汰`);
    } else {
      eq(res.evictedId, `custom-item-${i - 20}`, `第 ${i} 条准确淘汰最旧 custom-item-${i - 20}`);
    }
    list = res.playbooks;
  }
  eq(list.length, 20, '连续写入 25 条后严格维持 20 条上限');
  eq(list[0].id, 'custom-item-25', '最新创建的排在首位');
  eq(list[19].id, 'custom-item-6', '最旧保留第 6 条');
}

// deleteCustomPlaybook 与持久化 CRUD 闭环
{
  const fakeStorage = makeFakeStorage();
  const addRes = addCustomPlaybookToStorage(
    {
      id: 'night-check',
      title: '夜间回归巡检',
      category: 'oncall',
      steps: [
        { label: '拉取异常指标', target: 'ops-briefing', actionKey: 'ops.night.metrics' },
        { label: '检查本地队列', target: 'local-executor', actionKey: 'local.queue.check' },
      ],
    },
    { storage: fakeStorage, now: 50_000 },
  );
  ok(addRes.created !== null, 'storage 新增自定义剧本成功');
  ok(typeof fakeStorage.raw(WORKSTATION_PLAYBOOKS_STORAGE_KEY) === 'string', '落盘 JSON 字符串');

  const reloaded = loadCustomPlaybooks(fakeStorage);
  eq(reloaded.length, 1, '从 storage 重载得到 1 条');
  eq(reloaded[0].id, 'night-check', '重载 ID 一致');

  const combined = listAllPlaybooks(reloaded);
  eq(combined.length, 5, 'listAllPlaybooks 返回 4 内置 + 1 自定义');
  eq(combined[4].id, 'night-check', '自定义剧本排在内置剧本之后');

  // 删除内置受保护
  const delBuiltin = deleteCustomPlaybook(reloaded, 'morning-oncall');
  eq(delBuiltin.deleted, false, '内置剧本不可删除');
  eq(delBuiltin.error, 'builtin-protected', '返回 builtin-protected');

  // 删除自定义成功并同步 storage
  const delCustom = removeCustomPlaybookFromStorage('night-check', { storage: fakeStorage });
  eq(delCustom.deleted, true, '自定义剧本删除成功');
  eq(loadCustomPlaybooks(fakeStorage).length, 0, '删除后 storage 为空列表');

  // 再次删除不存在条目
  const delMissing = removeCustomPlaybookFromStorage('night-check', { storage: fakeStorage });
  eq(delMissing.deleted, false, '重复删除返回 deleted=false');
  eq(delMissing.error, 'not-found', '返回 not-found');
}

// storage 异常容错（SecurityError / QuotaExceededError）及 window.localStorage 默认回退
{
  const brokenStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  eq(loadCustomPlaybooks(brokenStorage), [], 'getItem 异常静默回落 []');
  const saved = saveCustomPlaybooks(
    [{ id: 'x', title: 'T', subtitle: 'S', description: 'D', category: 'custom', builtin: false, estimatedDuration: '5s', tags: ['t'], steps: [{ id: 's1', label: 'L', description: 'D', target: 'local-executor', actionKey: 'a.b' }] }],
    brokenStorage,
  );
  eq(saved.length, 1, 'setItem 异常不抛错且返回清洗后的列表');

  const prevWindow = globalThis.window;
  try {
    const winStore = makeFakeStorage({ [WORKSTATION_PLAYBOOKS_STORAGE_KEY]: '{not-valid' });
    globalThis.window = { localStorage: winStore };
    eq(loadCustomPlaybooks(), [], 'window.localStorage 损坏 JSON 静默回落 []');
    addCustomPlaybookToStorage({ title: '默认存储测试', steps: [{ label: '步 1' }] }, { now: 60_000 });
    eq(loadCustomPlaybooks().length, 1, 'window.localStorage 默认路径读写正常');
  } finally {
    globalThis.window = prevWindow;
  }
}

/* ============================================================================
 * ③ 纯状态机 reducePlaybookRunState：成功 / 失败 / 重试 / 中止 / 竞态保护
 * ========================================================================== */
const samplePlaybook = byId['morning-oncall'];

// 3a. 全流程成功流转 pending → running → succeeded
{
  const s0 = createInitialPlaybookRunState(samplePlaybook, 'run-1');
  eq(s0.status, 'idle', '初始状态为 idle');
  eq(s0.activeStepIndex, -1, '初始无活跃步骤');
  eq(s0.steps.map((s) => s.status), ['pending', 'pending', 'pending'], '所有步骤初始为 pending');

  const s1 = reducePlaybookRunState(s0, { type: 'START_RUN', runId: 'run-1', now: 1000 });
  eq(s1.status, 'running', 'START_RUN 进入 running');
  eq(s1.activeStepIndex, 0, 'START_RUN 指向第 0 步');
  // 不可变断言
  eq(s0.status, 'idle', '原状态 s0 未被原地修改');

  const s2 = reducePlaybookRunState(s1, { type: 'STEP_START', stepId: 'pull-24h-briefing', now: 1010 });
  eq(s2.steps[0].status, 'running', '步骤 1 进入 running');
  eq(s2.steps[0].attempt, 1, '步骤 1 attempt=1');

  const s3 = reducePlaybookRunState(s2, {
    type: 'STEP_SUCCEED',
    stepId: 'pull-24h-briefing',
    now: 1110,
    summary: '24h 成功率 99.4%',
  });
  eq(s3.steps[0].status, 'succeeded', '步骤 1 进入 succeeded');
  eq(s3.steps[0].durationMs, 100, '步骤 1 耗时 100ms');
  eq(s3.steps[0].summary, '24h 成功率 99.4%', '步骤 1 摘要记录');
  eq(s3.status, 'running', '仍有未完成步骤，整体维持 running');
  eq(s3.activeStepIndex, 1, '活跃步骤推进到 1');

  let cur = reducePlaybookRunState(s3, { type: 'STEP_START', stepId: 'check-approval-queue', now: 1120 });
  cur = reducePlaybookRunState(cur, { type: 'STEP_SUCCEED', stepId: 'check-approval-queue', now: 1200, summary: '0 阻塞' });
  cur = reducePlaybookRunState(cur, { type: 'STEP_START', stepId: 'check-local-executor', now: 1210 });
  cur = reducePlaybookRunState(cur, { type: 'STEP_SUCCEED', stepId: 'check-local-executor', now: 1260, summary: '在线 12ms' });

  eq(cur.status, 'succeeded', '全部步骤成功后整体进入 succeeded');
  eq(cur.finishedAt, 1260, '记录结束时间');
  eq(cur.activeStepIndex, -1, '完成后 activeStepIndex=-1');
  eq(cur.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded'], '全部步骤为 succeeded');
}

// 3b. 失败 + 重试失败步流转
{
  let st = createInitialPlaybookRunState(samplePlaybook, 'run-fail');
  st = reducePlaybookRunState(st, { type: 'START_RUN', runId: 'run-fail', now: 2000 });
  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'pull-24h-briefing', now: 2000 });
  st = reducePlaybookRunState(st, { type: 'STEP_SUCCEED', stepId: 'pull-24h-briefing', now: 2050, summary: 'OK' });
  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'check-approval-queue', now: 2060 });
  st = reducePlaybookRunState(st, {
    type: 'STEP_FAIL',
    stepId: 'check-approval-queue',
    now: 2160,
    error: '审批接口超时 (504)',
  });

  eq(st.status, 'failed', '步骤 2 失败后整体进入 failed');
  eq(st.steps.map((s) => s.status), ['succeeded', 'failed', 'pending'], '步骤 1 保留 succeeded、步骤 2 failed、步骤 3 保持 pending');
  eq(st.steps[1].error, '审批接口超时 (504)', '记录失败原因');
  eq(st.steps[1].durationMs, 100, '记录失败步耗时');

  // 重试步骤 2：failed → pending（保留 attempt=1），再 STEP_START → running（attempt=2）
  st = reducePlaybookRunState(st, { type: 'RETRY_STEP', stepId: 'check-approval-queue', now: 2200 });
  eq(st.status, 'running', 'RETRY_STEP 恢复 running');
  eq(st.steps[1].status, 'pending', '步骤 2 重置为 pending');
  eq(st.steps[1].attempt, 1, '保留历史 attempt 计数');
  eq(st.steps[1].error, undefined, '清除旧错误信息');

  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'check-approval-queue', now: 2210 });
  eq(st.steps[1].status, 'running', '步骤 2 重试进入 running');
  eq(st.steps[1].attempt, 2, '重试后 attempt 递增为 2');

  st = reducePlaybookRunState(st, { type: 'STEP_SUCCEED', stepId: 'check-approval-queue', now: 2260, summary: '重试通过' });
  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'check-local-executor', now: 2270 });
  st = reducePlaybookRunState(st, { type: 'STEP_SUCCEED', stepId: 'check-local-executor', now: 2300, summary: '在线' });
  eq(st.status, 'succeeded', '重试并续跑完成后整体 succeeded');
}

// 3c. 一键中止 + 中止后迟到事件免疫
{
  let st = createInitialPlaybookRunState(samplePlaybook, 'run-abort');
  st = reducePlaybookRunState(st, { type: 'START_RUN', runId: 'run-abort', now: 3000 });
  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'pull-24h-briefing', now: 3000 });
  st = reducePlaybookRunState(st, { type: 'STEP_SUCCEED', stepId: 'pull-24h-briefing', now: 3040, summary: '已拉取' });
  st = reducePlaybookRunState(st, { type: 'STEP_START', stepId: 'check-approval-queue', now: 3050 });
  st = reducePlaybookRunState(st, { type: 'ABORT_RUN', now: 3100, reason: '值班员手动中止' });

  eq(st.status, 'aborted', 'ABORT_RUN 进入 aborted');
  eq(st.abortRequested, true, 'abortRequested=true');
  eq(st.activeStepIndex, -1, 'activeStepIndex=-1');
  eq(st.steps.map((s) => s.status), ['succeeded', 'aborted', 'aborted'], '已完成保留、进行中与未执行均转为 aborted');
  eq(st.steps[0].summary, '已拉取', '已完成步骤摘要不受中止破坏');
  eq(st.steps[1].summary, '值班员手动中止', '中止原因写入步骤摘要');

  // 竞态防护：中止后收到迟到的 STEP_SUCCEED / STEP_FAIL / STEP_START 必须忽略
  const afterLateSucceed = reducePlaybookRunState(st, {
    type: 'STEP_SUCCEED',
    stepId: 'check-approval-queue',
    now: 3200,
    summary: '迟到结果',
  });
  ok(afterLateSucceed === st, '中止后迟到 STEP_SUCCEED 返回原状态引用');
  const afterLateFail = reducePlaybookRunState(st, {
    type: 'STEP_FAIL',
    stepId: 'check-approval-queue',
    now: 3200,
    error: '迟到错误',
  });
  ok(afterLateFail === st, '中止后迟到 STEP_FAIL 返回原状态引用');
  const afterLateStart = reducePlaybookRunState(st, {
    type: 'STEP_START',
    stepId: 'check-local-executor',
    now: 3200,
  });
  ok(afterLateStart === st, '中止后迟到 STEP_START 返回原状态引用');

  // RESET_RUN 回到 idle
  const reset = reducePlaybookRunState(st, { type: 'RESET_RUN' });
  eq(reset.status, 'idle', 'RESET_RUN 回到 idle');
  eq(reset.steps.map((s) => s.status), ['pending', 'pending', 'pending'], 'RESET_RUN 全部步骤回 pending');
}

/* ============================================================================
 * ④ 异步执行编排器 executePlaybookRun：默认 SHA-256 / 失败重试 / 瞬时中止
 * ========================================================================== */
// 4a. eod-handover 默认运行生成真实 SHA-256 摘要
{
  const handover = byId['eod-handover'];
  const snapshots = [];
  const finalState = await executePlaybookRun({
    playbook: handover,
    defaultStepDelayMs: 0,
    onStateChange: (s) => snapshots.push(s.status),
  });
  eq(finalState.status, 'succeeded', '交班剧本默认编排运行成功');
  ok(snapshots.includes('running') && snapshots[snapshots.length - 1] === 'succeeded', '触发完整状态变更序列');
  ok(
    /SHA-256 值班交接单已生成 · [0-9a-f]{16}…/.test(finalState.steps[2].summary ?? ''),
    '交班第 3 步输出真实 SHA-256 十六进制摘要',
  );
}

// 4b. 自定义 onRunStep 失败后通过 startFromStepId 重试续跑
{
  const gate = byId['pre-release-gate'];
  const calls = [];
  let failOnce = true;
  const stepRunner = async (step, ctx) => {
    calls.push(`${step.id}#${ctx.attempt}`);
    if (step.id === 'employee-precheck' && failOnce) {
      failOnce = false;
      return { ok: false, summary: '数字员工体检返回告警', error: 'staging 环境变量缺失' };
    }
    return { ok: true, summary: `通过 (${step.actionKey})` };
  };

  const failedState = await executePlaybookRun({
    playbook: gate,
    runStep: stepRunner,
  });
  eq(failedState.status, 'failed', '第 2 步失败时中止后续步骤');
  eq(failedState.steps.map((s) => s.status), ['succeeded', 'failed', 'pending'], '仅前 2 步执行');
  eq(calls, ['sop-static-check#1', 'employee-precheck#1'], '第 3 步未提前触发');

  const recoveredState = await executePlaybookRun({
    playbook: gate,
    initialState: failedState,
    startFromStepId: 'employee-precheck',
    runStep: stepRunner,
  });
  eq(recoveredState.status, 'succeeded', '重试失败步后自动续跑剩余步骤并成功');
  eq(recoveredState.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded'], '全部步骤 succeeded');
  eq(
    calls,
    ['sop-static-check#1', 'employee-precheck#1', 'employee-precheck#2', 'compare-recent-failures#1'],
    '跳过已成功步骤 1、重试步骤 2 (attempt=2) 并续跑步骤 3',
  );
}

// 4c. AbortController 在慢步骤执行中一键中止
{
  const warroom = byId['incident-warroom'];
  const ac = new AbortController();
  let observedAborted = false;

  const abortedState = await executePlaybookRun({
    playbook: warroom,
    signal: ac.signal,
    runStep: async (step) => {
      if (step.id === 'verify-kill-switch') {
        return { ok: true, summary: 'Kill-Switch 处于待命态' };
      }
      if (step.id === 'extract-failure-attribution') {
        setTimeout(() => ac.abort(), 15);
        // 故意永不 resolve，验证 executePlaybookRun 瞬时响应 abort 而不挂起
        await new Promise(() => {});
      }
      return { ok: true, summary: '不应执行到此处' };
    },
    onStateChange: (s) => {
      if (s.status === 'aborted') observedAborted = true;
    },
  });

  ok(observedAborted, 'onStateChange 实时收到 aborted 状态');
  eq(abortedState.status, 'aborted', '异步执行被 AbortController 中止');
  eq(abortedState.steps.map((s) => s.status), ['succeeded', 'aborted', 'aborted'], '第 1 步保留、第 2/3 步 aborted');
}

/* ============================================================================
 * ⑤ WorkstationPlaybookLauncher.tsx 设计系统守卫与无 DOM 渲染冒烟
 * ========================================================================== */
const componentPath = resolve(here, './components/WorkstationPlaybookLauncher.tsx');
const componentSrc = readFileSync(componentPath, 'utf8');

ok(!/from\s+['"](?:antd|@ant-design\/)/.test(componentSrc), '组件零 antd / @ant-design 导入');
ok(!/transition\s*:\s*all\b|transition-all\b/.test(componentSrc), '组件严禁出现 transition: all / transition-all');
ok(componentSrc.includes('prefersReducedMotion'), '组件显式读取 prefersReducedMotion');
ok(componentSrc.includes('motion-reduce:'), '组件带 motion-reduce 降级类');
ok(componentSrc.includes('onRunStep'), '组件暴露可选 onRunStep 桥接回调');

// 最小 React runner 渲染冒烟：确认 4 张情景卡片与点击展开的执行轨迹均正确产出
function makeReactRunner() {
  const hooks = [];
  let cursor = 0;
  let effects = [];
  const React = {
    __esModule: true,
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== true);
      if (typeof type === 'function') {
        return type({ ...(props || {}), children: flat.length <= 1 ? flat[0] : flat });
      }
      return { type: String(type), props: props || {}, children: flat };
    },
    useState(init) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init;
      return [
        hooks[i],
        (next) => {
          hooks[i] = typeof next === 'function' ? next(hooks[i]) : next;
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: init };
      return hooks[i];
    },
    useMemo(fn) {
      const i = cursor++;
      hooks[i] = fn();
      return hooks[i];
    },
    useCallback(fn) {
      const i = cursor++;
      hooks[i] = fn;
      return fn;
    },
    useEffect(fn) {
      const i = cursor++;
      effects.push({ i, fn });
    },
  };
  React.default = React;
  function render(Comp, props) {
    cursor = 0;
    effects = [];
    const tree = Comp(props);
    for (const eff of effects) {
      if (typeof hooks[eff.i]?.cleanup === 'function') hooks[eff.i].cleanup();
      const clean = eff.fn();
      hooks[eff.i] = { cleanup: typeof clean === 'function' ? clean : null };
    }
    return tree;
  }
  function unmount() {
    for (const h of hooks) {
      if (h && typeof h.cleanup === 'function') h.cleanup();
    }
  }
  return { React, render, unmount };
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectNodes(child, pred, out);
  }
  return out;
}

{
  const runner = makeReactRunner();
  const lucideStub = new Proxy(
    {},
    {
      get: (_t, name) => (props) =>
        runner.React.createElement('svg', { 'data-icon': String(name), ...props }),
    },
  );
  const uiStub = {
    cn: (...parts) => parts.flat(Infinity).filter(Boolean).join(' '),
    Badge: (p) => runner.React.createElement('span', { 'data-slot': 'badge', ...p }, p.children),
    Button: (p) => runner.React.createElement('button', { 'data-slot': 'button', ...p }, p.children),
    Card: (p) => runner.React.createElement('div', { 'data-slot': 'card', ...p }, p.children),
    Field: (p) => runner.React.createElement('div', { 'data-slot': 'field' }, p.children),
    Input: (p) => runner.React.createElement('input', p),
    NativeSelect: (p) => runner.React.createElement('select', p, p.children),
    SectionHeader: (p) =>
      runner.React.createElement('header', { 'data-slot': 'section-header' }, p.title, p.actions),
    Separator: () => runner.React.createElement('hr', { 'data-slot': 'separator' }),
    StatusDot: (p) =>
      runner.React.createElement('span', {
        'data-slot': 'status-dot',
        'data-tone': p.tone,
        'data-pulse': String(Boolean(p.pulse)),
      }),
  };

  const launcherMod = loadTs('./components/WorkstationPlaybookLauncher.tsx', {
    react: runner.React,
    'lucide-react': lucideStub,
    '../ui': uiStub,
    '../utils/scroll-reduced': { prefersReducedMotion: () => true },
    '../utils/workstation-playbooks': playbooksMod,
  });

  const storage = makeFakeStorage();
  const tree1 = runner.render(launcherMod.WorkstationPlaybookLauncher, { storage });
  const cards = collectNodes(tree1, (n) => n.props?.['data-slot'] === 'playbook-card');
  eq(cards.length, 4, '初始渲染 4 张内置情景剧本卡片');
  eq(
    collectNodes(tree1, (n) => n.props?.['data-slot'] === 'playbook-trace-panel').length,
    0,
    '未选中卡片时默认收起执行轨迹面板',
  );

  // 点击第一张卡片的展开 button
  const firstCardTrigger = collectNodes(
    cards[0],
    (n) => n.type === 'button' && n.props?.['aria-expanded'] === false,
  )[0];
  ok(Boolean(firstCardTrigger), '每张卡片具备独立非嵌套的 aria-expanded 展开按钮');
  firstCardTrigger.props.onClick();

  const tree2 = runner.render(launcherMod.WorkstationPlaybookLauncher, { storage });
  const tracePanels = collectNodes(tree2, (n) => n.props?.['data-slot'] === 'playbook-trace-panel');
  eq(tracePanels.length, 1, '点击卡片立即展开步进执行轨迹面板');
  const stepRows = collectNodes(tracePanels[0], (n) => n.props?.['data-slot'] === 'playbook-step-row');
  eq(stepRows.length, 3, '展开轨迹面板展示该剧本的全部 3 个步骤');

  // reduced-motion 下所有 StatusDot pulse 必须为 false
  const dots = collectNodes(tree2, (n) => n.props?.['data-slot'] === 'status-dot');
  ok(dots.length > 0 && dots.every((d) => d.props['data-pulse'] === 'false'), 'prefers-reduced-motion 下关闭脉冲动画');

  runner.unmount();
}

console.log(`workstation-playbooks.selftest.mjs: PASS (${checks} checks)`);
