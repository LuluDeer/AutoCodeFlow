/**
 * Dev mock 运行环境 / 历史 / 应用 / 控制台初始数据（从 dev-mock-api.ts 抽出）。
 */

import type { MockData } from './mock-data';

export type MockEnvData = Omit<MockData, 'sessions'>;

export function createEnvData(now: number, iso: (offsetMs: number) => string): MockEnvData {
  const daemonRunning = true;
  const daemonStatus: 'online' | 'stopped' = 'online';
  const todayLogs: string[] = [
    '[09:12:04] INFO  Executor daemon booted (pid=48210, node=24.1.0, concurrency=4)',
    '[09:12:05] INFO  Control plane registered: https://acf.internal.example.com (latency 24ms)',
    '[09:18:41] INFO  [exec-20261218-01] Started task "Desktop Renderer Build & Audit"',
    '[09:19:22] INFO  [exec-20261218-01] Finished with exitCode=0 (41.2s)',
    '[09:31:10] WARN  [exec-20261218-02] Upstream mirror slow (>3s), falling back to primary',
    '[09:31:18] ERROR [exec-20261218-02] Task "Sync Vector Index" failed: ECONNREFUSED 127.0.0.1:1234',
    '[09:42:00] INFO  Heartbeat OK (active=0/4, freeDisk=182.4 GB)',
  ];
  const configState: Record<string, unknown> = {
    uiLanguage: 'zh',
    theme: 'light',
    adminApiUrl: 'https://acf.internal.example.com',
    apiUrl: 'https://acf.internal.example.com',
    executorName: 'MacBook-Pro-Studio',
    executorToken: '••••••••••••',
    executorPort: 18080,
    maxConcurrency: 4,
    heartbeatInterval: 30,
    autoLaunch: true,
    gitWriteEnabled: true,
    bindHost: '127.0.0.1',
    portRangeStart: 18000,
    portRangeEnd: 18100,
    offlineMode: false,
    agentMode: 'supervised',
    pythonSource: 'official',
    workDir: '/Users/zou/.autocodeflow/work',
  };
  const historyRecords: Array<Record<string, unknown>> = [
    {
      executionId: 'exec-20261218-01',
      taskId: 'task-build-desktop',
      taskName: '桌面端构建与设计系统守卫',
      startTime: now - 1400_000,
      endTime: now - 1358_800,
      status: 'success',
      exitCode: 0,
      command: 'npm run build:renderer && npm run test:renderer',
      workDir: '/Users/zou/project/AutoCodeFlow/apps/executor-desktop',
      artifactPaths: ['dist/renderer/index.html', 'dist/renderer/assets/index.css'],
      envKeys: ['NODE_ENV', 'CI'],
    },
    {
      executionId: 'exec-20261218-02',
      taskId: 'task-sem-sync',
      taskName: '增量刷新语义代码索引',
      startTime: now - 2600_000,
      endTime: now - 2592_000,
      status: 'failed',
      exitCode: 1,
      errorMessage: 'Embedding service unreachable at http://127.0.0.1:1234 (ECONNREFUSED)',
      terminalReason: 'failed',
      command: 'python3 scripts/sem-search.py build',
      workDir: '/Users/zou/project/AutoCodeFlow',
    },
    {
      executionId: 'exec-20261218-03',
      taskId: 'task-deploy-analytics',
      taskName: '部署 Analytics Dashboard v1.4.2',
      startTime: now - 5400_000,
      endTime: now - 5365_000,
      status: 'success',
      exitCode: 0,
      command: 'acf deploy --release v1.4.2',
      workDir: '/Users/zou/.autocodeflow/apps/analytics-web',
    },
    {
      executionId: 'exec-20261217-09',
      taskId: 'task-nightly-audit',
      taskName: '夜间依赖安全与契约校验',
      startTime: now - 46800_000,
      endTime: now - 46710_000,
      status: 'success',
      exitCode: 0,
      command: 'make check',
      workDir: '/Users/zou/project/AutoCodeFlow',
    },
  ];
  const appEntries: Array<{ appId: string; releaseKey: string; deploymentId: string; [k: string]: unknown }> = [
    {
      appId: 'app-analytics-web',
      appName: 'Analytics Dashboard',
      deploymentId: 'dep-analytics-142',
      version: '1.4.2',
      releaseKey: 'v1.4.2-20261218',
      isCurrent: true,
      deployedAt: now - 5400_000,
      hasLog: true,
      logPath: '/Users/zou/.autocodeflow/apps/analytics-web/v1.4.2/app.log',
      deployDir: '/Users/zou/.autocodeflow/apps/analytics-web/v1.4.2',
      appRoot: '/Users/zou/.autocodeflow/apps/analytics-web',
      runMode: 'daemon',
    },
    {
      appId: 'app-analytics-web',
      appName: 'Analytics Dashboard',
      deploymentId: 'dep-analytics-141',
      version: '1.4.1',
      releaseKey: 'v1.4.1-20261210',
      isCurrent: false,
      deployedAt: now - 691200_000,
      hasLog: true,
      logPath: '/Users/zou/.autocodeflow/apps/analytics-web/v1.4.1/app.log',
      deployDir: '/Users/zou/.autocodeflow/apps/analytics-web/v1.4.1',
      appRoot: '/Users/zou/.autocodeflow/apps/analytics-web',
      runMode: 'daemon',
    },
    {
      appId: 'app-invoice-worker',
      appName: 'Invoice Sync Worker',
      deploymentId: 'dep-invoice-090',
      version: '0.9.0',
      releaseKey: 'v0.9.0-20261215',
      isCurrent: true,
      deployedAt: now - 259200_000,
      hasLog: true,
      logPath: '/Users/zou/.autocodeflow/apps/invoice-worker/v0.9.0/app.log',
      deployDir: '/Users/zou/.autocodeflow/apps/invoice-worker/v0.9.0',
      appRoot: '/Users/zou/.autocodeflow/apps/invoice-worker',
      runMode: 'scheduled',
    },
    {
      appId: 'app-webhook-relay',
      appName: 'Webhook Edge Relay',
      deploymentId: 'dep-relay-210',
      version: '2.1.0',
      releaseKey: 'v2.1.0-20261217',
      isCurrent: true,
      deployedAt: now - 86400_000,
      hasLog: true,
      logPath: '/Users/zou/.autocodeflow/apps/webhook-relay/v2.1.0/app.log',
      deployDir: '/Users/zou/.autocodeflow/apps/webhook-relay/v2.1.0',
      appRoot: '/Users/zou/.autocodeflow/apps/webhook-relay',
      runMode: 'daemon',
    },
  ];
  const runningApps: Record<string, { pid?: number; running?: boolean }> = {
    'dep-analytics-142': { pid: 42190, running: true },
    'dep-relay-210': { pid: 42804, running: true },
  };
  const consoleSession: Record<string, unknown> | null = {
    username: 'zou.admin',
    role: 'admin',
    expiresAt: now + 86400_000,
    authenticated: true,
  };
  const consoleApprovals = [
    {
      sessionId: 'emp-sess-8841',
      key: 'appr-prod-deploy',
      reason: '发布客服工单自动分类 SOP v2.3 至生产执行组',
      toolName: 'sop_publish',
      createdAt: iso(-900_000),
      status: 'pending',
    },
  ];
  return {
    daemonRunning,
    daemonStatus,
    todayLogs,
    configState,
    historyRecords,
    appEntries,
    runningApps,
    consoleSession,
    consoleApprovals,
  };
}
