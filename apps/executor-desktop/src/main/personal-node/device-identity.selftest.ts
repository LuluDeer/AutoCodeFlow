/**
 * C1（R361）selftest：设备指纹。
 *
 * 钉死的故障形态：
 *  - 指纹不稳定（每次重启换一个）→ 服务端每次都建新节点，幂等目标失效；
 *  - 指纹把原始硬件标识原样带出 → 隐私面泄漏；
 *  - 平台标识读不到时**不**回退 installId → 直接注册失败。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import {
  DEVICE_FINGERPRINT_PREFIX,
  deriveDeviceFingerprint,
  deriveInstallFingerprint,
  fingerprintTail,
  isDeviceFingerprint,
  readRawMachineId,
  resolveDeviceFingerprint,
} from './device-identity';

function main(): void {
  // 1. 稳定性与形状
  const a = deriveDeviceFingerprint('AAAA-BBBB-CCCC');
  const b = deriveDeviceFingerprint('AAAA-BBBB-CCCC');
  const c = deriveDeviceFingerprint('DDDD-EEEE-FFFF');
  assert.strictEqual(a, b, '同一原始标识必须得到同一指纹');
  assert.notStrictEqual(a, c, '不同设备必须得到不同指纹');
  assert.ok(a.startsWith(DEVICE_FINGERPRINT_PREFIX));
  assert.ok(isDeviceFingerprint(a));
  assert.ok(!isDeviceFingerprint('desk-XYZ'), '非 hex 形状不得被判为合法指纹');
  assert.ok(!isDeviceFingerprint(''), '空串不得被判为合法指纹');
  // 原始标识不得出现在指纹里（只允许哈希）
  assert.ok(!a.includes('AAAA'), '原始硬件标识绝不能进入指纹明文');

  // 2. 尾段投影
  assert.strictEqual(fingerprintTail(a).length, 8);
  assert.strictEqual(a.endsWith(fingerprintTail(a)), true);
  assert.strictEqual(fingerprintTail(null), '');
  assert.strictEqual(fingerprintTail(undefined), '');

  // 3. 平台读取（注入，不碰真实系统）
  const darwin = readRawMachineId({
    platform: 'darwin',
    runCommand: () => '    "IOPlatformUUID" = "12345678-AAAA-BBBB-CCCC-DDDDEEEEFFFF"\n',
  });
  assert.strictEqual(darwin, '12345678-AAAA-BBBB-CCCC-DDDDEEEEFFFF');

  const linux = readRawMachineId({
    platform: 'linux',
    readFile: (path) => (path === '/etc/machine-id' ? 'abcdef0123456789\n' : null),
  });
  assert.strictEqual(linux, 'abcdef0123456789');

  const linuxFallback = readRawMachineId({
    platform: 'linux',
    readFile: (path) => (path === '/var/lib/dbus/machine-id' ? 'dbus-machine-id-1' : null),
  });
  assert.strictEqual(linuxFallback, 'dbus-machine-id-1');

  const win = readRawMachineId({
    platform: 'win32',
    runCommand: () => '    MachineGuid    REG_SZ    11112222-3333-4444-5555-666677778888\n',
  });
  assert.strictEqual(win, '11112222-3333-4444-5555-666677778888');

  // 读不到 / 脏值 → null（调用方回退 installId）
  assert.strictEqual(readRawMachineId({ platform: 'darwin', runCommand: () => null }), null);
  assert.strictEqual(
    readRawMachineId({ platform: 'linux', readFile: () => 'short' }),
    null,
    '过短的原始标识必须视为脏值，不能当设备身份',
  );

  // 4. installId 路径与平台路径同形、且可复算
  const install = deriveInstallFingerprint('0123456789abcdef0123456789abcdef');
  assert.ok(isDeviceFingerprint(install));
  assert.strictEqual(
    install,
    deriveDeviceFingerprint('install:0123456789abcdef0123456789abcdef'),
    'installId 派生必须是单一路径，避免同一设备两套指纹',
  );
  assert.notStrictEqual(install, resolveDeviceFingerprint({ platform: 'linux', readFile: () => null }));

  // 5. resolve：平台读不到返回空串（交给调用方回退）
  assert.strictEqual(
    resolveDeviceFingerprint({ platform: 'linux', readFile: () => null }),
    '',
  );
  assert.ok(isDeviceFingerprint(resolveDeviceFingerprint({
    platform: 'linux',
    readFile: () => 'abcdef0123456789',
  })));

  console.log('personal-node/device-identity selftest: all assertions passed (stable, hashed, tail-only)');
}

main();
