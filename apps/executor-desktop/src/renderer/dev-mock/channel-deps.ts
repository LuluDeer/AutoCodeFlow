/**
 * mock channel 分组子模块共享的依赖类型。
 */

import type { Listener, MockData, MockSession } from './mock-data';

export interface MockChannelDeps {
  state: MockData;
  listeners: {
    agent: Set<Listener<unknown>>;
    status: Set<Listener<unknown>>;
    log: Set<Listener<string>>;
    history: Set<Listener<unknown>>;
    config: Set<Listener<unknown>>;
  };
  emitAgent: (ev: unknown) => void;
  emitStatus: (st: unknown) => void;
  now: number;
  iso: (offsetMs: number) => string;
  clone: <T>(v: T) => T;
  toSummary: (s: MockSession) => Record<string, unknown>;
}

/** 分组子模块复用的本地别名（避免每个文件重复解构）。 */
export function resolveChannelAliases(deps: MockChannelDeps) {
  const { state, now, iso, clone, toSummary, emitAgent, emitStatus } = deps;
  return {
    state,
    now,
    iso,
    clone,
    toSummary,
    emitAgent,
    emitStatus,
    agentListeners: deps.listeners.agent,
    statusListeners: deps.listeners.status,
    logListeners: deps.listeners.log,
    historyListeners: deps.listeners.history,
    configListeners: deps.listeners.config,
  };
}
