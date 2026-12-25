/**
 * Wave 24 / C6：原生数字员工模块（executor-desktop 主窗 employee 模块）「询问本地
 * 目录」的主进程接线。
 *
 * 与单文件通道（employee-local-file-access.ts）的关系：
 *  - **同一条中台协议**：`POST /sessions/:id`（body `{scope:'directory'}`）建票据 →
 *    `POST /:id/bind` → 原生目录选择器 → 原生确认 → `POST /:id/decision` →
 *    读顶层文本文件并聚合 → `POST /:id/answer`。后四步复用
 *    `createEmployeeFileAccessHandler().run(...)`（**独立实例**，不与单文件/工作台
 *    共用，避免在途请求互相 abort）。
 *  - **isCurrent 同强度**：窗口/主 frame 同一、页面 URL 未变、中台地址未改、
 *    登录上下文同一且未过期、节点 online 且绑定一致、令牌信封未换、票据未过期；
 *    powerMonitor lock-screen/suspend、导航、渲染进程崩溃、窗口关闭都 abort。
 *  - **目录专属安全边界**（见 employee-local-directory-access-pure.ts）：
 *    openDirectory + noResolveAliases；只接受 1 个目录；拒符号链接目录；只枚举
 *    顶层普通文件（不递归）；扩展名白名单；最多 20 个；单文件 64 KiB 前缀；
 *    16000 字符聚合预算；读前复核元数据（防换包）；二进制跳过。
 *
 * 不修改既有 workbench-local-file-access*.ts / employee-local-file-access.ts：
 * 只 import 它们导出的类型与工厂，目录侧的 pick/confirm/isCurrent 在本文件镜像实现。
 *
 * 日志纪律：本文件**不写任何日志**，路径 / 文件正文 / 令牌都不进入日志面。
 */
import { app, BrowserWindow, dialog, powerMonitor, type WebFrameMain } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { getActiveContext } from './auth';
import { getAcfConsoleStore, getAcfFetchImpl } from './deps';
import { acfRequest } from './operations';
import { getPersonalNodeManager } from '../personal-node/manager';
import {
  normalizeBinding,
  readMachineToken,
  type PersonalNodeBinding,
} from '../personal-node/node-store';
import { resolveUiLanguage, type UiLocale } from '../ui-language';
import {
  createEmployeeFileAccessHandler,
  employeeFileAccessBaseUrl,
  isEmployeeFileAccessId,
  type EmployeeFileAccessRequest,
  type EmployeeFileSelection,
} from '../workbench-local-file-access';
import { supportsSecureEmployeeFileReads } from '../workbench-local-file-access-reader';
import {
  EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL,
  captureSelectedEmployeeDirectory,
  createEmployeeLocalDirectoryTicket,
  runEmployeeLocalDirectoryAsk,
} from './employee-local-directory-access-pure';
import {
  evaluateEmployeeFileAccessCurrent,
  type EmployeeLocalFileTicket,
  type EmployeeLocalFileTicketOutcome,
} from './employee-local-file-access-pure';

/**
 * 目录原生确认框双语文案：员工名 + 目录摘要名（目录名 + 「N 个文本文件，约
 * M KiB」）+ 「会发送给中台配置的模型」；按钮 拒绝 / 允许并提问；不含完整路径。
 */
const COPY = {
  zh: {
    title: '允许访问本地目录？',
    picker: '选择用于问答的文本文件目录（仅读取顶层文件）',
    request: (employeeName: string, summary: string) =>
      `允许员工「${employeeName}」使用目录「${summary}」回答本次问题？`,
    detail:
      '批准后会读取该目录顶层的文本文件（不递归，最多 20 个），并将文件正文和你的问题发送到中台配置的模型。本界面不存储文件正文，也不显示文件路径。',
    buttons: ['拒绝', '允许并提问'],
  },
  en: {
    title: 'Allow local folder access?',
    picker: 'Choose a folder of text files for this question (top level only)',
    request: (employeeName: string, summary: string) =>
      `Allow “${employeeName}” to use the folder “${summary}” to answer this question?`,
    detail:
      'Approval reads top-level text files in this folder (no subfolders, at most 20) and sends their text and your question to the model configured by the control plane. This view neither stores the file text nor shows its path.',
    buttons: ['Deny', 'Allow and ask'],
  },
};

/** 本机节点绑定的只读读取器（与单文件 wiring 同款：首次使用才惰性 require）。 */
let cachedConfigStore: import('../config-store').ConfigStore | null = null;

function bindingStore(): import('../config-store').ConfigStore | null {
  try {
    if (!cachedConfigStore) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('../config-store') as typeof import('../config-store');
      cachedConfigStore = new mod.ConfigStore();
    }
    return cachedConfigStore;
  } catch {
    return null;
  }
}

/** 当前绑定（坏形状归一化为 undefined；异常一律 undefined → 上层 fail-closed）。 */
function currentBinding(): PersonalNodeBinding | undefined {
  try {
    return normalizeBinding(bindingStore()?.getPersonalNode());
  } catch {
    return undefined;
  }
}

/** 配置里的中台地址（与 workbench 运行时同口径，绝不取渲染层传入值）。 */
function configuredAdminApiUrl(): unknown {
  try {
    return getAcfConsoleStore().getAdminApiUrl();
  } catch {
    return '';
  }
}

/** 桌面界面语言设置（读不到时按 auto 走系统语言判定，仅影响对话框文案）。 */
function configuredUiLanguage(): unknown {
  try {
    return bindingStore()?.get('uiLanguage');
  } catch {
    return undefined;
  }
}

/**
 * 用登录态创建目录级一次性票据（body 必须带 `{scope:'directory'}`）。
 * 走 `acfRequest`（同一 Bearer / 401 刷新 / 脱敏错误通道）；失败只回静态文案。
 */
async function createDirectoryTicket(sessionId: string): Promise<EmployeeLocalFileTicketOutcome> {
  return createEmployeeLocalDirectoryTicket(
    sessionId,
    (path, options) => acfRequest<unknown>(path, options),
  );
}

async function pickEmployeeDirectory(
  window: BrowserWindow,
  locale: UiLocale,
  signal: AbortSignal,
): Promise<EmployeeFileSelection> {
  if (!supportsSecureEmployeeFileReads()) return { status: 'unsupported' };
  const picked = await dialog.showOpenDialog(window, {
    title: COPY[locale].picker,
    properties: ['openDirectory', 'noResolveAliases'],
  });
  // 只接受 1 个目录；0 个 / 多个 / 取消都折算 cancelled（不读不确认）。
  if (signal.aborted || picked.canceled || picked.filePaths.length !== 1) {
    return { status: 'cancelled' };
  }
  // 只捕获元数据与目录摘要名；正文读取延后到批准之后（capture 的契约）。
  const directory = await captureSelectedEmployeeDirectory(picked.filePaths[0], locale);
  return directory ? { status: 'selected', file: directory } : { status: 'unsupported' };
}

function confirmEmployeeDirectoryAccess(
  window: BrowserWindow,
  employeeName: string,
  directorySummary: string,
  locale: UiLocale,
  signal: AbortSignal,
): Promise<number> {
  const copy = COPY[locale];
  return dialog.showMessageBox(window, {
    type: 'question',
    title: copy.title,
    message: copy.request(employeeName, directorySummary),
    detail: copy.detail,
    buttons: copy.buttons,
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal,
  }).then(({ response }) => response);
}

/**
 * 失效观察面：与单文件 wiring 同款事件集（导航、渲染进程崩溃、窗口关闭、
 * 锁屏/休眠），外加 250ms 轮询兜住「上下文刷新/心跳失败」这类没有窗口事件的
 * 状态变化。任何一条都 abort 在途请求（dialog 通过 AbortSignal 立即关闭）。
 */
function observeRequestInvalidation(
  window: BrowserWindow,
  isCurrent: () => boolean,
  invalidate: () => void,
): () => void {
  const webContents = window.webContents;
  const onNavigation = (details: Pick<Electron.WebContentsDidStartNavigationEventParams, 'isMainFrame'>) => {
    if (details.isMainFrame) invalidate();
  };
  const onPageNavigation = (_event: Electron.Event, _url: string, isMainFrame: boolean) => {
    if (isMainFrame) invalidate();
  };
  webContents.on('did-start-navigation', onNavigation);
  webContents.on('did-navigate-in-page', onPageNavigation);
  webContents.once('render-process-gone', invalidate);
  window.once('closed', invalidate);
  powerMonitor.on('lock-screen', invalidate);
  powerMonitor.on('suspend', invalidate);

  const timer = setInterval(() => {
    try {
      if (!isCurrent()) invalidate();
    } catch {
      invalidate();
    }
  }, 250);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    if (!webContents.isDestroyed()) {
      webContents.off('did-start-navigation', onNavigation);
      webContents.off('did-navigate-in-page', onPageNavigation);
      webContents.off('render-process-gone', invalidate);
    }
    if (!window.isDestroyed()) window.off('closed', invalidate);
    powerMonitor.off('lock-screen', invalidate);
    powerMonitor.off('suspend', invalidate);
  };
}

/** 主 frame URL 快照（frame 已销毁时读取会抛，这里折算成 null → fail-closed）。 */
function readFrameUrl(frame: WebFrameMain | null): string | null {
  try {
    return frame && typeof frame.url === 'string' ? frame.url : null;
  } catch {
    return null;
  }
}

/**
 * 为**主窗口原生员工模块**构建一次性目录请求。
 *
 * 与单文件 `openEmployeeFileAccess` 同强度（同一组 facts 判据）；差异只在
 * pick/confirm 指向目录选择器与目录摘要名。
 */
function openEmployeeDirectoryAccess(
  window: BrowserWindow,
  frame: WebFrameMain,
  locale: UiLocale,
  ticket: EmployeeLocalFileTicket,
): EmployeeFileAccessRequest | null {
  const baseUrl = employeeFileAccessBaseUrl(configuredAdminApiUrl());
  const context = getActiveContext();
  const manager = getPersonalNodeManager();
  const binding = currentBinding();
  if (
    !baseUrl
    || !context?.accessToken
    || employeeFileAccessBaseUrl(context.baseUrl) !== baseUrl
    || !manager
    || !binding
    || !isEmployeeFileAccessId(binding.nodeId)
    || !binding.userId
    || binding.userId !== context.session.user.id
  ) {
    return null;
  }

  const documentUrl = readFrameUrl(frame);
  if (documentUrl === null) return null;

  const { nodeId, userId, machineTokenEnc } = binding;
  const isCurrent = (): boolean => {
    try {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
      const status = manager.getStatus();
      const currentNode = currentBinding();
      return evaluateEmployeeFileAccessCurrent({
        sameWindow: true,
        sameMainFrame: window.webContents.mainFrame === frame,
        documentUrl: readFrameUrl(frame),
        expectedDocumentUrl: documentUrl,
        baseUrlStillConfigured: employeeFileAccessBaseUrl(configuredAdminApiUrl()) === baseUrl,
        sameContext: getActiveContext() === context,
        sessionExpiresAt: context.session.expiresAt,
        ticketExpiresAt: ticket.expiresAt,
        now: Date.now(),
        sameManager: getPersonalNodeManager() === manager,
        nodeState: status.state,
        nodeStatusNodeId: status.nodeId,
        bindingNodeId: currentNode?.nodeId ?? null,
        bindingUserId: currentNode?.userId ?? null,
        expectedUserId: userId,
        bindingMachineTokenEnc: currentNode?.machineTokenEnc ?? null,
        expectedMachineTokenEnc: machineTokenEnc,
      });
    } catch {
      return false;
    }
  };

  if (!isCurrent()) return null;
  const machineToken = readMachineToken(binding);
  if (!machineToken) return null;
  return {
    baseUrl,
    nodeId,
    accessToken: context.accessToken,
    machineToken,
    isCurrent,
    fetch: getAcfFetchImpl(),
    pick: (signal) => pickEmployeeDirectory(window, locale, signal),
    confirm: (employeeName, directorySummary, signal) =>
      confirmEmployeeDirectoryAccess(window, employeeName, directorySummary, locale, signal),
    observeInvalidation: (invalidate) => observeRequestInvalidation(window, isCurrent, invalidate),
  };
}

/** 本次 IPC 事件的发送方目标（sender 与窗口 pairwise 对齐后才返回）。 */
interface SenderTarget {
  window: BrowserWindow;
  frame: WebFrameMain;
}

/**
 * sender 收窄：窗口必须仍存活、sender 就是该窗口的 webContents、且事件来自
 * 该窗口当前主 frame（子 frame 无此能力）。每次调用都重新判定（票据创建前后各一次）。
 */
function resolveSenderTarget(event: unknown): SenderTarget | null {
  try {
    const sender = (event as { sender?: Electron.WebContents } | null)?.sender;
    const frame = (event as { senderFrame?: WebFrameMain | null } | null)?.senderFrame;
    if (!sender || !frame || sender.isDestroyed()) return null;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null;
    if (sender !== window.webContents) return null;
    if (window.webContents.mainFrame !== frame) return null;
    return { window, frame };
  } catch {
    return null;
  }
}

function stillSendable(target: SenderTarget | null): target is SenderTarget {
  if (!target) return false;
  try {
    return (
      !target.window.isDestroyed()
      && !target.window.webContents.isDestroyed()
      && target.window.webContents.mainFrame === target.frame
    );
  } catch {
    return false;
  }
}

/**
 * 注册字面量 channel `acfConsole:employeeLocalDirectoryAsk`（invoke）。
 *
 * 入参 `{sessionId, question}`；返回 `{ok:true,data:EmployeeFileAccessResult}` 或
 * `{ok:false,error}`。所有校验/编排在纯模块里，本函数只负责：sender 收窄 →
 * 注入真实现 → 调用 `runEmployeeLocalDirectoryAsk`。
 */
export function registerEmployeeLocalDirectoryAccessIpcHandlers(acfIpc: GuardedIpcMain): void {
  // 独立实例：与单文件 / workbench 的 handler 隔离，同一时刻只允许一次在途请求。
  const branch = createEmployeeFileAccessHandler();

  acfIpc.handle(EMPLOYEE_LOCAL_DIRECTORY_ASK_CHANNEL, async (event, input: unknown) => {
    return runEmployeeLocalDirectoryAsk(input, {
      canOpen: () => stillSendable(resolveSenderTarget(event)),
      createTicket: createDirectoryTicket,
      open: (ticket) => {
        const target = resolveSenderTarget(event);
        if (!stillSendable(target)) return null;
        const locale = resolveUiLanguage(() => app.getLocale(), configuredUiLanguage());
        return openEmployeeDirectoryAccess(target.window, target.frame, locale, ticket);
      },
      handle: (requestId, question, open) => branch.run(requestId, question, open),
    });
  });
}
