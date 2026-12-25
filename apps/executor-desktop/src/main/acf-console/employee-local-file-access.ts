/**
 * C5：原生数字员工模块（executor-desktop 主窗 employee 模块）「询问本地文件」的
 * 主进程接线。
 *
 * 与 Web 工作台通道（`workbench:requestEmployeeFileAccess`）的关系：
 *  - **复用同一条中台协议**：`POST /sessions/:id` 建票据 → `POST /:id/bind` →
 *    原生选文件 → 原生确认 → `POST /:id/decision` → 读文件 → `POST /:id/answer`。
 *    后四步直接复用 `createEmployeeFileAccessHandler()` 的 `run(requestId, question,
 *    open)`，不复制协议逻辑、不另立第二套语义。
 *  - **不复用 workbench 的 sender 判定**：那条通道要求 sender 是独立 partition 的
 *    工作台窗口，原生员工模块在主窗（四页 renderer）里，二者不能共用。
 *    本通道过 `acfConsole:*` 的 createGuardedIpcMain（renderer file:/dev-server
 *    策略）后，再在 handler 内做「主 frame + 同一窗口」收窄。
 *  - **不复用 workbench 的票据实例**：`createEmployeeFileAccessHandler()` 是单例
 *    语义（同一时刻只允许一个在途请求，且有 auth 切面）。原生通道用**独立实例**，
 *    否则工作台与主窗会互相 abort。
 *
 * 不修改既有 `workbench-local-file-access*.ts` / `workbench-ipc.ts`：只 import
 * 它们导出的类型与工厂，原生侧的 pick/confirm/isCurrent 在本文件独立实现。
 *
 * 失败语义（fail-closed，绝不静默降级/伪造回答）：
 *  - 未登录 / 中台地址不可用 / 节点未在线 / 绑定不属于当前用户 → `unavailable`；
 *  - 中台拒发票据或 bind/decision 403/409 等 → `acfRequest` 层判断后统一
 *    `unavailable` 或静态 error 文案（由 `runEmployeeFileAccess` 归一）；
 *  - 平台不支持安全只读 → `unsupported`。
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
import {
  captureSelectedEmployeeFile,
  supportsSecureEmployeeFileReads,
} from '../workbench-local-file-access-reader';
import {
  EMPLOYEE_LOCAL_FILE_ASK_CHANNEL,
  EMPLOYEE_LOCAL_FILE_ERRORS,
  EMPLOYEE_LOCAL_FILE_SESSIONS_PATH,
  evaluateEmployeeFileAccessCurrent,
  runEmployeeLocalFileAsk,
  type EmployeeLocalFileTicket,
  type EmployeeLocalFileTicketOutcome,
} from './employee-local-file-access-pure';

/**
 * 原生选择器 + 确认框的双语文案形状。
 *
 * 抽成接口是为了让**第二条复用本文件「openEmployeeFileAccess」的通道**
 * （C5 附件摘录 employee-local-file-excerpt.ts）能换成自己的文案，而不是
 * 复制一份 pick/confirm/isCurrent 接线。
 */
export interface EmployeeFileConsentCopy {
  /** 系统文件选择器标题。 */
  picker: string;
  /** 确认框标题。 */
  title: string;
  /** 确认框首行（员工名 + 文件名）。 */
  request: (employeeName: string, fileName: string) => string;
  /** 确认框补充说明。 */
  detail: string;
  /** 按钮顺序固定：[拒绝, 允许]，下标 1 才是批准。 */
  buttons: string[];
}

/**
 * 原生确认框双语文案（与 workbench 运行时的文案同义：员工名 + 文件名 +
 * 「正文和问题会发给中台配置的模型」，按钮 拒绝 / 允许并提问）。
 */
const COPY: Record<UiLocale, EmployeeFileConsentCopy> = {
  zh: {
    title: '允许本地文件访问？',
    picker: '选择要用于问答的 UTF-8 文本文件',
    request: (employeeName: string, fileName: string) =>
      `允许员工「${employeeName}」使用文件「${fileName}」回答本次问题？`,
    detail: '批准后，文件正文和你的问题会发送到中台配置的模型。本界面不存储文件正文，也不显示文件路径。',
    buttons: ['拒绝', '允许并提问'],
  },
  en: {
    title: 'Allow local file access?',
    picker: 'Choose a UTF-8 text file for this question',
    request: (employeeName: string, fileName: string) =>
      `Allow “${employeeName}” to use “${fileName}” to answer this question?`,
    detail:
      'Approval sends the selected file’s text and your question to the model configured by the control plane. This view neither stores the file text nor shows its path.',
    buttons: ['Deny', 'Allow and ask'],
  },
};

/**
 * 本机节点绑定的只读读取器。
 *
 * 为什么惰性 require ConfigStore（而不是 import 单例）：`config-store.ts` 静态
 * import 会拉进 electron-store / app，本模块的头号消费者是主进程没问题，但同款
 * 写法在 `acf-console/employee-session.ts`（`defaultBinding`）已先例化，语义一致。
 * 与 `acf-console/deps.ts` 一样「首次使用时才构造并缓存」，避免每次 isCurrent
 * 都重新解析配置文件（isCurrent 在确认框打开期间每 250ms 跑一次）。
 *
 * 陈旧性边界（诚实登记）：缓存实例看不到后续「退出登录清绑定 / 重新登录换节点」
 * 的写盘。这里不靠它做失效判据——失效由 personal-node 生命周期状态
 * （`nodeState !== 'online'` / nodeId 变化）与 `getActiveContext()` 同一性兜住；
 * 若服务端轮换了机器令牌而本地缓存还是旧信封，bind 会被 403 拒绝 → `unavailable`，
 * 仍是 fail-closed，不会伪造成功。
 */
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
export function configuredUiLanguage(): unknown {
  try {
    return bindingStore()?.get('uiLanguage');
  } catch {
    return undefined;
  }
}

/**
 * 用登录态创建一次性本地文件访问票据。
 *
 * 走 `acfRequest`（同一 Bearer / 401 刷新 / 脱敏错误通道），请求体为空——
 * controller 的 `POST /sessions/:sessionId` 只认路径参数与登录 JWT。
 * 失败**不**回显中台原文（可能含内部错误码/主体信息），只回静态可操作文案。
 */
export async function createEmployeeLocalFileTicket(
  sessionId: string,
): Promise<EmployeeLocalFileTicketOutcome> {
  try {
    const result = await acfRequest<unknown>(
      `${EMPLOYEE_LOCAL_FILE_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`,
      { method: 'POST' },
    );
    // 失败一律按「本次不可用」处理：不区分 401/403/网络，也不回显中台原文
    // （可能含内部错误码/主体信息）。用户看到的是既有的 unavailable 文案。
    if (!result.ok) {
      return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true };
    }
    return { ok: true, data: result.data };
  } catch {
    return { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected, unavailable: true };
  }
}

async function pickEmployeeFile(
  window: BrowserWindow,
  locale: UiLocale,
  signal: AbortSignal,
  copy: EmployeeFileConsentCopy = COPY[locale],
): Promise<EmployeeFileSelection> {
  if (!supportsSecureEmployeeFileReads()) return { status: 'unsupported' };
  const picked = await dialog.showOpenDialog(window, {
    title: copy.picker,
    properties: ['openFile', 'noResolveAliases'],
  });
  if (signal.aborted || picked.canceled || picked.filePaths.length !== 1) {
    return { status: 'cancelled' };
  }
  // 只捕获元数据；正文读取延后到批准之后（captureSelectedEmployeeFile 的契约）。
  const file = await captureSelectedEmployeeFile(picked.filePaths[0]);
  return file ? { status: 'selected', file } : { status: 'unsupported' };
}

function confirmEmployeeFileAccess(
  window: BrowserWindow,
  employeeName: string,
  fileName: string,
  locale: UiLocale,
  signal: AbortSignal,
  copy: EmployeeFileConsentCopy = COPY[locale],
): Promise<number> {
  return dialog.showMessageBox(window, {
    type: 'question',
    title: copy.title,
    message: copy.request(employeeName, fileName),
    detail: copy.detail,
    buttons: copy.buttons,
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal,
  }).then(({ response }) => response);
}

/**
 * 失效观察面：与 workbench 运行时同款事件集（导航、渲染进程崩溃、窗口关闭、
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
 * 为**主窗口原生员工模块**构建一次性请求。
 *
 * 与 workbench 版的关键差异只有两处：窗口/帧来自本次 IPC 事件（而不是工作台的
 * 独立窗口与 `/workbench` 页），以及把票据到期时间也并入 `isCurrent`。
 * 其余（baseUrl 口径、登录态、节点绑定、令牌信封、失效观察）同强度。
 */
export function openEmployeeFileAccess(
  window: BrowserWindow,
  frame: WebFrameMain,
  locale: UiLocale,
  ticket: EmployeeLocalFileTicket,
  copy: EmployeeFileConsentCopy = COPY[locale],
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
    pick: (signal) => pickEmployeeFile(window, locale, signal, copy),
    confirm: (employeeName, fileName, signal) =>
      confirmEmployeeFileAccess(window, employeeName, fileName, locale, signal, copy),
    observeInvalidation: (invalidate) => observeRequestInvalidation(window, isCurrent, invalidate),
  };
}

/** 本次 IPC 事件的发送方目标（sender 与窗口 pairwise 对齐后才返回）。 */
export interface SenderTarget {
  window: BrowserWindow;
  frame: WebFrameMain;
}

/**
 * sender 收窄：窗口必须仍存活、sender 就是该窗口的 webContents、且事件来自
 * 该窗口当前主 frame（子 frame 无此能力）。每次调用都重新判定（票据创建前后各一次）。
 */
export function resolveSenderTarget(event: unknown): SenderTarget | null {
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

export function stillSendable(target: SenderTarget | null): target is SenderTarget {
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
 * 注册字面量 channel `acfConsole:employeeLocalFileAsk`（invoke）。
 *
 * 入参 `{sessionId, question}`；返回 `{ok:true,data:EmployeeFileAccessResult}` 或
 * `{ok:false,error}`。所有校验/编排在纯模块里，本函数只负责：sender 收窄 →
 * 注入真实现 → 调用 `runEmployeeLocalFileAsk`。
 */
export function registerEmployeeLocalFileAccessIpcHandlers(acfIpc: GuardedIpcMain): void {
  // 独立实例：见文件头「不复用 workbench 的票据实例」。同一时刻只允许一次在途请求。
  const branch = createEmployeeFileAccessHandler();

  acfIpc.handle(EMPLOYEE_LOCAL_FILE_ASK_CHANNEL, async (event, input: unknown) => {
    return runEmployeeLocalFileAsk(input, {
      canOpen: () => stillSendable(resolveSenderTarget(event)),
      createTicket: createEmployeeLocalFileTicket,
      open: (ticket) => {
        const target = resolveSenderTarget(event);
        if (!stillSendable(target)) return null;
        const locale = resolveUiLanguage(() => app.getLocale(), configuredUiLanguage());
        return openEmployeeFileAccess(target.window, target.frame, locale, ticket);
      },
      handle: (requestId, question, open) => branch.run(requestId, question, open),
    });
  });
}
