/**
 * C1（R361）：本机节点绑定记录的持久化形状与纯逻辑。
 *
 * 落盘纪律（契约 §2.2 D5）：
 *  - `machineTokenEnc` 只允许是 safeStorage 信封（`enc:ss:`）；没有加密能力时
 *    **拒绝注册**（fail-closed），绝不退化成明文落盘；
 *  - 指纹 / installId 可以明文（都不是凭据，且必须能在跨重启时稳定读到）；
 *  - 退出登录只清 `nodeId/userId/registeredAt`，保留 `installId/fingerprint/
 *    machineTokenEnc`，否则「重新登录」会变成一台新设备（幂等目标被破坏）。
 *
 * 本模块不 import electron / ConfigStore 实现，只依赖注入的存储接口，
 * selftest 用内存替身即可驱动。
 */
import { randomBytes } from 'crypto';
import { decryptToken, encryptToken } from '../token-crypto';
import {
  deriveInstallFingerprint,
  isDeviceFingerprint,
  resolveDeviceFingerprint,
  type DeviceIdentityDeps,
} from './device-identity';

/** safeStorage 信封前缀的镜像（只做形状判断，不重复实现加解密）。 */
const ENC_PREFIX = 'enc:ss:';

/** 机器令牌明文长度：32 字节 → 64 hex（服务端 DTO 上限 256）。 */
const MACHINE_TOKEN_HEX_LEN = 64;

/** installId：16 字节 → 32 hex（写入配置，跨重启稳定）。 */
const INSTALL_ID_HEX_LEN = 32;

/** 持久化的绑定记录（ConfigStore 专用键 `personalNode` 的唯一形状）。 */
export interface PersonalNodeBinding {
  installId: string;
  fingerprint: string;
  /** 已注册节点 id；未注册 / 已退出登录时缺省。 */
  nodeId?: string;
  /** 该节点归属的用户 id（字符串化，便于与 JWT 会话比较）。 */
  userId?: string;
  /** safeStorage 信封；明文机器令牌只存在于调用栈。 */
  machineTokenEnc: string;
  /** 最近一次注册成功时刻（ISO）。 */
  registeredAt?: string;
}

/** 只暴露给生命周期的最小存储面（ConfigStore 实现它）。 */
export interface PersonalNodeStoreLike {
  getPersonalNode(): PersonalNodeBinding | undefined;
  setPersonalNode(binding: PersonalNodeBinding): void;
  clearPersonalNodeBinding(): void;
}

export type EnsureBindingResult =
  | { ok: true; binding: PersonalNodeBinding }
  | { ok: false; error: string };

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function isHexShape(value: unknown, len: number): value is string {
  return typeof value === 'string' && new RegExp(`^[0-9a-f]{${len}}$`).test(value);
}

function isEncEnvelope(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX) && value.length > ENC_PREFIX.length;
}

/** 生成新的机器令牌明文（只交给调用栈与加密函数，不落盘）。 */
export function generateMachineToken(): string {
  return randomHex(MACHINE_TOKEN_HEX_LEN / 2);
}

/** 把任何已存在的记录归一化成可落盘形状（坏字段丢弃，不抛）。 */
export function normalizeBinding(raw: unknown): PersonalNodeBinding | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const installId = isHexShape(rec.installId, INSTALL_ID_HEX_LEN) ? rec.installId : '';
  const fingerprint = isDeviceFingerprint(rec.fingerprint) ? rec.fingerprint : '';
  if (!installId || !fingerprint) return undefined;
  const nodeId = typeof rec.nodeId === 'string' && rec.nodeId.trim()
    ? rec.nodeId.trim().slice(0, 64)
    : undefined;
  const userId = typeof rec.userId === 'string' && rec.userId.trim()
    ? rec.userId.trim().slice(0, 64)
    : undefined;
  const machineTokenEnc = isEncEnvelope(rec.machineTokenEnc) ? rec.machineTokenEnc : '';
  const registeredAt = typeof rec.registeredAt === 'string' && rec.registeredAt.trim()
    ? rec.registeredAt.trim().slice(0, 40)
    : undefined;
  return {
    installId,
    fingerprint,
    ...(nodeId ? { nodeId } : {}),
    ...(userId ? { userId } : {}),
    machineTokenEnc,
    ...(registeredAt ? { registeredAt } : {}),
  };
}

/**
 * 读（或首次生成）本机绑定。
 *
 *  - 平台标识可读且与已存指纹不一致 ⇒ 视为换机/换硬件：清掉节点归属
 *    （nodeId/userId），换新指纹，保留 installId 与机器令牌（服务端会按新
 *    指纹新建一行，旧行由管理员按治理流程处理）；
 *  - 机器令牌信封缺失或解不开 ⇒ 重新生成（服务端注册会轮换 hash），
 *    但**不**更换指纹 —— 设备身份没变，改指纹只会制造重复节点。
 */
export function ensureBinding(
  store: PersonalNodeStoreLike,
  deps: DeviceIdentityDeps = {},
): EnsureBindingResult {
  const existing = normalizeBinding(store.getPersonalNode());
  const platformFingerprint = resolveDeviceFingerprint(deps);

  const installId = existing?.installId ?? randomHex(INSTALL_ID_HEX_LEN / 2);
  let fingerprint = platformFingerprint || existing?.fingerprint || deriveInstallFingerprint(installId);
  let nodeId = existing?.nodeId;
  let userId = existing?.userId;
  let registeredAt = existing?.registeredAt;

  if (existing && platformFingerprint && existing.fingerprint !== platformFingerprint) {
    nodeId = undefined;
    userId = undefined;
    registeredAt = undefined;
  }

  let machineTokenEnc = existing?.machineTokenEnc ?? '';
  if (!machineTokenEnc || !decryptToken(machineTokenEnc)) {
    const token = generateMachineToken();
    const enc = encryptToken(token);
    if (!enc) {
      return {
        ok: false,
        error: '系统凭据加密不可用，无法建立设备绑定（不会以明文保存设备令牌）',
      };
    }
    machineTokenEnc = enc;
  }

  if (!isDeviceFingerprint(fingerprint)) {
    fingerprint = deriveInstallFingerprint(installId);
  }

  const binding: PersonalNodeBinding = {
    installId,
    fingerprint,
    ...(nodeId ? { nodeId } : {}),
    ...(userId ? { userId } : {}),
    machineTokenEnc,
    ...(registeredAt ? { registeredAt } : {}),
  };
  store.setPersonalNode(binding);
  return { ok: true, binding };
}

/** 解出机器令牌明文（只给请求调用栈用；失败返回 ''）。 */
export function readMachineToken(binding: PersonalNodeBinding): string {
  return decryptToken(binding.machineTokenEnc);
}

/** 注册成功：写回节点归属（保留 installId/fingerprint/令牌）。 */
export function bindNode(
  store: PersonalNodeStoreLike,
  input: { nodeId: string; userId: string; registeredAt: string },
): void {
  const binding = normalizeBinding(store.getPersonalNode());
  if (!binding) return;
  store.setPersonalNode({
    ...binding,
    nodeId: input.nodeId.slice(0, 64),
    userId: input.userId.slice(0, 64),
    registeredAt: input.registeredAt.slice(0, 40),
  });
}

/** 退出登录：只清节点归属，保留设备身份与令牌。 */
export function unbindNode(store: PersonalNodeStoreLike): void {
  store.clearPersonalNodeBinding();
}
