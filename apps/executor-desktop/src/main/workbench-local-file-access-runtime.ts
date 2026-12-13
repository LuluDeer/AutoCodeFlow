import { app, dialog, powerMonitor, type BrowserWindow, type WebFrameMain } from 'electron';
import { getActiveContext } from './acf-console/auth';
import { getAcfFetchImpl } from './acf-console/deps';
import { getPersonalNodeManager } from './personal-node/manager';
import { readMachineToken, type PersonalNodeBinding } from './personal-node/node-store';
import { resolveUiLanguage, type UiLocale } from './ui-language';
import { getWorkbenchWindow, WORKBENCH_PATH } from './workbench-window';
import {
  employeeFileAccessBaseUrl, isEmployeeFileAccessId, type EmployeeFileAccessRequest, type EmployeeFileSelection,
} from './workbench-local-file-access';
import { captureSelectedEmployeeFile, supportsSecureEmployeeFileReads } from './workbench-local-file-access-reader';

type RequestDeps = {
  getAdminApiUrl: () => unknown;
  getPersonalNode?: () => PersonalNodeBinding | undefined;
  getUiLanguage?: () => string | undefined;
};

const COPY = {
  zh: {
    title: '允许本地文件访问？',
    picker: '选择要用于问答的 UTF-8 文本文件',
    request: (employeeName: string, fileName: string) => `允许员工「${employeeName}」使用文件「${fileName}」回答本次问题？`,
    detail: '批准后，文件正文和你的问题会发送到中台配置的模型。本界面不存储文件正文。',
    buttons: ['拒绝', '允许并提问'],
  },
  en: {
    title: 'Allow local file access?',
    picker: 'Choose a UTF-8 text file for this question',
    request: (employeeName: string, fileName: string) => `Allow “${employeeName}” to use “${fileName}” to answer this question?`,
    detail: 'Approval sends the selected file’s text and your question to the model configured by the control plane. This view does not save the file text.',
    buttons: ['Deny', 'Allow and ask'],
  },
};

async function pickEmployeeFile(window: BrowserWindow, locale: UiLocale, signal: AbortSignal): Promise<EmployeeFileSelection> {
  if (!supportsSecureEmployeeFileReads()) return { status: 'unsupported' };
  const picked = await dialog.showOpenDialog(window, {
    title: COPY[locale].picker,
    properties: ['openFile', 'noResolveAliases'],
  });
  if (signal.aborted || picked.canceled || picked.filePaths.length !== 1) return { status: 'cancelled' };
  const file = await captureSelectedEmployeeFile(picked.filePaths[0]);
  return file ? { status: 'selected', file } : { status: 'unsupported' };
}

function confirmEmployeeFileAccess(
  window: BrowserWindow, employeeName: string, fileName: string, locale: UiLocale, signal: AbortSignal,
) {
  const copy = COPY[locale];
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

function isOnRequestPage(window: BrowserWindow, frame: WebFrameMain, documentUrl: string) {
  return getWorkbenchWindow() === window
    && !window.isDestroyed() && !window.webContents.isDestroyed()
    && window.webContents.mainFrame === frame && frame.url === documentUrl;
}

function observeRequestInvalidation(window: BrowserWindow, isCurrent: () => boolean, invalidate: () => void) {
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

  // Context refresh and heartbeat failures update state without a window event.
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

export function openEmployeeFileAccess(window: BrowserWindow, frame: WebFrameMain, deps: RequestDeps): EmployeeFileAccessRequest | null {
  const baseUrl = employeeFileAccessBaseUrl(deps.getAdminApiUrl());
  const context = getActiveContext();
  const manager = getPersonalNodeManager();
  const binding = deps.getPersonalNode?.();
  if (!baseUrl || !context?.accessToken || employeeFileAccessBaseUrl(context.baseUrl) !== baseUrl
    || !manager || !binding || !isEmployeeFileAccessId(binding.nodeId)
    || !binding.userId || binding.userId !== context.session.user.id) return null;

  const documentUrl = frame.url;
  const actual = new URL(documentUrl);
  const expected = new URL(`${baseUrl}${WORKBENCH_PATH}`);
  if (actual.origin !== expected.origin || actual.pathname.replace(/\/+$/, '') !== expected.pathname) return null;

  const { nodeId, userId, machineTokenEnc } = binding;
  const isCurrent = () => {
    if (!isOnRequestPage(window, frame, documentUrl)
      || employeeFileAccessBaseUrl(deps.getAdminApiUrl()) !== baseUrl
      || getActiveContext() !== context || context.session.expiresAt <= Date.now()
      || getPersonalNodeManager() !== manager) return false;
    const status = manager.getStatus();
    const currentNode = deps.getPersonalNode?.();
    return status.state === 'online' && status.nodeId === nodeId && currentNode?.nodeId === nodeId
      // constant-time-exempt: 比较的是落库密文句柄（非明文秘密），用于定位节点；明文比较已走 timingSafeEqual
      && currentNode.userId === userId && currentNode.machineTokenEnc === machineTokenEnc;
  };

  if (!isCurrent()) return null;
  const machineToken = readMachineToken(binding);
  if (!machineToken) return null;
  const locale = resolveUiLanguage(() => app.getLocale(), deps.getUiLanguage?.());
  return {
    baseUrl,
    nodeId,
    accessToken: context.accessToken,
    machineToken,
    isCurrent,
    fetch: getAcfFetchImpl(),
    pick: (signal) => pickEmployeeFile(window, locale, signal),
    confirm: (employeeName, fileName, signal) => confirmEmployeeFileAccess(window, employeeName, fileName, locale, signal),
    observeInvalidation: (invalidate) => observeRequestInvalidation(window, isCurrent, invalidate),
  };
}
