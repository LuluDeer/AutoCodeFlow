/**
 * R19/task-77 方案 C（node 侧）：`LOG_RETENTION_DAYS` 的 [1, 30] 钳制。
 *
 * 背景：admin 的死信对账窗口是 30d（`TERMINAL_STATES_MAX_LOOKBACK_MS` /
 * `DEAD_LETTER_TTL_MAX_DAYS`），而本执行器的死信文件按 `LOG_RETENTION_DAYS`
 * 清扫。旧实现 `parseInt(env || '7')` 对 31/999 原样放行 ⇒ 死信活过查询窗口、
 * 永远对不上账。本文件钉住与 admin `executor-numeric-contract.util.ts` 同名的
 * 常量与四条边界（31/999/0/abc），并证明「>30 只 warn 一次、7 不 warn」。
 */
jest.mock('./logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('R19 · LOG_RETENTION_DAYS 与死信对账窗口（30d）', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.LOG_RETENTION_DAYS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  async function loadConfig() {
    jest.resetModules();
    const { config, DEAD_LETTER_TTL_MAX_DAYS } = await import('./config');
    // resetModules 后 logger 也是新 mock 实例；必须在 config 之后取，才是
    // config.ts 实际调用的那一个（否则断言永远看不到 warn）。
    const { logger } = await import('./logger');
    const warns = (logger.warn as jest.Mock).mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes('[LOG_RETENTION_DAYS]'));
    return { config, maxDays: DEAD_LETTER_TTL_MAX_DAYS, warns };
  }

  it('导出与 admin 同名的 DEAD_LETTER_TTL_MAX_DAYS=30', async () => {
    const { maxDays } = await loadConfig();
    expect(maxDays).toBe(30);
  });

  it.each(['31', '999'])('>30（%s）钳到 30，且只 warn 一次并点明死信窗口', async (raw) => {
    process.env.LOG_RETENTION_DAYS = raw;
    const { config, warns } = await loadConfig();
    expect(config.logRetentionDays).toBe(30);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain(raw);
    expect(warns[0]).toContain('30');
    expect(warns[0]).toContain('死信');
  });

  it('0 钳到 1（不让清理停摆），且不 warn', async () => {
    process.env.LOG_RETENTION_DAYS = '0';
    const { config, warns } = await loadConfig();
    expect(config.logRetentionDays).toBe(1);
    expect(warns).toHaveLength(0);
  });

  it('非数字回落默认 7，且不 warn', async () => {
    process.env.LOG_RETENTION_DAYS = 'abc';
    const { config, warns } = await loadConfig();
    expect(config.logRetentionDays).toBe(7);
    expect(warns).toHaveLength(0);
  });

  it('合法值 7 原样保留，且不 warn', async () => {
    process.env.LOG_RETENTION_DAYS = '7';
    const { config, warns } = await loadConfig();
    expect(config.logRetentionDays).toBe(7);
    expect(warns).toHaveLength(0);
  });
});
