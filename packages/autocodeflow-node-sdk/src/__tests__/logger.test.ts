import { AxiosError } from 'axios';
import { TaskLogger } from '../logger';
import { LogLevel } from '../types';

describe('TaskLogger', () => {
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  describe('constructor', () => {
    it('creates a logger with an empty log buffer', () => {
      const logger = new TaskLogger();
      expect(logger.getLogs()).toHaveLength(0);
    });
  });

  describe('info()', () => {
    it('adds an INFO log entry to the buffer', () => {
      const logger = new TaskLogger();
      logger.info('hello world');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('info' as LogLevel);
      expect(logs[0].message).toBe('hello world');
    });

    it('writes to console.info', () => {
      const logger = new TaskLogger();
      logger.info('test msg');
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('warn()', () => {
    it('adds a WARN log entry to the buffer', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.warn('be careful');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('warn' as LogLevel);
      expect(logs[0].message).toBe('be careful');
      warnSpy.mockRestore();
    });
  });

  describe('error()', () => {
    it('adds an ERROR log entry to the buffer', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.error('something failed');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('error' as LogLevel);
      expect(logs[0].message).toBe('something failed');
      errorSpy.mockRestore();
    });
  });

  describe('debug()', () => {
    it('adds a DEBUG log entry to the buffer', () => {
      const logger = new TaskLogger();
      logger.debug('debug details');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('debug' as LogLevel);
    });
  });

  describe('getLogs()', () => {
    it('returns all logs in insertion order', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.info('first');
      logger.warn('second');
      logger.error('third');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(3);
      expect(logs[0].message).toBe('first');
      expect(logs[1].message).toBe('second');
      expect(logs[2].message).toBe('third');
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it('each entry has a timestamp string', () => {
      const logger = new TaskLogger();
      logger.info('ts test');
      const entry = logger.getLogs()[0];
      expect(typeof entry.timestamp).toBe('string');
      expect(entry.timestamp.length).toBeGreaterThan(0);
    });

    it('logs with meta are stored correctly', () => {
      const logger = new TaskLogger();
      logger.info('with meta', { userId: 42 });
      const entry = logger.getLogs()[0];
      expect(entry.meta).toEqual({ userId: 42 });
    });
  });

  /**
   * SDK-LOG-01（本轮审计）：JSON.stringify 对循环引用与 BigInt 会抛 TypeError。
   * logger 此前无保护地调用它，于是 `ctx.logger.info('x', circular)` 会把
   * TypeError 抛回**用户任务代码**的调用点——一条日志变成一次崩溃，而记录
   * 该崩溃的 entry 已入 ring 却永远打不出来。
   */
  describe('non-serializable meta (SDK-LOG-01)', () => {
    it('does not throw on circular meta and still records + prints the entry', () => {
      const logger = new TaskLogger();
      const circular: Record<string, unknown> = { name: 'loop' };
      circular.self = circular;
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});

      try {
        expect(() => logger.info('circular', circular)).not.toThrow();
        // entry 必须照常入 ring（含原始 meta 对象，而非被替换）
        const entry = logger.getLogs()[0];
        expect(entry.message).toBe('circular');
        expect(entry.meta).toBe(circular);
        // 且必须真的打印出来——否则崩溃现场无日志可查
        expect(infoSpy).toHaveBeenCalledTimes(1);
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('BigInt meta 序列化为带 n 后缀的字符串，嵌套对象/数组都覆盖', () => {
      const logger = new TaskLogger();
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
      try {
        expect(() =>
          logger.info('big', {
            n: 9007199254740993n,
            nested: { small: 1n, list: [2n, { deep: 3n }] },
          }),
        ).not.toThrow();
        const line = String(infoSpy.mock.calls[0][0]);
        expect(line).toContain('"n":"9007199254740993n"');
        expect(line).toContain('"small":"1n"');
        expect(line).toContain('["2n",{"deep":"3n"}]');
        // 旧实现 BigInt 会先让 JSON.stringify 抛错，再退化成 [object Object]：
        // 所有字段一起丢失，这条断言就是反证。
        expect(line).not.toContain('[object Object]');
        expect(logger.getLogs()[0].message).toBe('big');
        expect(infoSpy).toHaveBeenCalledTimes(1);
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('still serializes ordinary meta into the console line', () => {
      const logger = new TaskLogger();
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
      try {
        logger.info('plain', { userId: 42 });
        expect(String(infoSpy.mock.calls[0][0])).toContain('{"userId":42}');
      } finally {
        infoSpy.mockRestore();
      }
    });
  });
});

describe('TaskLogger ring buffer (PK-24)', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  it('retains at most MAX_ENTRIES (1000) entries and drops the oldest', () => {
    const logger = new TaskLogger();
    for (let i = 0; i < TaskLogger.MAX_ENTRIES + 250; i++) {
      logger.info(`line-${i}`);
    }
    const logs = logger.getLogs();
    expect(logs).toHaveLength(TaskLogger.MAX_ENTRIES);
    // 保留的是最新的尾部，最老的 250 条被挤出
    expect(logs[0].message).toBe(`line-${250}`);
    expect(logs[logs.length - 1].message).toBe(`line-${1000 + 249}`);
  });

  it('counts every evicted entry in droppedCount', () => {
    const logger = new TaskLogger();
    expect(logger.droppedCount).toBe(0);
    for (let i = 0; i < 1200; i++) {
      logger.info(`m-${i}`);
    }
    expect(logger.droppedCount).toBe(200);
    logger.clear();
    // 显式 clear 是主动丢弃，不计入环形溢出
    expect(logger.droppedCount).toBe(200);
    expect(logger.getLogs()).toHaveLength(0);
  });

  it('getLogs is unchanged (copy semantics) below the cap', () => {
    const logger = new TaskLogger();
    logger.info('only one');
    expect(logger.droppedCount).toBe(0);
    const logs = logger.getLogs();
    logs.push({ timestamp: 'x', level: 'info', message: 'mutated' });
    expect(logger.getLogs()).toHaveLength(1);
  });

  // SDK-DX-04：`TaskResult.logsDropped` 没有消费方——环溢出必须**就地可见**
  // （executor 读的是子进程 stdout/stderr，不读脚本返回值）。
  it('warns on stderr when the ring overflows (visible in execution logs)', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const logger = new TaskLogger();
      for (let i = 0; i < TaskLogger.MAX_ENTRIES + 5; i++) {
        logger.info(`m-${i}`);
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('dropped 1 earliest');
      // 再丢 5 条不重复告警（每 1000 条一次）
      for (let i = 0; i < 5; i++) logger.info(`n-${i}`);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// P3（安全）：console 输出前递归脱敏 meta；entry.meta 保留原对象
// ---------------------------------------------------------------------------
// 反证：把 log() 里的 redactMeta(meta) 换回 meta，下面所有「不含明文」断言
// 立即转红。
describe('TaskLogger meta 脱敏（P3）', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  const printed = (): string => String(infoSpy.mock.calls[0][0]);

  it('递归脱敏敏感键并保留普通键，entry.meta 仍是原对象', () => {
    const logger = new TaskLogger();
    const meta = {
      Authorization: 'Bearer SECRET',
      nested: { GITHUB_TOKEN: 'ghp_x' },
      ok: 1,
    };
    logger.info('x', meta);
    const line = printed();
    expect(line).not.toContain('SECRET');
    expect(line).not.toContain('ghp_x');
    expect(line).toContain('"ok":1');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(2);
    const entry = logger.getLogs()[0];
    expect(entry.meta).toBe(meta);
    expect(entry.meta!.Authorization).toBe('Bearer SECRET');
    expect((entry.meta!.nested as Record<string, unknown>).GITHUB_TOKEN).toBe('ghp_x');
  });

  it('大小写不敏感的子串匹配覆盖 X-Api-Key / DB_PASSWORD / cookie', () => {
    const logger = new TaskLogger();
    logger.info('x', {
      'X-Api-Key': 'KEY_SECRET_1',
      DB_PASSWORD: 'PW_SECRET_2',
      sessionCookie: 'COOKIE_SECRET_3',
      ok: 1,
    });
    const line = printed();
    expect(line).not.toContain('KEY_SECRET_1');
    expect(line).not.toContain('PW_SECRET_2');
    expect(line).not.toContain('COOKIE_SECRET_3');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(3);
  });

  it('循环引用不崩溃，输出 [Circular] 且 entry.meta 保持原对象', () => {
    const logger = new TaskLogger();
    const meta: Record<string, unknown> = { ok: 1 };
    meta.self = meta;
    expect(() => logger.info('circular', meta)).not.toThrow();
    expect(printed()).toContain('[Circular]');
    expect(logger.getLogs()[0].meta).toBe(meta);
  });

  it('兄弟节点与对象数组共享引用不被误标 [Circular]（WeakSet 返回时 delete）', () => {
    const logger = new TaskLogger();
    const shared = { Authorization: 'Bearer SHARED_SECRET', ok: 2 };
    logger.info('shared', { a: shared, b: shared, list: [shared, shared] });
    const line = printed();
    expect(line).not.toContain('SHARED_SECRET');
    expect(line).not.toContain('[Circular]');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(4);
    expect(line.match(/"ok":2/g)).toHaveLength(4);
  });

  it('AxiosError 形态的 toJSON 被展开，config.headers.Authorization 被脱敏', () => {
    const logger = new TaskLogger();
    const axiosErr = new AxiosError('boom', 'ERR_BAD_REQUEST', {
      headers: { Authorization: 'Bearer AX_SECRET', 'X-Api-Key': 'KEY123' },
    } as never);
    logger.info('x', { error: axiosErr });
    const line = printed();
    expect(line).not.toContain('AX_SECRET');
    expect(line).not.toContain('KEY123');
    expect(line).toContain('"message":"boom"');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(2);
    expect(logger.getLogs()[0].meta!.error).toBe(axiosErr);
  });

  /**
   * P3-3：`toJSON()` 自身抛错时的回退。
   *
   * 反证（旧实现）：回退遍历把抛错的 `toJSON` 函数原样复制进脱敏副本，
   * `safeStringify` 的 `JSON.stringify` 对副本**再次调用**它并再次抛错，
   * 整条日志退化成 `String(副本)` = "[object Object]"——虽然没崩，但脱敏结果
   * 和兄弟字段全部丢失。下面的 `not.toContain('[object Object]')` 与
   * `"Authorization":"[REDACTED]"` 断言就是这条反证。
   */
  it('toJSON() 抛错：回退属性遍历仍输出脱敏 JSON，entry.meta 原引用不变', () => {
    const logger = new TaskLogger();
    const bad = {
      Authorization: 'Bearer BAD_SECRET',
      toJSON(): never {
        throw new Error('toJSON exploded');
      },
    };
    const shared = { password: 'SHARED_SECRET', ok: 2 };
    const meta: {
      bad: typeof bad;
      a: typeof shared;
      b: typeof shared;
      self?: unknown;
    } = { bad, a: shared, b: shared };
    meta.self = meta;

    expect(() => logger.info('tojson-throws', meta)).not.toThrow();

    const line = printed();
    expect(line).not.toContain('BAD_SECRET');
    expect(line).not.toContain('SHARED_SECRET');
    // 旧实现会退化到这里；回退必须仍然产出可读的脱敏 JSON。
    expect(line).not.toContain('[object Object]');
    expect(line).toContain('"Authorization":"[REDACTED]"');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(3); // bad.Authorization + shared.password ×2
    expect(line.match(/"ok":2/g)).toHaveLength(2); // 兄弟节点共享引用各展开一次
    expect(line).toContain('[Circular]');

    const entry = logger.getLogs()[0];
    expect(entry.meta).toBe(meta);
    // 原对象一个字节都不改：调用方后续读到的仍是明文/原引用。
    expect(meta.bad.Authorization).toBe('Bearer BAD_SECRET');
    expect(meta.a).toBe(shared);
    expect(meta.b).toBe(shared);
    expect(meta.self).toBe(meta);
  });

  it('toJSON 访问器本身抛错也不崩溃，按属性遍历脱敏', () => {
    const logger = new TaskLogger();
    const bad = Object.defineProperty(
      { Authorization: 'Bearer GETTER_SECRET', ok: 1 },
      'toJSON',
      {
        enumerable: true,
        get(): never {
          throw new Error('toJSON getter exploded');
        },
      },
    );

    expect(() => logger.info('tojson-getter-throws', { bad })).not.toThrow();

    const line = printed();
    expect(line).not.toContain('GETTER_SECRET');
    expect(line).toContain('"Authorization":"[REDACTED]"');
    expect(line).toContain('"ok":1');
    expect(logger.getLogs()[0].meta!.bad).toBe(bad);
  });

  it('Date.toJSON 返回字符串后被原样保留，不抛错', () => {
    const logger = new TaskLogger();
    const at = new Date('2026-01-02T03:04:05.000Z');
    logger.info('date', { at, ok: 1 });
    expect(printed()).toContain('2026-01-02T03:04:05.000Z');
    expect(logger.getLogs()[0].meta!.at).toBe(at);
  });

  it('超过 8 层以 [MaxDepth] 截断，深处敏感值不外泄', () => {
    const logger = new TaskLogger();
    let deep: Record<string, unknown> = {
      Authorization: 'Bearer DEEP_SECRET',
      leaf: 1,
    };
    for (let i = 0; i < 9; i++) deep = { child: deep };
    logger.info('deep', deep);
    const line = printed();
    expect(line).not.toContain('DEEP_SECRET');
    expect(line).toContain('[MaxDepth]');
  });

  // R254：redactMeta 的 Object.keys / Array.isArray / 数组元素读取都可能被
  // revoked Proxy 或抛错 getter 打断。日志是用户任务代码的最后一条观测通道，
  // 任何「为了打日志反而抛回调用点」都必须兜成 [Unsupported] 标记。
  it('revoked Proxy 作为 meta 顶层：不崩溃，输出 [Unsupported]，entry.meta 原引用不变', () => {
    const logger = new TaskLogger();
    const { proxy, revoke } = Proxy.revocable(
      { Authorization: 'Bearer REVOKED_SECRET' },
      {},
    );
    revoke();

    expect(() =>
      logger.info('revoked-top', proxy as Record<string, unknown>),
    ).not.toThrow();

    const line = printed();
    expect(line).toContain('[Unsupported]');
    expect(line).not.toContain('REVOKED_SECRET');
    expect(logger.getLogs()[0].meta).toBe(proxy);
  });

  it('嵌套 revoked Proxy：坏节点变 [Unsupported]，兄弟字段照常打印', () => {
    const logger = new TaskLogger();
    const { proxy, revoke } = Proxy.revocable({ ok: 'hidden' }, {});
    revoke();
    const meta = { bad: proxy, ok: 1 };

    expect(() => logger.info('revoked-nested', meta)).not.toThrow();

    const line = printed();
    expect(line).toContain('"bad":"[Unsupported]"');
    expect(line).toContain('"ok":1');
    expect(line).not.toContain('[object Object]');
    expect(logger.getLogs()[0].meta).toBe(meta);
  });

  it('数组元素 getter 抛错：该元素变 [Unsupported]，兄弟元素保留且 entry.meta 原引用不变', () => {
    const logger = new TaskLogger();
    const list: unknown[] = ['a', 'b', 'c'];
    Object.defineProperty(list, 1, {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error('array element getter exploded');
      },
    });
    const meta = { list, ok: 1 };

    expect(() => logger.info('array-getter', meta)).not.toThrow();

    const line = printed();
    expect(line).toContain('"list":["a","[Unsupported]","c"]');
    expect(line).toContain('"ok":1');
    expect(line).not.toContain('[object Object]');
    expect(logger.getLogs()[0].meta).toBe(meta);
    expect(logger.getLogs()[0].meta!.list).toBe(list);
  });

  it('数组原型链上的抛错索引 getter 同样按元素兜住，不抛回调用点', () => {
    const logger = new TaskLogger();
    // 只污染这一条数组的原型链（不碰全局 Array.prototype，否则 TaskLogger
    // 自己的 entries.push 也会被无 setter 的 0 号 getter 挡住）。
    const proto: object = Object.create(Array.prototype);
    Object.defineProperty(proto, '0', {
      configurable: true,
      get(): never {
        throw new Error('array prototype[0] getter exploded');
      },
    });
    const list = new Array(1); // 无自有 0 号元素，读取时落到原型 getter
    Object.setPrototypeOf(list, proto);

    expect(() => logger.info('array-proto-getter', { list, ok: 1 })).not.toThrow();
    const line = printed();
    expect(line).toContain('"list":["[Unsupported]"]');
    expect(line).toContain('"ok":1');
    expect(line).not.toContain('[object Object]');
  });
});

// ---------------------------------------------------------------------------
// P3-4：宽而深的 meta —— 不能栈溢出，也不能是指数/平方级
// ---------------------------------------------------------------------------
// 结构：10k 个平铺键 + 10k 个对象的数组 + 两条 8 层链（第 7 层敏感值应脱敏，
// 第 8 层应截断）。深度上限 8 让递归深度有界，宽度走循环，整体 O(n)。
// 2s 是**宽松上界**：真实耗时在本地是几十毫秒，这里只用于拦住指数/平方级
// 退化，不追求精确性能门禁（避免 CI 抖动）。
describe('TaskLogger 大规模 meta（P3-4）', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  it(
    '10k 键 + 10k 数组 + 8 层嵌套：不栈溢出、脱敏正确、耗时 < 2s',
    () => {
      const logger = new TaskLogger();
      const wide: Record<string, unknown> = {};
      for (let i = 0; i < 10_000; i++) wide[`k${i}`] = i;
      wide.Authorization = 'Bearer WIDE_SECRET';

      const list = Array.from({ length: 10_000 }, (_, i) => ({
        index: i,
        token: `tok-${i}`,
      }));

      // meta → depth7 是第 1 层，再包 6 层 ⇒ 敏感值落在第 7 层，应被脱敏。
      let depth7: Record<string, unknown> = {
        Authorization: 'Bearer DEPTH7_SECRET',
        leaf: 1,
      };
      for (let i = 0; i < 6; i++) depth7 = { child: depth7 };

      // 再包 7 层 ⇒ 第 8 层，应被 [MaxDepth] 截断（敏感值不外泄）。
      let depth8: Record<string, unknown> = {
        Authorization: 'Bearer DEPTH8_SECRET',
        leaf: 1,
      };
      for (let i = 0; i < 7; i++) depth8 = { child: depth8 };

      const meta = { wide, list, depth7, depth8 };
      const startedAt = Date.now();
      expect(() => logger.info('large-meta', meta)).not.toThrow();
      const elapsed = Date.now() - startedAt;

      expect(elapsed).toBeLessThan(2_000);
      const line = String(infoSpy.mock.calls[0][0]);
      expect(line).not.toContain('WIDE_SECRET');
      expect(line).not.toContain('DEPTH7_SECRET');
      expect(line).not.toContain('DEPTH8_SECRET');
      expect(line).not.toContain('tok-9999');
      // 10k 个数组 token + wide.Authorization + depth7.Authorization
      expect(line.match(/\[REDACTED\]/g) ?? []).toHaveLength(10_002);
      expect(line).toContain('[MaxDepth]');
      expect(line).toContain('"k0":0');
      expect(line).toContain('"k9999":9999');
      expect(line).toContain('"index":9999');
      expect(logger.getLogs()[0].meta).toBe(meta);
    },
    10_000,
  );
});
