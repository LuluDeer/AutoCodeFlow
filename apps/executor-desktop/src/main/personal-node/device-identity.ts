/**
 * C1（R361）：稳定设备指纹。
 *
 * 目标：同一台设备跨重启 / 重登 / 升级得到**同一个**指纹，服务端 `node`
 * 表的 `uq_node_fingerprint` 才能把重复注册收敛成幂等复用而不是新行。
 *
 * 纪律（契约 docs/plan/client-employee-device-binding-v1.md §2.2 D1）：
 *  - 只把**哈希**发到中台（`desk-` + sha256 前 32 hex），原始硬件标识
 *    绝不出本机、绝不进日志 / IPC；
 *  - 平台标识读不到时回退到持久化的 `installId`（由调用方保证稳定），
 *    而不是随机每次生成；
 *  - 本文件是纯逻辑 + 可注入副作用，selftest 可在裸 Node 里驱动，
 *    不 import electron。
 */
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';

/** 指纹前缀：与 shared / 其它来源的 fingerprint 区分。 */
export const DEVICE_FINGERPRINT_PREFIX = 'desk-';

/** 指纹摘要截断长度（hex 字符数）：32 字符 + 前缀 5 = 37，远低于列上限 128。 */
export const DEVICE_FINGERPRINT_DIGEST_LEN = 32;

/** IPC / 日志里允许出现的最短尾段长度（只露尾段，绝不露全量）。 */
export const DEVICE_FINGERPRINT_TAIL_LEN = 8;

/** 允许从系统读取原始标识的最小长度（过短视为脏值，回退 installId）。 */
const MIN_RAW_ID_LEN = 8;

export interface DeviceIdentityDeps {
  platform?: NodeJS.Platform;
  /** 读文件（linux machine-id）；失败返回 null，不抛。 */
  readFile?: (path: string) => string | null;
  /** 跑系统命令（darwin / win32）；失败返回 null，不抛。 */
  runCommand?: (file: string, args: string[]) => string | null;
}

function defaultReadFile(path: string): string | null {
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

function defaultRunCommand(file: string, args: string[]): string | null {
  try {
    const out = execFileSync(file, args, {
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = typeof out === 'string' ? out.trim() : '';
    return value || null;
  } catch {
    return null;
  }
}

/** darwin：IOPlatformUUID（ioreg 输出形如 `"IOPlatformUUID" = "XXXX"`）。 */
function readDarwinMachineId(run: NonNullable<DeviceIdentityDeps['runCommand']>): string | null {
  const out = run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
  if (!out) return null;
  const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out);
  return match?.[1]?.trim() || null;
}

/** linux：/etc/machine-id（systemd），回退 dbus 的 machine-id。 */
function readLinuxMachineId(read: NonNullable<DeviceIdentityDeps['readFile']>): string | null {
  const raw = read('/etc/machine-id') ?? read('/var/lib/dbus/machine-id');
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value || null;
}

/** win32：注册表 MachineGuid（reg query 以 REG_SZ 行输出）。 */
function readWindowsMachineId(run: NonNullable<DeviceIdentityDeps['runCommand']>): string | null {
  const out = run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']);
  if (!out) return null;
  const match = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out);
  return match?.[1]?.trim() || null;
}

/**
 * 读取平台原始机器标识；读不到 / 形状不合法一律 null（调用方回退 installId）。
 *
 * 不把 `os.hostname()` 之类可变值当标识：主机名会改，改名就产生新节点，
 * 直接破坏幂等目标。
 */
export function readRawMachineId(deps: DeviceIdentityDeps = {}): string | null {
  const platform = deps.platform ?? process.platform;
  const read = deps.readFile ?? defaultReadFile;
  const run = deps.runCommand ?? defaultRunCommand;
  const raw = platform === 'darwin'
    ? readDarwinMachineId(run)
    : platform === 'win32'
      ? readWindowsMachineId(run)
      : readLinuxMachineId(read);
  if (!raw) return null;
  return raw.length >= MIN_RAW_ID_LEN ? raw : null;
}

/** 原始标识 → 稳定指纹（sha256 截断；同一输入恒等）。 */
export function deriveDeviceFingerprint(rawMachineId: string): string {
  const clean = rawMachineId.trim();
  if (!clean) return '';
  const digest = createHash('sha256')
    .update(`${DEVICE_FINGERPRINT_PREFIX}:${clean}`, 'utf8')
    .digest('hex');
  return `${DEVICE_FINGERPRINT_PREFIX}${digest.slice(0, DEVICE_FINGERPRINT_DIGEST_LEN)}`;
}

/** 读平台标识并派生指纹；读不到返回 ''（调用方用 installId 派生同形指纹）。 */
export function resolveDeviceFingerprint(deps: DeviceIdentityDeps = {}): string {
  const raw = readRawMachineId(deps);
  return raw ? deriveDeviceFingerprint(raw) : '';
}

/** 指纹形状校验（只接受本模块产出的形状；存量异常值不采信）。 */
export function isDeviceFingerprint(value: unknown): value is string {
  return typeof value === 'string'
    && new RegExp(`^${DEVICE_FINGERPRINT_PREFIX}[0-9a-f]{${DEVICE_FINGERPRINT_DIGEST_LEN}}$`).test(value);
}

/** 只露尾段（IPC / 日志 / 错误文案的唯一指纹投影）。 */
export function fingerprintTail(fingerprint: string | null | undefined): string {
  if (typeof fingerprint !== 'string') return '';
  return fingerprint.slice(-DEVICE_FINGERPRINT_TAIL_LEN);
}

/** installId → 指纹：与平台标识路径同形，保证服务端只看到一个前缀域。 */
export function deriveInstallFingerprint(installId: string): string {
  return deriveDeviceFingerprint(`install:${installId}`);
}
