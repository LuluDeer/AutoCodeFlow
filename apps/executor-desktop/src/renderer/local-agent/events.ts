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

/**
 * 工作台右栏「运行态」打开事件。
 *
 * 执行器状态/日志已从独立页面收敛为工作台右栏的一个标签。会话栏底部胶囊、
 * 顶栏运行态按钮只发事件；LocalWorkbench 一处监听并调用 openInspector('runtime')，
 * 避免跨组件传递 inspector 控制器。
 */
export const WORKBENCH_OPEN_RUNTIME_EVENT = 'acf:workbench-open-runtime';

export function requestWorkbenchRuntimePane(): void {
  try {
    window.dispatchEvent(new Event(WORKBENCH_OPEN_RUNTIME_EVENT));
  } catch {
    /* 极端环境无 Event 构造：忽略，不阻断按钮调用方 */
  }
}

export function subscribeWorkbenchRuntimePane(cb: () => void): () => void {
  const handler = (): void => cb();
  window.addEventListener(WORKBENCH_OPEN_RUNTIME_EVENT, handler);
  return () => window.removeEventListener(WORKBENCH_OPEN_RUNTIME_EVENT, handler);
}
