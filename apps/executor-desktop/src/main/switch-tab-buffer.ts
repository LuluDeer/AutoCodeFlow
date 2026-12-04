/**
 * R23：switch-tab 早到消息缓冲（纯逻辑，无 electron / DOM 依赖）。
 *
 * 背景：新建主窗时主进程在 did-finish-load 后立即 `webContents.send('switch-tab')`，
 * 但真机实测它仍可能早于 App 的 useEffect 订阅 `onSwitchTab`（React 尚未挂载完），
 * 旧 preload 只有 `ipcRenderer.on` 订阅，消息直接丢失。preload 顶层改为常驻监听
 * 并调用本缓冲：
 *  - 已有订阅者：直接分发给全部订阅者，不保留（避免补投重复）；
 *  - 尚无订阅者：只保留**最后一条**（深链表达「当前目标」而非消息队列，有界）；
 *  - 首个/后续订阅：若有待投消息，先清空再同步补投一次（同一消息只消费一次）。
 *
 * 放在 main 目录是为了进 tsconfig.selftest 的编译面，由裸 Node 直接驱动真分支；
 * preload 通过相对 import 引入，由 bundle-preload 内联，不产生沙箱外 require。
 */
export interface SwitchTabBuffer<T = unknown> {
  /** 收到一条 IPC 载荷：有订阅者就分发，没有就覆盖待投槽。 */
  push(raw: T): void;
  /** 注册订阅者；返回取消函数。待投消息在注册时补投并清空。 */
  subscribe(handler: (raw: T) => void): () => void;
}

export function createSwitchTabBuffer<T = unknown>(): SwitchTabBuffer<T> {
  let handlers: Array<(raw: T) => void> = [];
  let pending: T | null = null;
  let hasPending = false;

  return {
    push(raw: T): void {
      if (handlers.length > 0) {
        // 快照分发：订阅者在回调里取消订阅不应影响本轮其它订阅者。
        for (const handler of handlers.slice()) handler(raw);
        hasPending = false;
        pending = null;
        return;
      }
      pending = raw;
      hasPending = true;
    },
    subscribe(handler: (raw: T) => void): () => void {
      handlers = [...handlers, handler];
      if (hasPending) {
        const early = pending as T;
        // 先清空再补投：回调里再次订阅/触发都不会重复消费同一条消息。
        pending = null;
        hasPending = false;
        handler(early);
      }
      return () => {
        handlers = handlers.filter((item) => item !== handler);
      };
    },
  };
}
