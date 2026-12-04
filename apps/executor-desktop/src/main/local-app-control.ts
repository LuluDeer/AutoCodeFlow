/**
 * 本机部署应用的**启停控制**（/api/app-start | /api/app-stop 回环调用）。
 *
 * ## 为什么单独一个模块
 *
 * ① `ipc-handlers.ts` 已顶在 size-caps 基线上限（1305 非注释行，棘轮只减不增），
 *    把这段编排留在里面会让「多透一个字段」变成「必须同时改基线」；
 * ② 本模块**不 import electron**：`post` / `listDeployedApps` / `log` 全部注入，
 *    裸 node 就能驱动真实分支（`local-app-control.selftest.ts`），而不是只做
 *    源码文本锚点——retryable 这类「字段在中途被吃掉」的缺陷，文本锚点抓不到。
 *
 * ## retryable 的语义（与 executor-node 对齐）
 *
 * executor-node 的 `/app-start` 在**执行器正在停机**时回 503 + `retryable: true`
 * （Round 7 落地，见 `apps/executor-node/src/routes/deploy-app-launch.ts`）。它表达的是
 * 「不是启动失败，是稍后重试」，与 500 的真启动失败必须区分。桌面端此前只取
 * `error`，把这个字段丢了 ⇒ 用户看到「启动失败」，于是不会去再点一次。
 *
 * 透出判据**刻意收紧**成两条同时成立：
 *   · `status === 503`（停机拒绝的状态码；500 一律不带）；
 *   · `body.retryable === true`（**严格真值**：`"false"` 字符串不得被真值化）。
 * 两条都满足才给 `retryable: true`，否则字段整个不出现——不做 `Boolean(...)`，
 * 也不把「任意 5xx」猜成可重试。
 */

import type { LocalRouteResult } from './app-uninstall';

/** 执行器停机拒绝的状态码（executor-node `appStartFailureResult` 的 503 支）。 */
export const RETRYABLE_STOPPING_STATUS = 503;

export type AppControlRoute = '/api/app-start' | '/api/app-stop';

/** 启停结果：`retryable` 只在「503 停机拒绝」时出现，且恒为 `true`。 */
export interface AppControlResult {
  ok: boolean;
  error?: string;
  retryable?: true;
}

/**
 * 从 executor 应答里取可重试标记。
 *
 * 只有 **503 + `body.retryable === true`** 才返回 `true`；其余（含 500、非对象
 * body、`"false"` / `1` 之类的真值串）一律 `undefined`。抽成纯函数是为了让
 * 「字符串 false 不得变 true」这条能被逐值驱动断言。
 */
export function retryableOf(status: number | undefined, body: unknown): true | undefined {
  if (status !== RETRYABLE_STOPPING_STATUS) return undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  return (body as Record<string, unknown>).retryable === true ? true : undefined;
}

/**
 * 把一次失败的回环调用收敛成 IPC 返回值。
 *
 * `error` 优先取 executor 的 `error`/`message`（诊断信息），缺省回落 `HTTP <status>`；
 * `retryable` 只按 {@link retryableOf} 的判据透出。
 */
export function controlFailureResult(res: LocalRouteResult): AppControlResult {
  const retryable = retryableOf(res.status, res.body);
  return {
    ok: false,
    error: res.error ?? `执行器返回 HTTP ${res.status ?? 0}`,
    ...(retryable === true ? { retryable: true } : {}),
  };
}

/** 控制链路的外部依赖（全部注入：本模块不 import electron，可裸 node 驱动）。 */
export interface AppControlDeps {
  workDir: string | undefined;
  /** 权威清单（`app-inventory.listDeployedApps`）。 */
  listDeployedApps: (workDir: string | undefined) => Promise<Array<{
    appId: string;
    releaseKey: string;
    deploymentId: string;
  }>>;
  /** 路径白名单 + containment（`app-uninstall.resolveReleaseDir`）。 */
  resolveReleaseDir: (
    workDir: string | undefined,
    appId: unknown,
    releaseKey: unknown,
  ) => { ok: true; releaseDir: string; appRoot: string } | { ok: false; error: string };
  /** 从权威清单反查 deploymentId（多条不一致时返回 null，fail-closed）。 */
  resolveDeploymentIdForRelease: (
    deployedApps: Array<{ appId: string; releaseKey: string; deploymentId: string }>,
    appId: unknown,
    releaseKey: unknown,
  ) => string | null;
  /** 回环 POST（`ipc-handlers.postToLocalExecutor`）。 */
  post: (routePath: string, body: unknown, timeoutMs: number) => Promise<LocalRouteResult>;
  log: {
    warn: (message: string) => void;
    info: (message: string) => void;
  };
}

/**
 * 启动/停止一个已部署应用。
 *
 * 渲染层只能给出 appId+releaseKey（apps:list 的行标识）；真正的 deploymentId
 * 从磁盘权威清单反查，杜绝陈旧列表/重放停在「别的应用」上。先经 resolveReleaseDir
 * 做白名单+containment 校验，再经 resolveDeploymentIdForRelease 取 id。
 */
export async function controlDeployedApp(
  deps: AppControlDeps,
  routePath: AppControlRoute,
  appId: unknown,
  releaseKey: unknown,
): Promise<AppControlResult> {
  const action = routePath === '/api/app-start' ? 'start' : 'stop';
  const resolved = deps.resolveReleaseDir(deps.workDir, appId, releaseKey);
  if (!resolved.ok) {
    deps.log.warn(`apps:${action} rejected: ${resolved.error}`);
    return { ok: false, error: resolved.error };
  }
  let deployedApps: Awaited<ReturnType<AppControlDeps['listDeployedApps']>>;
  try {
    deployedApps = await deps.listDeployedApps(deps.workDir);
  } catch (err) {
    deps.log.warn(`apps:${action}: listDeployedApps failed (${String(err)}) — refusing to control`);
    return { ok: false, error: '无法读取已部署应用清单，已拒绝操作' };
  }
  const deploymentId = deps.resolveDeploymentIdForRelease(deployedApps, appId, releaseKey);
  if (!deploymentId) {
    deps.log.warn(`apps:${action}: 权威清单中找不到 ${String(appId)}/${String(releaseKey)} — refusing`);
    return { ok: false, error: '应用清单里找不到该版本，已拒绝操作' };
  }
  const res = await deps.post(routePath, { deploymentId }, 15_000);
  if (!res.ok) {
    const failure = controlFailureResult(res);
    deps.log.warn(
      `apps:${action} ${deploymentId}: ${failure.error ?? `HTTP ${res.status ?? 0}`}`
      + (failure.retryable === true ? '（执行器正在停机，可稍后重试）' : ''),
    );
    return failure;
  }
  deps.log.info(`apps:${action} ${deploymentId} ok`);
  return { ok: true };
}
