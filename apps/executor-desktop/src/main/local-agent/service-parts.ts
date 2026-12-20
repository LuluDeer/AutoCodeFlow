/**
 * LocalWorkbenchService 的纯 helper 拆分：导出白名单与 relay 配置读取/指纹。
 * 从 service.ts 原样搬迁，不改错误文案、缓存键或返回结构。
 */
import type { LocalApproval, LocalSessionStatus, LocalStep } from './types';
import type { LocalSessionRecord } from './session-store';
import type { RelayLlmDeps } from './relay-llm';

/** 导出 JSON 的显式白名单：只带会话自身字段，绝不携带 provider 配置/apiKey。 */
export interface LocalSessionExport {
  format: 'auto-code-flow-local-session';
  version: 1;
  exportedAt: string;
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  model: string;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  steps: LocalStep[];
  approvals: LocalApproval[];
  conclusion?: { summary: string; detail?: string; timestamp: string };
}

export function buildSessionExport(
  session: LocalSessionRecord,
  exportedAt: string = new Date().toISOString(),
): LocalSessionExport {
  const steps = Array.isArray(session.steps) ? session.steps : [];
  const approvals = Array.isArray(session.approvals) ? session.approvals : [];
  const lastConclusion = [...steps].reverse().find((s) => s.kind === 'assistant');
  const result: LocalSessionExport = {
    format: 'auto-code-flow-local-session',
    version: 1,
    exportedAt,
    id: session.id,
    title: session.title,
    goal: session.goal,
    workspaceRoot: session.workspaceRoot,
    model: session.model,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    steps,
    approvals,
  };
  if (session.deletedAt) result.deletedAt = session.deletedAt;
  if (lastConclusion) {
    result.conclusion = {
      summary: lastConclusion.summary,
      ...(lastConclusion.detail ? { detail: lastConclusion.detail } : {}),
      timestamp: lastConclusion.timestamp,
    };
  }
  return result;
}

type RelayConfigStoreLike = { get?: (key: string) => unknown };
const RELAY_REQUIRED_KEYS = ['adminApiUrl', 'executorToken', 'address', 'workDir'] as const;
export type RelayConfigState = { deps?: RelayLlmDeps; missing: string[] };

/**
 * 每次调用都从 ConfigStore 现读 relay 四元组（token 走解密口）。
 * 返回缺失键而非布尔：未连接时能给出「缺哪一项」的明确错误，
 * 且构造期没有配置、向导随后写入配置也能被下一次 llmFor 立刻看到。
 */
export function relayDepsFromConfig(configStore: RelayConfigStoreLike): RelayConfigState {
  const allMissing = () => [...RELAY_REQUIRED_KEYS];
  try {
    const get = configStore.get?.bind(configStore);
    if (!get) return { missing: allMissing() };
    const adminApiUrl = get('adminApiUrl');
    const tokenStore = configStore as RelayConfigStoreLike & { getDecryptedToken?: () => string };
    const executorToken = typeof tokenStore.getDecryptedToken === 'function'
      ? tokenStore.getDecryptedToken()
      : get('executorToken');
    const publicAddress = get('executorAddressPublic');
    const host = get('executorHost');
    const port = get('executorPort');
    const address = typeof publicAddress === 'string' && publicAddress.trim()
      ? publicAddress.trim()
      : typeof host === 'string' && host.trim() && port
        ? `${host.trim()}:${port}`
        : '';
    const workDir = get('workDir');
    const values = { adminApiUrl, executorToken, address, workDir };
    const missing = RELAY_REQUIRED_KEYS.filter(
      (key) => typeof values[key] !== 'string' || !values[key].trim(),
    );
    if (missing.length) return { missing: [...missing] };
    return {
      deps: {
        adminApiUrl: String(adminApiUrl).trim(),
        executorToken: String(executorToken).trim(),
        address,
        workDir: String(workDir).trim(),
      },
      missing: [],
    };
  } catch {
    return { missing: allMissing() };
  }
}

/** 缓存失效键：任一连接参数变化都重建 factory（fetchImpl 注入也计入）。 */
export function relayConfigFingerprint(deps: RelayLlmDeps): string {
  return JSON.stringify([
    deps.adminApiUrl.trim(), deps.executorToken.trim(), deps.address.trim(), deps.workDir.trim(),
    deps.fetchImpl ? 'injected' : 'global',
  ]);
}
