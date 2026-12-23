/**
 * 数字员工模块渲染层自检（ADR-054 一期，node 直接运行）。
 *
 * 覆盖：① model.ts 归一纯函数对后端 DTO 形状的映射与坏形状拒绝；
 * ② zh/en 文案键位严格一致；③ 组件护栏（非 active 不发请求、
 * 不暴露 approvalKey/scope 技术术语给业务用户、Enter 发送）。
 * 不跑 tsc/vite：TypeScript transpileModule 逐文件求值（同 personal-node-ui 口径）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const model = loadTsModule(resolve(here, 'model.ts'));
const texts = loadTsModule(resolve(here, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('zh/en 文案键位严格一致', () => {
  const zh = Object.keys(texts.EMPLOYEE_TEXTS.zh).sort();
  const en = Object.keys(texts.EMPLOYEE_TEXTS.en).sort();
  check(zh.length === en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
  for (const key of zh) check(en.includes(key), `en 缺少键 ${key}`);
});

test('工位行归一：字段对齐 EmployeeDeskItemDto', () => {
  const page = model.normalizePaged(
    {
      data: [
        {
          employeeId: 'e1',
          name: '小安',
          title: '客服专员',
          avatar: null,
          currentVersion: { id: 'v1', version: 3, publishedAt: null },
          grant: { id: 'g1', expiresAt: null },
          capabilities: [{ key: 'sop.run', label: '运行 SOP' }],
          threadCount: 2,
          lastActiveAt: null,
          remainingDailyRuns: 5,
          favorite: true,
        },
        { name: '缺 id 行应丢弃' },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    },
    model.normalizeEmployee,
  );
  check(page.items.length === 1, '坏行未丢弃');
  const e = page.items[0];
  check(e.version === 3 && e.remainingDailyRuns === 5 && e.favorite === true, '字段映射错');
  check(e.capabilities[0].label === '运行 SOP', '能力 label 错');
  check(e.avatar === null, 'avatar 字段应保留（null）');
});

test('坏信封返回 null，不伪造空列表', () => {
  check(model.normalizePaged(null, model.normalizeEmployee) === null, 'null 应拒绝');
  check(model.normalizePaged({ items: [] }, model.normalizeEmployee) === null, '错信封应拒绝');
  check(model.normalizeSessionDetail({ steps: [] }) === null, '缺 session 应拒绝');
  check(model.normalizePendingApprovals({ data: [] }) === null, '待审批错信封应拒绝');
});

test('目录 grantState 三态与申请状态归一', () => {
  const dir = model.normalizeDirectoryEmployee({
    employeeId: 'e2',
    name: '小贝',
    title: null,
    currentVersion: { id: 'v2', version: 1, publishedAt: null },
    capabilities: [],
    grantState: 'pending',
    pendingRequestId: 'r1',
    favorite: false,
  });
  check(dir.grantState === 'pending' && dir.pendingRequestId === 'r1', 'grantState 错');
  const req = model.normalizeAccessRequest({
    id: 'r1',
    employeeId: 'e2',
    employeeName: '小贝',
    status: 'weird',
    reason: null,
    requestedAt: null,
    decidedAt: null,
    decisionNote: null,
  });
  check(req.status === 'pending', '未知申请状态应回落 pending');
});

test('会话详情归一：steps 按 seq 排序、toolCalls 保留耗时', () => {
  const detail = model.normalizeSessionDetail({
    session: { id: 's1', status: 'running', title: '查单', summary: null, errorMessage: null, waitingFor: null },
    steps: [
      { id: 'b', seq: 2, role: 'assistant', content: '好的', summary: null, createdAt: null },
      { id: 'a', seq: 1, role: 'user', content: '查一下', summary: null, createdAt: null },
    ],
    toolCalls: [
      { id: 't1', toolName: 'task.query', status: 'succeeded', errorMessage: null, durationMs: 1200, createdAt: null },
    ],
    children: [],
  });
  check(detail.steps[0].id === 'a' && detail.steps[1].id === 'b', 'steps 未排序');
  check(detail.toolCalls[0].durationMs === 1200, 'durationMs 丢失');
});

test('待审批按会话过滤', () => {
  const items = model.normalizePendingApprovals(
    {
      items: [
        { approvalKey: 'k1', sessionId: 's1', sessionTitle: null, toolName: 'a', reason: null, preview: null, createdAt: null },
        { approvalKey: 'k2', sessionId: 's2', sessionTitle: null, toolName: 'b', reason: null, preview: null, createdAt: null },
      ],
      total: 2,
    },
    's1',
  );
  check(items.length === 1 && items[0].approvalKey === 'k1', '会话过滤错');
});

test('轮询判据：active 且非终态才轮询', () => {
  check(model.shouldPollDetail(true, 'running') === true, 'running 应轮询');
  check(model.shouldPollDetail(true, 'waiting_input') === true, 'waiting_input 应轮询');
  check(model.shouldPollDetail(true, 'succeeded') === false, '终态不应轮询');
  check(model.shouldPollDetail(false, 'running') === false, '非 active 不应轮询');
  check(model.shouldPollDetail(true, null) === false, '无状态不应轮询');
});

test('组件护栏：非 active 不发请求、术语不暴露、Enter 发送', () => {
  // 模块已拆分（组装/左/中/右栏/数据流 hook/共享件），护栏扫拆分后的全部源码。
  const moduleSrc = [
    'EmployeeModule.tsx',
    'EmployeeList.tsx',
    'DiscoverPanel.tsx',
    'EmployeeCenter.tsx',
    'EmployeeDrawer.tsx',
    'useEmployeeDesk.ts',
    'shared.tsx',
  ]
    .map((file) => readFileSync(resolve(here, file), 'utf8'))
    .join('\n');
  const paneSrc = ['SessionPane.tsx', 'SessionPaneParts.tsx']
    .map((file) => readFileSync(resolve(here, file), 'utf8'))
    .join('\n');
  check(moduleSrc.includes('if (!active) return'), 'EmployeeModule 缺 active 门禁');
  check(paneSrc.includes('shouldPollDetail(active, status)'), 'SessionPane 轮询缺 active 门禁');
  check(!paneSrc.includes('approvalKey}</') && !paneSrc.includes('>{item.approvalKey}'), 'approvalKey 不应渲染给用户');
  check(paneSrc.includes("e.key === 'Enter' && !e.shiftKey"), '缺 Enter 发送/Shift+Enter 换行');
  check(moduleSrc.includes("requestTabSwitch('console')"), '未登录应引导去 console');
  // v2 形态护栏：同事列表/动态一句话/人话抽屉，不回退功能面板口径
  check(moduleSrc.includes('employee.colleagues.title'), '左栏应为同事列表口径');
  check(moduleSrc.includes('activityLine'), '同事行应有最近动态一句话');
  check(moduleSrc.includes('employee.detail.following'), '右栏应为「正在跟进」人话标题');
  check(moduleSrc.includes('EmployeeAvatar'), '同事头像组件未接入');
  check(paneSrc.includes('employeeName'), '会话面应带员工身份（头像/署名）');
});

console.log(`employee selftest: ${passed} passed`);
