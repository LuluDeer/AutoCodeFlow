/**
 * C1（R361）：personal 节点生命周期的进程级单例句柄。
 *
 * 为什么需要这一层：生命周期在 `index.ts` 里构造（依赖 configStore / electron
 * app / 窗口广播），而登录/登出发生在 `acf-console/ipc.ts`。两边直接互相
 * import 会形成循环，故用「index 设置、其它模块取用」的薄句柄。所有入口都
 * null-safe：未安装（例如未来被裁剪的构建）时静默降级，不影响登录主链。
 */
import type { PersonalNodeLifecycle } from './lifecycle';

let current: PersonalNodeLifecycle | null = null;

export function setPersonalNodeManager(manager: PersonalNodeLifecycle | null): void {
  current = manager;
}

export function getPersonalNodeManager(): PersonalNodeLifecycle | null {
  return current;
}

/** 登录成功后调用：确保注册并启动心跳（失败只落日志，不回滚登录）。 */
export async function notifyPersonalNodeLogin(): Promise<void> {
  try {
    await current?.onLogin();
  } catch {
    /* 生命周期内部已兜底；这里再吞一层，保证登录主链不受影响 */
  }
}

/** 退出登录后调用：先下线、再清节点归属（保留设备身份）。 */
export async function notifyPersonalNodeLogout(): Promise<void> {
  try {
    await current?.onLogout();
  } catch {
    /* 同上：退出登录必须无条件成功 */
  }
}
