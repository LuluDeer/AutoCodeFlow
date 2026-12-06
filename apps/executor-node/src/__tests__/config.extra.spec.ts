/**
 * 覆盖率补洞（owner-cov-node-util）：config.ts 的低覆盖分支定向补测。
 *
 * 只新增本文件，不改生产代码 / 已有 spec。覆盖：
 * - validateCredentialFreeHttpUrl 的全部拒绝分支（scheme / userinfo / query / fragment）
 * - validateOptionalUrlSetting 的 warn + 降级（三个 mirror/index getter）
 * - 各 env 解析钳制：磁盘水位、解释器池、缓存、任务资源上限、正整数救回
 * - pypi 凭据三态校验、uvPythonInstallDir 派生、EXECUTOR_VERSION 兜底
 */
const ORIGINAL_ENV = process.env;

const CONFIG_ENV_KEYS = [
  'ADMIN_API_URL', 'ADMIN_API_URL_INTERNAL', 'ADMIN_API_URLS', 'ADMIN_API_URL_EXTERNAL',
  'APP_NAME', 'GROUP_NAME', 'EXECUTOR_GROUP', 'PORT', 'BIND_ADDRESS',
  'EXECUTOR_ADDRESS', 'EXECUTOR_ADDRESS_PUBLIC', 'EXECUTOR_ID',
  'WORK_DIR', 'Work_Dir', 'work_dir',
  'MAX_CONCURRENT_TASKS', 'TASK_TIMEOUT_SECONDS',
  'HEARTBEAT_INTERVAL_SECONDS', 'HEARTBEAT_JITTER_RATIO',
  'DEPLOYED_APPS_SCAN_TTL_SECONDS', 'LOG_RETENTION_DAYS',
  'LOG_FLUSH_MAX_ROUNDS', 'LOG_FLUSH_TIME_BUDGET_MS', 'LOG_FLUSH_SHUTDOWN_TIMEOUT_MS',
  'DISK_WARN_PERCENT', 'DISK_CRITICAL_PERCENT',
  'NPM_REGISTRY_URL', 'NPM_REGISTRY_TOKEN', 'NPM_REGISTRY_USER', 'NPM_REGISTRY_PASS',
  'PYTHON_REGISTRY_URL', 'UV_PYTHON_INSTALL_DIR', 'UV_BIN', 'UV_PYTHON_INSTALL_MIRROR',
  'PYPI_REGISTRY_URL', 'PYPI_EXTRA_INDEX_URL',
  'PYPI_REGISTRY_USERNAME', 'PYPI_REGISTRY_PASSWORD',
  'PYTHON_RUNTIME_VERSION_MIN', 'PYTHON_RUNTIME_VERSION_MAX',
  'INTERPRETER_SINGLE_VERSION_MB', 'INTERPRETER_TOTAL_GB',
  'UV_CACHE_TTL_DAYS', 'UV_CACHE_MAX_MB',
  'INTERPRETER_DOWNLOAD_CONCURRENCY',
  'INTERPRETER_DOWNLOAD_TIMEOUT_MS', 'INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS',
  'PACKAGE_DOWNLOAD_MAX_BYTES', 'PKG_CACHE_MAX_BYTES',
  'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'EXECUTION_CALLBACK_SECRET',
  'EXECUTOR_PULL_MODE',
  'PULL_ERROR_BACKOFF_BASE_MS', 'PULL_ERROR_BACKOFF_MAX_MS',
  'PULL_ERROR_BACKOFF_JITTER_RATIO', 'PULL_IDLE_BACKOFF_MIN_MS',
  'PULL_IDLE_BACKOFF_MAX_MS', 'EXECUTOR_ALLOW_PRIVATE_NETWORK',
  'TASK_MEMORY_LIMIT_MB', 'TASK_SANDBOX', 'TASK_MEMORY_WATCHDOG_INTERVAL_MS',
  'TASK_NOFILE_LIMIT', 'TASK_CPU_LIMIT_SECONDS', 'TASK_FSIZE_LIMIT_MB',
  'JSON_BODY_LIMIT',
];

/** 每次都从干净的 env 重新加载 config 模块（所有 getter 惰性读 process.env）。 */
async function loadConfig(overrides: Record<string, string> = {}) {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV };
  for (const key of CONFIG_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(overrides)) process.env[key] = value;
  const mod = await import('../config');
  return mod.config;
}

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe('config.extra — validateCredentialFreeHttpUrl 凭据自由校验', () => {
  async function validate(value: string) {
    const { validateCredentialFreeHttpUrl } = await import('../config');
    return validateCredentialFreeHttpUrl(value, 'TEST_SETTING');
  }

  it('空值 / 空白返回空串（未配置）', async () => {
    expect(await validate('')).toBe('');
    expect(await validate('   ')).toBe('');
  });

  it('合法 http(s) URL 去空白后原样返回', async () => {
    expect(await validate('  https://mirror.example.com/simple  ')).toBe(
      'https://mirror.example.com/simple',
    );
    expect(await validate('http://pypi.example.org')).toBe('http://pypi.example.org');
  });

  it('不可解析字符串 → 抛「合法 http(s) URL」', async () => {
    await expect(validate('not a url')).rejects.toThrow(/必须是合法的 http\(s\) URL/);
    await expect(validate('http://')).rejects.toThrow(/必须是合法的 http\(s\) URL/);
  });

  it('非 http(s) 协议 / 空 hostname → 抛「合法 http(s) URL」', async () => {
    await expect(validate('ftp://example.com')).rejects.toThrow(/必须是合法的 http\(s\) URL/);
    await expect(validate('file:///tmp/x')).rejects.toThrow(/必须是合法的 http\(s\) URL/);
  });

  it('内嵌 userinfo（用户名 / 用户名:密码）→ 抛凭据禁止', async () => {
    await expect(validate('http://user@example.com')).rejects.toThrow(/不得内嵌用户凭据/);
    await expect(validate('http://user:pass@example.com')).rejects.toThrow(/不得内嵌用户凭据/);
  });

  it('query / fragment → 抛禁止', async () => {
    await expect(validate('https://example.com/simple?x=1')).rejects.toThrow(/query \/ fragment/);
    await expect(validate('https://example.com/simple#frag')).rejects.toThrow(/query \/ fragment/);
  });
});

describe('config.extra — 可选 URL getter 的非法值降级', () => {
  it('UV_PYTHON_INSTALL_MIRROR 合法透传、非法 warn 后按未配置处理', async () => {
    expect((await loadConfig({ UV_PYTHON_INSTALL_MIRROR: 'https://mirror.example.com' })).uvPythonInstallMirror)
      .toBe('https://mirror.example.com');
    expect((await loadConfig({ UV_PYTHON_INSTALL_MIRROR: 'https://u:p@mirror.example.com' })).uvPythonInstallMirror)
      .toBe('');
    expect((await loadConfig({ UV_PYTHON_INSTALL_MIRROR: 'https://mirror.example.com/?x=1' })).uvPythonInstallMirror)
      .toBe('');
    expect((await loadConfig()).uvPythonInstallMirror).toBe('');
  });

  it('PYPI_REGISTRY_URL 优先、PYTHON_REGISTRY_URL 兜底、非法值降级', async () => {
    const both = await loadConfig({
      PYPI_REGISTRY_URL: 'https://pypi.example.com',
      PYTHON_REGISTRY_URL: 'https://legacy.example.com',
    });
    expect(both.pypiRegistryUrl).toBe('https://pypi.example.com');
    const fallback = await loadConfig({ PYTHON_REGISTRY_URL: 'https://legacy.example.com' });
    expect(fallback.pypiRegistryUrl).toBe('https://legacy.example.com');
    const bad = await loadConfig({ PYPI_REGISTRY_URL: 'ftp://pypi.example.com' });
    expect(bad.pypiRegistryUrl).toBe('');
  });

  it('PYPI_EXTRA_INDEX_URL 合法透传、非法降级', async () => {
    expect((await loadConfig({ PYPI_EXTRA_INDEX_URL: 'https://extra.example.com' })).pypiExtraIndexUrl)
      .toBe('https://extra.example.com');
    expect((await loadConfig({ PYPI_EXTRA_INDEX_URL: 'https://extra.example.com#x' })).pypiExtraIndexUrl)
      .toBe('');
  });

  it('uvPythonInstallDir 显式路径去空白 / 由 workDir 派生', async () => {
    const path = await import('path');
    const explicit = await loadConfig({
      UV_PYTHON_INSTALL_DIR: '  /opt/interpreters  ',
      WORK_DIR: '/tmp/work',
    });
    expect(explicit.uvPythonInstallDir).toBe(path.resolve('/opt/interpreters'));
    const derived = await loadConfig({ WORK_DIR: '/tmp/work' });
    expect(derived.uvPythonInstallDir).toBe(path.resolve('/tmp/work', '..', 'interpreters'));
  });
});

describe('config.extra — pypi 凭据三态校验', () => {
  it('用户名 trim、密码原样', async () => {
    const c = await loadConfig({
      PYPI_REGISTRY_USERNAME: '  alice  ',
      PYPI_REGISTRY_PASSWORD: ' s3cret ',
    });
    expect(c.pypiRegistryUsername).toBe('alice');
    expect(c.pypiRegistryPassword).toBe(' s3cret ');
  });

  it('两者皆空 → 无错误', async () => {
    expect((await loadConfig()).pypiCredentialsConfigError).toBe('');
  });

  it('只配其一 → 给出必须同时配置的错误', async () => {
    const userOnly = await loadConfig({ PYPI_REGISTRY_USERNAME: 'alice' });
    expect(userOnly.pypiCredentialsConfigError).toMatch(/必须同时配置/);
    const passOnly = await loadConfig({ PYPI_REGISTRY_PASSWORD: 's3cret' });
    expect(passOnly.pypiCredentialsConfigError).toMatch(/必须同时配置/);
  });

  it('两者齐备但没有任何索引 → 给出缺索引错误', async () => {
    const c = await loadConfig({
      PYPI_REGISTRY_USERNAME: 'alice',
      PYPI_REGISTRY_PASSWORD: 's3cret',
    });
    expect(c.pypiCredentialsConfigError).toMatch(/至少其一/);
  });

  it('两者齐备且配置了索引 → 无错误', async () => {
    const withMain = await loadConfig({
      PYPI_REGISTRY_USERNAME: 'alice',
      PYPI_REGISTRY_PASSWORD: 's3cret',
      PYPI_REGISTRY_URL: 'https://pypi.example.com',
    });
    expect(withMain.pypiCredentialsConfigError).toBe('');
    const withExtra = await loadConfig({
      PYPI_REGISTRY_USERNAME: 'alice',
      PYPI_REGISTRY_PASSWORD: 's3cret',
      PYPI_EXTRA_INDEX_URL: 'https://extra.example.com',
    });
    expect(withExtra.pypiCredentialsConfigError).toBe('');
  });
});

describe('config.extra — 磁盘水位与正整数救回', () => {
  it('非法水位钳回默认，>100 钳到 100', async () => {
    const bad = await loadConfig({ DISK_WARN_PERCENT: 'abc', DISK_CRITICAL_PERCENT: '0' });
    expect(bad.diskWarnPercent).toBe(90);
    expect(bad.diskCriticalPercent).toBe(95);
    const capped = await loadConfig({ DISK_WARN_PERCENT: '150', DISK_CRITICAL_PERCENT: '200' });
    expect(capped.diskWarnPercent).toBe(90); // 150>=200? 否；各自钳到 100 后相等 → 回落默认
    expect(capped.diskCriticalPercent).toBe(95);
    const validMax = await loadConfig({ DISK_WARN_PERCENT: '99', DISK_CRITICAL_PERCENT: '100' });
    expect(validMax.diskWarnPercent).toBe(99);
    expect(validMax.diskCriticalPercent).toBe(100);
  });

  it('PACKAGE_DOWNLOAD_MAX_BYTES 非正整数（含小数形态）回落 200MB', async () => {
    for (const value of ['abc', '1.5', '0', '-5', '']) {
      const c = await loadConfig({ PACKAGE_DOWNLOAD_MAX_BYTES: value });
      expect(c.packageDownloadMaxBytes).toBe(200 * 1024 * 1024);
    }
  });

  it('PKG_CACHE_MAX_BYTES：非法默认 4GiB、负数钳 0、合法透传', async () => {
    expect((await loadConfig({ PKG_CACHE_MAX_BYTES: 'abc' })).pkgCacheMaxBytes)
      .toBe(4 * 1024 * 1024 * 1024);
    expect((await loadConfig({ PKG_CACHE_MAX_BYTES: '-1' })).pkgCacheMaxBytes).toBe(0);
    expect((await loadConfig({ PKG_CACHE_MAX_BYTES: '1024' })).pkgCacheMaxBytes).toBe(1024);
    expect((await loadConfig({ PKG_CACHE_MAX_BYTES: '0' })).pkgCacheMaxBytes).toBe(0);
  });
});

describe('config.extra — 解释器池 / 缓存 env 钳制', () => {
  it('INTERPRETER_SINGLE_VERSION_MB：非法 250、<=0 钳 1、合法透传', async () => {
    expect((await loadConfig({ INTERPRETER_SINGLE_VERSION_MB: 'abc' })).interpreterSingleVersionMb).toBe(250);
    expect((await loadConfig({ INTERPRETER_SINGLE_VERSION_MB: '0' })).interpreterSingleVersionMb).toBe(1);
    expect((await loadConfig({ INTERPRETER_SINGLE_VERSION_MB: '300' })).interpreterSingleVersionMb).toBe(300);
  });

  it('INTERPRETER_TOTAL_GB：非法 4、<=0 钳 1、合法透传', async () => {
    expect((await loadConfig({ INTERPRETER_TOTAL_GB: 'abc' })).interpreterTotalGb).toBe(4);
    expect((await loadConfig({ INTERPRETER_TOTAL_GB: '-2' })).interpreterTotalGb).toBe(1);
    expect((await loadConfig({ INTERPRETER_TOTAL_GB: '8' })).interpreterTotalGb).toBe(8);
  });

  it('UV_CACHE_TTL_DAYS：非法/负数 30、0 关闭 TTL、合法透传', async () => {
    expect((await loadConfig({ UV_CACHE_TTL_DAYS: 'abc' })).uvCacheTtlDays).toBe(30);
    expect((await loadConfig({ UV_CACHE_TTL_DAYS: '-1' })).uvCacheTtlDays).toBe(30);
    expect((await loadConfig({ UV_CACHE_TTL_DAYS: '0' })).uvCacheTtlDays).toBe(0);
    expect((await loadConfig({ UV_CACHE_TTL_DAYS: '45' })).uvCacheTtlDays).toBe(45);
  });

  it('UV_CACHE_MAX_MB：非法/负数 0、合法透传', async () => {
    expect((await loadConfig({ UV_CACHE_MAX_MB: 'abc' })).uvCacheMaxMb).toBe(0);
    expect((await loadConfig({ UV_CACHE_MAX_MB: '-3' })).uvCacheMaxMb).toBe(0);
    expect((await loadConfig({ UV_CACHE_MAX_MB: '512' })).uvCacheMaxMb).toBe(512);
  });

  it('INTERPRETER_DOWNLOAD_CONCURRENCY：非法 2、[1,8] 钳制', async () => {
    expect((await loadConfig({ INTERPRETER_DOWNLOAD_CONCURRENCY: 'abc' })).interpreterDownloadConcurrency).toBe(2);
    expect((await loadConfig({ INTERPRETER_DOWNLOAD_CONCURRENCY: '0' })).interpreterDownloadConcurrency).toBe(1);
    expect((await loadConfig({ INTERPRETER_DOWNLOAD_CONCURRENCY: '99' })).interpreterDownloadConcurrency).toBe(8);
    expect((await loadConfig({ INTERPRETER_DOWNLOAD_CONCURRENCY: '4' })).interpreterDownloadConcurrency).toBe(4);
  });

  it('INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS 非法值时回落 300000ms', async () => {
    const c = await loadConfig({ INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS: 'abc' });
    expect(c.interpreterDownloadTimeoutMs).toBe(300_000);
    const clamped = await loadConfig({ INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS: '999999' });
    expect(clamped.interpreterDownloadTimeoutMs).toBe(86_400_000);
  });
});

describe('config.extra — 任务资源上限 env 钳制', () => {
  it('TASK_MEMORY_LIMIT_MB：非法 2048、<=0 为不限、>1TiB 钳制、合法透传', async () => {
    expect((await loadConfig({ TASK_MEMORY_LIMIT_MB: 'abc' })).taskMemoryLimitMb).toBe(2048);
    expect((await loadConfig({ TASK_MEMORY_LIMIT_MB: '0' })).taskMemoryLimitMb).toBe(0);
    expect((await loadConfig({ TASK_MEMORY_LIMIT_MB: '-1' })).taskMemoryLimitMb).toBe(0);
    expect((await loadConfig({ TASK_MEMORY_LIMIT_MB: '99999999' })).taskMemoryLimitMb).toBe(1_048_576);
    expect((await loadConfig({ TASK_MEMORY_LIMIT_MB: '512' })).taskMemoryLimitMb).toBe(512);
  });

  it('TASK_NOFILE_LIMIT：非法/负数 1024、0 不设、合法透传', async () => {
    expect((await loadConfig({ TASK_NOFILE_LIMIT: 'abc' })).taskNofileLimit).toBe(1024);
    expect((await loadConfig({ TASK_NOFILE_LIMIT: '-1' })).taskNofileLimit).toBe(1024);
    expect((await loadConfig({ TASK_NOFILE_LIMIT: '0' })).taskNofileLimit).toBe(0);
    expect((await loadConfig({ TASK_NOFILE_LIMIT: '2048' })).taskNofileLimit).toBe(2048);
  });

  it('TASK_CPU_LIMIT_SECONDS：非法/负数 0、合法透传', async () => {
    expect((await loadConfig({ TASK_CPU_LIMIT_SECONDS: 'abc' })).taskCpuLimitSeconds).toBe(0);
    expect((await loadConfig({ TASK_CPU_LIMIT_SECONDS: '-3' })).taskCpuLimitSeconds).toBe(0);
    expect((await loadConfig({ TASK_CPU_LIMIT_SECONDS: '120' })).taskCpuLimitSeconds).toBe(120);
  });

  it('TASK_FSIZE_LIMIT_MB：非法/负数 0、合法透传', async () => {
    expect((await loadConfig({ TASK_FSIZE_LIMIT_MB: 'abc' })).taskFsizeLimitMb).toBe(0);
    expect((await loadConfig({ TASK_FSIZE_LIMIT_MB: '-3' })).taskFsizeLimitMb).toBe(0);
    expect((await loadConfig({ TASK_FSIZE_LIMIT_MB: '4096' })).taskFsizeLimitMb).toBe(4096);
  });

  it('EXECUTOR_VERSION 清单字段缺失时兜底为 0.0.0', async () => {
    jest.resetModules();
    // 从 src/__tests__/ 看，config.ts 里的 `../package.json` 即此处的 `../../package.json`
    jest.doMock('../../package.json', () => ({ version: '' }));
    try {
      const { EXECUTOR_VERSION } = require('../config') as { EXECUTOR_VERSION: string };
      expect(EXECUTOR_VERSION).toBe('0.0.0');
    } finally {
      jest.dontMock('../../package.json');
      jest.resetModules();
    }
  });
});
