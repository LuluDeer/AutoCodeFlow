/**
 * 跨端共享缓存锁命名规则的单元测试（H-4b / D-20）。
 *
 * `src/shared-cache-lock.ts` 只钉「键 → 锁文件名」的命名规则（不提供真加锁），
 * 是纯函数 + 常量，可被 jest 直接 import。目标是覆盖该文件全部可执行行与分支：
 *   · 常量值（两端逐字一致，由 scripts/check-shared-cache-lock.mjs 机械核对）
 *   · SAFE_CHARS 的 ASCII 白名单语义（尤其是非 ASCII 字符必须被替换）
 *   · lockFileName 的安全/不安全两条分支 + String(key) 强制转换
 *   · 三个 lock key builder 的前缀拼接，以及 interpreterLockKey 的 `|| 'any'` 回退
 */
import {
  CACHE_LOCK_DIR_NAME,
  GIT_LOCK_KEY_PREFIX,
  INTERPRETER_LOCK_KEY_PREFIX,
  LOCK_FILE_PREFIX,
  LOCK_SUFFIX,
  PKG_LOCK_KEY_PREFIX,
  SAFE_CHARS,
  gitLockKey,
  interpreterLockKey,
  lockFileName,
  pkgLockKey,
} from '../shared-cache-lock';

describe('shared-cache-lock — 常量与字符白名单', () => {
  it('导出与 python 端逐字一致的固定常量值', () => {
    expect(LOCK_SUFFIX).toBe('.lock');
    expect(LOCK_FILE_PREFIX).toBe('.acf-');
    expect(CACHE_LOCK_DIR_NAME).toBe('.cache-locks');
    expect(GIT_LOCK_KEY_PREFIX).toBe('git-');
    expect(PKG_LOCK_KEY_PREFIX).toBe('pkg-');
    expect(INTERPRETER_LOCK_KEY_PREFIX).toBe('interp-');
  });

  it('SAFE_CHARS 只接受 ASCII 字母数字与 . _ -（单字符锚定匹配）', () => {
    for (const ch of ['A', 'z', '0', '9', '.', '_', '-']) {
      expect(SAFE_CHARS.test(ch)).toBe(true);
    }
    for (const ch of ['/', ':', '中', ' ', '@', '\\', '?', '#']) {
      expect(SAFE_CHARS.test(ch)).toBe(false);
    }
  });
});

describe('shared-cache-lock — lockFileName', () => {
  it('全安全字符原样保留，并套上 .acf- 前缀与 .lock 后缀', () => {
    expect(lockFileName('abc-1.2_3')).toBe('.acf-abc-1.2_3.lock');
  });

  it('把 URL 分隔符 / 冒号 / 空格等不安全字符逐个替换为下划线', () => {
    expect(lockFileName('https://host/a:b')).toBe('.acf-https___host_a_b.lock');
    expect(lockFileName('a b')).toBe('.acf-a_b.lock');
  });

  it('非 ASCII 字符（python isalnum 会误判）同样替换，保证两端文件名一致', () => {
    expect(lockFileName('中/文')).toBe('.acf-___.lock');
  });

  it('拒绝路径穿越形态：结果不含任何路径分隔符', () => {
    const name = lockFileName('../evil');
    expect(name).toBe('.acf-.._evil.lock');
    expect(name).not.toMatch(/[/\\:]/);
  });

  it('非字符串输入经 String(key) 强制转换后再生成文件名', () => {
    expect(lockFileName(123 as unknown as string)).toBe('.acf-123.lock');
  });
});

describe('shared-cache-lock — 三类锁键 builder', () => {
  it('gitLockKey 拼 git- 前缀', () => {
    expect(gitLockKey('repo-abc')).toBe('git-repo-abc');
  });

  it('pkgLockKey 拼 pkg- 前缀', () => {
    expect(pkgLockKey('deadbeef')).toBe('pkg-deadbeef');
  });

  it('interpreterLockKey 有平台 token 时拼 interp-<version>-<platform>', () => {
    expect(interpreterLockKey('3.11', 'gnu')).toBe('interp-3.11-gnu');
  });

  it('interpreterLockKey 无平台 token（null/undefined）时回退到 any', () => {
    expect(interpreterLockKey('3.11', null)).toBe('interp-3.11-any');
    expect(interpreterLockKey('3.11', undefined as unknown as null)).toBe('interp-3.11-any');
  });
});
