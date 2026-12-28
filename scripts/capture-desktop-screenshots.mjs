#!/usr/bin/env node
/**
 * 文档截图采集器 · 桌面端（executor-desktop，Electron）
 *
 * 前置：
 *   1) `cd apps/executor-desktop && npm run build`（产出 dist/main + dist/renderer）
 *   2) admin-api 在跑，EXECUTOR_SECRET 来自隔离真栈（桌面端执行器注册用它换在线态）
 *   3) pngquant（可选，已在压缩步骤单独执行）
 *
 * 用法：
 *   node scripts/capture-desktop-screenshots.mjs \
 *     --api-url http://127.0.0.1:3105 \
 *     --secret "$EXECUTOR_SECRET" \
 *     --username admin --password "$INITIAL_ADMIN_PASSWORD" \
 *     [--lang zh,en] [--only wizard,status-live,history,apps-detail,workbench,employee-mode,settings-models,doctor-drawer] \
 *     [--out docs/assets/screenshots]
 *
 * 产物（8 对 = 16 张，尺寸/体积上限见 docs/DOCS-STYLE.md §6）：
 *   <out>/<lang>/executor-desktop/wizard.png          660×780  ≤120KB  首启配置向导（ACF_FORCE_WIZARD=1）
 *   <out>/<lang>/executor-desktop/status-live.png     1440×900 ≤250KB  状态监控（真在线 + 中台已连接 + 心跳）
 *   <out>/<lang>/executor-desktop/history.png         1440×900 ≤250KB  执行历史（本地台账按语种预置）
 *   <out>/<lang>/executor-desktop/apps-detail.png     1440×900 ≤250KB  本地应用详情（apps/ 发布目录与 app.log）
 *   <out>/<lang>/executor-desktop/workbench.png       1440×900 ≤250KB  本地 AI 工作台（预置 2 条会话）
 *   <out>/<lang>/executor-desktop/employee-mode.png   1440×900 ≤250KB  数字员工第三模式（真栈登录 + 3 名员工 + 本机节点）
 *   <out>/<lang>/executor-desktop/settings-models.png 1440×900 ≤250KB  三层设置工作区（模型与 Agent 能力）
 *   <out>/<lang>/executor-desktop/doctor-drawer.png   1440×900 ≤250KB  7 维 Local Doctor 本机体检抽屉
 *
 * 隔离与红线：
 *   - ELECTRON_USER_DATA_DIR 指到临时目录（e2e 同款隔离通道），退出即删，不碰开发者 ~/.config；
 *   - 注册地址固定使用 RFC 5737 文档网段 192.0.2.10，绝不调用 os.networkInterfaces() 读取真实内网 IP；
 *   - 统一锁定浅色主题（config.theme='light' + localStorage acf-theme-mode='light'）与 uiLanguage=lang；
 *   - 历史/应用/工作台演示数据按语种独立生成（英文版不含中文），不写入任何真实凭据或个人数据。
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'apps/executor-desktop');
const requireDesktop = createRequire(path.join(DESKTOP, 'package.json'));
const { _electron: electron } = requireDesktop('@playwright/test');
const ELECTRON_BIN = requireDesktop('electron');

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const API_URL = arg('api-url', 'http://127.0.0.1:3105');
const SECRET = arg('secret', process.env.EXECUTOR_SECRET || '');
const USERNAME = arg('username', 'admin');
const PASSWORD = arg('password', process.env.DOCS_ADMIN_PASSWORD || process.env.INITIAL_ADMIN_PASSWORD || '');
const OUT = path.resolve(ROOT, arg('out', 'docs/assets/screenshots'));
const LANGS = arg('lang', 'zh,en').split(',').map((s) => s.trim());
const ALL_SHOTS = ['wizard', 'status-live', 'history', 'apps-detail', 'workbench', 'employee-mode', 'settings-models', 'doctor-drawer'];
const ONLY = new Set(arg('only', ALL_SHOTS.join(',')).split(',').map((s) => s.trim()));

if (!SECRET) {
  console.error('缺少 --secret（中台 EXECUTOR_SECRET），桌面端执行器无法注册在线');
  process.exit(2);
}
if (!fs.existsSync(path.join(DESKTOP, 'dist/main/index.js'))) {
  console.error('未构建：先 cd apps/executor-desktop && npm run build');
  process.exit(2);
}

const ENTRY = path.join(DESKTOP, 'dist/main/index.js');
const PORT = 8100 + Math.floor(Math.random() * 800);
const VIEWPORT = { width: 1440, height: 900 };
const WIZARD_SIZE = { width: 660, height: 780 };
/** RFC 5737 文档网段：绝不用 os.networkInterfaces() 抓真实宿主机内网 IP。 */
const LAN = arg('lan-address', '192.0.2.10');
if (!/^192\.0\.2\.\d{1,3}$/.test(LAN)) {
  console.error('--lan-address 必须使用 RFC 5737 文档网段 192.0.2.0/24');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = (ms) => new Date(ms).toISOString();
const fileKb = (file) => `${(fs.statSync(file).size / 1024).toFixed(1)}KB`;

function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') throw new Error(`not a PNG: ${file}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function shot(win, file, expect) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await win.screenshot({ path: file });
  const size = pngSize(file);
  if (expect && (size.width !== expect.width || size.height !== expect.height)) {
    throw new Error(`${path.relative(ROOT, file)} 尺寸 ${size.width}x${size.height} != 期望 ${expect.width}x${expect.height}`);
  }
  console.log(`✔ ${path.relative(ROOT, file)}  ${size.width}x${size.height}  ${fileKb(file)}`);
}

function writeConfig(userData, lang, port) {
  fs.mkdirSync(userData, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-work-'));
  fs.writeFileSync(
    path.join(userData, 'config.json'),
    JSON.stringify(
      {
        configured: true,
        adminApiUrl: API_URL,
        executorName: 'demo-mac-mini',
        executorHost: '127.0.0.1',
        executorPort: port,
        executorAddressPublic: `${LAN}:${port}`,
        executorToken: SECRET,
        // pull 模式：桌面端在 NAT / 文档网段（192.0.2.10）下主动连中台，
        // 也避免 push 同址多行触发 409 注册冲突。
        pullMode: true,
        workDir,
        maxConcurrentTasks: 4,
        autoStart: false,
        autoStartExecutor: false,
        notifyEnabled: true,
        logLevel: 'info',
        uiLanguage: lang,
        theme: 'light',
        agentEnabled: true,
        agentPermissionProfile: 'standard',
        agentCodeExecution: false,
        agentHostAccess: false,
        agentTaskExecution: true,
        localAgentProviders: [
          {
            id: 'local-lmstudio',
            label: 'Local LM Studio',
            baseUrl: 'http://127.0.0.1:1234/v1',
            model: 'qwen2.5-7b-instruct',
            models: ['qwen2.5-7b-instruct', 'qwen3-embedding-0.6b'],
            apiFormat: 'openai-completions',
            enabled: true,
            supportsTools: true,
            supportsVision: false,
            contextWindow: 32768,
          },
          {
            id: 'team-gateway',
            label: 'Team Gateway',
            baseUrl: 'https://llm.example.com/v1',
            model: 'gpt-4.1-mini',
            models: ['gpt-4.1-mini', 'gpt-4.1'],
            apiFormat: 'openai-completions',
            enabled: false,
            supportsTools: true,
            supportsVision: true,
            contextWindow: 128000,
          },
        ],
      },
      null,
      2,
    ),
  );
  return workDir;
}

const COPY = {
  zh: {
    history: [
      {
        id: '11111111-1111-4111-8111-111111111101', status: 'success', exitCode: 0, duration: 42300,
        taskName: '夜间发票对账巡检', goal: '核对华东区夜间发票与对账差异，生成汇总报告',
        steps: ['核对夜间发票并汇总差异', '扫描 1,280 张发票，发现 3 条待复核差异', '写入 reports/nightly-reconcile-report.md'],
        artifacts: ['reports/nightly-reconcile-report.md', 'artifacts/invoice-diff-summary.json'],
      },
      {
        id: '11111111-1111-4111-8111-111111111102', status: 'success', exitCode: 0, duration: 16800,
        taskName: '库存对账快照', goal: '生成昨日库存对账快照并归档',
        steps: ['读取库存变更流水', '比对仓库账面库存', '归档 snapshot-2026-12-28.json'],
        artifacts: ['artifacts/snapshot-2026-12-28.json'],
      },
      {
        id: '11111111-1111-4111-8111-111111111103', status: 'failed', exitCode: 1, duration: 8120,
        taskName: '客户资料增量同步', goal: '同步 CRM 增量客户资料到数据仓库',
        error: 'HTTP 502 Bad Gateway: upstream connection reset before response',
        steps: ['拉取增量客户列表 42 条', '写入数据仓库暂存表', '同步失败，已保留断点记录'],
        artifacts: [],
      },
      {
        id: '11111111-1111-4111-8111-111111111104', status: 'success', exitCode: 0, duration: 23500,
        taskName: '月度经营分析汇总', goal: '汇总本月订单、回款与退款指标',
        steps: ['聚合订单与回款数据', '计算环比与同比指标', '输出月度经营分析摘要'],
        artifacts: ['reports/monthly-ops-summary.md'],
      },
      {
        id: '11111111-1111-4111-8111-111111111105', status: 'failed', exitCode: 1, duration: 4310,
        taskName: '供应商结算单生成', goal: '生成供应商结算单并推送财务审核',
        error: 'Process exited with code 1: template field taxId is required',
        steps: ['读取供应商结算周期', '渲染结算单模板失败'],
        artifacts: [],
      },
      {
        id: '11111111-1111-4111-8111-111111111106', status: 'success', exitCode: 0, duration: 9100,
        taskName: '订单归档清理', goal: '归档 90 天前已完成订单并清理临时文件',
        steps: ['筛选已完成订单', '归档 3,412 条记录'],
        artifacts: ['artifacts/order-archive.log'],
      },
      {
        id: '11111111-1111-4111-8111-111111111107', status: 'success', exitCode: 0, duration: 12400,
        taskName: '证书到期巡检', goal: '检查对外域名证书剩余有效期',
        steps: ['检查 8 个域名证书', '最近到期证书剩余 46 天'],
        artifacts: ['reports/cert-expiry-report.txt'],
      },
      {
        id: '11111111-1111-4111-8111-111111111108', status: 'canceled', exitCode: 130, duration: 2600,
        taskName: '日志索引重建', goal: '重建执行日志全文索引',
        steps: ['收到取消指令', '已保留旧索引'],
        artifacts: [],
      },
    ],
    apps: [
      {
        id: 'invoice-reconciler', name: '发票对账服务',
        current: { version: '1.4.2', id: '3f1a2b3c-0000-4000-8000-000000000001' },
        old: { version: '1.4.1', id: '3f1a2b3c-0000-4000-8000-000000000002' },
        log: [
          '[2026-12-28T02:00:01Z] [INFO] 启动发票对账服务 v1.4.2',
          '[2026-12-28T02:00:02Z] [INFO] 连接对象存储 bucket=ops-artifacts status=ok',
          '[2026-12-28T02:00:04Z] [INFO] 加载对账规则 18 条',
          '[2026-12-28T02:01:12Z] [INFO] 本轮扫描发票 1280 张，差异 3 条',
          '[2026-12-28T02:01:13Z] [INFO] 报告写入 reports/nightly-reconcile-report.md',
          '[2026-12-28T02:01:14Z] [INFO] 健康检查 /healthz 200 OK',
        ],
      },
      {
        id: 'report-scheduler', name: '报表生成服务',
        current: { version: '2.1.0', id: '4a2b3c4d-0000-4000-8000-000000000001' },
        old: { version: '2.0.8', id: '4a2b3c4d-0000-4000-8000-000000000002' },
        log: [
          '[2026-12-28T01:30:00Z] [INFO] 启动报表生成服务 v2.1.0',
          '[2026-12-28T01:30:01Z] [INFO] 加载报表模板 6 套',
          '[2026-12-28T01:31:20Z] [INFO] 生成日报 12 份，耗时 2.4s',
          '[2026-12-28T01:31:21Z] [INFO] 上传产物目录 reports/2026-12-28',
        ],
      },
    ],
    sessions: [
      {
        id: 'demo-session-ops', title: '排查夜间对账任务超时', goal: '排查夜间对账任务超时，并给出重试与告警建议',
        model: 'local-lmstudio / qwen2.5-7b-instruct',
        steps: [
          { kind: 'user', summary: '排查夜间对账任务超时，并给出重试与告警建议' },
          { kind: 'tool', summary: '读取执行日志与最近 5 次执行记录', toolName: 'read_file', toolPart: { tool: 'read_file', status: 'ok', input: 'logs/nightly-reconcile.log', output: '发现 2 次 30s 超时，均发生在拉取历史附件阶段' } },
          { kind: 'assistant', summary: '已定位到超时集中在附件拉取阶段：建议将单次拉取超时调到 60s，并对失败执行启用 1 次自动重试与延迟告警。', detail: '1. 拉取附件改为分页（每页 20 条）\n2. 超时阈值由 30s 调整为 60s\n3. 连续 2 次失败时触发告警并附带执行链接' },
        ],
      },
      {
        id: 'demo-session-release', title: '整理发布前检查清单', goal: '根据最近变更整理发布前检查清单',
        model: 'local-lmstudio / qwen2.5-7b-instruct',
        steps: [
          { kind: 'user', summary: '根据最近变更整理发布前检查清单' },
          { kind: 'assistant', summary: '已生成发布前检查清单：\n- 回归测试全部通过\n- 数据库迁移已在预发环境演练\n- 回滚脚本与值班人已确认', detail: '清单已写入 artifacts/release-checklist.md' },
        ],
      },
    ],
  },
  en: {
    history: [
      {
        id: '22222222-2222-4222-8222-222222222201', status: 'success', exitCode: 0, duration: 42300,
        taskName: 'Nightly invoice reconciliation', goal: 'Reconcile nightly invoices for APAC and generate the summary report',
        steps: ['Reconcile nightly invoices', 'Scanned 1,280 invoices; 3 differences flagged for review', 'Wrote reports/nightly-reconcile-report.md'],
        artifacts: ['reports/nightly-reconcile-report.md', 'artifacts/invoice-diff-summary.json'],
      },
      {
        id: '22222222-2222-4222-8222-222222222202', status: 'success', exitCode: 0, duration: 16800,
        taskName: 'Inventory snapshot', goal: 'Generate and archive the previous day inventory snapshot',
        steps: ['Read inventory change stream', 'Compare book vs physical stock', 'Archived snapshot-2026-12-28.json'],
        artifacts: ['artifacts/snapshot-2026-12-28.json'],
      },
      {
        id: '22222222-2222-4222-8222-222222222203', status: 'failed', exitCode: 1, duration: 8120,
        taskName: 'Incremental CRM sync', goal: 'Sync incremental customer records from CRM to warehouse',
        error: 'HTTP 502 Bad Gateway: upstream connection reset before response',
        steps: ['Fetched 42 incremental customers', 'Wrote staging table rows', 'Sync failed; checkpoint retained'],
        artifacts: [],
      },
      {
        id: '22222222-2222-4222-8222-222222222204', status: 'success', exitCode: 0, duration: 23500,
        taskName: 'Monthly operations rollup', goal: 'Aggregate monthly orders, payments, and refunds',
        steps: ['Aggregated order and payment data', 'Computed period-over-period metrics', 'Generated monthly operations summary'],
        artifacts: ['reports/monthly-ops-summary.md'],
      },
      {
        id: '22222222-2222-4222-8222-222222222205', status: 'failed', exitCode: 1, duration: 4310,
        taskName: 'Vendor settlement export', goal: 'Generate vendor settlement statements for finance review',
        error: 'Process exited with code 1: template field taxId is required',
        steps: ['Loaded vendor settlement window', 'Failed while rendering statement template'],
        artifacts: [],
      },
      {
        id: '22222222-2222-4222-8222-222222222206', status: 'success', exitCode: 0, duration: 9100,
        taskName: 'Order archive cleanup', goal: 'Archive completed orders older than 90 days',
        steps: ['Selected completed orders', 'Archived 3,412 records'],
        artifacts: ['artifacts/order-archive.log'],
      },
      {
        id: '22222222-2222-4222-8222-222222222207', status: 'success', exitCode: 0, duration: 12400,
        taskName: 'TLS certificate sweep', goal: 'Check remaining validity of public TLS certificates',
        steps: ['Checked 8 domain certificates', 'Earliest expiry in 46 days'],
        artifacts: ['reports/cert-expiry-report.txt'],
      },
      {
        id: '22222222-2222-4222-8222-222222222208', status: 'canceled', exitCode: 130, duration: 2600,
        taskName: 'Log index rebuild', goal: 'Rebuild the full-text execution log index',
        steps: ['Cancel requested', 'Previous index retained'],
        artifacts: [],
      },
    ],
    apps: [
      {
        id: 'invoice-reconciler', name: 'Invoice Reconciliation Service',
        current: { version: '1.4.2', id: '5f1a2b3c-0000-4000-8000-000000000001' },
        old: { version: '1.4.1', id: '5f1a2b3c-0000-4000-8000-000000000002' },
        log: [
          '[2026-12-28T02:00:01Z] [INFO] Starting Invoice Reconciliation Service v1.4.2',
          '[2026-12-28T02:00:02Z] [INFO] Connected object storage bucket=ops-artifacts status=ok',
          '[2026-12-28T02:00:04Z] [INFO] Loaded 18 reconciliation rules',
          '[2026-12-28T02:01:12Z] [INFO] Scanned 1280 invoices, 3 differences flagged',
          '[2026-12-28T02:01:13Z] [INFO] Wrote reports/nightly-reconcile-report.md',
          '[2026-12-28T02:01:14Z] [INFO] Health check /healthz 200 OK',
        ],
      },
      {
        id: 'report-scheduler', name: 'Report Scheduler Service',
        current: { version: '2.1.0', id: '6a2b3c4d-0000-4000-8000-000000000001' },
        old: { version: '2.0.8', id: '6a2b3c4d-0000-4000-8000-000000000002' },
        log: [
          '[2026-12-28T01:30:00Z] [INFO] Starting Report Scheduler Service v2.1.0',
          '[2026-12-28T01:30:01Z] [INFO] Loaded 6 report templates',
          '[2026-12-28T01:31:20Z] [INFO] Generated 12 daily reports in 2.4s',
          '[2026-12-28T01:31:21Z] [INFO] Uploaded artifacts to reports/2026-12-28',
        ],
      },
    ],
    sessions: [
      {
        id: 'demo-session-ops', title: 'Investigate nightly reconciliation timeout', goal: 'Investigate the nightly reconciliation timeout and suggest retry and alert improvements',
        model: 'local-lmstudio / qwen2.5-7b-instruct',
        steps: [
          { kind: 'user', summary: 'Investigate the nightly reconciliation timeout and suggest retry and alert improvements' },
          { kind: 'tool', summary: 'Read execution logs and last 5 runs', toolName: 'read_file', toolPart: { tool: 'read_file', status: 'ok', input: 'logs/nightly-reconcile.log', output: 'Found 2 timeouts at 30s while fetching historical attachments' } },
          { kind: 'assistant', summary: 'Timeouts concentrate in the attachment fetch stage. Raise the per-batch timeout to 60s, enable one automatic retry for failed runs, and send a delayed alert.', detail: '1. Paginate attachment fetches (20 items per page)\n2. Raise timeout from 30s to 60s\n3. Alert after two consecutive failures with a run link' },
        ],
      },
      {
        id: 'demo-session-release', title: 'Draft release readiness checklist', goal: 'Draft a release readiness checklist based on recent changes',
        model: 'local-lmstudio / qwen2.5-7b-instruct',
        steps: [
          { kind: 'user', summary: 'Draft a release readiness checklist based on recent changes' },
          { kind: 'assistant', summary: 'Release readiness checklist:\n- Regression tests passing\n- Migrations rehearsed in staging\n- Rollback script and on-call owner confirmed', detail: 'Checklist written to artifacts/release-checklist.md' },
        ],
      },
    ],
  },
};

function seedHistory(workDir, lang) {
  const metaDir = path.join(workDir, 'meta');
  fs.mkdirSync(metaDir, { recursive: true });
  const base = Date.now() - 1000;
  COPY[lang].history.forEach((item, index) => {
    const startTime = base - index * 47 * 60 * 1000;
    const endTime = startTime + item.duration;
    const record = {
      executionId: item.id,
      taskId: `task-${index + 1}`,
      taskName: item.taskName,
      goal: item.goal,
      status: item.status,
      startTime,
      endTime,
      exitCode: item.exitCode,
      ...(item.error ? { errorMessage: item.error } : {}),
      workDir,
      steps: item.steps.map((summary, i) => ({ seq: i + 1, summary })),
      artifactPaths: item.artifacts,
    };
    fs.writeFileSync(path.join(metaDir, `${item.id}.json`), JSON.stringify(record, null, 2));
  });
}

function seedApps(workDir, lang) {
  const appsDir = path.join(workDir, 'apps');
  fs.mkdirSync(appsDir, { recursive: true });
  const baseTime = Date.now() - 90 * 60 * 1000;
  COPY[lang].apps.forEach((app, index) => {
    const appRoot = path.join(appsDir, app.id);
    const releasesDir = path.join(appRoot, 'releases');
    fs.mkdirSync(releasesDir, { recursive: true });
    fs.writeFileSync(
      path.join(appRoot, 'app.json'),
      JSON.stringify({ appName: app.name, runtime: 'node', gitRepo: 'https://example.com/acme/ops-automation.git', gitBranch: 'main', runMode: 'daemon' }, null, 2),
    );
    for (const [releaseIndex, rel] of [app.old, app.current].entries()) {
      const key = `${rel.version}-${rel.id}`;
      const dir = path.join(releasesDir, key);
      fs.mkdirSync(dir, { recursive: true });
      const lines = releaseIndex === 1 ? app.log : app.log.slice(0, 3);
      fs.writeFileSync(path.join(dir, 'app.log'), `${lines.join('\n')}\n`);
      const deployedAt = new Date(baseTime - index * 25 * 60 * 1000 - (1 - releaseIndex) * 6 * 3600 * 1000);
      fs.utimesSync(dir, deployedAt, deployedAt);
    }
    const currentLink = path.join(appRoot, 'current');
    try { fs.unlinkSync(currentLink); } catch { /* absent */ }
    fs.symlinkSync(path.join('releases', `${app.current.version}-${app.current.id}`), currentLink, 'dir');
  });
}

function seedWorkbenchSessions(userData, workDir, lang) {
  const sessionsDir = path.join(userData, 'local-agent', 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  const workspaceRoot = path.join(workDir, 'workspace');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const base = Date.now();
  const entries = [];
  COPY[lang].sessions.forEach((session, index) => {
    const updated = new Date(base - (index === 0 ? 8 : 52) * 60 * 1000).toISOString();
    const created = new Date(base - (index === 0 ? 22 : 95) * 60 * 1000).toISOString();
    const record = {
      id: session.id,
      title: session.title,
      goal: session.goal,
      workspaceRoot,
      status: 'succeeded',
      createdAt: created,
      updatedAt: updated,
      model: session.model,
      permissionMode: 'guarded',
      steps: session.steps.map((step, i) => ({
        seq: i + 1,
        stepId: `${session.id}-step-${i + 1}`,
        kind: step.kind,
        summary: step.summary,
        ...(step.detail ? { detail: step.detail } : {}),
        ...(step.toolName ? { toolName: step.toolName } : {}),
        ...(step.toolPart ? { toolPart: step.toolPart } : {}),
        timestamp: new Date(base - (index === 0 ? 20 : 90) * 60 * 1000 + i * 30_000).toISOString(),
      })),
      approvals: [],
      writtenFiles: [],
    };
    fs.writeFileSync(path.join(sessionsDir, `${session.id}.json`), JSON.stringify(record, null, 2));
    entries.push({ id: session.id, updatedAt: updated, status: 'succeeded', title: session.title });
  });
  fs.writeFileSync(path.join(sessionsDir, 'index.json'), JSON.stringify({ version: 1, entries }, null, 2));
}

async function launch({ userData, wizard, lang, openMain, resize = true }) {
  const env = {
    ...process.env,
    ELECTRON_USER_DATA_DIR: userData,
    LANG: lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8',
    LC_ALL: lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8',
    // 截图用短心跳：executor-node 合法区间 5..60s，让「至少 1 次心跳成功」在拍照窗口内稳定达成。
    HEARTBEAT_INTERVAL_SECONDS: '5',
  };
  // 清理隔离真栈 shell 里导出的执行器进程变量，避免覆盖桌面端 config.json
  // （尤其 ADMIN_API_URL_INTERNAL 会抢在桌面端 adminApiUrl 之前被 executor-node 读取）。
  for (const key of [
    'ADMIN_API_URL', 'ADMIN_API_URL_INTERNAL', 'ADMIN_API_URL_EXTERNAL', 'APP_NAME', 'PORT',
    'BIND_ADDRESS', 'EXECUTOR_ADDRESS', 'EXECUTOR_ADDRESS_PUBLIC', 'EXECUTOR_PULL_MODE',
    'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'WORK_DIR', 'MAX_CONCURRENT_TASKS',
  ]) {
    delete env[key];
  }
  if (wizard) env.ACF_FORCE_WIZARD = '1';
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: [`--lang=${lang === 'en' ? 'en-US' : 'zh-CN'}`, DESKTOP],
    env,
  });
  let win;
  if (openMain) {
    await app.firstWindow({ timeout: 1500 }).catch(() => null);
    await sleep(2500);
    await app.evaluate(({ app }) => app.emit('second-instance', {}, ['--docs-shot'], process.cwd()));
    win = await app.firstWindow({ timeout: 30000 });
  } else {
    win = await app.firstWindow();
  }
  await win.waitForLoadState('domcontentloaded');
  if (resize) await win.setViewportSize(VIEWPORT);
  // 浅色主题双保险：localStorage 是 UI 真相源，config.theme 是启动回落镜像。
  await win.evaluate(() => {
    try { localStorage.setItem('acf-theme-mode', 'light'); } catch { /* ignore */ }
  });
  const theme = await win.evaluate(() => document.documentElement.dataset.theme);
  if (theme !== 'light') {
    await win.reload({ waitUntil: 'domcontentloaded' });
    await sleep(900);
  }
  return { app, win };
}

const isVisible = async (loc) => loc.isVisible().catch(() => false);

async function switchMode(win, mode) {
  const btn = win.locator(`[data-testid="mode-switch-${mode}"]`).first();
  await btn.waitFor({ state: 'visible', timeout: 15000 });
  await btn.click();
  await sleep(900);
}

async function clickTab(win, id) {
  const tab = win.locator(`#${id}:visible`).first();
  await tab.waitFor({ state: 'visible', timeout: 15000 });
  await tab.click();
  await sleep(900);
}

async function waitAdminRegistered(timeoutMs = 75000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health/admin-status`);
      const data = await res.json();
      if (data?.registered === true && data?.heartbeatStatus === 'ok') return data;
    } catch { /* executor not ready yet */ }
    await sleep(1000);
  }
  return null;
}

/** 确保桌面执行器已启动且至少完成一次成功心跳（真栈校验，不依赖状态带的中台连接文案）。 */
async function ensureExecutorOnline(win, en) {
  await switchMode(win, 'executor');
  await clickTab(win, 'status-tab');
  const belt = win.locator('[data-testid="overview-status-belt"]');
  await belt.waitFor({ state: 'visible', timeout: 20000 });
  const onlineLabel = en ? 'Online' : '在线';
  if ((await belt.innerText()).includes(onlineLabel)) return;
  const startBtn = win.locator('[data-testid="overview-start"]');
  const appeared = await startBtn.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
  if (appeared) await startBtn.click();
  await belt.filter({ hasText: onlineLabel }).waitFor({ timeout: 60000 });
  if (!(await waitAdminRegistered())) throw new Error('执行器 75s 内未完成中台注册或首次心跳成功');
  await sleep(1500);
}

async function stopExecutor(win, en) {
  const belt = win.locator('[data-testid="overview-status-belt"]');
  const stopBtn = win.locator('[data-testid="overview-stop"]');
  if (!(await isVisible(stopBtn))) return;
  await stopBtn.click();
  const confirmBtn = win.locator('[data-testid="overview-stop-confirm"]');
  await confirmBtn.waitFor({ state: 'visible', timeout: 5000 });
  await confirmBtn.click();
  await belt.filter({ hasText: en ? 'Stopped' : '已停止' }).waitFor({ timeout: 30000 }).catch(() => {});
  await sleep(1800);
}

async function captureLang(lang) {
  const base = path.join(OUT, lang, 'executor-desktop');
  const en = lang === 'en';

  // ── 1. 首启配置向导（660×780 产品原生窗口）──────────────────────────
  if (ONLY.has('wizard')) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-wiz-'));
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ configured: false, uiLanguage: lang, theme: 'light' }));
    const { app, win } = await launch({ userData, wizard: true, lang, resize: false });
    try {
      await win.locator(en ? 'text=Welcome' : 'text=欢迎使用').first().waitFor({ timeout: 20000 });
      await sleep(800);
      await shot(win, path.join(base, 'wizard.png'), WIZARD_SIZE);
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  }

  // ── 2..8 同一实例完成状态 / 历史 / 应用 / 工作台 / 数字员工 / 设置 / Doctor ──
  const mainShots = ['status-live', 'history', 'apps-detail', 'workbench', 'employee-mode', 'settings-models', 'doctor-drawer'];
  if (!mainShots.some((name) => ONLY.has(name))) return;

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-run-'));
  const workDir = writeConfig(userData, lang, PORT);
  seedWorkbenchSessions(userData, workDir, lang);
  // apps/ 延后到 status-live 拍完之后再写：桌面启动时 release-retention 会扫描 workDir/apps，
  // 若执行器尚未启动会落一条硬编码中文告警（英文截图会混入中文）。状态页拍完再播种不影响应用页。
  const { app, win } = await launch({ userData, wizard: false, lang, openMain: true });
  try {
    await win.waitForLoadState('domcontentloaded');

    if (ONLY.has('status-live')) {
      await switchMode(win, 'executor');
      await clickTab(win, 'status-tab');
      await win.locator('[data-testid="overview-status-belt"]').waitFor({ state: 'visible', timeout: 20000 });
      const belt = win.locator('[data-testid="overview-status-belt"]');
      const startBtn = win.locator('[data-testid="overview-start"]');
      const startAppeared = await startBtn
        .waitFor({ state: 'visible', timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (startAppeared) {
        await startBtn.click();
      }
      await belt.filter({ hasText: en ? 'Online' : '在线' }).waitFor({ timeout: 60000 });
      // 真栈校验：直接读本机执行器 /health/admin-status，确认「中台注册成功 + 至少 1 次心跳成功」。
      // （OverviewPage 状态带的中台连接文案依赖 diagnostics:health-panel 的 report.sections 形状，
      //  当前产品 UI 在该处恒显示「未读取」，不能作为等待条件；以执行器权威端点为验收口径。）
      const deadline = Date.now() + 75000;
      const adminStatus = await waitAdminRegistered(75000);
      if (!adminStatus) throw new Error(`执行器 75s 内未完成中台注册或首次心跳成功（${deadline}）`);
      await win.locator('[data-testid="overview-log-tail"]').waitFor({ state: 'visible', timeout: 15000 });
      // 心跳成功后强制切走再切回状态页，重新拉取最新日志尾部与指标（避免停留在启动前三行）。
      await clickTab(win, 'history-tab');
      await clickTab(win, 'status-tab');
      await win.locator('[data-testid="overview-status-belt"]').waitFor({ state: 'visible', timeout: 15000 });
      await sleep(3000); // 等日志尾部与 KPI 面板刷新到心跳后的最新状态
      await shot(win, path.join(base, 'status-live.png'), VIEWPORT);
      // 拍完在线态后停止执行器：桌面执行器每 15s 拉取 demo-hello-fixed 会持续写入本地台账，
      // 若不停止会顶掉历史页的语种化脱敏记录。
      await stopExecutor(win, en);
    }

    if (ONLY.has('history')) {
      // 在拍历史页前才写入脱敏台账，且执行器已停（无新真实记录插入），最新一条稳定为语种化富步骤记录。
      seedHistory(workDir, lang);
      await switchMode(win, 'executor');
      await clickTab(win, 'history-tab');
      await win.locator('[data-testid="history-v2-row"]').first().waitFor({ state: 'visible', timeout: 20000 });
      const count = await win.locator('[data-testid="history-v2-row"]').count();
      if (count < 4) throw new Error(`history 台账记录不足：${count}`);
      await win.locator('[data-testid="history-v2-detail"]').waitFor({ state: 'visible', timeout: 15000 });
      await sleep(1200);
      await shot(win, path.join(base, 'history.png'), VIEWPORT);
    }

    if (ONLY.has('apps-detail')) {
      await ensureExecutorOnline(win, en);
      seedApps(workDir, lang);
      await switchMode(win, 'executor');
      await clickTab(win, 'apps-tab');
      await win.locator('[data-testid="apps2-page"]').waitFor({ state: 'visible', timeout: 20000 });
      const firstApp = win.locator('[data-testid^="apps2-app-"]').first();
      await firstApp.waitFor({ state: 'visible', timeout: 20000 });
      await firstApp.click();
      await win.locator('[data-testid="apps2-releases"]').waitFor({ state: 'visible', timeout: 15000 });
      await win.locator('[data-testid="apps2-log"]').waitFor({ state: 'visible', timeout: 15000 });
      await sleep(2500); // 等 app.log 首屏读取完成
      await shot(win, path.join(base, 'apps-detail.png'), VIEWPORT);
    }

    if (ONLY.has('workbench')) {
      await ensureExecutorOnline(win, en);
      await switchMode(win, 'workbench');
      await win.locator('[data-testid="wb-rail"]').waitFor({ state: 'visible', timeout: 20000 });
      const firstTitle = win.locator('[data-testid="wb-session-title"]').filter({ hasText: en ? 'Investigate nightly reconciliation timeout' : '排查夜间对账任务超时' }).first();
      await firstTitle.waitFor({ state: 'visible', timeout: 20000 });
      await firstTitle.click();
      await win.locator('[data-testid="wb-conversation"]').waitFor({ state: 'visible', timeout: 20000 });
      await sleep(1500);
      await shot(win, path.join(base, 'workbench.png'), VIEWPORT);
    }

    if (ONLY.has('employee-mode')) {
      if (!PASSWORD) throw new Error('employee-mode 需要 --password（隔离真栈 admin 口令）');
      await ensureExecutorOnline(win, en);
      await switchMode(win, 'executor');
      await clickTab(win, 'console-tab');
      const usernameInput = win.locator('#acfc-login-username');
      await usernameInput.waitFor({ state: 'visible', timeout: 20000 });
      await usernameInput.fill(USERNAME);
      await win.locator('#acfc-login-password').fill(PASSWORD);
      await win.locator('form button[type="submit"]').first().click();
      await usernameInput.waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
      await sleep(1800);
      await switchMode(win, 'employee');
      await win.locator('[data-testid="employee-module"]').waitFor({ state: 'visible', timeout: 20000 });
      await win.locator('[data-testid="employee-module"] [data-testid="personal-node-card"]').first().waitFor({ state: 'visible', timeout: 20000 });
      // 等 3 名已授权员工 + 本机节点状态水合稳定
      await win.locator('[data-testid="employee-module"]').filter({ hasText: 'demo-employee-' }).waitFor({ timeout: 25000 }).catch(() => {});
      await sleep(4500);
      await shot(win, path.join(base, 'employee-mode.png'), VIEWPORT);
    }

    if (ONLY.has('settings-models')) {
      await switchMode(win, 'executor');
      const cfgTab = win.locator('#config-tab:visible').first();
      await cfgTab.waitFor({ state: 'visible', timeout: 15000 });
      await cfgTab.click();
      await win.locator('#settings-nav').waitFor({ state: 'visible', timeout: 15000 });
      await win.locator('#settings-nav [data-view="models"]').click();
      await win.locator('[data-testid="config-local-model-section"]').waitFor({ state: 'visible', timeout: 15000 });
      await win.locator('[data-testid^="config-provider-"]').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await sleep(1500);
      await shot(win, path.join(base, 'settings-models.png'), VIEWPORT);
    }

    if (ONLY.has('doctor-drawer')) {
      // 若停留在设置工作区，先经其返回按钮回到工作台外壳（设置页无模式切换栏）。
      const backToWorkbench = win.locator('[data-testid="settings-back-to-workbench"]');
      if (await isVisible(backToWorkbench)) {
        await backToWorkbench.click();
        await sleep(1000);
      }
      // Doctor 抽屉从任意工作区的标题栏工作站工具箱打开；回到执行器状态页更贴近真实排障路径。
      await ensureExecutorOnline(win, en);
      await switchMode(win, 'executor');
      await clickTab(win, 'status-tab');
      await win.locator('[data-testid="overview-page"]').waitFor({ state: 'visible', timeout: 15000 });
      const trigger = win.locator('[data-testid="desktop-workstation-trigger"]').first();
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
      await win.locator('[data-testid="desktop-workstation-popover"]').waitFor({ state: 'visible', timeout: 10000 });
      await win.locator('[data-testid="desktop-doctor-trigger"]').click();
      await win.locator('[data-testid="vault-doctor-drawer"]').waitFor({ state: 'visible', timeout: 15000 });
      const report = win.locator('[data-testid="doctor-report-body"]');
      if (!(await isVisible(report))) {
        await win.locator('[data-testid="doctor-run-btn"]').click();
      }
      await win.locator('[data-testid="doctor-checks-list"]').waitFor({ state: 'visible', timeout: 30000 });
      await win.locator('[data-testid="doctor-checks-list"]').locator(':scope > *').first().waitFor({ timeout: 30000 }).catch(() => {});
      await sleep(2200);
      await shot(win, path.join(base, 'doctor-drawer.png'), VIEWPORT);
    }
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

for (const lang of LANGS) {
  await captureLang(lang);
}
console.log('完成。压缩：pngquant --quality=78-96 --force --ext .png --skip-if-larger <files>');