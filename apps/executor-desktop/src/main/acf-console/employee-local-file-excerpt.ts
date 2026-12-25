/**
 * C5 切片 A：原生数字员工模块「附上本地文本」的主进程接线。
 *
 * 与「询问本地文件」（employee-local-file-access.ts）的关系：
 *  - **同一条中台协议**：POST /sessions/:id 建票据 → POST /:id/bind → 原生选文件
 *    → 原生确认 → POST /:id/decision → 读正文。票据创建、sender 收窄、原生
 *    pick/confirm/isCurrent/失效观察**全部复用**既有接线（本文件只加 bind /
 *    decision 两条带 node token 的 POST）。
 *  - **不复用 createEmployeeFileAccessHandler 的 run()**：那个 run 的最后一步是
 *    POST /:id/answer，会把票据消费成一次模型问答。摘录不走 answer（也不产生
 *    任何模型调用），因此编排放在 employee-local-file-excerpt-pure.ts 里，
 *    用同一套 isCurrent / observeInvalidation 判据，只是少了最后一步。
 *  - 单据在 approved 状态留到自然过期（≤5 分钟），这是**有意**的：摘录只进
 *    渲染层草稿，用户自己发送。doc/注释里写明，避免后人误以为漏接 /answer。
 *
 * 日志纪律：本文件**不写任何日志**，路径 / 文件正文 / 令牌都不进入日志面。
 */
import { app } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { acfFetch } from './client';
import {
  createEmployeeLocalFileTicket,
  configuredUiLanguage,
  openEmployeeFileAccess,
  resolveSenderTarget,
  stillSendable,
} from './employee-local-file-access';
import { resolveUiLanguage } from '../ui-language';
import type { EmployeeFileAccessRequest } from '../workbench-local-file-access';
import {
  EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL,
  EMPLOYEE_LOCAL_FILE_EXCERPT_PATH,
  employeeExcerptConsentCopy,
  runEmployeeLocalFileExcerpt,
  type EmployeeExcerptTicketReply,
} from './employee-local-file-excerpt-pure';

/** bind / decision 的单请求超时（与既有通道同一口径；read 不在 http 面）。 */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * 带本机节点令牌的 POST（与 workbench-local-file-access.ts 的 postTicket 同强度）：
 *  - 只允许发往「本次请求生成的那个 URL」，不做重定向；
 *  - 每次发请求前重判 isCurrent()，失效即抛错（fail-closed，不发凭据）；
 *  - x-acf-node-token 只在这一次 fetch 的头里出现。
 *
 * 为什么镜像而不复用：postTicket 未导出，且它绑定在 EmployeeFileAccessRequest
 * 上；这里保持同样的围栏语义，避免为一条通道改动 workbench 的协议实现。
 */
function postExcerptTicket(
  request: EmployeeFileAccessRequest,
  path: string,
  body: Record<string, string>,
  signal: AbortSignal,
): Promise<EmployeeExcerptTicketReply> {
  const allowedUrl = `${request.baseUrl}${path}`;
  return acfFetch<unknown>(request.baseUrl, path, {
    method: 'POST',
    body,
    token: request.accessToken,
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchImpl: (url, options) => {
      if (url !== allowedUrl || signal.aborted || !request.isCurrent()) {
        throw new Error('Local file excerpt request expired');
      }
      const headers = new Headers(options?.headers);
      headers.set('x-acf-node-token', request.machineToken);
      return request.fetch(url, {
        ...options,
        headers,
        redirect: 'error',
        signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
      });
    },
  });
}

/**
 * 注册字面量 channel `acfConsole:employeeLocalFileExcerpt`（invoke）。
 *
 * 入参 `{sessionId}`；返回 `{ok:true,data:{status:'excerpt',name,text,truncated}}`
 * 或 `{ok:true,data:{status:'denied'|'cancelled'|'unsupported'|'unavailable'|'failed'}}`
 * 或 `{ok:false,error}`。所有校验/编排在纯模块里，本函数只负责 sender 收窄、
 * 注入真实现与单飞闸门。
 */
export function registerEmployeeLocalFileExcerptIpcHandlers(acfIpc: GuardedIpcMain): void {
  // 单飞：同一时刻只允许一个在途摘录（第二次调用按 unavailable 回绝，而不是
  // 叠出第二个原生对话框）。
  let active: AbortController | null = null;

  acfIpc.handle(EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL, async (event, input: unknown) => {
    return runEmployeeLocalFileExcerpt(input, {
      canOpen: () => stillSendable(resolveSenderTarget(event)),
      createTicket: createEmployeeLocalFileTicket,
      open: (ticket) => {
        const target = resolveSenderTarget(event);
        if (!stillSendable(target)) return null;
        const locale = resolveUiLanguage(() => app.getLocale(), configuredUiLanguage());
        return openEmployeeFileAccess(
          target.window,
          target.frame,
          locale,
          ticket,
          employeeExcerptConsentCopy(locale),
        );
      },
      bind: (request, requestId, signal) =>
        postExcerptTicket(
          request,
          `${EMPLOYEE_LOCAL_FILE_EXCERPT_PATH}/${requestId}/bind`,
          { nodeId: request.nodeId },
          signal,
        ),
      decision: (request, requestId, decision, signal) =>
        postExcerptTicket(
          request,
          `${EMPLOYEE_LOCAL_FILE_EXCERPT_PATH}/${requestId}/decision`,
          { nodeId: request.nodeId, decision },
          signal,
        ),
      acquire: () => {
        if (active) return null;
        active = new AbortController();
        return active;
      },
      release: () => {
        active = null;
      },
      now: Date.now,
    });
  });
}
