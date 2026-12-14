/**
 * 桌面侧「以员工身份发起会话」入口（离线可测的薄操作）。
 *
 * 背景：后端 `POST /api/employee-desk/:employeeId/sessions` 的可选 `nodeId`
 * 参与 node 层配额校验；桌面 personal-node 绑定里才有**全量** nodeId
 * （`personalNode:getStatus` 跨桥只露前 8 位，不能拿来发请求）。本模块在主进程
 * 读取 ConfigStore.personalNode 绑定，按生命周期状态决定是否随请求带上 nodeId。
 *
 * 判据（与 personal-node 生命周期状态一一对应）：
 *  - 未绑定 / 生命周期未安装 / 状态非 active（仅 `online`）：**省略 nodeId**，
 *    与旧行为完全一致（node 层不参与配额）；
 *  - 已绑定但状态为 `conflict` / `error`（绑定过期、跨账号、节点失效）：
 *    **不发请求**，按 personal-node 既有错误口径原样上抛，绝不静默降级成
 *    「无配额校验」的会话；
 *  - `online`：把绑定里的全量 nodeId 放进 body。服务端若拒绝（403/429 等），
 *    错误原样返回，**不重试、不去掉 nodeId 再发**，避免创建绕过配额的会话。
 *
 * 本模块不创建任何本地会话记录：会话只在后端 201 后存在；失败路径零写入。
 */
import type { AcfResult } from './types';
import { acfRequest } from './operations';
import { getPersonalNodeManager } from '../personal-node/manager';
import type { PersonalNodeStatus } from '../personal-node/lifecycle';
import type { PersonalNodeBinding } from '../personal-node/node-store';

const MAX_EMPLOYEE_ID = 120;
const MAX_PROMPT = 4_000;
const MAX_TITLE = 120;

export interface EmployeeSessionStartInput {
  employeeId: string;
  prompt: string;
  title?: string;
}

/** 与后端 EmployeeDeskSessionStartedDto 同形（桌面只读透传，不生成本地会话）。 */
export interface EmployeeSessionStarted {
  sessionId: string;
  threadId: string;
  status: string;
  kind: string;
  employee: { id: string; name: string; version: number };
}

export interface NodeIdVerdict {
  /** 要随请求发送的全量 nodeId；缺省表示省略该字段（旧行为）。 */
  nodeId?: string;
  /** 已绑定但失效：拒绝发起，按既有口径提示，绝不静默降级。 */
  error?: string;
}

/** 所有副作用可注入：selftest 用假状态源 / 假 POST，无 electron、无真网。 */
export interface EmployeeSessionDeps {
  status?: () => PersonalNodeStatus | null;
  binding?: () => PersonalNodeBinding | undefined;
  post?: (
    path: string,
    body: Record<string, unknown>,
  ) => Promise<AcfResult<EmployeeSessionStarted>>;
}

/**
 * 纯判据：从「生命周期状态 + ConfigStore 绑定」得出本次是否带 nodeId。
 * 顺序刻意固定：先判失效（fail-closed），再判未激活（省略），最后才带全量 id。
 */
export function resolveNodeIdForSession(input: {
  status: PersonalNodeStatus | null;
  binding?: PersonalNodeBinding | undefined;
}): NodeIdVerdict {
  const raw = typeof input.binding?.nodeId === 'string' ? input.binding.nodeId.trim() : '';
  const nodeId = raw ? raw.slice(0, 64) : '';
  const state = input.status?.state;

  if (state === 'conflict') {
    return { error: '该设备已绑定其他账号，请用原账号登录或联系管理员解绑' };
  }
  if (state === 'error' && nodeId) {
    return {
      error: input.status?.lastError || '本机节点已不可用（可能被管理员停用），请联系管理员或重连',
    };
  }
  // unauthenticated / idle / registering / offline / null：未激活 → 旧行为。
  if (!nodeId || state !== 'online') return {};
  return { nodeId };
}

function defaultStatus(): PersonalNodeStatus | null {
  try {
    return getPersonalNodeManager()?.getStatus() ?? null;
  } catch {
    return null;
  }
}

let cachedStore: import('../config-store').ConfigStore | null = null;

function defaultBinding(): PersonalNodeBinding | undefined {
  // config-store 静态 import 会拉进 electron；与 acf-console/deps.ts 同款惰性 require + 缓存。
  try {
    if (!cachedStore) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('../config-store') as typeof import('../config-store');
      cachedStore = new mod.ConfigStore();
    }
    return cachedStore.getPersonalNode();
  } catch {
    return undefined;
  }
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? '' : trimmed;
}

/** 路径段：UUID 形状 + 限长 + 拒绝 `..`，再 encodeURIComponent。 */
function employeePathSegment(value: unknown): string {
  const s = cleanText(value, MAX_EMPLOYEE_ID);
  if (!s || s.includes('..') || !/^[0-9a-fA-F][0-9a-fA-F-]*$/.test(s)) return '';
  return encodeURIComponent(s);
}

function badParam(what: string): AcfResult<EmployeeSessionStarted> {
  return { ok: false, error: `${what} 参数非法` };
}

/**
 * 发起员工会话。成功返回的 data 由后端回执原样透传；任何失败都零本地写入。
 * 失败不会降级重试：如果带了 nodeId 的请求被拒，错误就是最终结果。
 */
export async function startEmployeeSession(
  input: EmployeeSessionStartInput,
  deps: EmployeeSessionDeps = {},
): Promise<AcfResult<EmployeeSessionStarted>> {
  const employeeId = employeePathSegment(input?.employeeId);
  if (!employeeId) return badParam('employeeId');

  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_PROMPT) return badParam('prompt');

  const title = input?.title === undefined ? '' : cleanText(input.title, MAX_TITLE);
  if (input?.title !== undefined && !title && String(input.title).trim()) return badParam('title');

  let verdict: NodeIdVerdict;
  try {
    verdict = resolveNodeIdForSession({
      status: (deps.status ?? defaultStatus)(),
      binding: (deps.binding ?? defaultBinding)(),
    });
  } catch {
    verdict = {};
  }
  if (verdict.error) return { ok: false, error: verdict.error };

  const body: Record<string, unknown> = { prompt };
  if (title) body.title = title;
  if (verdict.nodeId) body.nodeId = verdict.nodeId;

  const post = deps.post ?? ((path, payload) => acfRequest<EmployeeSessionStarted>(path, {
    method: 'POST',
    body: payload,
  }));
  try {
    return await post(`/api/employee-desk/${employeeId}/sessions`, body);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error && err.message ? err.message.slice(0, 300) : '员工会话发起失败',
    };
  }
}
