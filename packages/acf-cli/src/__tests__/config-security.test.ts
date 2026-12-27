import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * SEC-NEW-4 at-rest hardening tests.
 *
 * These exercise the REAL config module (no vi.mock of '../config'): the module
 * is re-imported per test through `vi.resetModules()` with ACF_CONFIG_DIR pointed
 * at a throwaway directory, so no test touches the developer's real ~/.config.
 */

const ENV_KEYS = ['ACF_CONFIG_DIR', 'ACF_API_KEY', 'ACF_TOKEN', 'ACF_REFRESH_TOKEN', 'ACF_API_URL'];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-cfg-'));
  vi.resetModules();
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const k of ENV_KEYS) delete process.env[k];
  vi.resetModules();
});

const modeOf = (p: string): number => fs.statSync(p).mode & 0o777;

async function loadConfig() {
  process.env.ACF_CONFIG_DIR = dir;
  return import('../config.js');
}

// POSIX permission bits are meaningless on Windows CI; the chmod is best-effort
// there and the assertions below are skipped rather than faked.
const onPosix = process.platform !== 'win32';

describe('acf-cli config at-rest hardening (SEC-NEW-4)', () => {
  it('creates the config file owner-only (0600)', async () => {
    const cfg = await loadConfig();
    const p = cfg.getConfigPath();
    expect(path.dirname(p)).toBe(dir);
    expect(fs.existsSync(p)).toBe(true);
    if (onPosix) expect(modeOf(p)).toBe(0o600);
  });

  it.skipIf(!onPosix)('repairs a legacy group/world-readable file to 0600 without losing credentials', async () => {
    const p = path.join(dir, 'config.json');
    fs.writeFileSync(
      p,
      JSON.stringify({ apiUrl: 'http://disk', token: 'legacy', refreshToken: 'legacy-r' }),
      { mode: 0o644 },
    );
    expect(modeOf(p)).toBe(0o644);

    const cfg = await loadConfig();

    expect(modeOf(cfg.getConfigPath())).toBe(0o600);
    // the repair must only tighten the mode — stored credentials survive
    expect(cfg.getToken()).toBe('legacy');
    expect(cfg.getRefreshToken()).toBe('legacy-r');
  });

  it('ACF_API_KEY is env-only (never persisted) and masked by config show', async () => {
    process.env.ACF_API_KEY = 'acf_deadbeef';
    const cfg = await loadConfig();
    expect(cfg.getApiKey()).toBe('acf_deadbeef');

    // showConfig 用 console.log(label, maskedValue) 两个实参输出；旧 spy 只收
    // 第一个实参，把 [set] 丢在第二个参数里，误报成“脱敏失效”。
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '));
    });
    try {
      cfg.showConfig();
      expect(logs.join('\n')).toContain('[set]');
      expect(logs.join('\n')).not.toContain('acf_deadbeef');
    } finally {
      spy.mockRestore();
    }

    const raw = JSON.parse(fs.readFileSync(cfg.getConfigPath(), 'utf8'));
    expect(raw).not.toHaveProperty('apiKey');
  });

  it('env injection takes precedence over on-disk credentials (CI / cron path)', async () => {
    const p = path.join(dir, 'config.json');
    fs.writeFileSync(
      p,
      JSON.stringify({ apiUrl: 'http://disk', token: 'disk-token', refreshToken: 'disk-r' }),
      { mode: 0o600 },
    );
    process.env.ACF_TOKEN = 'env-token';
    process.env.ACF_REFRESH_TOKEN = 'env-r';
    process.env.ACF_API_URL = 'http://env';

    const cfg = await loadConfig();

    expect(cfg.getToken()).toBe('env-token');
    expect(cfg.getRefreshToken()).toBe('env-r');
    expect(cfg.getApiUrl()).toBe('http://env');
  });

  it('setToken/setRefreshToken persist and keep the file owner-only', async () => {
    const cfg = await loadConfig();
    cfg.setToken('jwt-1');
    cfg.setRefreshToken('r-1');

    expect(cfg.getToken()).toBe('jwt-1');
    expect(cfg.getRefreshToken()).toBe('r-1');
    if (onPosix) expect(modeOf(cfg.getConfigPath())).toBe(0o600);

    const raw = JSON.parse(fs.readFileSync(cfg.getConfigPath(), 'utf8'));
    expect(raw).toMatchObject({ token: 'jwt-1', refreshToken: 'r-1' });
  });

  it('损坏的配置文件：告警 + 坏内容备份到 *.corrupt + 以默认配置继续（不裸堆栈）', async () => {
    // UX 打磨（本轮）：此前坏 JSON 会让 conf 在模块加载时抛裸 SyntaxError 堆栈。
    // 现在的契约：stderr 出现可操作告警（含 acf login 指引），坏内容保留在
    // <path>.corrupt 供手工找回，CLI 用默认配置继续可用。
    const corrupt = '{ broken json!!';
    fs.writeFileSync(path.join(dir, 'config.json'), corrupt, { mode: 0o600 });
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const cfg = await loadConfig();

    try {
      // 默认配置继续可用（不是 500 崩溃路径）
      expect(cfg.getApiUrl()).toBe('http://localhost:3105');
      expect(cfg.getToken()).toBe('');
      // 坏内容留证：.corrupt 备份存在且逐字节等于原内容
      const backupPath = `${cfg.getConfigPath()}.corrupt`;
      expect(fs.existsSync(backupPath)).toBe(true);
      expect(fs.readFileSync(backupPath, 'utf8')).toBe(corrupt);
      // 告警可操作：指出损坏 + 指路 acf login
      const warn = errSpy.mock.calls.map((c) => String(c[0])).join('');
      expect(warn).toContain('corrupted');
      expect(warn).toContain('acf login');
      expect(warn).toContain(backupPath);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('clearAuth empties both tokens but keeps apiUrl', async () => {
    const cfg = await loadConfig();
    cfg.setApiUrl('http://keep');
    cfg.setToken('jwt-2');
    cfg.setRefreshToken('r-2');

    cfg.clearAuth();

    expect(cfg.getToken()).toBe('');
    expect(cfg.getRefreshToken()).toBe('');
    expect(cfg.getApiUrl()).toBe('http://keep');
  });

  it('P1 #4: isolates disk store credentials when ACF_API_URL differs in origin', async () => {
    const cfg = await loadConfig();
    cfg.setApiUrl('http://localhost:3105');
    cfg.setToken('local-jwt');
    cfg.setRefreshToken('local-refresh');

    // Same origin with /api path still matches disk store
    process.env.ACF_API_URL = 'http://localhost:3105/api';
    expect(cfg.isStoreOriginMatched()).toBe(true);
    expect(cfg.getToken()).toBe('local-jwt');
    expect(cfg.getRefreshToken()).toBe('local-refresh');

    // Foreign origin must NOT implicitly attach disk store's token or refreshToken
    process.env.ACF_API_URL = 'https://prod.acf.example.com';
    expect(cfg.isStoreOriginMatched()).toBe(false);
    expect(cfg.getToken()).toBe('');
    expect(cfg.getRefreshToken()).toBe('');
  });

  it('P1 #4: ACF_TOKEN without ACF_REFRESH_TOKEN never leaks disk refreshToken; rotated env tokens stay in memory', async () => {
    const cfg = await loadConfig();
    cfg.setApiUrl('http://localhost:3105');
    cfg.setToken('disk-jwt');
    cfg.setRefreshToken('disk-refresh');

    process.env.ACF_TOKEN = 'env-jwt-1';
    expect(cfg.isEnvTokenAuth()).toBe(true);
    expect(cfg.getToken()).toBe('env-jwt-1');
    expect(cfg.getRefreshToken()).toBe('');

    process.env.ACF_REFRESH_TOKEN = 'env-refresh-1';
    expect(cfg.getRefreshToken()).toBe('env-refresh-1');

    // Rotating env tokens keeps them strictly in memory (never pollutes disk store)
    cfg.setEphemeralAuth('env-jwt-2', 'env-refresh-2');
    expect(cfg.getToken()).toBe('env-jwt-2');
    expect(cfg.getRefreshToken()).toBe('env-refresh-2');

    const raw = JSON.parse(fs.readFileSync(cfg.getConfigPath(), 'utf8'));
    expect(raw.token).toBe('disk-jwt');
    expect(raw.refreshToken).toBe('disk-refresh');
  });

  it('Wave 55 P0 #2: setApiUrl clears disk + ephemeral JWT auth on cross-origin switch and preserves auth on same-origin path change', async () => {
    const cfg = await loadConfig();
    cfg.setApiUrl('https://origin-a.example.com');
    cfg.setToken('jwt-origin-a');
    cfg.setRefreshToken('refresh-origin-a');

    // Same-origin path change must preserve cached JWT + refreshToken and return false
    expect(cfg.setApiUrl('https://origin-a.example.com/api/v2')).toBe(false);
    expect(cfg.getToken()).toBe('jwt-origin-a');
    expect(cfg.getRefreshToken()).toBe('refresh-origin-a');

    // Also populate in-memory ephemeral rotated env auth
    process.env.ACF_TOKEN = 'env-jwt-origin-a';
    process.env.ACF_REFRESH_TOKEN = 'env-refresh-origin-a';
    cfg.setEphemeralAuth('rotated-jwt-a', 'rotated-refresh-a');
    expect(cfg.getToken()).toBe('rotated-jwt-a');

    // Switching to a different origin clears both disk auth and ephemeral rotated auth
    expect(cfg.setApiUrl('https://origin-b.example.com')).toBe(true);

    // Ephemeral rotation was cleared (falls back only to raw env var if still set)
    expect(cfg.getToken()).toBe('env-jwt-origin-a');
    delete process.env.ACF_TOKEN;
    delete process.env.ACF_REFRESH_TOKEN;

    // Disk store JWT + refreshToken MUST be empty for origin B
    expect(cfg.getApiUrl()).toBe('https://origin-b.example.com');
    expect(cfg.getToken()).toBe('');
    expect(cfg.getRefreshToken()).toBe('');
    const raw = JSON.parse(fs.readFileSync(cfg.getConfigPath(), 'utf8'));
    expect(raw).toMatchObject({
      apiUrl: 'https://origin-b.example.com',
      token: '',
      refreshToken: '',
    });

    // Different port on same host is also a different origin -> clears auth
    cfg.setToken('jwt-origin-b');
    cfg.setRefreshToken('refresh-origin-b');
    expect(cfg.setApiUrl('https://origin-b.example.com:8443')).toBe(true);
    expect(cfg.getToken()).toBe('');
    expect(cfg.getRefreshToken()).toBe('');
  });
});
