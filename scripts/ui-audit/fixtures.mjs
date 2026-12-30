/**
 * 统一跨端 UI 视觉与布局审计夹具（`scripts/ui-audit/fixtures.mjs`）。
 *
 * 职责：
 * 1. 包装 `apps/admin-web/scripts/ux-walkthrough.mjs` 的 `apiHandler`，补充 Wave 40–58
 *    高频读面（数字员工、审批中心、24x7 值守排班、自动化规则/配方、知识库、MCP 服务器、
 *    成本分摊与预算预测、事故作战室、多员工圆桌、活跃工作台会话），让页面渲染真实业务数据
 *    而非 404 空态/报错态；
 * 2. 对未命中的只读 `GET /api/*` 请求优雅回落为安全的空列表/空对象 JSON，不触发假 404 告警；
* 3. 提供精选的 `WEB_PAGES`（22 个基线路由，与 `apps/admin-web/src/router.tsx` 逐一核对）、
*    `EXTENDED_WEB_PAGES`（24 个高价值扩展路由，仅在 `--extended` 时参与）与
 *    `DESKTOP_PAGES`（全部 8 个 `TAB_ORDER` 页签 + 活跃会话 `workbench-active`）、
 *    `EXTENDED_DESKTOP_PAGES`（首启向导 + 设置二级分区，仅扩展模式参与）；
 * 4. 提供桌面端渲染层初始化钩子 `createDesktopInitFn()`，保留默认模拟会话、按需预选活跃会话，
 *    并为 `#employee` 页签补齐数字员工模拟桥方法；
 * 5. `dataMode: 'stress'` 时对夹具响应做统一极端数据放大（超长标题/无空格 URL/1e9 数值），
 *    并用空列表、接口 500 覆盖空态与报错态。默认 `normal` 完全不动。
 *
 * 为什么扩展路由不直接塞进 `WEB_PAGES`：基线清单要保持可对比，Router 新增页面按「用户可验收
 * 路径」逐个准入（Wave 64 准入 3 条：群聊列表 / 群聊详情 / 员工的一天），其余仍走 `--extended`。
 */
import { apiHandler, USER } from '../../apps/admin-web/scripts/ux-walkthrough.mjs';

export { USER };

export const ACTIVE_SESSION_ID = 'audit-active';
export const DESKTOP_ACTIVE_SESSION_ID = 'sess-ui-redesign';

// ── 时间辅助 ─────────────────────────────────────────────────────────────────

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function iso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function utcDateKey(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
}

// ── 精选路由清单（与 apps/admin-web/src/router.tsx 核对）─────────────────────

/**
 * 25 个高价值 admin-web 路由：覆盖登录、工作台（空态 + 活跃会话含审批卡与 Inspector）、
 * 核心调度/执行器/应用/SOP、Wave 40–58 治理与协作页面，以及 Wave 62/63 的群聊与员工的一天。
 */
export const WEB_PAGES = [
  { key: 'login', path: '/login', auth: false, group: 'auth' },
  {
    key: 'dashboard',
    path: '/dashboard',
    group: 'core',
    // 首页头部的「值班交接」抽屉是 admins 才能看到的真实二级状态；默认 1440 视图可见。
    interactions: [
      {
        id: 'handover-drawer',
        label: '值班交接抽屉',
        minWidth: 900,
        run: [
          'click:[data-testid="dashboard-shift-handover-btn"]',
          'expect-visible:[data-testid="shift-handover-drawer"]',
        ],
      },
    ],
  },
  { key: 'workbench', path: '/workbench', group: 'workbench' },
  // R100-N1：损坏/未验证恢复态场景，让 WorkbenchShell 的恢复提示条在五口径几何探针中真实渲染受检。
  {
    key: 'workbench-restore-corrupt',
    path: '/workbench',
    emptySessions: true,
    group: 'workbench',
    // 空 live sessions 时不触发 confirmPaneTreeSessions 自动清态，corrupt-json 提示条保持可见。
    initLocalStorage: { 'acf-web-wb-pane-tree': '{broken-json' },
    interactions: [
      {
        id: 'corrupt-restore-alert',
        label: 'Corrupt pane tree restore alert',
        run: ['expect-visible:[data-testid="workbench-pane-restore-banner"]'],
      },
    ],
  },
  {
    key: 'workbench-restore-unknown-ref',
    path: '/workbench',
    group: 'workbench',
    // 合法 v2 快照含非 live 的 sessionRef ⇒ 恢复态 flagged 不被对账清除，提示条在常规会话下也可见。
    initLocalStorage: {
      'acf-web-wb-pane-tree': JSON.stringify({
        version: 2,
        focusedPaneId: 'workspace-main',
        tree: {
          type: 'split',
          orientation: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', id: 'workspace-main', sessionRef: 'audit-stale-session-1' },
          second: { type: 'leaf', id: 'workspace-side', sessionRef: 'audit-stale-session-2' },
        },
      }),
    },
    interactions: [
      {
        id: 'unknown-ref-restore-alert',
        label: 'Unvalidated pane restore alert',
        run: ['expect-visible:[data-testid="workbench-pane-restore-banner"]'],
      },
    ],
  },
  {
    key: 'workbench-active',
    path: `/workbench?session=${ACTIVE_SESSION_ID}`,
    activeSession: true,
    group: 'workbench',
    interactions: [
      {
        id: 'inspector-notes',
        label: 'Inspector 说明页签',
        // prepareCaseView 只在 ≥1200 展开 Inspector；低于该宽度不制造必然失败的交互。
        minWidth: 1200,
        run: [
          'click:[data-testid="workbench-inspector"] .ant-tabs-tab[data-node-key="notes"]',
          'expect-visible:[data-testid="workbench-inspector"] .ant-tabs-tab-active[data-node-key="notes"]',
        ],
      },
      {
        id: 'approval-digest',
        label: '审批卡摘要展开',
        minWidth: 700,
        run: [
          'click:[data-testid="workbench-approval-card"] details summary',
          'expect-visible:[data-testid="workbench-approval-card"] details[open] code',
        ],
      },
      {
        id: 'config-popover',
        label: '工作台配置 Popover',
        minWidth: 1000,
        run: [
          'click:[data-testid="workbench-config-popover-btn"]',
          'expect-visible:[data-testid="workbench-config-popover"]',
        ],
      },
    ],
  },
  {
    key: 'tasks',
    path: '/tasks',
    group: 'core',
    interactions: [
      {
        id: 'more-tools-menu',
        label: '「更多选项」下拉菜单',
        minWidth: 900,
        run: [
          'click:[data-testid="tasklist-more-tools-btn"]',
          'expect-visible:.ant-dropdown .ant-dropdown-menu',
        ],
      },
    ],
  },
  { key: 'executions', path: '/executions', group: 'core' },
  { key: 'executors', path: '/executors', group: 'core' },
  { key: 'executor-detail', path: '/executors/ex-3001', group: 'core' },
  { key: 'applications', path: '/applications', group: 'core' },
  { key: 'projects', path: '/projects', group: 'core' },
  { key: 'sops', path: '/sops', group: 'core' },
  { key: 'agent-sessions', path: '/agent-sessions', group: 'agent' },
  { key: 'employees', path: '/employees', group: 'wave50' },
  {
    key: 'approval-center',
    path: '/approval-center',
    group: 'wave50',
    interactions: [
      {
        id: 'row-expand',
        label: '审批表格行展开',
        run: [
          'click:.acf-ac-table tbody tr.ant-table-row .ant-table-row-expand-icon',
          'expect-visible:.acf-ac-table .ant-table-expanded-row',
        ],
      },
      {
        id: 'rules-tab',
        label: 'SLA 催办规则二级 Tab',
        run: [
          'click:.acf-ac-tabs .ant-tabs-tab[data-node-key="rules"]',
          'expect-visible:.acf-ac-tabs .ant-tabs-tab-active[data-node-key="rules"]',
        ],
      },
    ],
  },
  { key: 'shift-roster', path: '/shift-roster', group: 'wave50' },
  { key: 'automation-rules', path: '/automation-rules', group: 'wave50' },
  { key: 'knowledge-base', path: '/knowledge-base', group: 'wave50' },
  { key: 'mcp-servers', path: '/mcp-servers', group: 'wave50' },
  {
    key: 'cost-attribution',
    path: '/cost-attribution',
    group: 'wave50',
    interactions: [
      {
        id: 'forecast-tab',
        label: '预算预测二级 Tab',
        run: [
          'click:[data-testid="cost-attribution-page"] .ant-tabs-tab[data-node-key="forecast"]',
          'expect-visible:[data-testid="cost-attribution-page"] .ant-tabs-tab-active[data-node-key="forecast"]',
        ],
      },
    ],
  },
  { key: 'incident-war-room', path: '/incident-war-room', group: 'wave50' },
  { key: 'roundtables', path: '/roundtables', group: 'wave50' },
 // Wave 62/63 新页面准入（路由见 apps/admin-web/src/router.tsx:265/790/794）：
 // 群聊列表（空选中态）/ 群聊详情（消息流 + 成员）/ 员工的一天（Wave 63 聚合读面）。
  {
    key: 'chat-groups',
    path: '/chat-groups',
    group: 'wave60',
    // R81-V4：新建群聊 Modal 是列表页唯一的二级状态，默认不可见 → 不交互就是探针盲区。
    interactions: [
      {
        id: 'create-group-modal',
        label: '新建群聊 Modal',
        minWidth: 700,
        run: [
          'click:[data-testid="chat-groups-new"]',
          'expect-visible:[data-testid="chat-group-create-name"]',
        ],
      },
    ],
  },
  {
    key: 'chat-groups-detail',
    path: '/chat-groups/cg-sre-01',
    group: 'wave60',
    // R81-V4：成员抽屉（加成员/改 listenMode/移除）只在点开后存在。
    interactions: [
      {
        id: 'member-drawer',
        label: '群成员抽屉',
        minWidth: 700,
        run: [
          'click:[data-testid="chat-group-members-button"]',
          'expect-visible:[data-testid="chat-group-member-drawer"]',
        ],
      },
    ],
  },
  {
    key: 'employee-day',
    path: '/employee-desk/emp-sre-01/day',
    group: 'wave60',
    // R81-V4：失败回执的「重发回执」→ 成功后 Tag 从 failed(error) 翻成 sent(success)。
    interactions: [
      {
        id: 'delivery-replay',
        label: '交付回执失败 → 重放成功转已发送',
        minWidth: 700,
        run: [
          'click:[data-testid="employee-day-delivery-replay-dlv-day-2"]',
          'expect-visible:[data-testid="employee-day-delivery-notice-dlv-day-2"].ant-tag-success',
        ],
      },
    ],
  },
  {
    key: 'settings',
    path: '/settings',
    group: 'system',
    interactions: [
      {
        id: 'price-tab',
        label: '价格设置二级 Tab',
        run: [
          'click:.sysset-tabs .ant-tabs-tab[data-node-key="price"]',
          'expect-visible:.sysset-tabs .ant-tabs-tab-active[data-node-key="price"]',
        ],
      },
    ],
  },
  // R118-F3 / R117-E4：伪本地化 40% 长文案膨胀场景（不改探针规则/阈值）。
  // 激活证据：html[data-pseudo-localized=true] + case.pseudo（expanded nodes / 膨胀率）。
  {
    key: 'workbench-pseudo-40pct',
    path: '/workbench',
    group: 'workbench',
    pseudo: true,
    interactions: [
      {
        id: 'pseudo-localized-active',
        label: 'Pseudo-localized 40% expansion active',
        run: ['expect-visible:html[data-pseudo-localized="true"]'],
      },
    ],
  },
];

/**
 * 桌面端全部 8 个 TAB_ORDER 页签 + 活跃会话工作台（workbench-active）。
 * 与 `apps/executor-desktop/src/renderer/components/shell/nav.ts` 中
 * `TAB_ORDER = ['workbench', 'status', 'logs', 'history', 'apps', 'console', 'config', 'employee']` 保持同步。
 */
export const DESKTOP_PAGES = [
  { key: 'workbench', path: '#workbench', emptySessions: true, group: 'workspace' },
  {
    key: 'workbench-active',
    path: '#workbench',
    emptySessions: false,
    selectSessionId: DESKTOP_ACTIVE_SESSION_ID,
    group: 'workspace',
    // 桌面端 41 处「裸 h-6/h-7」交互控件全部藏在浮层/面板里：不打开就是探针盲区。
    // 交互按真实用户路径逐层展开，每一步都用 data-testid 锚定。
    interactions: [
      {
        id: 'needs-you-expanded',
        label: '工作台·待我处理队列',
        // 在宽窗直接测量固定侧栏，窄窗需先打开会话抽屉。
        minWidth: 1101,
        run: [
          'click:[data-testid="needs-you-toggle"]',
          'expect-visible:[data-testid="needs-you-list"]',
        ],
      },
      {
        id: 'needs-you-drawer',
        label: '工作台·窄窗待我处理队列',
        maxWidth: 1100,
        run: [
          'click:[data-testid="wb-sidebar-toggle"]',
          'expect-visible:[data-testid="wb-rail"][role="dialog"]',
          'click:[data-testid="needs-you-toggle"]',
          'expect-visible:[data-testid="needs-you-list"]',
        ],
      },
      {
        id: 'rail-filters',
        label: '工作台·会话筛选',
        minWidth: 1101,
        run: [
          'click:[data-testid="wb-workspace-filter"]',
          'expect-visible:[data-testid="wb-filter-panel"]',
        ],
      },
      {
        id: 'rail-filters-drawer',
        label: '工作台·窄窗会话筛选',
        maxWidth: 1100,
        run: [
          'click:[data-testid="wb-sidebar-toggle"]',
          'expect-visible:[data-testid="wb-rail"][role="dialog"]',
          'click:[data-testid="wb-workspace-filter"]',
          'expect-visible:[data-testid="wb-filter-panel"]',
        ],
      },
      {
        id: 'header-more-menu',
        label: '工作台 Header 更多菜单',
        run: [
          'click:[data-testid="wb-header-more"]',
          'expect-visible:[role="menu"]',
        ],
      },
      {
        id: 'local-snippets',
        label: '本地片段浮层',
        run: [
          'click:[data-testid="wb-context-toggle"]',
          'click:[data-testid="local-snippets-trigger"]',
          'expect-visible:[data-testid="local-snippets-popover"]',
        ],
      },
      {
        id: 'code-preview',
        label: '代码预览面板',
        run: [
          // Inspector 默认折叠（三个视口实测 aria-pressed=false），所以这里是确定性展开。
          'click:[data-testid="wb-inspector-toggle"]',
          'click:[data-testid="wb-inspector-tab-files"]',
          'click:[data-testid="inspector-files-view-git"]',
          'click:[data-testid="git-status-entry"]',
          'expect-visible:[data-testid="code-preview-pane"]',
        ],
      },
      {
        id: 'git-change-review',
        label: 'Git 变更预览面板',
        run: [
          'click:[data-testid="wb-inspector-toggle"]',
          'click:[data-testid="wb-inspector-tab-files"]',
          'click:[data-testid="inspector-files-view-git"]',
          'click:[data-testid="git-status-entry"]',
          'expect-visible:[data-testid="git-change-review-pane"]',
        ],
      },
    ],
  },
  { key: 'status', path: '#status', group: 'runtime' },
  { key: 'logs', path: '#logs', group: 'runtime' },
  { key: 'history', path: '#history', group: 'runtime' },
  { key: 'apps', path: '#apps', group: 'resource' },
  { key: 'console', path: '#console', group: 'platform' },
  { key: 'config', path: '#config', group: 'system' },
  { key: 'employee', path: '#employee', group: 'workspace' },
];

/**
 * 扩展 Web 路由（24 个）：全部来自 `apps/admin-web/src/router.tsx` 与
 * `apps/admin-web/scripts/ux-walkthrough.mjs#PAGES` 的既有可走查清单，确保离线夹具
 * 能渲染真实内容而不是纯错误页。`--extended` 才加载，保护 186 例基线。
 */
export const EXTENDED_WEB_PAGES = [
  {
    key: 'task-templates',
    path: '/task-templates',
    group: 'core',
    interactions: [
      {
        id: 'use-template-modal',
        label: '「使用模板」新建任务 Modal',
        run: [
          // 卡片操作行第一个 link 按钮即「使用模板」；同类按钮在每张卡片内顺序固定。
          'click:.ant-card .ant-btn-link',
          'expect-visible:[data-testid="instantiate-name-input"]',
        ],
      },
    ],
  },
  { key: 'task-new', path: '/tasks/new', group: 'core' },
  { key: 'task-detail', path: '/tasks/t-1001', group: 'core' },
  { key: 'artifacts', path: '/artifacts', group: 'core' },
  { key: 'project-detail', path: '/projects/p-1001', group: 'core' },
  { key: 'app-detail', path: '/applications/app-2001', group: 'core' },
  { key: 'executor-packages', path: '/executor-packages', group: 'core' },
  { key: 'executor-install', path: '/executors/install', group: 'core' },
  { key: 'inbox', path: '/inbox', group: 'wave50' },
  { key: 'ops-briefing', path: '/ops-briefing', group: 'core' },
  { key: 'sop-from-video', path: '/sops/from-video', group: 'wave50' },
  { key: 'users', path: '/users', group: 'system' },
  { key: 'registry', path: '/registry', group: 'system' },
  { key: 'notifications', path: '/notifications', group: 'system' },
  { key: 'audit', path: '/audit', group: 'system' },
  { key: 'capabilities', path: '/capabilities', group: 'system' },
  { key: 'activation-stats', path: '/activation-stats', group: 'system' },
  // 收尾补齐：此前因缺夹具被排除的 7 条（夹具见 createWebApiHandler 顶部数据集）。
  { key: 'employee-cost-report', path: '/employee-cost-report', group: 'wave50' },
  { key: 'employee-decisions', path: '/employee-decisions', group: 'wave50' },
  { key: 'me-credentials', path: '/me/credentials', group: 'wave50' },
  { key: 'employee-digests', path: '/employee-digests', group: 'wave50' },
  { key: 'a2a-callbacks', path: '/a2a-callbacks', group: 'wave50' },
  { key: 'kb-shares', path: '/kb-shares', group: 'wave50' },
  { key: 'skill-hub', path: '/skill-hub', group: 'wave50' },
];

/**
 * 扩展桌面端路由：首启向导 `#wizard` 可通过 mock bridge 的 getConfig 直接渲染；
 * 设置页的二级分区不是独立路由（视图状态在组件内），用 `button[data-view]` 交互覆盖。
 * 配置分区页只作为交互载体，未开启 `--interactions` 时不单独计为基线用例。
 */
export const EXTENDED_DESKTOP_PAGES = [
  {
    key: 'wizard',
    path: '#wizard',
    group: 'system',
    interactions: [
      {
        id: 'connection-step',
        label: '向导·连接中台',
        run: [
          'click:.wizard-welcome-footer .wizard-actions button:last-child',
          'expect-visible:#wizard-admin-url',
        ],
      },
    ],
  },
  {
    key: 'config-sections',
    path: '#config',
    group: 'system',
    interactionOnly: true,
    interactions: [
      {
        id: 'models-section',
        label: '设置·模型供应商',
        run: [
          'click:#settings-nav button[data-view="models"]',
          'expect-visible:#settings-nav button[data-view="models"][aria-current="page"]',
        ],
      },
      {
        id: 'agent-section',
        label: '设置·Agent 权限',
        run: [
          'click:#settings-nav button[data-view="agent"]',
          'expect-visible:#settings-nav button[data-view="agent"][aria-current="page"]',
        ],
      },
      {
        id: 'mcp-section',
        label: '设置·MCP 集成',
        run: [
          'click:#settings-nav button[data-view="mcp"]',
          'expect-visible:#settings-nav button[data-view="mcp"][aria-current="page"]',
        ],
      },
    ],
  },
];

// ── 补充夹具数据集（Wave 40–58）──────────────────────────────────────────────

function buildFixtures(sessionId = ACTIVE_SESSION_ID) {
  const nowIso = iso(0);

  // 1. 活跃工作台会话（对齐 scripts/ui-active-session.mjs 契约）
  const activeTitle = '把上周的入驻审核 SOP 跑一遍并对比异常记录';
  const activeSessionSummary = {
    sessionId,
    createdAt: iso(-18 * MIN),
    updatedAt: iso(-1 * MIN),
    title: activeTitle,
    kind: 'chat',
    status: 'running',
  };
  const secondSessionSummary = {
    sessionId: 'audit-history-01',
    createdAt: iso(-3 * HOUR),
    updatedAt: iso(-2 * HOUR),
    title: '核对上海金融中心机房备份任务退避策略',
    kind: 'chat',
    status: 'succeeded',
  };
  const activeSteps = [
    activeTitle,
    '已核对 42 条商家入驻申请清单，发现 2 条地址字段与工商登记存在偏差。',
    '已完成差异摘要并生成 `review-report.md`，请确认是否将地址更新写入审核台。',
  ].map((content, i) => ({
    seq: i + 1,
    role: i === 0 ? 'user' : 'assistant',
    content,
    createdAt: iso((-18 + i * 5) * MIN),
  }));
  const activeToolCalls = [
    { toolName: 'read_file', status: 'succeeded', callId: 'call-0', createdAt: iso(-16 * MIN) },
    { toolName: 'desktop.screenshot', status: 'succeeded', callId: 'call-1', createdAt: iso(-12 * MIN) },
    { toolName: 'desktop.click', status: 'running', callId: 'call-2', createdAt: iso(-6 * MIN) },
    { toolName: 'desktop.type', status: 'pending', callId: 'call-3', createdAt: iso(-2 * MIN) },
  ];
  const activeSessionDetail = {
    ...activeSessionSummary,
    steps: activeSteps,
    stepCount: activeSteps.length,
    toolCalls: activeToolCalls,
    toolCallCount: activeToolCalls.length,
    waitingFor: 'approval:ap-1',
    approvals: { pending: 1 },
    approvalItems: [
      {
        approvalKey: 'ap-1',
        callId: 'call-3',
        toolName: 'desktop.type',
        argsDigest: 'sha256:9c1f2a8f',
        status: 'pending',
        reason: '将修改审核台中的地址字段并提交复核',
        preview: '修改审核台 · 地址字段（编号 A2041）',
        canDecide: true,
        createdAt: iso(-2 * MIN),
      },
    ],
    artifacts: [
      { id: 'file-0', name: 'review-report.md', size: 4820, createdAt: iso(-4 * MIN) },
      { id: 'file-1', name: 'diff-A2041.png', size: 128400, createdAt: iso(-3 * MIN) },
    ],
  };

  // 2. 数字员工清单（GET /employees）
  const employees = [
    {
      id: 'emp-sre-01',
      name: '林值守 · SRE 稳定性工程师',
      title: '生产集群巡检与故障响应',
      avatar: null,
      status: 'published',
      projectId: 'p-1001',
      grade: 3,
      managerId: null,
      currentVersionId: 'ev-sre-4',
      currentVersion: {
        id: 'ev-sre-4',
        employeeId: 'emp-sre-01',
        version: 4,
        status: 'published',
        systemPrompt: '负责监控告警初筛、执行器健康巡检与回滚预案生成。',
        createdAt: iso(-14 * DAY),
        updatedAt: iso(-2 * DAY),
      },
      createdAt: iso(-90 * DAY),
      updatedAt: iso(-2 * HOUR),
    },
    {
      id: 'emp-sec-02',
      name: '顾安审 · 安全与合规专员',
      title: '变更影响评估与权限复核',
      avatar: null,
      status: 'published',
      projectId: 'p-1001',
      grade: 2,
      managerId: 'emp-sre-01',
      currentVersionId: 'ev-sec-2',
      currentVersion: {
        id: 'ev-sec-2',
        employeeId: 'emp-sec-02',
        version: 2,
        status: 'published',
        systemPrompt: '审查高危审批单、外发数据脱敏与合规留痕。',
        createdAt: iso(-30 * DAY),
        updatedAt: iso(-5 * DAY),
      },
      createdAt: iso(-60 * DAY),
      updatedAt: iso(-6 * HOUR),
    },
    {
      id: 'emp-fin-03',
      name: '沈账务 · 成本治理分析师',
      title: '模型账单对账与预算预警',
      avatar: null,
      status: 'draft',
      projectId: 'p-1002',
      grade: 1,
      managerId: 'emp-sre-01',
      currentVersionId: null,
      currentVersion: null,
      createdAt: iso(-10 * DAY),
      updatedAt: iso(-1 * DAY),
    },
  ];

  // 3. 统一审批中心（GET /approval-center/items, /sla-rules）
  const approvalItems = [
    {
      source: 'agent_approval',
      id: 'ap-prod-rollback-01',
      entityId: sessionId,
      title: '执行生产环境网关配置回滚脚本',
      summary: '工具 desktop.exec · 影响上海金融中心机房 2 个执行节点',
      requesterId: '2',
      employeeId: 'emp-sre-01',
      createdAt: iso(-25 * MIN),
      expiresAt: iso(95 * MIN),
      escalationCount: 1,
      ageSeconds: 1500,
      originPath: `/workbench?session=${sessionId}`,
      decisionBasis: 'admin',
      onBehalfOfUserId: null,
      onBehalfOfUsername: null,
    },
    {
      source: 'employee_grant_request',
      id: 'egr-204',
      entityId: 'emp-sec-02',
      title: '申请使用数字员工「顾安审 · 安全与合规专员」',
      summary: '申请方：王运维 · 每日配额 20 次 · 用于季度合规巡检',
      requesterId: '5',
      employeeId: 'emp-sec-02',
      createdAt: iso(-2 * HOUR),
      expiresAt: iso(22 * HOUR),
      escalationCount: 0,
      ageSeconds: 7200,
      originPath: '/employees/emp-sec-02',
      decisionBasis: 'admin',
      onBehalfOfUserId: null,
      onBehalfOfUsername: null,
    },
    {
      source: 'employee_decision',
      id: 'edec-901',
      entityId: 'emp-sre-01',
      title: '确认夜间备份失败后的自动降级切换策略',
      summary: '备选方案：切换至对象存储华东二区并重放队列',
      requesterId: '1',
      employeeId: 'emp-sre-01',
      createdAt: iso(-45 * MIN),
      expiresAt: iso(4 * HOUR),
      escalationCount: 0,
      ageSeconds: 2700,
      originPath: '/employee-decisions',
      decisionBasis: 'owner',
      onBehalfOfUserId: null,
      onBehalfOfUsername: null,
    },
  ];

  const slaRules = [
    {
      id: 'sla-1',
      name: '高危执行审批 30 分钟超时升级',
      source: 'agent_approval',
      warnAfterMinutes: 15,
      escalateAfterMinutes: 30,
      enabled: true,
      createdAt: iso(-30 * DAY),
      updatedAt: iso(-3 * DAY),
    },
    {
      id: 'sla-2',
      name: '员工授权申请 24 小时提醒',
      source: 'employee_grant_request',
      warnAfterMinutes: 720,
      escalateAfterMinutes: 1440,
      enabled: true,
      createdAt: iso(-20 * DAY),
      updatedAt: iso(-5 * DAY),
    },
  ];

  // 4. 24x7 值守排班与交接（GET /shift-roster/*）
  const shiftRosters = [
    {
      id: 'shift-day-01',
      name: '工作日白班主值守',
      projectId: 'p-1001',
      employeeId: 'emp-sre-01',
      employeeName: employees[0].name,
      roleSlot: 'primary_oncall',
      timezone: 'Asia/Shanghai',
      daysOfWeek: [1, 2, 3, 4, 5],
      startMinute: 540,
      endMinute: 1080,
      enabled: true,
      handoffChannel: 'sre-oncall-handoff',
      createdBy: 1,
      createdAt: iso(-20 * DAY),
      updatedAt: iso(-1 * DAY),
    },
    {
      id: 'shift-night-02',
      name: '全周夜间自动化运维值守',
      projectId: 'p-1001',
      employeeId: 'emp-sec-02',
      employeeName: employees[1].name,
      roleSlot: 'night_ops',
      timezone: 'Asia/Shanghai',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startMinute: 1080,
      endMinute: 1440,
      enabled: true,
      handoffChannel: 'platform-night-ops',
      createdBy: 1,
      createdAt: iso(-15 * DAY),
      updatedAt: iso(-2 * DAY),
    },
    {
      id: 'shift-rel-03',
      name: '发布窗口双岗护航',
      projectId: 'p-1001',
      employeeId: 'emp-sre-01',
      employeeName: employees[0].name,
      roleSlot: 'release_watch',
      timezone: 'Asia/Shanghai',
      daysOfWeek: [2, 4],
      startMinute: 960,
      endMinute: 1200,
      enabled: true,
      handoffChannel: 'release-watch-feed',
      createdBy: 1,
      createdAt: iso(-10 * DAY),
      updatedAt: iso(-12 * HOUR),
    },
  ];

  const shiftCoverage = buildShiftCoverage(shiftRosters, employees);

  const handoffBriefs = [
    {
      id: 'hb-001',
      persisted: true,
      projectId: 'p-1001',
      outgoingEmployeeId: 'emp-sre-01',
      outgoingEmployeeName: employees[0].name,
      incomingEmployeeId: 'emp-sec-02',
      incomingEmployeeName: employees[1].name,
      windowHours: 12,
      riskLevel: 'medium',
      summaryMarkdown: '## 交接摘要\n- 1 条高优审批待复核\n- 生产备份任务已完成重放，当前队列平稳',
      briefJson: {
        schemaVersion: 'shift-handoff-brief.v1',
        generatedAt: iso(-4 * HOUR),
        windowHours: 12,
        roleSlot: 'primary_oncall',
        projectId: 'p-1001',
        outgoingEmployee: { id: 'emp-sre-01', name: employees[0].name },
        incomingEmployee: { id: 'emp-sec-02', name: employees[1].name },
        riskLevel: 'medium',
        openIncidents: [
          {
            id: 'wr-101',
            title: '上海机房对象存储上传偶发超时',
            severity: 'SEV2',
            status: 'mitigating',
            summary: '已切换备用上传通道，继续观测 P99 延迟',
            updatedAt: iso(-30 * MIN),
          },
        ],
        pendingApprovals: [
          {
            id: 'ap-prod-rollback-01',
            toolName: 'desktop.exec',
            sessionId,
            waitingMinutes: 25,
            reason: '等待网关回滚确认',
          },
        ],
        failedRuns: [
          {
            executionId: 'e-9001',
            taskId: 't-1001',
            taskName: '生产库每日全量备份',
            exitCode: 2,
            failedAt: iso(-94 * MIN),
            errorPreview: 'OSS 上传失败: SignatureDoesNotMatch',
          },
        ],
        recentDutyItems: [],
        actionChecklist: [
          {
            id: 'chk-1',
            severity: 'high',
            title: '复核对象存储凭证轮换状态',
            detail: '确认华东二区访问密钥生效且连续 3 次上传成功',
            category: 'incident',
          },
        ],
        outgoingNote: '白班期间已定位凭证签名偏差，夜班重点盯防 02:00 定时备份窗口。',
        degradedSources: [],
      },
      contentSha256: '4b8c2a1f9e0d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b',
      createdBy: 1,
      createdAt: iso(-4 * HOUR),
    },
  ];

  // 5. 运维配方与声明式自动化规则（GET /sop-recipes, /automation-rules）
  const sopRecipes = [
    {
      id: 'rcp-sre-01',
      slug: 'sre-failed-backup-triage',
      name: '备份失败自动诊断与补跑配方',
      category: 'sre_incident',
      description: '拉取失败执行日志、检索知识库排障手册并通知值守数字员工生成补跑方案。',
      version: 3,
      projectId: 'p-1001',
      paramsSchema: [
        { key: 'env', label: '目标环境', type: 'env', required: true, defaultValue: 'prod' },
        { key: 'maxRetry', label: '最大补跑次数', type: 'number', required: false, defaultValue: 2, min: 1, max: 5 },
      ],
      steps: [
        {
          stepKey: 'collect-logs',
          order: 1,
          kind: 'sop_step',
          title: '收集失败任务上下文与日志',
          instruction: '拉取最近一次失败执行的 stdout/stderr 与节点资源指标',
          targetRef: 't-1001',
          riskLevel: 'low',
          requiresApproval: false,
          estimatedDurationSec: 45,
          onFailure: 'abort',
          dependsOn: [],
        },
        {
          stepKey: 'kb-lookup',
          order: 2,
          kind: 'kb_query',
          title: '匹配知识库历史故障案例',
          instruction: '按错误码与关键词检索 runbooks/db 目录',
          targetRef: 'runbooks/db',
          riskLevel: 'low',
          requiresApproval: false,
          estimatedDurationSec: 20,
          onFailure: 'continue',
          dependsOn: ['collect-logs'],
        },
        {
          stepKey: 'approval-rerun',
          order: 3,
          kind: 'approval_gate',
          title: '人工审批生产补跑',
          instruction: '确认补跑参数不会触发连接池抖动',
          targetRef: null,
          riskLevel: 'high',
          requiresApproval: true,
          estimatedDurationSec: 120,
          onFailure: 'escalate',
          dependsOn: ['kb-lookup'],
        },
      ],
      defaultRiskLevel: 'high',
      isBuiltin: true,
      source: 'builtin',
      usageCount: 38,
      stepCount: 3,
      paramCount: 2,
      hasApprovalGate: true,
      estimatedDurationSec: 185,
      createdBy: 1,
      createdAt: iso(-45 * DAY),
      updatedAt: iso(-3 * DAY),
    },
    {
      id: 'rcp-rel-02',
      slug: 'release-canary-gate',
      name: '灰度发布前健康检查与放行流',
      category: 'release_ops',
      description: '发布前自动巡检执行器在线率、审批队列与错误预算，通过后推送放行简报。',
      version: 2,
      projectId: 'p-1001',
      paramsSchema: [
        { key: 'service', label: '服务名', type: 'string', required: true, defaultValue: 'gateway-api' },
      ],
      steps: [
        {
          stepKey: 'consult-sre',
          order: 1,
          kind: 'employee_consult',
          title: '咨询 SRE 数字员工当前健康度',
          instruction: '核查近 1 小时错误率与队列积压',
          targetRef: 'emp-sre-01',
          riskLevel: 'low',
          requiresApproval: false,
          estimatedDurationSec: 30,
          onFailure: 'abort',
          dependsOn: [],
        },
        {
          stepKey: 'notify-channel',
          order: 2,
          kind: 'webhook_notify',
          title: '推送灰度放行通知',
          instruction: '向发布群发送健康检查结论',
          targetRef: 'release-watch-feed',
          riskLevel: 'low',
          requiresApproval: false,
          estimatedDurationSec: 10,
          onFailure: 'continue',
          dependsOn: ['consult-sre'],
        },
      ],
      defaultRiskLevel: 'medium',
      isBuiltin: true,
      source: 'builtin',
      usageCount: 21,
      stepCount: 2,
      paramCount: 1,
      hasApprovalGate: false,
      estimatedDurationSec: 40,
      createdBy: 1,
      createdAt: iso(-30 * DAY),
      updatedAt: iso(-5 * DAY),
    },
    {
      id: 'rcp-cost-03',
      slug: 'cost-spike-guard',
      name: '模型费用突增分析与降级建议',
      category: 'cost_ops',
      description: '统计过去 2 小时各项目 Token 消耗突增点并生成模型路由调整草案。',
      version: 1,
      projectId: 'p-1002',
      paramsSchema: [
        { key: 'thresholdUsd', label: '突增阈值（USD）', type: 'number', required: true, defaultValue: 50 },
      ],
      steps: [
        {
          stepKey: 'analyze-cost',
          order: 1,
          kind: 'employee_consult',
          title: '由成本分析师生成突增归因',
          instruction: '按项目/员工汇总近 2 小时调用成本 Top 5',
          targetRef: 'emp-fin-03',
          riskLevel: 'low',
          requiresApproval: false,
          estimatedDurationSec: 60,
          onFailure: 'continue',
          dependsOn: [],
        },
      ],
      defaultRiskLevel: 'low',
      isBuiltin: false,
      source: 'custom',
      usageCount: 7,
      stepCount: 1,
      paramCount: 1,
      hasApprovalGate: false,
      estimatedDurationSec: 60,
      createdBy: 1,
      createdAt: iso(-12 * DAY),
      updatedAt: iso(-2 * DAY),
    },
  ];

  const automationRules = [
    {
      id: 'rule-001',
      name: '核心备份任务连续失败自动拉起作战室',
      description: '生产库备份任务失败且退出码非 0 时自动建 SEV2 作战室并通知主值守。',
      projectId: 'p-1001',
      enabled: true,
      eventSource: 'task_failed',
      eventPattern: 'task.backup.*',
      conditions: [
        { field: 'payload.env', op: 'eq', value: 'prod' },
        { field: 'payload.exitCode', op: 'neq', value: 0 },
      ],
      actionKind: 'open_war_room',
      actionConfig: { severity: 'sev2', titleTemplate: '备份失败告警：{{eventKey}}' },
      dedupKeyTemplate: '{{eventSource}}:{{payload.taskId}}',
      cooldownSeconds: 900,
      maxFiresPerHour: 4,
      firesLastHour: 1,
      suppressedCount: 2,
      lastFiredAt: iso(-90 * MIN),
      createdBy: 1,
      createdAt: iso(-25 * DAY),
      updatedAt: iso(-1 * DAY),
    },
    {
      id: 'rule-002',
      name: '预算池超速告警唤醒成本治理员工',
      description: '当网关预算池燃尽率超过 85% 时唤醒数字员工输出节流方案。',
      projectId: 'p-1002',
      enabled: true,
      eventSource: 'quota_alert',
      eventPattern: 'budget.burn.*',
      conditions: [{ field: 'payload.utilizationPct', op: 'gte', value: 85 }],
      actionKind: 'wake_employee',
      actionConfig: { employeeId: 'emp-fin-03', prompt: '请排查预算超速来源并提出优化建议' },
      dedupKeyTemplate: 'quota:{{payload.targetId}}',
      cooldownSeconds: 1800,
      maxFiresPerHour: 2,
      firesLastHour: 0,
      suppressedCount: 0,
      lastFiredAt: iso(-18 * HOUR),
      createdBy: 1,
      createdAt: iso(-14 * DAY),
      updatedAt: iso(-3 * DAY),
    },
    {
      id: 'rule-003',
      name: '配置漂移检测触发 SOP 核验',
      description: '检测到生产执行器环境变量漂移时自动触发核验 SOP（当前暂停待联调）。',
      projectId: 'p-1001',
      enabled: false,
      eventSource: 'drift_detected',
      eventPattern: 'executor.env.*',
      conditions: [{ field: 'payload.severity', op: 'in', value: ['high', 'critical'] }],
      actionKind: 'trigger_sop',
      actionConfig: { sopSlug: 'weekly-db-maintenance' },
      dedupKeyTemplate: 'drift:{{payload.executorId}}',
      cooldownSeconds: 600,
      maxFiresPerHour: 6,
      firesLastHour: 0,
      suppressedCount: 1,
      lastFiredAt: null,
      createdBy: 1,
      createdAt: iso(-7 * DAY),
      updatedAt: iso(-1 * DAY),
    },
  ];

  // 6. 知识库文档（GET /kb-docs）
  const kbDocs = [
    {
      id: 'kb-001',
      title: '生产数据库全量备份与异常恢复手册',
      content: '# 备份异常处置\n1. 检查 OSS 访问凭证有效期与时钟偏移；\n2. 核对执行器磁盘剩余空间 > 30GB；\n3. 审批后触发单库补跑。',
      folder: 'runbooks/db',
      tags: ['postgresql', 'backup', 'sre'],
      visibility: 'project',
      sensitivity: 'internal',
      projectId: 'p-1001',
      aclUserIds: [1, 2],
      ownerUserId: 1,
      version: 5,
      updatedByUserId: 1,
      createdAt: iso(-60 * DAY),
      updatedAt: iso(-6 * HOUR),
      archivedAt: null,
    },
    {
      id: 'kb-002',
      title: 'LLM 网关多供应商熔断与路由权重配置指南',
      content: '# 路由权重说明\n主链路使用高可用模型，超时 > 15s 自动切换备用路由并记录成本归因标签。',
      folder: 'architecture/gateway',
      tags: ['llm-gateway', 'routing', 'cost'],
      visibility: 'authenticated',
      sensitivity: 'public',
      projectId: null,
      aclUserIds: [],
      ownerUserId: 1,
      version: 3,
      updatedByUserId: 1,
      createdAt: iso(-40 * DAY),
      updatedAt: iso(-2 * DAY),
      archivedAt: null,
    },
    {
      id: 'kb-003',
      title: '高危工具审批红线与脱敏留痕规范',
      content: '# 审批红线\n涉及生产写入、外部推送、密钥轮换的动作一律经过人工二次确认，并保留参数摘要。',
      folder: 'security/audit',
      tags: ['security', 'approval', 'compliance'],
      visibility: 'authenticated',
      sensitivity: 'confidential',
      projectId: null,
      aclUserIds: [],
      ownerUserId: 1,
      version: 2,
      updatedByUserId: 1,
      createdAt: iso(-25 * DAY),
      updatedAt: iso(-4 * DAY),
      archivedAt: null,
    },
    {
      id: 'kb-004',
      title: '新入职数字员工 24x7 值守交接清单模板',
      content: '# 交接清单\n- 未关闭事故单\n- 待审批项与超时风险\n- 近 12 小时失败任务摘要',
      folder: 'onboarding/sre',
      tags: ['shift-roster', 'handoff'],
      visibility: 'private',
      sensitivity: 'internal',
      projectId: 'p-1001',
      aclUserIds: [1],
      ownerUserId: 1,
      version: 1,
      updatedByUserId: 1,
      createdAt: iso(-8 * DAY),
      updatedAt: iso(-1 * DAY),
      archivedAt: null,
    },
  ];

  // 7. MCP 服务器（GET /mcp-servers）
  const mcpServers = [
    {
      id: 'mcp-01',
      name: 'GitLab 代码仓与 MR 工具集',
      url: 'https://mcp.internal.local/gitlab/sse',
      enabled: true,
      allowPrivateNetwork: true,
      status: 'connected',
      lastError: null,
      lastConnectedAt: iso(-8 * MIN),
      toolCount: 2,
      toolsHash: 'a91f4c02e8b3',
      hasToken: true,
      trustReadOnlyAnnotations: true,
      authRequired: false,
      toolsCache: [
        {
          name: 'gitlab.list_merge_requests',
          description: '列出指定仓库待审合并请求',
          inputSchema: { type: 'object', properties: { project: { type: 'string' }, state: { type: 'string' } } },
          readOnlyHint: true,
        },
        {
          name: 'gitlab.post_review_comment',
          description: '向合并请求发表审查意见',
          inputSchema: { type: 'object', properties: { mrIid: { type: 'number' }, body: { type: 'string' } } },
          readOnlyHint: false,
          destructiveHint: false,
        },
      ],
      createdBy: 1,
      createdAt: iso(-45 * DAY),
      updatedAt: iso(-8 * MIN),
    },
    {
      id: 'mcp-02',
      name: 'Prometheus 指标与告警查询网关',
      url: 'https://mcp.internal.local/prom/sse',
      enabled: true,
      allowPrivateNetwork: true,
      status: 'connected',
      lastError: null,
      lastConnectedAt: iso(-3 * MIN),
      toolCount: 2,
      toolsHash: 'c20e7d81f1a0',
      hasToken: true,
      trustReadOnlyAnnotations: true,
      authRequired: false,
      toolsCache: [
        {
          name: 'prom.query_range',
          description: '查询时间区间指标序列',
          inputSchema: { type: 'object', properties: { expr: { type: 'string' }, step: { type: 'string' } } },
          readOnlyHint: true,
        },
        {
          name: 'prom.active_alerts',
          description: '拉取当前触发中的告警列表',
          inputSchema: { type: 'object', properties: { severity: { type: 'string' } } },
          readOnlyHint: true,
        },
      ],
      createdBy: 1,
      createdAt: iso(-30 * DAY),
      updatedAt: iso(-3 * MIN),
    },
    {
      id: 'mcp-03',
      name: '工单系统同步适配器（测试环境）',
      url: 'https://mcp-staging.internal.local/tickets/sse',
      enabled: false,
      allowPrivateNetwork: true,
      status: 'error',
      lastError: '握手超时：upstream 504 Gateway Timeout',
      lastConnectedAt: iso(-2 * DAY),
      toolCount: 0,
      toolsHash: null,
      hasToken: false,
      trustReadOnlyAnnotations: false,
      authRequired: false,
      toolsCache: [],
      createdBy: 1,
      createdAt: iso(-12 * DAY),
      updatedAt: iso(-5 * HOUR),
    },
  ];

  // 8. 成本分摊与预算燃尽预测（GET /cost-attribution, /cost-attribution/forecast）
  const costAttribution = {
    items: [
      {
        key: 'p-1001',
        label: '核心交易运维与调度',
        calls: 680,
        promptTokens: 4_820_000,
        completionTokens: 910_000,
        costMicroUsd: '16450000',
        pricedCalls: 672,
        unpricedCalls: 8,
        agentStepCostMicroUsd: '16120000',
        agentStepCostUsd: 16.12,
        reconciliationDeltaMicroUsd: '330000',
        reconciliationDeltaUsd: 0.33,
        agentStepCount: 412,
      },
      {
        key: 'p-1002',
        label: '财务自动化与对账流水线',
        calls: 420,
        promptTokens: 2_640_000,
        completionTokens: 540_000,
        costMicroUsd: '9250000',
        pricedCalls: 414,
        unpricedCalls: 6,
        agentStepCostMicroUsd: '9100000',
        agentStepCostUsd: 9.1,
        reconciliationDeltaMicroUsd: '150000',
        reconciliationDeltaUsd: 0.15,
        agentStepCount: 256,
      },
      {
        key: 'p-1000',
        label: '默认项目',
        calls: 140,
        promptTokens: 780_000,
        completionTokens: 165_000,
        costMicroUsd: '2900000',
        pricedCalls: 136,
        unpricedCalls: 4,
        agentStepCostMicroUsd: '2880000',
        agentStepCostUsd: 2.88,
        reconciliationDeltaMicroUsd: '20000',
        reconciliationDeltaUsd: 0.02,
        agentStepCount: 94,
      },
    ],
    total: 3,
    page: 1,
    pageSize: 20,
    summary: {
      totalCostMicroUsd: '28600000',
      totalCalls: 1240,
      unpricedCalls: 18,
      unpricedCoverage: 18 / 1240,
      amountIsLowerBound: true,
      totalAgentStepCostMicroUsd: '28100000',
      agentStepCostUsd: 28.1,
      reconciliationDeltaMicroUsd: '500000',
      reconciliationDeltaUsd: 0.5,
    },
  };

  const dailySeries = Array.from({ length: 28 }, (_, idx) => {
    const offset = idx - 27;
    const micro = 850_000 + ((idx * 173_000) % 620_000);
    return {
      date: utcDateKey(offset),
      actualMicroUsd: String(micro),
      actualUsd: Number((micro / 1_000_000).toFixed(4)),
      projectedMicroUsd: null,
      projectedUsd: null,
      isForecast: false,
    };
  });
  const forecastPoints = Array.from({ length: 7 }, (_, idx) => {
    const micro = 1_180_000 + idx * 45_000;
    return {
      date: utcDateKey(idx + 1),
      actualMicroUsd: '0',
      actualUsd: 0,
      projectedMicroUsd: String(micro),
      projectedUsd: Number((micro / 1_000_000).toFixed(4)),
      isForecast: true,
    };
  });

  const budgetForecast = {
    generatedAt: nowIso,
    scope: 'global',
    days: 84,
    summary: {
      totalPools: 3,
      overPaceCount: 1,
      atRiskCount: 1,
      watchCount: 0,
      okCount: 1,
      spikeCount: 0,
      avgDailyBurnMicroUsd: '1120000',
    },
    pools: [
      {
        scope: 'project',
        targetId: 'p-1001',
        targetKey: 'project:p-1001',
        label: '核心交易运维与调度 · 月度预算',
        periodType: 'month',
        periodKey: utcDateKey(0).slice(0, 7),
        periodStart: `${utcDateKey(0).slice(0, 7)}-01T00:00:00.000Z`,
        periodEnd: iso(5 * DAY),
        unit: 'micro_usd',
        spent: 16_450_000,
        cap: 20_000_000,
        spentUsd: 16.45,
        capUsd: 20.0,
        utilizationPct: 82.25,
        periodElapsedPct: 76.0,
        burnRatePerDay: 720_000,
        projectedPeriodEndSpend: 21_600_000,
        projectedExhaustionAt: iso(4 * DAY),
        riskLevel: 'over_pace',
        lastHourSpend: 42_000,
        avgHourlySpend7d: 31_000,
        spikeRatio: 1.35,
        isSpike: false,
      },
      {
        scope: 'employee',
        targetId: 'emp-sre-01',
        targetKey: 'employee:emp-sre-01',
        label: '林值守 · SRE 稳定性工程师',
        periodType: 'month',
        periodKey: utcDateKey(0).slice(0, 7),
        periodStart: `${utcDateKey(0).slice(0, 7)}-01T00:00:00.000Z`,
        periodEnd: iso(5 * DAY),
        unit: 'ru',
        spent: 740,
        cap: 1000,
        spentUsd: null,
        capUsd: null,
        utilizationPct: 74.0,
        periodElapsedPct: 76.0,
        burnRatePerDay: 32,
        projectedPeriodEndSpend: 910,
        projectedExhaustionAt: null,
        riskLevel: 'at_risk',
        lastHourSpend: 2,
        avgHourlySpend7d: 1.4,
        spikeRatio: 1.42,
        isSpike: false,
      },
      {
        scope: 'project',
        targetId: 'p-1002',
        targetKey: 'project:p-1002',
        label: '财务自动化与对账流水线 · 月度预算',
        periodType: 'month',
        periodKey: utcDateKey(0).slice(0, 7),
        periodStart: `${utcDateKey(0).slice(0, 7)}-01T00:00:00.000Z`,
        periodEnd: iso(5 * DAY),
        unit: 'micro_usd',
        spent: 9_250_000,
        cap: 25_000_000,
        spentUsd: 9.25,
        capUsd: 25.0,
        utilizationPct: 37.0,
        periodElapsedPct: 76.0,
        burnRatePerDay: 400_000,
        projectedPeriodEndSpend: 12_000_000,
        projectedExhaustionAt: null,
        riskLevel: 'ok',
        lastHourSpend: 16_000,
        avgHourlySpend7d: 17_000,
        spikeRatio: 0.94,
        isSpike: false,
      },
    ],
    dailySeries,
    forecastPoints,
  };

  // 9. 事故作战室（GET /incident-war-room, /incident-war-room/:id）
  const warRooms = [
    {
      id: 'wr-101',
      projectId: 'p-1001',
      title: '上海金融中心机房对象存储上传延迟突增',
      severity: 'SEV1',
      status: 'mitigating',
      summary: '夜间全量备份上传 P99 升至 18.4s 并出现 2 次签名校验超时，已切换华东二区备用通道止血。',
      leadUserId: 1,
      linkedExecutionIds: ['e-9001'],
      linkedSessionIds: [sessionId],
      linkedOrchestrationRunIds: [],
      linkedSopIds: ['sop-5001'],
      participatingEmployeeIds: ['emp-sre-01', 'emp-sec-02'],
      actionItems: [
        {
          id: 'act-1',
          title: '将备份脚本切换至双活对象存储终端并验证 MD5',
          kind: 'sop',
          status: 'done',
          ownerNote: '林值守已完成灰度验证',
          targetRef: 'sop-5001',
        },
        {
          id: 'act-2',
          title: '补充上传耗时 > 8s 熔断告警与自动重试退避监控',
          kind: 'monitor',
          status: 'open',
          ownerNote: '需在今日 18:00 前上线',
          targetRef: 'prom.query_range',
        },
      ],
      createdBy: 1,
      resolvedAt: null,
      createdAt: iso(-95 * MIN),
      updatedAt: iso(-12 * MIN),
      events: [
        {
          id: 'wrev-1',
          warRoomId: 'wr-101',
          eventKind: 'alert',
          title: '触发告警：生产库全量备份退出码 2',
          detail: '执行器 ex-3001 上报 OSS SignatureDoesNotMatch，连续重试 3 次未恢复。',
          sourceRef: 'e-9001',
          actorUserId: null,
          actorEmployeeId: 'emp-sre-01',
          occurredAt: iso(-94 * MIN),
          createdAt: iso(-94 * MIN),
        },
        {
          id: 'wrev-2',
          warRoomId: 'wr-101',
          eventKind: 'triage',
          title: '定位根因：主通道临时凭证轮换窗口未同步',
          detail: '比对执行器环境变量与密钥库版本，发现上海节点滞后 1 个轮换批次。',
          sourceRef: sessionId,
          actorUserId: 1,
          actorEmployeeId: null,
          occurredAt: iso(-62 * MIN),
          createdAt: iso(-62 * MIN),
        },
        {
          id: 'wrev-3',
          warRoomId: 'wr-101',
          eventKind: 'mitigation',
          title: '止血措施生效：切换备用终端并重放补跑',
          detail: '已刷新凭证并切换备用通道，抽样 1.2GB 分片上传耗时恢复至 1.8s。',
          sourceRef: 'sop-5001',
          actorUserId: 1,
          actorEmployeeId: 'emp-sre-01',
          occurredAt: iso(-18 * MIN),
          createdAt: iso(-18 * MIN),
        },
      ],
    },
    {
      id: 'wr-102',
      projectId: 'p-1002',
      title: '发票同步下游回调偶发 429 限流',
      severity: 'SEV2',
      status: 'open',
      summary: '早高峰批次并发超出下游接口配额，正在评估限速并发阈值。',
      leadUserId: 1,
      linkedExecutionIds: [],
      linkedSessionIds: [],
      linkedOrchestrationRunIds: [],
      linkedSopIds: [],
      participatingEmployeeIds: ['emp-sre-01'],
      actionItems: [
        {
          id: 'act-3',
          title: '将发票回调执行器并发上限从 16 调降至 8',
          kind: 'config',
          status: 'open',
          ownerNote: '待审批中心确认',
        },
      ],
      createdBy: 1,
      resolvedAt: null,
      createdAt: iso(-4 * HOUR),
      updatedAt: iso(-35 * MIN),
      events: [
        {
          id: 'wrev-4',
          warRoomId: 'wr-102',
          eventKind: 'alert',
          title: '回调成功率跌破 95%',
          detail: '10 分钟内累计返回 19 次 HTTP 429 Too Many Requests。',
          sourceRef: null,
          actorUserId: null,
          actorEmployeeId: 'emp-sre-01',
          occurredAt: iso(-4 * HOUR),
          createdAt: iso(-4 * HOUR),
        },
      ],
    },
    {
      id: 'wr-103',
      projectId: 'p-1001',
      title: '测试集群调度器心跳短暂抖动',
      severity: 'SEV3',
      status: 'resolved',
      summary: '宿主机维护引发 20 秒心跳抖动，已自动恢复，无任务丢失。',
      leadUserId: 1,
      linkedExecutionIds: [],
      linkedSessionIds: [],
      linkedOrchestrationRunIds: [],
      linkedSopIds: [],
      participatingEmployeeIds: [],
      actionItems: [],
      createdBy: 1,
      resolvedAt: iso(-22 * HOUR),
      createdAt: iso(-26 * HOUR),
      updatedAt: iso(-22 * HOUR),
      events: [],
    },
  ];

  // 10. 多员工圆桌协作（GET /roundtables, /roundtables/:id, /roundtables/:id/minutes）
  const rtParticipants1 = [
    {
      id: 'rtp-1',
      roomId: 'rt-001',
      employeeId: 'emp-sre-01',
      roleLabel: 'SRE 架构评审',
      displayName: employees[0].name,
      dispatchStatus: 'replied',
      lastLatencyMs: 1420,
      turnCount: 2,
      sortOrder: 1,
      createdAt: iso(-3 * HOUR),
    },
    {
      id: 'rtp-2',
      roomId: 'rt-001',
      employeeId: 'emp-sec-02',
      roleLabel: '安全与合规评审',
      displayName: employees[1].name,
      dispatchStatus: 'replied',
      lastLatencyMs: 1680,
      turnCount: 1,
      sortOrder: 2,
      createdAt: iso(-3 * HOUR),
    },
    {
      id: 'rtp-3',
      roomId: 'rt-001',
      employeeId: 'emp-fin-03',
      roleLabel: '成本预算评审',
      displayName: employees[2].name,
      dispatchStatus: 'idle',
      lastLatencyMs: 980,
      turnCount: 1,
      sortOrder: 3,
      createdAt: iso(-3 * HOUR),
    },
  ];
  const rtTurns1 = [
    {
      id: 'turn-1',
      roomId: 'rt-001',
      roundNo: 1,
      speakerType: 'human',
      speakerUserId: 1,
      employeeId: null,
      speakerLabel: 'admin',
      content: '请各位从稳定性、安全合规、模型成本三个维度评审「全自动夜间备份补跑」上线方案。',
      mentionedEmployeeIds: ['emp-sre-01', 'emp-sec-02', 'emp-fin-03'],
      stance: 'proposal',
      createdAt: iso(-170 * MIN),
    },
    {
      id: 'turn-2',
      roomId: 'rt-001',
      roundNo: 1,
      speakerType: 'employee',
      speakerUserId: null,
      employeeId: 'emp-sre-01',
      speakerLabel: employees[0].name,
      content: '支持自动诊断与参数预填，但生产库补跑建议保留冷却窗口（≥15 分钟）并限制单节点并发 ≤2，避免打满主库 IO。',
      mentionedEmployeeIds: [],
      stance: 'support',
      createdAt: iso(-168 * MIN),
    },
    {
      id: 'turn-3',
      roomId: 'rt-001',
      roundNo: 1,
      speakerType: 'employee',
      speakerUserId: null,
      employeeId: 'emp-sec-02',
      speakerLabel: employees[1].name,
      content: '关注点：涉及凭证刷新与生产对象存储写入时必须落审计快照，不可直接走免审通道，建议增加审批门控。',
      mentionedEmployeeIds: ['emp-sre-01'],
      stance: 'concern',
      createdAt: iso(-165 * MIN),
    },
    {
      id: 'turn-4',
      roomId: 'rt-001',
      roundNo: 1,
      speakerType: 'employee',
      speakerUserId: null,
      employeeId: 'emp-fin-03',
      speakerLabel: employees[2].name,
      content: '按当前日均 2 次异常估算，诊断阶段切换轻量模型可节省约 42% Token 开销，月增成本控制在 $1.8 以内。',
      mentionedEmployeeIds: [],
      stance: 'proposal',
      createdAt: iso(-160 * MIN),
    },
  ];
  const rtMinutes1 = {
    schemaVersion: 'roundtable-minutes.v1',
    roomId: 'rt-001',
    title: '夜间备份自动补跑方案三方评审',
    topic: '评估夜间备份失败自动诊断与受控补跑的上线边界',
    moderatorMode: 'round_robin',
    roundsCompleted: 1,
    generatedAt: iso(-20 * MIN),
    summary: '三方达成一致：诊断与知识库检索全自动执行，涉及凭证轮换与生产补跑保留人工审批门控，并启用轻量模型控制预算。',
    consensus: [
      '日志拉取与知识库排障检索可全自动运行',
      '单节点补跑并发上限固定为 2，冷却窗口 15 分钟',
    ],
    dissents: ['安全侧反对对凭证刷新步骤开放免审白名单'],
    risks: ['极端情况下连续失败可能触发告警风暴，需要去重指纹限频'],
    actionItems: [
      {
        id: 'rt-act-1',
        title: '在运维配方中追加审批门控步骤与去重模板',
        ownerEmployeeId: 'emp-sre-01',
        ownerLabel: employees[0].name,
        priority: 'high',
        sourceTurnId: 'turn-3',
      },
    ],
    participantStats: rtParticipants1.map((p) => ({
      employeeId: p.employeeId,
      displayName: p.displayName,
      roleLabel: p.roleLabel,
      turnCount: p.turnCount,
      dispatchStatus: p.dispatchStatus,
      lastLatencyMs: p.lastLatencyMs,
      stances: { support: 1, concern: 0, proposal: 1, neutral: 0 },
    })),
    markdown: '# 夜间备份自动补跑方案三方评审\n\n- 共识：诊断全自动、补跑走审批门控。\n- 行动项：补充去重指纹与冷却窗口。',
    contentSha256: '9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e',
    scrubbed: true,
  };

  const roundtables = [
    {
      id: 'rt-001',
      projectId: 'p-1001',
      title: '夜间备份自动补跑方案三方评审',
      topic: '评估夜间备份失败自动诊断与受控补跑的上线边界',
      moderatorMode: 'round_robin',
      maxRounds: 6,
      currentRound: 1,
      status: 'active',
      minutesSha256: rtMinutes1.contentSha256,
      createdBy: 1,
      concludedAt: null,
      createdAt: iso(-3 * HOUR),
      updatedAt: iso(-20 * MIN),
      participantCount: rtParticipants1.length,
      turnCount: rtTurns1.length,
      participants: rtParticipants1,
      turns: rtTurns1,
      minutes: rtMinutes1,
    },
    {
      id: 'rt-002',
      projectId: 'p-1002',
      title: 'Q4 模型路由降本增效复盘会',
      topic: '对比高配模型与轻量模型在工单初筛上的准确率与成本',
      moderatorMode: 'debate',
      maxRounds: 4,
      currentRound: 2,
      status: 'concluded',
      minutesSha256: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b',
      createdBy: 1,
      concludedAt: iso(-1 * DAY),
      createdAt: iso(-2 * DAY),
      updatedAt: iso(-1 * DAY),
      participantCount: 2,
      turnCount: 2,
      participants: rtParticipants1.slice(0, 2).map((p) => ({ ...p, roomId: 'rt-002' })),
      turns: rtTurns1.slice(0, 2).map((t) => ({ ...t, roomId: 'rt-002' })),
      minutes: { ...rtMinutes1, roomId: 'rt-002', title: 'Q4 模型路由降本增效复盘会' },
    },
  ];

  // 11. 可用模型目录（严格对齐 AvailableModelsResponse: fast / balanced / reasoning）
  const availableModels = {
    aliases: [
      {
        alias: 'fast',
        label: '极速响应',
        description: '低延迟轻量模型，适合常规问答与检索',
        tier: 'fast',
        configured: true,
        healthy: true,
        target: { provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-4.1-mini' },
        capabilities: { vision: true, tools: true, contextWindow: 128000, tier: 'fast' },
      },
      {
        alias: 'balanced',
        label: '均衡主力',
        description: '质量与成本均衡，适合自动化编排与日常任务',
        tier: 'balanced',
        configured: true,
        healthy: true,
        target: { provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-sonnet-4-6' },
        capabilities: { vision: true, tools: true, contextWindow: 200000, tier: 'balanced' },
      },
      {
        alias: 'reasoning',
        label: '深度推理',
        description: '面向复杂排障与架构评审的高推理模型',
        tier: 'reasoning',
        configured: true,
        healthy: true,
        target: { provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-opus-4-6' },
        capabilities: { vision: true, tools: true, contextWindow: 200000, tier: 'reasoning' },
      },
    ],
    models: [
      {
        provider: 'openai',
        providerLabel: 'OpenAI',
        model: 'gpt-4.1-mini',
        label: 'GPT-4.1 Mini',
        healthy: true,
        inCooldown: false,
        isDefault: false,
        capabilities: { vision: true, tools: true, contextWindow: 128000, tier: 'fast' },
      },
      {
        provider: 'anthropic',
        providerLabel: 'Anthropic',
        model: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6',
        healthy: true,
        inCooldown: false,
        isDefault: true,
        capabilities: { vision: true, tools: true, contextWindow: 200000, tier: 'balanced' },
      },
    ],
    defaultSelection: { alias: 'balanced', provider: 'anthropic', model: 'claude-sonnet-4-6' },
    restrictedByPolicy: false,
  };

  // 12. 运维运行简报摘要（GET /ops-briefing/summary）
  const opsBriefingSummary = {
    generatedAt: nowIso,
    windowHours: 24,
    healthScore: 91,
    healthLevel: 'healthy',
    executions: {
      total: 128,
      succeeded: 121,
      failed: 5,
      running: 2,
      passRatePct: 96.0,
      topFailingTasks: [
        {
          taskId: 't-1001',
          taskName: '生产库每日全量备份',
          failCount: 2,
          lastError: 'OSS 上传失败: SignatureDoesNotMatch',
        },
      ],
    },
    approvals: { pendingCount: 3, oldestPendingMinutes: 25 },
    sessions: { totalInWindow: 18, runningCount: 1, waitingApprovalCount: 1, failedCount: 1 },
    integrations: {
      unhealthyMcpCount: 1,
      failingSubscriptionsCount: 0,
      deadLetterCount: 0,
      expiringCredentialsCount: 0,
    },
    actionItems: [
      {
        severity: 'high',
        category: 'approvals',
        titleZh: '有 3 条待审批动作等待确认',
        titleEn: '3 pending approvals awaiting decision',
        route: '/approval-center',
        count: 3,
      },
    ],
    degradedSections: [],
  };

  return {
    activeSessionSummary,
    secondSessionSummary,
    activeSessionDetail,
    employees,
    approvalItems,
    slaRules,
    shiftRosters,
    shiftCoverage,
    handoffBriefs,
    sopRecipes,
    automationRules,
    kbDocs,
    mcpServers,
    costAttribution,
    budgetForecast,
    warRooms,
    roundtables,
    availableModels,
    opsBriefingSummary,
  };
}

/** 生成 7x24 = 168 格的值守覆盖雷达，含覆盖/重叠/空窗数据。 */
function buildShiftCoverage(shifts, employees) {
  const cells = [];
  let coveredHours = 0;
  let uncoveredHours = 0;
  let overlapHours = 0;

  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      const slotIndex = dayOfWeek * 24 + hour;
      const minute = hour * 60;
      const matched = shifts.filter(
        (s) => s.enabled && s.daysOfWeek.includes(dayOfWeek) && minute >= s.startMinute && minute < s.endMinute,
      );
      let status = 'uncovered';
      if (matched.length === 1) {
        status = 'covered';
        coveredHours += 1;
      } else if (matched.length > 1) {
        status = 'overlap';
        coveredHours += 1;
        overlapHours += 1;
      } else {
        uncoveredHours += 1;
      }
      cells.push({
        slotIndex,
        dayOfWeek,
        hour,
        status,
        shiftCount: matched.length,
        shifts: matched.map((s) => ({
          shiftId: s.id,
          shiftName: s.name,
          employeeId: s.employeeId,
          employeeName: s.employeeName,
          roleSlot: s.roleSlot,
        })),
      });
    }
  }

  return {
    targetTimezone: 'Asia/Shanghai',
    roleSlotFilter: null,
    projectId: null,
    referenceWeekStartIso: iso(-3 * DAY),
    totalHours: 168,
    coveredHours,
    uncoveredHours,
    overlapHours,
    coveragePct: Number(((coveredHours / 168) * 100).toFixed(1)),
    activeShiftCount: shifts.filter((s) => s.enabled).length,
    cells,
    gapRanges: [
      {
        startSlot: 0,
        endSlot: 17,
        startDayOfWeek: 0,
        startHour: 0,
        endDayOfWeek: 0,
        endHour: 18,
        durationHours: 18,
      },
      {
        startSlot: 24,
        endSlot: 32,
        startDayOfWeek: 1,
        startHour: 0,
        endDayOfWeek: 1,
        endHour: 9,
        durationHours: 9,
      },
    ],
    overlapRanges: [
      {
        startSlot: 2 * 24 + 16,
        endSlot: 2 * 24 + 19,
        startDayOfWeek: 2,
        startHour: 16,
        endDayOfWeek: 2,
        endHour: 20,
        durationHours: 4,
        maxConcurrency: 2,
        shiftIds: ['shift-day-01', 'shift-rel-03'],
      },
    ],
    employeeLoads: [
      {
        employeeId: employees[0].id,
        employeeName: employees[0].name,
        hoursPerWeek: 53,
        shiftCount: 2,
        roleSlots: ['primary_oncall', 'release_watch'],
        overloadWarning: false,
      },
      {
        employeeId: employees[1].id,
        employeeName: employees[1].name,
        hoursPerWeek: 42,
        shiftCount: 1,
        roleSlots: ['night_ops'],
        overloadWarning: false,
      },
    ],
    overloadedEmployeeIds: [],
    generatedAt: iso(0),
  };
}

/** 未知只读 GET 路径的兜底返回：按路径尾缀给最合理的结构，避免页面渲染报错。 */
function fallbackJsonForGet(pathname) {
  if (/unread-count|\/count$/.test(pathname)) return { count: 0 };
  if (/\/summary$/.test(pathname)) return { pending: 0, total: 0, items: [] };
  if (/\/active$/.test(pathname)) return { active: false, items: [] };
  if (/\/prefs$|\/preferences$|\/settings$/.test(pathname)) return {};
  return { items: [], data: [], list: [], total: 0, page: 1, pageSize: 20, totalPages: 0 };
}

// ── stress 极端数据放大 ──────────────────────────────────────────────────────

/** 60+ 字超长标题：中文无空格，最容易把窄列/页头挤成多行或截断。 */
const STRESS_LONG_TITLE =
  '生产环境跨区域容灾切换演练与全链路回归验证任务清单（覆盖十二个执行节点、三个审批环节与两组外部依赖）';
/** 无空格超长 URL 路径：用于验证表格单元格的 overflow-wrap / word-break。 */
const STRESS_LONG_URL_SUFFIX = `/${'a'.repeat(72)}`;
/** 1e9 级数值：金额/计数类统一放大，制造数字列宽与图表刻度压力。 */
const STRESS_BIG_NUMBER = 1_000_000_000;

/** 只放大「计数/金额」语义的数值键，避免把分页、百分比、状态码一起打爆。 */
const STRESS_NUMBER_KEY_RE =
  /^(total|totalTasks|todayRuns|totalExecutors|onlineExecutors|success|failed|running|timeout|count|counts|calls|promptTokens|completionTokens|totalTaskCount|failedTaskCount|runningTaskCount|totalScheduledTasks|activeCronTasks|waiting|active|delayed|completed|totalCalls|invocations|spent|cap|size)$/i;
/** 金额字段常以字符串传输（避免 JS 精度问题），单独按字符串放大。 */
const STRESS_MONEY_KEY_RE = /(costMicroUsd|actualMicroUsd|projectedMicroUsd|pricePerMillionTokens)$/i;
const STRESS_TITLE_KEY_RE = /^(title|name|label|taskName|appName|employeeName|username)$/i;
const STRESS_ID_KEY_RE = /^(sha256|traceId|argsDigest|digest)$/i;

/**
 * 对一条 JSON 响应做压力放大。设计成「就地深拷贝 + 有限次数」而不是随机破坏：
 * - 标题类最多放大 6 处，避免整页全是同一句长文案导致无法分辨真实布局问题；
 * - URL 类只改 http(s) 开头字段，避免破坏相对路径与路由；
 * - 数值只命中计数/金额白名单，分页与百分比保持原值。
 */
function applyStressTransform(pathname, body) {
  if (body === null || typeof body !== 'object') return body;

  // 很多列表接口同时返回 `data` 与 `items` 两份同引用数组；预算按“字段副本”计，
  // 给到 12 才能让两份都命中（否则页面读 items 时已经耗完预算、看起来没生效）。
  let titleBudget = 12;
  const moneyOrUrlBudget = 12;
  let bigNumberBudget = 40;

  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const next = {};
      for (const [key, raw] of Object.entries(value)) {
        if (typeof raw === 'string') {
          if (STRESS_TITLE_KEY_RE.test(key) && titleBudget > 0 && raw.length < 160) {
            titleBudget -= 1;
            next[key] = `${raw}·${STRESS_LONG_TITLE}`;
            continue;
          }
          if (/^https?:\/\//i.test(raw) && moneyOrUrlBudget > 0) {
            next[key] = `${raw}${STRESS_LONG_URL_SUFFIX}`;
            continue;
          }
          if (STRESS_ID_KEY_RE.test(key)) {
            next[key] = 'f'.repeat(64);
            continue;
          }
          if (
            STRESS_MONEY_KEY_RE.test(key)
            && /^\d+(\.\d+)?$/.test(raw)
            && Number(raw) > 0
            && bigNumberBudget > 0
          ) {
            bigNumberBudget -= 1;
            next[key] = String(STRESS_BIG_NUMBER);
            continue;
          }
          next[key] = raw;
          continue;
        }
        // 0 是「空列表 / 无数据」的语义锚点，不能被放大成 1e9；只放大正数。
        if (
          typeof raw === 'number'
          && raw > 0
          && STRESS_NUMBER_KEY_RE.test(key)
          && bigNumberBudget > 0
        ) {
          bigNumberBudget -= 1;
          next[key] = STRESS_BIG_NUMBER;
          continue;
        }
        next[key] = walk(raw);
      }
      return next;
    }
    return value;
  };

  // pathname 暂未参与字段级策略，但保留参数便于未来按页面定制。
  void pathname;
  return walk(body);
}

// ── 统一 Web API 路由处理器 ──────────────────────────────────────────────────

/**
 * 创建封装 `ux-walkthrough.mjs#apiHandler` 的 Playwright 路由处理器。
 *
 * 优先级：
 * 1. SSE 事件流 → 返回 `200 text/event-stream` (`retry: 600000`) 避免重连风暴与 `networkidle` 挂死；
 * 2. 活跃工作台会话（`/workbench?session=audit-active`）端点；
 * 3. Wave 40–58 新增读面 + 壳层通用轮询端点；
 * 4. 经典路由委派 `apiHandler`；若 `apiHandler` 命中缺口试图返回 404，对只读 `GET` 拦截为 200 安全空结构。
 */
export function createWebApiHandler(options = {}) {
  const { activeSession = false, sessionId = ACTIVE_SESSION_ID, dataMode = 'normal', emptySessions = false } = options;
  const stressMode = dataMode === 'stress';
  const fx = buildFixtures(sessionId);
  const fallbackGaps = new Set();

  // ── 收尾扩面：此前缺夹具的 7 条路由（字段对齐各页 DTO，不拿空对象糊弄）──
  const employeeCostEvents = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      scope: 'work_item',
      scopeId: 'wi-2041',
      workItemId: 'wi-2041',
      amountRu: 128.5,
      createdAt: iso(-3 * HOUR),
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      scope: 'run',
      scopeId: 'run-9001',
      workItemId: null,
      amountRu: 42.25,
      createdAt: iso(-1 * DAY),
    },
  ];
  const employeeCostSummary = {
    count: employeeCostEvents.length,
    totalRu: 170.75,
    from: iso(-7 * DAY),
    to: iso(0),
    byScope: [
      { scope: 'work_item', count: 1, totalRu: 128.5 },
      { scope: 'run', count: 1, totalRu: 42.25 },
    ],
    byDay: [
      { date: utcDateKey(-1), count: 1, totalRu: 42.25 },
      { date: utcDateKey(0), count: 1, totalRu: 128.5 },
    ],
  };
  const employeeDecisions = [
    {
      id: 'dec-00000000-0000-4000-8000-000000000001',
      employeeId: 'emp-sre-01',
      cloneId: null,
      threadId: null,
      kind: 'strategy',
      status: 'proposed',
      question: '夜间备份连续失败时，是否自动切换至对象存储华东二区并重放队列？',
      options: [
        { key: 'switch', label: '自动切换并重放', impact: '缩短恢复时间，可能产生跨区流量费用' },
        { key: 'hold', label: '保持人工确认', impact: '不自动切换，等待值班人员裁决' },
      ],
      evidence: ['近 3 次备份失败均为 OSS 凭据过期', '华东二区最近 7 天可用性 99.95%'],
      chosen: null,
      rationale: null,
      needsHuman: true,
      policyVersion: 'v3',
      slaAt: iso(90 * MIN),
      decidedBy: null,
      decidedAt: null,
      subjectId: 'backup-prod-daily',
      subjectType: 'task',
      createdAt: iso(-30 * MIN),
    },
    {
      id: 'dec-00000000-0000-4000-8000-000000000002',
      employeeId: 'emp-sec-02',
      cloneId: null,
      threadId: null,
      kind: 'fact',
      status: 'decided',
      question: '季度合规巡检是否允许读取生产环境审计日志？',
      options: [
        { key: 'allow', label: '允许只读', impact: '仅读取日志，不触达业务数据' },
        { key: 'deny', label: '拒绝', impact: '巡检无法覆盖审计日志' },
      ],
      evidence: ['审计日志已脱敏', '申请人持有 SRE 只读角色'],
      chosen: 'allow',
      rationale: '只读且已脱敏，风险可控',
      needsHuman: false,
      policyVersion: 'v3',
      slaAt: iso(-2 * HOUR),
      decidedBy: 'human',
      decidedAt: iso(-3 * HOUR),
      subjectId: 'audit-log-prod',
      subjectType: 'resource',
      createdAt: iso(-6 * HOUR),
    },
  ];
  const employeeCredentials = [
    {
      id: 'cred-00000000-0000-4000-8000-000000000001',
      providerKey: 'jira',
      label: 'Jira 生产账号',
      kind: 'api_key',
      payloadMasked: { apiKey: '••••••••-9f2a', baseUrl: 'https://jira.example.com' },
      scopes: ['read:issue', 'write:issue'],
      expiresAt: iso(30 * DAY),
      expired: false,
      refreshState: 'none',
      version: 2,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: iso(-2 * HOUR),
      createdAt: iso(-20 * DAY),
      updatedAt: iso(-4 * DAY),
    },
    {
      id: 'cred-00000000-0000-4000-8000-000000000002',
      providerKey: 'smtp',
      label: '告警邮件 SMTP',
      kind: 'basic',
      payloadMasked: { username: 'ops-alert', password: '••••••••' },
      scopes: null,
      expiresAt: null,
      expired: false,
      refreshState: 'failed',
      version: 1,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: iso(-1 * DAY),
      createdAt: iso(-40 * DAY),
      updatedAt: iso(-2 * DAY),
    },
  ];
  const employeeDigests = [
    {
      id: 'dig-00000000-0000-4000-8000-000000000001',
      employeeId: 'emp-sre-01',
      periodType: 'daily',
      periodStart: iso(-1 * DAY),
      periodEnd: iso(0),
      periodLabel: utcDateKey(-1),
      triggerSource: 'cron',
      status: 'ready',
      contentMarkdown: '## 昨日摘要\n\n- 完成 3 项巡检\n- 发现 1 条高风险告警\n',
      metrics: {
        createdCount: 3,
        completedCount: 2,
        failedCount: 1,
        activeCount: 0,
        successRate: 66.7,
        proactiveReportCount: 2,
        urgentReportCount: 1,
        highlightTitles: ['早班核心节点心跳巡检', '对象存储签名超时排查'],
        blockerSummaries: ['华东二区对象存储凭据轮换未同步'],
      },
      generatedBy: 'system',
      deliveredAt: iso(-20 * HOUR),
      error: null,
      createdAt: iso(-20 * HOUR),
    },
    {
      id: 'dig-00000000-0000-4000-8000-000000000002',
      employeeId: 'emp-sec-02',
      periodType: 'weekly',
      periodStart: iso(-7 * DAY),
      periodEnd: iso(0),
      periodLabel: `${utcDateKey(-7)} ~ ${utcDateKey(0)}`,
      triggerSource: 'manual',
      status: 'failed',
      contentMarkdown: null,
      metrics: null,
      generatedBy: 'admin',
      deliveredAt: null,
      error: '生成超时：上游模型网关 504',
      createdAt: iso(-2 * DAY),
    },
  ];
  const a2aCallbacks = [
    {
      id: 'cb-00000000-0000-4000-8000-000000000001',
      taskId: 't-1001',
      callbackUrl: 'https://hooks.example.com/a2a/task-done',
      events: ['done', 'failed'],
      enabled: true,
      createdByApiKeyId: null,
      createdByUserId: 1,
      createdAt: iso(-10 * DAY),
      updatedAt: iso(-2 * DAY),
    },
  ];
  const a2aDeliveries = [
    {
      id: 'del-00000000-0000-4000-8000-000000000001',
      callbackId: a2aCallbacks[0].id,
      taskId: 't-1001',
      event: 'done',
      status: 'succeeded',
      attemptCount: 1,
      lastStatusCode: 200,
      lastError: null,
      lastDurationMs: 184,
      succeededAt: iso(-4 * HOUR),
      nextAttemptAt: null,
      createdAt: iso(-4 * HOUR),
      updatedAt: iso(-4 * HOUR),
    },
    {
      id: 'del-00000000-0000-4000-8000-000000000002',
      callbackId: a2aCallbacks[0].id,
      taskId: 't-1002',
      event: 'failed',
      status: 'dead',
      attemptCount: 5,
      lastStatusCode: 502,
      lastError: 'upstream 502 Bad Gateway',
      lastDurationMs: 30012,
      succeededAt: null,
      nextAttemptAt: null,
      createdAt: iso(-2 * DAY),
      updatedAt: iso(-1 * DAY),
    },
  ];
  const kbShares = [
    {
      id: 'ks-00000000-0000-4000-8000-000000000001',
      docId: 'kb-001',
      titleSnapshot: '数据库周维护 SOP',
      ttlDays: 30,
      expiresAt: iso(25 * DAY),
      revokedAt: null,
      status: 'active',
      createdByUserId: '1',
      createdAt: iso(-5 * DAY),
      updatedAt: iso(-5 * DAY),
    },
    {
      id: 'ks-00000000-0000-4000-8000-000000000002',
      docId: 'kb-002',
      titleSnapshot: 'OSS 凭据轮换应急',
      ttlDays: 7,
      expiresAt: iso(-2 * DAY),
      revokedAt: iso(-3 * DAY),
      status: 'revoked',
      createdByUserId: '1',
      createdAt: iso(-15 * DAY),
      updatedAt: iso(-3 * DAY),
    },
  ];
  const skillHubCapabilities = [
    {
      id: 'cap-skill-shell',
      key: 'shell.exec',
      kind: 'skill',
      label: 'Shell 执行',
      description: '在受控执行器上运行 Shell 命令并回传退出码与输出。',
      version: '1.2.0',
      source: { type: 'builtin' },
      visibility: 'global',
      scope: { mode: 'managed', guidance: 'L1' },
      manifest: { entrypoint: 'run.sh', timeoutSec: 300 },
      contentHash: 'sha256:3f6a9c1d',
      enabled: true,
      createdBy: 'admin',
      owner: 'admin',
      backer: null,
      versionPin: null,
      attestation: null,
      createdAt: iso(-60 * DAY),
      updatedAt: iso(-5 * DAY),
    },
    {
      id: 'cap-skill-prom',
      key: 'prom.query_range',
      kind: 'skill',
      label: '指标区间查询',
      description: '按时间区间查询监控指标并返回聚合摘要。',
      version: '2.0.1',
      source: { type: 'builtin' },
      visibility: 'global',
      scope: { mode: 'managed', guidance: 'L1' },
      manifest: { datasource: 'prometheus', maxPoints: 1440 },
      contentHash: 'sha256:7b2e4f0a',
      enabled: true,
      createdBy: 'admin',
      owner: 'admin',
      backer: null,
      versionPin: null,
      attestation: null,
      createdAt: iso(-45 * DAY),
      updatedAt: iso(-3 * DAY),
    },
  ];

  // ── Wave 62/63 新页面夹具：群聊（/chat-groups*）与员工的一天（/employee-desk/:id/day）──
  // 字段对齐 apps/admin-web/src/pages/chat-groups/chatGroupTypes.ts 与
  // pages/employee-day/types.ts（normalizeEmployeeDay / normalizeDeliveryNoticeMap）。
  const chatGroupMembers = [
    {
      id: 'cgm-sre-1',
      memberType: 'human',
      memberKey: 'user:1',
      memberRef: '1',
      displayName: 'admin',
      roleLabel: '群主',
      listenMode: 'active',
      notificationLevel: 'all',
      active: true,
      lastReadSeq: 4,
    },
    {
      id: 'cgm-sre-2',
      memberType: 'employee',
      memberKey: 'employee:emp-sre-01',
      memberRef: 'emp-sre-01',
      displayName: fx.employees[0].name,
      roleLabel: 'SRE 值守',
      listenMode: 'active',
      notificationLevel: 'important',
      active: true,
      lastReadSeq: 0,
    },
    {
      id: 'cgm-sre-3',
      memberType: 'employee',
      memberKey: 'employee:emp-sec-02',
      memberRef: 'emp-sec-02',
      displayName: fx.employees[1].name,
      roleLabel: '安全评审',
      listenMode: 'passive',
      notificationLevel: 'all',
      active: true,
      lastReadSeq: 0,
    },
  ];
  const chatGroupMessages = [
    {
      id: 'cgm-msg-1',
      seq: 1,
      senderType: 'human',
      senderKey: 'user:1',
      senderLabel: 'admin',
      content: '昨晚回调队列积压到 1.2 万条，先看下影响面。',
      mode: 'request',
      mentionedMemberKeys: [],
      mentionAll: false,
      whisperToMemberKeys: null,
      toMemberKeys: null,
      replyToMessageId: null,
      important: false,
      createdAt: iso(-45 * MIN),
    },
    {
      id: 'cgm-msg-2',
      seq: 2,
      senderType: 'employee',
      senderKey: 'employee:emp-sre-01',
      senderLabel: fx.employees[0].name,
      content: '已定位：重试风暴来自 02:10 的一批超时回调。建议先限流再分批重放。',
      mode: 'request',
      mentionedMemberKeys: [],
      mentionAll: false,
      whisperToMemberKeys: null,
      toMemberKeys: ['user:1'],
      replyToMessageId: 'cgm-msg-1',
      important: true,
      createdAt: iso(-32 * MIN),
    },
    {
      id: 'cgm-msg-3',
      seq: 3,
      senderType: 'human',
      senderKey: 'user:1',
      senderLabel: 'admin',
      content: '@林值守 出一份回滚预案，@顾安审 复核权限影响。',
      mode: 'request',
      mentionedMemberKeys: ['employee:emp-sre-01', 'employee:emp-sec-02'],
      mentionAll: false,
      whisperToMemberKeys: null,
      toMemberKeys: null,
      replyToMessageId: null,
      important: false,
      createdAt: iso(-18 * MIN),
    },
    {
      id: 'cgm-msg-4',
      seq: 4,
      senderType: 'employee',
      senderKey: 'employee:emp-sre-01',
      senderLabel: fx.employees[0].name,
      content: '回滚预案已生成，等待人工确认后执行。',
      mode: 'notice',
      mentionedMemberKeys: [],
      mentionAll: false,
      whisperToMemberKeys: null,
      toMemberKeys: null,
      replyToMessageId: 'cgm-msg-3',
      important: false,
      createdAt: iso(-10 * MIN),
    },
  ];
  const chatGroups = [
    {
      id: 'cg-sre-01',
      name: 'SRE 值班群',
      description: '生产告警、值守交接与回滚决策',
      status: 'active',
      memberCount: 3,
      unreadCount: 2,
      lastMessageAt: iso(-10 * MIN),
      lastMessagePreview: '林值守：回滚预案已生成，等待人工确认后执行。',
      createdAt: iso(-10 * DAY),
      updatedAt: iso(-10 * MIN),
    },
    {
      id: 'cg-review-02',
      name: '变更评审群',
      description: '高风险变更的双人复核与放行',
      status: 'archived',
      memberCount: 2,
      unreadCount: 0,
      lastMessageAt: iso(-1 * DAY),
      lastMessagePreview: '顾安审：本周 3 个高风险变更已完成复核。',
      createdAt: iso(-20 * DAY),
      updatedAt: iso(-1 * DAY),
    },
  ];
  // 员工的一天（GET /employee-desk/:id/day 聚合形状，字段同 pages/employee-day/types.ts）
  const employeeDay = {
    employee: {
      id: 'emp-sre-01',
      name: fx.employees[0].name,
      title: fx.employees[0].title,
      status: 'active',
      grade: 'P3',
      projectId: 'p-1001',
    },
    presence: {
      onDuty: true,
      shifts: [
        {
          id: 'shift-sre-day',
          title: 'SRE 白班值守',
          startsAt: iso(-2 * HOUR),
          endsAt: iso(6 * HOUR),
          status: 'active',
        },
        {
          id: 'shift-sre-next',
          title: 'SRE 夜间待命',
          startsAt: iso(1 * DAY),
          endsAt: iso(1 * DAY + 12 * HOUR),
          status: null,
        },
      ],
      nextShiftAt: iso(1 * DAY),
    },
    workItems: {
      open: 5,
      dueSoon: 2,
      overdue: 1,
      recent: [
        { id: 'wi-day-1', title: '处理回调队列积压', status: 'in_progress', dueAt: iso(3 * HOUR), priority: 1 },
        { id: 'wi-day-2', title: '复核夜间巡检报告', status: 'open', dueAt: iso(1 * DAY), priority: 2 },
        { id: 'wi-day-3', title: '更新回滚预案', status: 'open', dueAt: iso(-2 * HOUR), priority: 0 },
      ],
    },
    approvals: {
      pending: 1,
      recent: [
        { id: 'ap-day-1', source: 'tool', title: '回滚预案执行批准', status: 'pending', createdAt: iso(-30 * MIN) },
        { id: 'ap-day-2', source: 'grant', title: '知识库写入授权申请', status: 'approved', createdAt: iso(-5 * HOUR) },
      ],
    },
    deliveries: [
      {
        id: 'dlv-day-1',
        title: '夜间巡检报告',
        deliveryStatus: 'completed',
        summary: '巡检 42 项，2 项待跟进',
        createdAt: iso(-1 * HOUR),
      },
      {
        id: 'dlv-day-2',
        title: '回调积压处置建议',
        deliveryStatus: 'completed',
        summary: '已给出限流与分批重放方案',
        createdAt: iso(-40 * MIN),
      },
    ],
    capabilityHealth: { total: 6, ready: 5, missingGrants: ['kb.write'], missingCredentials: ['object_storage'] },
    cost: { todayUsd: 1.28, monthUsd: 18.42 },
    quickActions: { startSession: true, proposeDelegation: true },
    degraded: [],
  };
  // 交付回执态（GET /employee-deliveries；id 与 employeeDay.deliveries[].id 对齐）：
  // 一条 sent、一条 failed → 页面展示「回执失败原因 + 重放」新 UI。
  const employeeDeliveryNotices = [
    {
      id: 'dlv-day-1',
      delegationId: 'dlg-day-1',
      sourceKind: 'chat_group',
      sourceRef: 'cg-sre-01',
      deliveryStatus: 'delivered',
      noticeStatus: 'sent',
      noticeError: null,
      noticeAttemptedAt: iso(-1 * HOUR),
      title: '夜间巡检报告',
      summary: '巡检 42 项，2 项待跟进',
      createdAt: iso(-1 * HOUR),
    },
    {
      id: 'dlv-day-2',
      delegationId: 'dlg-day-2',
      sourceKind: 'chat_group',
      sourceRef: 'cg-review-02',
      deliveryStatus: 'delivered',
      noticeStatus: 'failed',
      noticeError: '群消息发送失败：目标群已归档',
      noticeAttemptedAt: iso(-35 * MIN),
      title: '回调积压处置建议',
      summary: '已给出限流与分批重放方案',
      createdAt: iso(-40 * MIN),
    },
  ];

  const supplementalGetRoutes = [
    // ── 壳层与工作台通用只读轮询 ──
    [/^\/user-notifications\/unread-count$/, () => ({ count: 3 })],
    [/^\/agent\/kill-switch\/active$/, () => ({ active: false })],
    [/^\/runtime-ops\/banners\/active$/, () => []],
    [/^\/saved-views$/, () => ({ items: [], total: 0, page: 1, pageSize: 20 })],
    [/^\/employee-desk$/, () => ({ items: [], total: 0, page: 1, pageSize: 20 })],
    [/^\/employee-goals$/, () => ({ items: [], total: 0, page: 1, pageSize: 20 })],
    [/^\/ai-defaults\/me\/workbench-prefs$/, () => ({})],
    [/^\/agent\/session-auto-resume\/candidates$/, () => ({ items: [], total: 0 })],
    [/^\/agent\/models\/available$/, () => fx.availableModels],
    [/^\/agent\/session-bookmarks$/, () => ({ items: [], total: 0 })],
    [/^\/ops-briefing\/summary$/, () => fx.opsBriefingSummary],
    // 设置·价格 Tab 走 `GET /capability-activation/price`（单数）；此前只补了复数 prices，
    // 页面拿到对象而非数组会直接 `.some is not a function` 崩页。这里返回真实行形状。
    [
      /^\/capability-activation\/price$/,
      () => [
        {
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          direction: 'both',
          pricePerMillionTokens: 3.0,
          currency: 'USD',
          updatedAt: iso(-2 * DAY),
          updatedBy: 1,
        },
        {
          provider: 'openai',
          model: 'gpt-4.1',
          direction: 'input',
          pricePerMillionTokens: 2.0,
          currency: 'USD',
          updatedAt: iso(-5 * DAY),
          updatedBy: 1,
        },
      ],
    ],
    // 待办收件箱的「员工主动汇报 / 静音」辅助读面（否则会记两条 fallback 噪声）。
    [/^\/employee-proactive\/[^/]+\/reports$/, () => ({ items: [], total: 0 })],
    [/^\/employee-proactive\/[^/]+\/mute$/, () => ({ muted: false })],
    // 应用详情的事件流辅助读面。
    [/^\/app-deployments\/applications\/[^/]+\/events$/, () => ({ items: [], total: 0 })],

    // ── 活跃工作台会话 ──
    [
      /^\/workbench\/sessions$/,
      () =>
        emptySessions
          ? { items: [], total: 0 }
          : activeSession
            ? { items: [fx.activeSessionSummary, fx.secondSessionSummary], total: 2 }
            : { items: [fx.secondSessionSummary], total: 1 },
    ],
    [
      new RegExp(`^/workbench/sessions/${escapeRegex(sessionId)}$`),
      () => fx.activeSessionDetail,
    ],
    [
      /^\/workbench\/sessions\/([^/]+)$/,
      (_u, _q, m) => ({ ...fx.activeSessionDetail, sessionId: m[1] }),
    ],
    [/^\/agent\/sessions\/([^/]+)\/ask-user$/, () => ({ items: [], total: 0 })],
    [/^\/agent\/sessions\/([^/]+)\/attachments$/, () => ({ items: [], total: 0 })],
    [
      /^\/agent\/sessions\/([^/]+)\/model-preference$/,
      (_u, _q, m) => ({
        sessionId: m[1],
        alias: 'balanced',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        isDefault: true,
        updatedBy: null,
        updatedAt: null,
        lastFallbackReason: null,
      }),
    ],
    [/^\/agent\/sessions\/([^/]+)\/subagent-tree$/, () => ({ root: null, nodes: [], batches: [] })],

    // ── 数字员工（/employees）──
    [
      /^\/employees$/,
      (_u, q) => {
        const status = q.get('status');
        const list = status ? fx.employees.filter((e) => e.status === status) : fx.employees;
        return { data: list, items: list, total: list.length, page: 1, pageSize: 100 };
      },
    ],
    [
      /^\/employees\/org-tree$/,
      () => ({
        roots: ['emp-sre-01'],
        nodes: fx.employees.map((e, i) => ({
          id: e.id,
          name: e.name,
          title: e.title,
          status: e.status,
          grade: e.grade,
          managerId: e.managerId,
          directReportCount: i === 0 ? 2 : 0,
        })),
      }),
    ],
    [/^\/employees\/([^/]+)\/versions$/, (_u, _q, m) => {
      const emp = fx.employees.find((e) => e.id === m[1]) ?? fx.employees[0];
      return emp.currentVersion ? [emp.currentVersion] : [];
    }],
    [/^\/employees\/([^/]+)\/(grants|reports|triggers|appointments)$/, () => []],
    [/^\/employees\/([^/]+)\/runs$/, () => ({ data: [], items: [], total: 0, page: 1, pageSize: 20 })],
    [
      /^\/employees\/([^/]+)\/usage$/,
      (_u, _q, m) => ({
        employeeId: m[1],
        sessionCount: 28,
        uniqueUserCount: 6,
        lastActiveAt: iso(-2 * HOUR),
        decisions: { approve: 18, deny: 2, pending: 1 },
        recentSessions: [],
      }),
    ],
    [
      /^\/employees\/([^/]+)$/,
      (_u, _q, m) => fx.employees.find((e) => e.id === m[1]) ?? fx.employees[0],
    ],
    [/^\/employee-grant-requests\/summary$/, () => ({ pending: 1, approved: 4, rejected: 0, total: 5 })],
    [
      /^\/employee-grant-requests$/,
      () => ({
        data: [
          {
            id: 'egr-204',
            employeeId: 'emp-sec-02',
            employeeName: fx.employees[1].name,
            requesterId: 5,
            requesterName: '王运维',
            status: 'pending',
            reason: '季度合规巡检使用',
            createdAt: iso(-2 * HOUR),
          },
        ],
        items: [],
        total: 1,
        page: 1,
        pageSize: 20,
      }),
    ],

    // ── 统一审批中心（/approval-center）──
    [
      /^\/approval-center\/items$/,
      (_u, q) => {
        const src = q.get('source');
        const list = src && src !== 'all' ? fx.approvalItems.filter((i) => i.source === src) : fx.approvalItems;
        return { items: list, total: list.length, page: 1, pageSize: 20 };
      },
    ],
    [/^\/approval-center\/sla-rules$/, () => ({ items: fx.slaRules, total: fx.slaRules.length })],
    [/^\/approval-center\/(escalations|auto-policies|im-cards)$/, () => ({ items: [], total: 0 })],
    [/^\/approval-cosign\/.+$/, () => ({ items: [], total: 0 })],
    [/^\/approval-policy-snapshots\/.+$/, () => ({ items: [], total: 0, page: 1, pageSize: 20 })],

    // ── 24x7 值守排班（/shift-roster）──
    [/^\/shift-roster\/shifts$/, () => ({ items: fx.shiftRosters, total: fx.shiftRosters.length })],
    [/^\/shift-roster\/coverage$/, () => fx.shiftCoverage],
    [/^\/shift-roster\/handoff-briefs$/, () => ({ items: fx.handoffBriefs, total: fx.handoffBriefs.length })],

    // ── 运维配方与声明式自动化规则（/automation-rules）──
    [
      /^\/sop-recipes$/,
      (_u, q) => {
        const cat = q.get('category');
        const list = cat && cat !== 'all' ? fx.sopRecipes.filter((r) => r.category === cat) : fx.sopRecipes;
        return {
          items: list,
          total: list.length,
          categories: ['sre_incident', 'release_ops', 'security_audit', 'data_pipeline', 'cost_ops', 'custom'],
          builtinCount: list.filter((r) => r.isBuiltin).length,
          customCount: list.filter((r) => !r.isBuiltin).length,
        };
      },
    ],
    [
      /^\/sop-recipes\/([^/]+)$/,
      (_u, _q, m) => fx.sopRecipes.find((r) => r.id === m[1] || r.slug === m[1]) ?? fx.sopRecipes[0],
    ],
    [
      /^\/automation-rules$/,
      () => ({ items: fx.automationRules, total: fx.automationRules.length }),
    ],
    [
      /^\/automation-rules\/([^/]+)$/,
      (_u, _q, m) => {
        const base = fx.automationRules.find((r) => r.id === m[1]) ?? fx.automationRules[0];
        return {
          ...base,
          recentEvaluations: [
            {
              id: 'eval-1',
              ruleId: base.id,
              eventSource: base.eventSource,
              eventKey: 'task.backup.prod-daily',
              dedupFingerprint: 'fp-a1b2c3d4',
              outcome: 'matched_fired',
              reason: '匹配所有条件，已创建作战室 wr-101',
              createdAt: iso(-90 * MIN),
            },
          ],
        };
      },
    ],

    // ── 知识库（/knowledge-base）──
    [
      /^\/kb-docs$/,
      () => ({
        data: fx.kbDocs,
        items: fx.kbDocs,
        total: fx.kbDocs.length,
        page: 1,
        pageSize: 20,
      }),
    ],
    [/^\/kb-docs\/freshness$/, () => ({ staleCount: 1, expiringSoonCount: 1, healthyCount: 2, items: [] })],
    [/^\/kb-docs\/tree$/, () => ({ folders: ['runbooks/db', 'architecture/gateway', 'security/audit', 'onboarding/sre'] })],
    [
      /^\/kb-docs\/([^/]+)\/versions$/,
      (_u, _q, m) => {
        const doc = fx.kbDocs.find((d) => d.id === m[1]) ?? fx.kbDocs[0];
        return [
          {
            id: `${doc.id}-v${doc.version}`,
            docId: doc.id,
            version: doc.version,
            title: doc.title,
            content: doc.content,
            folder: doc.folder,
            tags: doc.tags,
            savedByUserId: 1,
            createdAt: doc.updatedAt,
          },
        ];
      },
    ],
    [
      /^\/kb-docs\/([^/]+)$/,
      (_u, _q, m) => fx.kbDocs.find((d) => d.id === m[1]) ?? fx.kbDocs[0],
    ],

    // ── MCP 服务器（/mcp-servers）──
    [
      /^\/mcp-servers$/,
      () => ({
        list: fx.mcpServers,
        items: fx.mcpServers,
        total: fx.mcpServers.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],
    [
      /^\/mcp-servers\/([^/]+)$/,
      (_u, _q, m) => fx.mcpServers.find((s) => s.id === m[1]) ?? fx.mcpServers[0],
    ],
    [/^\/mcp-hub\/profiles$/, () => ({ items: [], total: 0 })],

    // ── 成本分摊与预算预测（/cost-attribution）──
    [/^\/cost-attribution$/, () => fx.costAttribution],
    [/^\/cost-attribution\/forecast$/, () => fx.budgetForecast],
    [/^\/cost-attribution\/(alert-rules|snapshots)$/, () => ({ items: [], total: 0 })],
    [/^\/cost-attribution\/(optimizer|quota-guardrails).*$/, () => ({ items: [], recommendations: [], total: 0 })],

    // ── 事故作战室（/incident-war-room）──
    [
      /^\/incident-war-room$/,
      () => ({
        items: fx.warRooms.map(({ events: _events, ...summary }) => summary),
        total: fx.warRooms.length,
      }),
    ],
    [
      /^\/incident-war-room\/([^/]+)$/,
      (_u, _q, m) => fx.warRooms.find((w) => w.id === m[1]) ?? fx.warRooms[0],
    ],

    // ── 多员工圆桌（/roundtables）──
    [
      /^\/roundtables$/,
      () =>
        stressMode
          ? { items: [], total: 0 }
          : {
              items: fx.roundtables.map(({ turns: _turns, minutes: _minutes, ...summary }) => summary),
              total: fx.roundtables.length,
            },
    ],
    [
      /^\/roundtables\/([^/]+)\/minutes$/,
      (_u, _q, m) => {
        const room = fx.roundtables.find((r) => r.id === m[1]) ?? fx.roundtables[0];
        return { persisted: true, minutes: room.minutes };
      },
    ],
    [
      /^\/roundtables\/([^/]+)$/,
      (_u, _q, m) => fx.roundtables.find((r) => r.id === m[1]) ?? fx.roundtables[0],
    ],

    // ── 收尾扩面 7 页（此前缺夹具被排除；形状对齐各自 DTO）──
    // 员工成本报表：分页信封 data/total/page/pageSize + 聚合 summary。
    [
      /^\/employee-cost-events\/summary$/,
      () => employeeCostSummary,
    ],
    [
      /^\/employee-cost-events$/,
      (_u, q) => {
        const page = Number(q.get('page') || 1);
        const pageSize = Number(q.get('pageSize') || 20);
        return {
          data: employeeCostEvents,
          total: employeeCostEvents.length,
          page,
          pageSize,
        };
      },
    ],
    // 员工待裁决：列表信封 {data,total,page,pageSize}；详情按 id 返回。
    [
      /^\/employee-decisions\/([^/]+)$/,
      (_u, _q, m) =>
        employeeDecisions.find((d) => d.id === m[1]) ?? employeeDecisions[0],
    ],
    [
      /^\/employee-decisions$/,
      () => ({
        data: employeeDecisions,
        items: employeeDecisions,
        total: employeeDecisions.length,
        page: 1,
        pageSize: 20,
      }),
    ],
    // 个人凭据保管库：掩码读面（绝不返回明文），list/items 双键。
    [
      /^\/me\/credentials$/,
      () => ({
        list: employeeCredentials,
        items: employeeCredentials,
        total: employeeCredentials.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],
    [
      /^\/me\/credentials\/[^/]+\/grants$/,
      () => ({ list: [], items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 }),
    ],
    // 员工周期汇总：可访问员工 {data}、分页 {data,total,page,pageSize}、订阅 {data}。
    [
      /^\/employee-digests\/accessible-employees$/,
      () => ({
        data: [
          { id: 'emp-sre-01', name: '林值守 · SRE 稳定性工程师', title: '生产集群巡检与故障响应' },
          { id: 'emp-sec-02', name: '顾安审 · 安全与合规专员', title: '变更影响评估与权限复核' },
        ],
      }),
    ],
    [
      /^\/employee-digests\/subscriptions\/list$/,
      () => ({
        data: [
          {
            id: 'sub-00000000-0000-4000-8000-000000000001',
            employeeId: 'emp-sre-01',
            periodType: 'daily',
            enabled: true,
            hour: 9,
            minute: 0,
            weekday: 1,
            timezone: 'Asia/Shanghai',
            notifyEnabled: true,
            createdByUserId: 1,
            lastDeliveredPeriodLabel: utcDateKey(-1),
            createdAt: iso(-20 * DAY),
            updatedAt: iso(-2 * DAY),
          },
        ],
      }),
    ],
    [
      /^\/employee-digests$/,
      () => ({
        data: employeeDigests,
        total: employeeDigests.length,
        page: 1,
        pageSize: 20,
      }),
    ],
    // A2A 出站回调：投递账本 + 配置列表（list/items 双键分页信封）。
    [
      /^\/a2a-callbacks\/deliveries$/,
      () => ({
        list: a2aDeliveries,
        items: a2aDeliveries,
        total: a2aDeliveries.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],
    [
      /^\/a2a-callbacks$/,
      () => ({
        list: a2aCallbacks,
        items: a2aCallbacks,
        total: a2aCallbacks.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],
    // 知识库外部分享：items/total/page/pageSize/totalPages。
    [
      /^\/kb-shares$/,
      () => ({
        list: kbShares,
        items: kbShares,
        total: kbShares.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],
    // 技能大厅目录：GET /capabilities 返回分页信封（能力治理页同样兼容 envelope）。
    [
      /^\/capabilities$/,
      () => ({
        list: skillHubCapabilities,
        items: skillHubCapabilities,
        total: skillHubCapabilities.length,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      }),
    ],

    // ── 技能大厅辅助读面 ──
    [/^\/me\/(favorite-capabilities|installations)$/, () => ({ items: [], total: 0 })],
    [/^\/me\/skill-hub\/review-summary$/, () => ({ items: [] })],
    // ── Wave 62 群聊（/chat-groups）──
    [/^\/chat-groups$/, () => ({ items: chatGroups })],
    [
      /^\/chat-groups\/([^/]+)\/messages$/,
      (_u, _q, m) => {
        const items = m[1] === 'cg-sre-01' ? chatGroupMessages : [];
        const lastSeq = items.length > 0 ? items[items.length - 1].seq : 0;
        return { items, lastSeq, hasMore: false };
      },
    ],
    [
      /^\/chat-groups\/([^/]+)\/read-cursor$/,
      (_u, _q, m) => ({ groupId: m[1], lastReadSeq: m[1] === 'cg-sre-01' ? 4 : 0, unreadCount: 0 }),
    ],
    [
      /^\/chat-groups\/([^/]+)$/,
      (_u, _q, m) => {
        const group = chatGroups.find((g) => g.id === m[1]) ?? chatGroups[0];
        const members = group.id === 'cg-sre-01' ? chatGroupMembers : chatGroupMembers.slice(0, 2);
        return { ...group, members };
      },
    ],
    // ── Wave 63 员工的一天（/employee-desk/:employeeId/day）与交付回执态 ──
    [/^\/employee-desk\/[^/]+\/day$/, () => employeeDay],
    [/^\/employee-deliveries$/, () => ({ items: employeeDeliveryNotices })],

  ];

  async function webApiHandler(route) {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const pathname = url.pathname.slice('/api'.length);

    // 0. stress 的「接口报错态」样本：MCP 服务器页在压力模式下稳定返回 500，
    //    用于验证页面级错误态与告警呈现；normal 模式完全不受影响。
    if (stressMode && method === 'GET' && pathname === '/mcp-servers') {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 500, message: '压力测试：模拟 MCP 服务端读取失败' }),
      });
    }

    // 值班交接抽屉打开时自动 POST /shift-handover/generate；没有夹具会稳定 404，
    // 把「交互态真实 404」和「夹具缺口」混在一起。这里补一份空班次快照。
    if (method === 'POST' && pathname === '/shift-handover/generate') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          generatedAt: iso(0),
          windowHours: 12,
          generatedBy: { id: '1', username: 'admin', displayName: 'admin' },
          integritySha256: 'f'.repeat(64),
          killSwitchActive: false,
          killSwitchSummary: null,
          activeSessions: [],
          pendingApprovals: [],
          unresolvedFailures: [],
          recentTriggers: [],
          checklist: [],
          outgoingNote: null,
          completedSummary: null,
          markdown: '# 值班交接单（夹具）',
          degradedSections: [],
        }),
      });
    }

    // 工作台「配置 Popover」打开时 POST /ai-defaults/resolve 解析默认模型档位；
    // 缺夹具会在交互态里稳定 404，误伤「打开浮层」的判定。
    if (method === 'POST' && pathname === '/ai-defaults/resolve') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          effective: {
            modelPresetId: 'preset-balanced',
            provider: 'anthropic',
            model: 'claude-sonnet-4-6',
            reasoningEffort: 'medium',
            sampling: {},
            systemPromptMode: 'auto',
            temperature: 0.7,
            maxTokens: 16384,
          },
          provenance: {},
          rejectedOverrides: [],
        }),
      });
    }

   // 群聊页：选中群即上报已读（POST /chat-groups/:id/read-cursor），并刷新「将通知谁」
   // 预览（POST /chat-groups/:id/recipients/preview）。缺夹具会在每次打开群聊时稳定 404、
   // 把「交互态真实失败」和「夹具缺口」混在一起。
    if (method === 'POST' && /^\/chat-groups\/[^/]+\/(read-cursor|recipients\/preview)$/.test(pathname)) {
      const isPreview = pathname.endsWith('/recipients/preview');
      const groupId = pathname.split('/')[2] ?? '';
      const memberKeys = ['employee:emp-sre-01', 'employee:emp-sec-02'];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          isPreview
            ? {
                directed: false,
                everyone: true,
                recipientIds: memberKeys,
                activeIds: memberKeys,
                blockedCount: 0,
                incomplete: false,
                unknownMemberKeys: [],
              }
           : { groupId, lastReadSeq: 4, unreadCount: 0 },
       ),
     });
   }

    // 员工的一天：交付回执重放（POST /employee-deliveries/:id/notice/replay）。
    // 夹具把该条回执由 failed 翻成 sent，交互子状态才能验证「重放 → 已发送」的终态。
    if (method === 'POST' && /^\/employee-deliveries\/[^/]+\/notice\/replay$/.test(pathname)) {
      const deliveryId = decodeURIComponent(pathname.split('/')[2] ?? '');
      const notice = employeeDeliveryNotices.find((n) => n.id === deliveryId);
      if (notice) {
        notice.noticeStatus = 'sent';
        notice.noticeError = null;
        notice.noticeAttemptedAt = iso(0);
      }
      return route.fulfill({
        status: notice ? 200 : 404,
        contentType: 'application/json',
        body: JSON.stringify(notice ?? { code: 404, message: 'delivery not found' }),
      });
    }

   // 1. SSE 流端点：返回安静的长 retry 流，避免重连风暴与 networkidle 卡死
    const accept = (req.headers()['accept'] || '').toLowerCase();
    if (
      req.resourceType() === 'eventsource' ||
      pathname.endsWith('/stream') ||
      accept.includes('text/event-stream')
    ) {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'retry: 600000\n\n',
      });
    }

    // 2. 补充夹具路由（仅拦截 GET）
    if (method === 'GET') {
      for (const [re, resolver] of supplementalGetRoutes) {
        const match = pathname.match(re);
        if (!match) continue;
        const body = resolver(url, url.searchParams, match);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(stressMode ? applyStressTransform(pathname, body) : (body ?? null)),
        });
      }
    }

    // 3. 委派给 ux-walkthrough 经典 apiHandler；拦截其对未知 GET 抛出的 404，降级为安全空结构
    const wrappedRoute = new Proxy(route, {
      get(target, prop, receiver) {
        if (prop === 'fulfill') {
          return (responseInit = {}) => {
            if (method === 'GET' && responseInit.status === 404) {
              fallbackGaps.add(pathname);
              return target.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(fallbackJsonForGet(pathname)),
              });
            }
            // stress：在委派处理器（ux-walkthrough 的经典读面）返回后统一放大 JSON。
            // 只处理 GET + 2xx + JSON 字符串 body，非 JSON/错误态原样透传，避免破坏协议。
            if (
              stressMode &&
              method === 'GET' &&
              (!responseInit.status || responseInit.status < 400) &&
              typeof responseInit.body === 'string'
            ) {
              try {
                const parsed = JSON.parse(responseInit.body);
                return target.fulfill({
                  ...responseInit,
                  body: JSON.stringify(applyStressTransform(pathname, parsed)),
                });
              } catch {
                /* 非 JSON body 原样透传 */
              }
            }
            return target.fulfill(responseInit);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    return apiHandler(wrappedRoute);
  }

  webApiHandler.fallbackGaps = fallbackGaps;
  return webApiHandler;
}

/** 独立活跃会话夹具包装器（便捷别名，语义与 `ui-active-session.mjs` 对齐）。 */
export function createActiveSessionFixture(sessionId = ACTIVE_SESSION_ID) {
  return {
    sessionId,
    path: `/workbench?session=${sessionId}`,
    handler: createWebApiHandler({ activeSession: true, sessionId }),
  };
}

// ── 桌面端（executor-desktop）初始化脚本 ─────────────────────────────────────

/**
 * 返回序列化后注入到桌面端渲染层 `ctx.addInitScript` 的函数。
 * 必须保持完全自包含（不引用外部闭包变量）。
 */
export function createDesktopInitFn() {
  return function initDesktopAudit(mockBridge, opts) {
    mockBridge.installDevMockElectronApi();
    const api = window.electronAPI;
    if (!api) return;

    const theme = opts && opts.theme ? opts.theme : 'light';
    const emptySessions = Boolean(opts && opts.emptySessions);
    const selectSessionId = opts && opts.selectSessionId ? opts.selectSessionId : null;
    const uiLanguage = opts && opts.uiLanguage === 'en' ? 'en' : 'zh';

    const origGetConfig = api.getConfig;
    api.bootTheme = theme;
    if (typeof origGetConfig === 'function') {
      api.getConfig = async (...args) => ({
        ...(await origGetConfig(...args)),
        theme,
        uiLanguage,
      });
    }

    if (emptySessions) {
      api.listSessions = async () => ({ ok: true, data: [] });
      api.searchSessions = async () => ({ ok: true, data: [] });
      try {
        window.sessionStorage.removeItem('localwb.v1.selected');
      } catch {
        /* 忽略受限存储 */
      }
    } else if (selectSessionId) {
      try {
        window.sessionStorage.setItem('localwb.v1.selected', selectSessionId);
      } catch {
        /* 忽略受限存储 */
      }
    }

    // 为 #employee 页签补齐数字员工模拟桥，让离线审计能看到真实填充的数字员工工作台
    const now = Date.now();
    const mkIso = (offsetMs) => new Date(now + offsetMs).toISOString();
    const mockEmployees = [
      {
        employeeId: 'emp-sre-01',
        name: '林值守 · SRE 稳定性工程师',
        title: '生产集群巡检与故障响应',
        avatar: null,
        currentVersion: { version: 4 },
        capabilities: [
          { key: 'shell.exec', label: 'Shell 执行' },
          { key: 'prom.query_range', label: '指标巡检' },
        ],
        threadCount: 14,
        lastActiveAt: mkIso(-15 * 60_000),
        remainingDailyRuns: 18,
        favorite: true,
      },
      {
        employeeId: 'emp-sec-02',
        name: '顾安审 · 安全与合规专员',
        title: '变更影响评估与权限复核',
        avatar: null,
        currentVersion: { version: 2 },
        capabilities: [{ key: 'audit.review', label: '审批合规核查' }],
        threadCount: 6,
        lastActiveAt: mkIso(-2 * 3_600_000),
        remainingDailyRuns: 25,
        favorite: false,
      },
    ];
    const mockEmpSessions = [
      {
        sessionId: 'emp-sess-01',
        title: '早班核心节点心跳巡检与异常排查',
        status: 'succeeded',
        createdAt: mkIso(-3 * 3_600_000),
        updatedAt: mkIso(-25 * 60_000),
        titleSource: 'auto',
      },
      {
        sessionId: 'emp-sess-02',
        title: '核对上海机房对象存储签名超时日志',
        status: 'waiting_approval',
        createdAt: mkIso(-40 * 60_000),
        updatedAt: mkIso(-5 * 60_000),
        titleSource: 'user',
      },
    ];
    const mockEmpDetail = {
      sessionId: 'emp-sess-01',
      title: '早班核心节点心跳巡检与异常排查',
      status: 'succeeded',
      createdAt: mkIso(-3 * 3_600_000),
      updatedAt: mkIso(-25 * 60_000),
      steps: [
        { seq: 1, role: 'user', content: '请巡检今天早班核心执行器节点在线状态与队列积压。', createdAt: mkIso(-3 * 3_600_000) },
        {
          seq: 2,
          role: 'assistant',
          content: '已完成巡检：3 个在线节点 CPU 均值 38%，待执行队列 3 条，无超时阻塞任务。',
          createdAt: mkIso(-25 * 60_000),
        },
      ],
    };

    const consoleBridge = api.acfConsole || (api.acfConsole = {});
    if (!consoleBridge.employeeList) {
      consoleBridge.employeeList = async () => ({
        ok: true,
        data: { data: mockEmployees, total: mockEmployees.length, page: 1, pageSize: 100 },
      });
    }
    if (!consoleBridge.employeeDirectory) {
      consoleBridge.employeeDirectory = async () => ({
        ok: true,
        data: {
          data: mockEmployees.map((e) => ({
            employeeId: e.employeeId,
            name: e.name,
            title: e.title,
            granted: true,
          })),
          total: mockEmployees.length,
          page: 1,
          pageSize: 100,
        },
      });
    }
    if (!consoleBridge.employeeListAccessRequests) {
      consoleBridge.employeeListAccessRequests = async () => ({
        ok: true,
        data: { data: [], total: 0, page: 1, pageSize: 100 },
      });
    }
    if (!consoleBridge.employeeListSessions) {
      consoleBridge.employeeListSessions = async () => ({
        ok: true,
        data: { items: mockEmpSessions, data: mockEmpSessions, total: mockEmpSessions.length, page: 1, pageSize: 50 },
      });
    }
    if (!consoleBridge.employeeGetSession) {
      consoleBridge.employeeGetSession = async () => ({ ok: true, data: mockEmpDetail });
    }
    if (!consoleBridge.employeeTaskBoard) {
      consoleBridge.employeeTaskBoard = async () => ({
        ok: true,
        data: { data: [], items: [], total: 0, page: 1, pageSize: 20 },
      });
    }
    if (!consoleBridge.employeeSessionArtifacts) {
      consoleBridge.employeeSessionArtifacts = async () => ({
        ok: true,
        data: { data: [], items: [], total: 0, page: 1, pageSize: 20 },
      });
    }
    if (!consoleBridge.employeeSessionApprovals) {
      consoleBridge.employeeSessionApprovals = async () => ({ ok: true, data: [] });
    }
    if (!consoleBridge.employeeMemoriesList) {
      consoleBridge.employeeMemoriesList = async () => ({
        ok: true,
        data: { data: [], items: [], total: 0, page: 1, pageSize: 20 },
      });
    }
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
