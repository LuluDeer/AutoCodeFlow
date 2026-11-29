/**
 * 本地工作台专用 Tab 打开事件。
 *
 * 不复用 `tab-switch.ts::requestTabSwitch('workbench')`：那个白名单属于
 * S-STATUS 切片，L-UI 不得修改；本地 Tab 的开关在本切片内自持一条专用事件，
 * App.tsx 一处监听即可。config 等既有 Tab 仍走 requestTabSwitch。
 */

export const LOCAL_WORKBENCH_OPEN_EVENT = 'acf:open-local-workbench';

export function requestLocalWorkbenchOpen(): void {
  try {
    window.dispatchEvent(new Event(LOCAL_WORKBENCH_OPEN_EVENT));
  } catch {
    /* 极端环境无 Event 构造：忽略，不阻断按钮调用方 */
  }
}

export function subscribeLocalWorkbenchOpen(cb: () => void): () => void {
  const handler = (): void => cb();
  window.addEventListener(LOCAL_WORKBENCH_OPEN_EVENT, handler);
  return () => window.removeEventListener(LOCAL_WORKBENCH_OPEN_EVENT, handler);
}
