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

test('会话产物归一：字段对齐 EmployeeDeskSessionArtifactItemDto', () => {
  const page = model.normalizePaged(
    {
      data: [
        {
          id: 'a1',
          executionId: 'e1',
          name: '报告.pdf',
          size: 2048,
          contentType: 'application/pdf',
          createdAt: '2026-12-24T10:00:00Z',
          downloadUrl: '/api/tasks/executions/e1/artifacts/报告.pdf',
        },
        { id: 'a2', name: null },
      ],
      total: 2,
    },
    model.normalizeSessionArtifact,
  );
  check(page.items.length === 1, '坏行未丢弃');
  const a = page.items[0];
  check(a.sizeBytes === 2048 && a.executionId === 'e1', '产物字段映射错');
  check(a.downloadUrl.startsWith('/api/'), 'downloadUrl 应保留');
  check(a.contentType === 'application/pdf', 'contentType 丢失');
});

test('记忆归一：四域保留、敏感级回落、非封闭 scope 丢弃', () => {
  const m = model.normalizeEmployeeMemory({
    id: 'm1',
    employeeId: 'emp1',
    scope: 'team',
    content: '记得客户偏好',
    sensitivity: 'sensitive',
    createdAt: '2026-12-24T10:00:00Z',
    updatedAt: '2026-12-24T10:00:00Z',
    ttlAt: null,
  });
  check(m.scope === 'team' && m.sensitivity === 'sensitive' && m.ttlAt === null, '记忆字段映射错');
  check(
    model.normalizeEmployeeMemory({ id: 'x', content: 'x', scope: 'public' }) === null,
    '非封闭 scope 应丢弃',
  );
  const fallback = model.normalizeEmployeeMemory({
    id: 'y',
    employeeId: 'e',
    scope: 'role',
    content: 'c',
    sensitivity: 'bogus',
  });
  check(fallback.sensitivity === 'internal', '未知敏感级应回落 internal');
});

test('产物大小格式化：B/KB/MB', () => {
  check(model.formatArtifactSize(0) === '0 B', '0 B 错');
  check(model.formatArtifactSize(1023) === '1023 B', '不足 1KB 应按 B');
  check(model.formatArtifactSize(1024) === '1.0 KB', '1KB 格式化错');
  check(model.formatArtifactSize(1536) === '1.5 KB', 'KB 小数错');
  check(model.formatArtifactSize(2 * 1024 * 1024) === '2.0 MB', 'MB 格式化错');
  check(model.formatArtifactSize(-5) === '0 B', '负数应回落 0 B');
});

test('提示词历史：去重置顶、上限 30、截断 2000、空文本不改历史', () => {
  let h = model.pushPromptHistory([], '  先查订单 ');
  check(h.length === 1 && h[0] === '先查订单', 'trim 后入栈');
  h = model.pushPromptHistory(h, '再改报表');
  h = model.pushPromptHistory(h, '先查订单');
  check(h[0] === '先查订单' && h.length === 2, '重复未去重置顶');
  const many = Array.from({ length: 35 }, (_, i) => `提示 ${i}`);
  h = model.pushPromptHistory(many, '新提示');
  check(h.length === 30, '超过上限未截断到 30');
  check(h[0] === '新提示', '最新未置顶');
  h = model.pushPromptHistory([], 'x'.repeat(2500));
  check(h[0].length === 2000, '超长未截断到 2000 字');
  check(model.pushPromptHistory(['a'], '   ').length === 1, '空文本不应改写历史');
});

test('组件护栏：非 active 不发请求、术语不暴露、Enter 发送', () => {
  // 模块已拆分（组装/左/中/右栏/数据流 hook/共享件），护栏扫拆分后的全部源码。
  const moduleSrc = [
    'EmployeeModule.tsx',
    'EmployeeList.tsx',
    'DiscoverPanel.tsx',
    'EmployeeCenter.tsx',
    'EmployeeDrawer.tsx',
    'EmployeeMemoriesDialog.tsx',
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
  // R40-S9 护栏：产物区块接会话产物桥；记忆 Dialog 切换员工清旧数据；历史按员工隔离
  check(paneSrc.includes('listSessionArtifacts'), '会话面应挂载云端产物区块');
  check(paneSrc.includes('readPromptHistory') && paneSrc.includes('pushPromptHistoryEntry'), '输入区应接提示词历史');
  check(moduleSrc.includes('EmployeeMemoriesDialog'), '中栏应挂载记忆 Dialog');
  check(moduleSrc.includes('setData(null)'), '记忆面切换员工应清理旧数据防串号');
});

// ── R80-U3（D-6）：会话不可访问的终态判定 + 终态页接线 ──────────────────────
const terminal = loadTsModule(resolve(here, 'employee-session-terminal.ts'));
test('R80-U3 终态分类：404/403/401 三类，可重试错误不误判', () => {
  check(terminal.classifySessionTerminalFailure('Agent 会话 6f1a 不存在') === 'gone', '会话不存在 → gone');
  check(terminal.classifySessionTerminalFailure('SSE 建连失败（HTTP 404）') === 'gone', 'HTTP 404 → gone');
  check(terminal.classifySessionTerminalFailure('Agent session 6f1a not found') === 'gone', 'en not found → gone');
  check(terminal.classifySessionTerminalFailure('SSE 建连失败（HTTP 403）') === 'forbidden', 'HTTP 403 → forbidden');
  check(terminal.classifySessionTerminalFailure('会话访问权限已失效') === 'forbidden', '权限失效 → forbidden');
  check(terminal.classifySessionTerminalFailure('未登录或会话已失效') === 'auth', '未登录 → auth');
  check(terminal.classifySessionTerminalFailure('登录态已失效，请重新登录') === 'auth', '登录态失效 → auth');
  check(terminal.classifySessionTerminalFailure('网络请求失败：fetch failed') === null, '网络失败不判终态');
  check(terminal.classifySessionTerminalFailure('请求超时 (30000ms)') === null, '超时不判终态');
  check(terminal.classifySessionTerminalFailure('HTTP 500') === null, '5xx 不判终态');
  check(terminal.classifySessionTerminalFailure('事件流读取失败') === null, '一般读取失败不判终态');
  check(terminal.classifySessionTerminalFailure('无法确认会话访问权限，事件流已结束') === null, '503 复核失败不判终态');
  check(terminal.classifySessionTerminalFailure('') === null && terminal.classifySessionTerminalFailure(null) === null, '空值不判终态');
});
test('R80-U3 终态后不再订阅流 / 不再轮询（纯判据）', () => {
  const base = { active: true, status: 'running', terminal: false, terminalKind: null };
  check(terminal.shouldOpenSessionStream(base) === true, '正常活跃会话应订阅');
  check(terminal.shouldOpenSessionStream({ ...base, terminalKind: 'gone' }) === false, '终态后不得再订阅');
  check(terminal.shouldOpenSessionStream({ ...base, terminalKind: 'forbidden' }) === false, '无权终态不得再订阅');
  check(terminal.shouldOpenSessionStream({ ...base, terminalKind: 'auth' }) === false, '登录失效终态不得再订阅');
  check(terminal.shouldOpenSessionStream({ ...base, terminal: true }) === false, '会话状态终态不得订阅');
  check(terminal.shouldOpenSessionStream({ ...base, status: null }) === false, '无 detail 不订阅');
  check(terminal.shouldOpenSessionStream({ ...base, active: false }) === false, '非 active 不订阅');
});
test('R80-U3 终态页文案三态齐全（zh/en 成对，不回落键名）', () => {
  for (const kind of ['gone', 'forbidden', 'auth']) {
    const view = terminal.sessionTerminalView(kind);
    check(typeof view.titleKey === 'string' && texts.EMPLOYEE_TEXTS.zh[view.titleKey], `${kind} title 缺 zh 文案`);
    check(texts.EMPLOYEE_TEXTS.en[view.titleKey], `${kind} title 缺 en 文案`);
    check(texts.EMPLOYEE_TEXTS.zh[view.bodyKey], `${kind} body 缺 zh 文案`);
    check(texts.EMPLOYEE_TEXTS.en[view.bodyKey], `${kind} body 缺 en 文案`);
  }
  check(terminal.sessionTerminalView('gone').primary === 'back', 'gone 主操作返回列表');
  check(terminal.sessionTerminalView('auth').primary === 'relogin', 'auth 主操作重新登录');
  check(texts.EMPLOYEE_TEXTS.zh['employee.session.terminal.back'], '缺返回操作文案');
});
test('R80-U3 终态接线护栏：SessionPane 判终态、整面终态页、停订阅停轮询', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  check(pane.includes('classifySessionTerminalFailure'), 'SessionPane 未接终态分类');
  check(pane.includes('SessionTerminalNotice'), 'SessionPane 未渲染终态页');
  check(pane.includes('terminalKind !== null'), 'SessionPane 终态后未短路渲染/轮询');
  check(pane.includes('shouldOpenSessionStream({ active, status, terminal, terminalKind })'), 'SSE 订阅未按终态门禁');
  check(pane.includes('onBackToList'), '终态页缺返回会话列表动作');
  const notice = readFileSync(resolve(here, 'SessionTerminalNotice.tsx'), 'utf8');
  check(notice.includes('role="alert"'), '终态页应有 alert 语义');
  check(notice.includes('EMPLOYEE_SESSION_TERMINAL_TESTID'), '终态页缺测试锚');
});

// ── R81-V1（D-8）：读游标消费 + 未读徽标接线护栏 ────────────────────────────
const readCursor = loadTsModule(resolve(here, 'employee-read-cursor.ts'));
test('R81-V1 read-cursor 纯判据：未知不当 0、徽标封顶、ack 单调', () => {
  check(readCursor.employeeUnreadFromCursor(10, null) === null, '游标未知 ⇒ 未读 null（不得当 0）');
  check(readCursor.employeeUnreadFromCursor(10, 4) === 6, '未读 = lastSeq - readCursor');
  check(readCursor.employeeUnreadFromCursor(10, 10) === 0, '游标覆盖到 ⇒ 0 条未读');
  check(readCursor.formatUnreadBadge(100) === '99+', '徽标封顶 99+');
  check(readCursor.formatUnreadBadge(0) === null, '0 不显示徽标');
  check(readCursor.nextReadCursorAck(5, 5) === null, '相同 seq 不重发 ack');
  check(readCursor.nextReadCursorAck(5, 6) === 6, 'seq 前进才 ack');
  check(readCursor.nextReadCursorAck(null, 0) === null, '0 不 ack');
});
test('R81-V1 read-cursor 文案与接线护栏：SessionPane ack、EmployeeCenter 徽标、useEmployeeDesk 拉取', () => {
  check(texts.EMPLOYEE_TEXTS.zh['employee.session.unreadAria'], '缺 zh 未读标签');
  check(texts.EMPLOYEE_TEXTS.en['employee.session.unreadAria'], '缺 en 未读标签');
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  check(pane.includes('nextReadCursorAck'), 'SessionPane 未用单调 ack 判据');
  check(pane.includes('ackSessionReadCursor'), 'SessionPane 未调用 read-cursor ack');
  check(pane.includes('onReadCursorAck'), 'SessionPane 未回传 ack 结果');
  check(pane.includes('ackedReadSeqRef.current = null'), '切会话未重置已 ack 游标');
  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  check(center.includes('employee-session-unread'), 'EmployeeCenter 缺未读徽标');
  check(center.includes('formatUnreadBadge'), 'EmployeeCenter 未用徽标格式化');
  check(center.includes('onReadCursorAck={onReadCursorAck}'), 'EmployeeCenter 未把 ack 回调传给 SessionPane');
  const desk = readFileSync(resolve(here, 'useEmployeeDesk.ts'), 'utf8');
  check(desk.includes('getSessionReadCursor'), 'useEmployeeDesk 未拉取会话读游标');
  check(desk.includes('mergeUnreadMap'), 'useEmployeeDesk 未合并未读映射');
  check(desk.includes('markSessionRead'), 'useEmployeeDesk 缺已读清零');
  const mergeSrc = readFileSync(resolve(here, 'employee-stream-merge.ts'), 'utf8');
  check(mergeSrc.includes('readCursor: number | null'), '流状态缺 readCursor 字段');
  check(mergeSrc.includes('normalizeReadCursor(frame.readCursor)'), 'synced 未解析 readCursor');
});

console.log(`employee selftest: ${passed} passed`);
