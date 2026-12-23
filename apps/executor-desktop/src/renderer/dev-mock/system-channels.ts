/**
 * 系统 / 配置 / 状态 / 历史 / 应用 / 更新等平台级 channel（从 dev-mock-api.ts 抽出）。
 */

import type { Listener } from './mock-data';
import type { MockChannelDeps } from './channel-deps';
import { resolveChannelAliases } from './channel-deps';

export function createSystemChannels(deps: MockChannelDeps): Record<string, unknown> {
  const {
    state,
    now,
    clone,
    emitStatus,
    statusListeners,
    logListeners,
    historyListeners,
    configListeners,
  } = resolveChannelAliases(deps);

  return {
    testInterpreterSource: async () => ({
      official: { ok: true, ms: 1800, detail: 'HTTP 200 · releases/latest（模拟 1.8s）' },
      mirror: { ok: true, ms: 260, detail: 'HTTP 200 · npmmirror（模拟 260ms）' },
    }),
    getWindowState: async () => ({ maximized: false }),
    onWindowMaximizeChange: () => () => {},
    minimizeWindow: () => {},
    toggleMaximizeWindow: async () => ({ maximized: false }),
    closeWindow: () => {},
    applyTheme: () => {},
    saveTheme: async (mode: string) => {
      state.configState = { ...state.configState, theme: mode };
      return { ok: true };
    },
    onSwitchTab: () => () => {},
    writeClipboardText: async () => ({ ok: true }),
    openWorkbench: async () => ({ ok: true }),

    getConfig: async () => clone(state.configState),
    saveConfig: async (patch: Record<string, unknown>) => {
      state.configState = { ...state.configState, ...patch };
      for (const cb of configListeners) cb(clone(state.configState));
      return { ok: true, config: clone(state.configState) };
    },
    onConfigChanged: (cb: Listener<unknown>) => {
      configListeners.add(cb);
      return () => configListeners.delete(cb);
    },
    exportConfig: async () => ({ canceled: true }),
    importConfig: async () => ({ canceled: true }),
    exportDiagnosticReport: async () => ({ canceled: true }),

    getStatus: async () => ({
      status: state.daemonStatus,
      running: state.daemonRunning,
      config: clone(state.configState),
    }),
    start: async () => {
      state.daemonRunning = true;
      state.daemonStatus = 'online';
      const line = `[${new Date().toTimeString().slice(0, 8)}] INFO  Executor daemon started`;
      state.todayLogs.push(line);
      for (const cb of logListeners) cb(line);
      emitStatus(state.daemonStatus);
      return { ok: true };
    },
    startExecutor: async () => {
      state.daemonRunning = true;
      state.daemonStatus = 'online';
      const line = `[${new Date().toTimeString().slice(0, 8)}] INFO  Executor daemon started`;
      state.todayLogs.push(line);
      for (const cb of logListeners) cb(line);
      emitStatus(state.daemonStatus);
      return { ok: true };
    },
    stop: async () => {
      state.daemonRunning = false;
      state.daemonStatus = 'stopped';
      const line = `[${new Date().toTimeString().slice(0, 8)}] INFO  Executor daemon stopped by user`;
      state.todayLogs.push(line);
      for (const cb of logListeners) cb(line);
      emitStatus(state.daemonStatus);
      return { ok: true };
    },
    stopExecutor: async () => {
      state.daemonRunning = false;
      state.daemonStatus = 'stopped';
      const line = `[${new Date().toTimeString().slice(0, 8)}] INFO  Executor daemon stopped by user`;
      state.todayLogs.push(line);
      for (const cb of logListeners) cb(line);
      emitStatus(state.daemonStatus);
      return { ok: true };
    },
    restart: async () => {
      state.daemonRunning = true;
      state.daemonStatus = 'online';
      emitStatus(state.daemonStatus);
      return { ok: true };
    },
    onStatusChange: (cb: Listener<unknown>) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    onLogLine: (cb: Listener<string>) => {
      logListeners.add(cb);
      return () => logListeners.delete(cb);
    },
    getTodayLogs: async () => ({ lines: [...state.todayLogs] }),
    listLogFiles: async () => [
      { label: 'executor-2026-12-18.log', path: '/Users/zou/.autocodeflow/logs/executor-2026-12-18.log', date: '2026-12-18' },
      { label: 'executor-2026-12-17.log', path: '/Users/zou/.autocodeflow/logs/executor-2026-12-17.log', date: '2026-12-17' },
      { label: 'executor-2026-12-16.log', path: '/Users/zou/.autocodeflow/logs/executor-2026-12-16.log', date: '2026-12-16' },
    ],
    openLogFile: async () => ({ ok: true }),
    getHealthPanel: async () => ({
      ok: true,
      report: {
        runtime: {
          appVersion: '1.12.4',
          electronVersion: '45.6.1',
          nodeVersion: '24.1.0',
          platform: 'darwin',
          arch: 'arm64',
        },
        health: {
          executorStatus: state.daemonStatus,
          executorRunning: state.daemonRunning,
          localHealthLive: state.daemonRunning,
          adminRegistration: 'registered',
          heartbeatStatus: state.daemonRunning ? 'ok' : 'warn',
          executorPort: 18080,
          heartbeatLastSuccessAt: now - 12_000,
        },
        workDir: {
          path: '/Users/zou/.autocodeflow/work',
          exists: true,
          writable: true,
          probeError: null,
          freeBytes: 195_850_000_000,
          totalBytes: 512_000_000_000,
          freeHuman: '182.4 GB',
        },
      },
    }),
    testConnection: async () => ({ ok: true, latencyMs: 24 }),
    getAgentStatus: async () => ({
      enabled: true,
      polling: state.daemonRunning,
      working: false,
      lastAssignmentId: 'asgn-9041',
      lastOutcome: 'succeeded',
      processed: 18,
      lastEffectiveProfile: 'supervised',
    }),
    onAgentLiveEvent: () => () => {},
    getLocalIPs: async () => ['127.0.0.1', '192.168.1.42'],
    checkPort: async (port: unknown, _host?: unknown) => {
      // 与主进程 `config:check-port` 返回形状对齐：{ available: boolean; message: string }
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        return { available: false, message: '端口号非法：必须是 1-65535 之间的整数' };
      }
      if (port === 18081) {
        return { available: false, message: `端口 ${port} 已被占用，请换一个端口` };
      }
      return { available: true, message: `端口 ${port} 可用` };
    },

    getHistory: async () => clone(state.historyRecords),
    getHistoryBefore: async () => ({
      records: [],
      hasMore: false,
      nextBefore: null,
      total: state.historyRecords.length,
    }),
    onHistoryChanged: (cb: Listener<unknown>) => {
      historyListeners.add(cb);
      return () => historyListeners.delete(cb);
    },
    clearHistory: async () => {
      state.historyRecords = [];
      for (const cb of historyListeners) cb(undefined);
      return { ok: true };
    },
    readLog: async (executionId: string, fromLine = 0) => {
      const lines = [
        `[09:18:41] INFO  Starting execution ${executionId}`,
        `[09:18:42] INFO  Workspace: /Users/zou/project/AutoCodeFlow`,
        `[09:18:45] INFO  Running tsc -p tsconfig.renderer.json --noEmit`,
        `[09:18:52] INFO  Typecheck passed (0 errors)`,
        `[09:18:54] INFO  Running vite build --config vite.renderer.config.ts`,
        `[09:19:22] INFO  Build succeeded in 147ms — exitCode=0`,
      ];
      return { lines: lines.slice(fromLine), totalLines: lines.length };
    },
    revealExecLog: async () => ({ ok: true }),
    openTaskLogFolder: async () => ({ ok: true }),
    exportExecLog: async () => ({ canceled: true }),
    exportTextFile: async () => ({ canceled: true }),

    listApps: async () => clone(state.appEntries),
    getRunningApps: async () => clone(state.runningApps),
    startApp: async (appId: string, releaseKey: string) => {
      const match = state.appEntries.find((a) => a.appId === appId && a.releaseKey === releaseKey);
      if (match) state.runningApps[match.deploymentId] = { pid: 43000 + Math.floor(Math.random() * 900), running: true };
      return { ok: true };
    },
    stopApp: async (appId: string, releaseKey: string) => {
      const match = state.appEntries.find((a) => a.appId === appId && a.releaseKey === releaseKey);
      if (match) delete state.runningApps[match.deploymentId];
      return { ok: true };
    },
    readAppLog: async (_logPath: string, fromLine = 0) => {
      const lines = [
        '[09:00:01] INFO  HTTP server listening on http://127.0.0.1:18001',
        '[09:15:12] INFO  GET /api/metrics 200 12ms',
        '[09:30:44] INFO  GET /api/health 200 2ms',
      ];
      return { lines: lines.slice(fromLine), totalLines: lines.length };
    },
    openAppFolder: async () => ({ ok: true }),
    openReleaseFolder: async () => ({ ok: true }),
    uninstallApp: async () => ({ ok: true }),
    deleteAppRelease: async () => ({ ok: true }),

    checkForUpdate: async () => ({ supported: true, upToDate: true }),
    getUpdateSupport: async () => ({ supported: true }),
    downloadUpdate: async () => ({ ok: true }),
    cancelUpdateDownload: async () => ({ ok: true }),
    installUpdate: async () => ({ ok: true }),
    onUpdateAvailable: () => () => {},
    onUpdateProgress: () => () => {},
    onUpdateDownloaded: () => () => {},
    onUpdateError: () => () => {},
    onUpdateNotAvailable: () => () => {},
  };
}
