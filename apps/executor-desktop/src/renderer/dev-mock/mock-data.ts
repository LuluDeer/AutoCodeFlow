/**
 * Dev mock 共享类型与初始数据装配：字面量拆到 mock-session-data / mock-env-data，
 * channel 实现在 mock-channels 及分组子模块。now / iso 由安装方注入。
 */

export type Listener<T> = (payload: T) => void;

export interface MockSession {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  workspaceHash?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  model: string;
  error?: string;
  lastFailure?: Record<string, unknown>;
  steps: Array<Record<string, unknown>>;
  approvals: Array<{ key: string; status: string; [k: string]: unknown }>;
}

export interface MockData {
  sessions: Record<string, MockSession>;
  daemonRunning: boolean;
  daemonStatus: 'online' | 'stopped';
  todayLogs: string[];
  configState: Record<string, unknown>;
  historyRecords: Array<Record<string, unknown>>;
  appEntries: Array<{ appId: string; releaseKey: string; deploymentId: string; [k: string]: unknown }>;
  runningApps: Record<string, { pid?: number; running?: boolean }>;
  consoleSession: Record<string, unknown> | null;
  consoleApprovals: Array<Record<string, unknown>>;
}

import { createSessions } from './mock-session-data';
import { createEnvData } from './mock-env-data';

export function createMockData(now: number, iso: (offsetMs: number) => string): MockData {
  return {
    sessions: createSessions(iso),
    ...createEnvData(now, iso),
  };
}
