/**
 * C1（R361）：本机节点状态卡片文案（zh/en 成对）。
 *
 * 为什么独立于 view-model.ts：该文件已承载审批/SOP/设备/项目的全部映射，
 * 继续追加会把单文件推到 size-caps 上限。这里只放本机节点一份表 + 两个纯函数
 * （状态徽标映射、心跳相对时间），组件与 selftest 共用同一事实源。
 */
import type { PersonalNodeStatusView, PersonalNodeStateToken } from './types';

type Locale = 'zh' | 'en';

export const PERSONAL_NODE_TEXTS: Record<Locale, Record<string, string>> = {
  zh: {
    'node.title': '本机节点',
    // FR-07：可见范围按实现写——GET /api/nodes/mine 仅本人，全部节点列表仅管理员
    // （node.controller.ts 的 @Roles(ADMIN)），所以是「本人和管理员」而非「仅本人」。
    'node.desc': '这台电脑作为数字员工工位的设备身份（仅本人和管理员可见）',
    // FR-07：把组件头注里的区别搬到界面。三句话都必须与实现一致：
    // ① 登录即自动注册（ipc.ts 登录成功钩子 notifyPersonalNodeLogin），无需点击；
    // ② 发送内容 = 设备指纹（哈希，原始硬件标识不出本机）+ 设备令牌 + 客户端版本
    //    （personal-node/lifecycle.ts register/heartbeat 的 body），之后定期心跳；
    // ③ 它与「我的设备」（账号关联的执行器）是两个独立注册，互不替代。
    'node.explain.auto': '这是这台电脑作为员工工位的身份，登录后自动完成，不需要点击。',
    'node.explain.sent': '注册时会向中台发送设备标识（指纹）和客户端版本，之后定期发送心跳；仅本人和管理员可见。',
    'node.explain.distinct': '它与下方的「我的设备」不是一回事：「我的设备」是账号关联的执行器，用来接收中台任务。',
    'node.state.unauthenticated': '未登录',
    'node.state.idle': '待命中',
    'node.state.registering': '注册中',
    'node.state.online': '在线',
    'node.state.offline': '离线',
    'node.state.conflict': '设备已绑定其他账号',
    'node.state.error': '异常',
    'node.label.fingerprint': '设备指纹',
    'node.label.nodeId': '节点',
    'node.label.lastHeartbeat': '最近心跳',
    'node.label.clientVersion': '客户端版本',
    'node.details': '节点详情',
    'node.action.reconnect': '重连',
    'node.action.retry': '重试',
    'node.hint.unauthenticated': '登录后自动把本机注册为员工工位节点，无需手动配置',
    'node.hint.registering': '正在向中台注册本机…',
    'node.hint.idle': '已绑定，正在补一次心跳',
    'node.hint.online': '中台可见本机在线，员工可在授权后使用本工位',
    'node.hint.offline': '已主动下线（锁屏/休眠/退出登录）；解锁或重新登录后自动恢复',
    'node.hint.conflict': '该设备已绑定其他账号：请用原账号登录，或联系管理员解绑后再试',
    'node.hint.error': '自动重试已停止时会显示原因；可点「重连」手动恢复',
    'node.error.load': '本机节点状态读取失败',
    'node.error.reconnect': '本机节点重连失败',
    'node.never': '从未',
    'node.justNow': '刚刚',
    'node.unknown': '未知',
  },
  en: {
    'node.title': 'This device',
    'node.desc': 'Device identity of this computer as a digital-employee workstation (visible to you and admins only)',
    'node.explain.auto': 'This is how this computer is identified as an employee workstation. Sign-in completes it automatically; there is nothing to click.',
    'node.explain.sent': 'Registration sends a device identifier (fingerprint) and the client version to the platform, followed by periodic heartbeats. Only you and admins can see it.',
    'node.explain.distinct': 'It is separate from "My Devices" below: those are the executors linked to your account that receive platform tasks.',
    'node.state.unauthenticated': 'Not signed in',
    'node.state.idle': 'Idle',
    'node.state.registering': 'Registering',
    'node.state.online': 'Online',
    'node.state.offline': 'Offline',
    'node.state.conflict': 'Bound to another account',
    'node.state.error': 'Error',
    'node.label.fingerprint': 'Fingerprint',
    'node.label.nodeId': 'Node',
    'node.label.lastHeartbeat': 'Last heartbeat',
    'node.label.clientVersion': 'Client version',
    'node.details': 'Node details',
    'node.action.reconnect': 'Reconnect',
    'node.action.retry': 'Retry',
    'node.hint.unauthenticated': 'After sign-in this computer is registered as a workstation node automatically',
    'node.hint.registering': 'Registering this computer with the control plane…',
    'node.hint.idle': 'Bound; sending a heartbeat',
    'node.hint.online': 'The control plane sees this workstation online; employees may use it after authorization',
    'node.hint.offline': 'Taken offline (lock / sleep / sign-out). It recovers after unlock or sign-in',
    'node.hint.conflict': 'This device is already bound to another account. Sign in with that account or ask an admin to unbind it',
    'node.hint.error': 'Automatic retry has stopped when a reason is shown; use Reconnect to retry',
    'node.error.load': 'Failed to read device node status',
    'node.error.reconnect': 'Failed to reconnect the device node',
    'node.never': 'Never',
    'node.justNow': 'just now',
    'node.unknown': 'Unknown',
  },
};

export function createPersonalNodeTexts(locale: Locale): (key: string) => string {
  const table = PERSONAL_NODE_TEXTS[locale] ?? PERSONAL_NODE_TEXTS.en;
  return (key: string): string => table[key] ?? PERSONAL_NODE_TEXTS.en[key] ?? key;
}

/** 状态 → 既有徽标色板 token（online/offline/pending/denied/unknown）。 */
export function personalNodeBadgeToken(
  state: PersonalNodeStateToken,
): 'online' | 'offline' | 'pending' | 'denied' | 'unknown' {
  switch (state) {
    case 'online': return 'online';
    case 'offline': return 'offline';
    case 'registering':
    case 'idle': return 'pending';
    case 'conflict':
    case 'error': return 'denied';
    case 'unauthenticated':
    default: return 'unknown';
  }
}

/** 状态 → 提示键（组件与 selftest 共用，避免各写一份分支）。 */
export function personalNodeHintKey(state: PersonalNodeStateToken): string {
  return `node.hint.${state}`;
}

/**
 * 心跳相对时间：只做「刚刚 / N 分钟前 / N 小时前 / 日期」四档。
 * 无值返回 null（由调用方显示「从未」）；非法时间同样按无值处理。
 */
export function formatHeartbeatAgo(
  iso: string | null | undefined,
  nowMs: number,
  tx: (key: string) => string,
): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const diff = Math.max(0, nowMs - at);
  const minute = 60_000;
  if (diff < minute) return tx('node.justNow');
  if (diff < 60 * minute) return `${Math.floor(diff / minute)}m`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))}h`;
  return new Date(at).toLocaleDateString();
}

/** 卡片可渲染判据：null 状态 / 未登录时只显示提示，不显示取值行。 */
export function shouldShowNodeValues(
  status: PersonalNodeStatusView | null,
): status is PersonalNodeStatusView & { nodeId: string } {
  return Boolean(status && status.nodeId && (status.state === 'online' || status.state === 'offline'));
}
