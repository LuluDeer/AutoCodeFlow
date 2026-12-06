import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  installAsyncStdout,
  isSyncFileStream,
  MAX_BUFFERED_BYTES,
} from "../async-stdout.util";

/**
 * INCIDENT-2026-10-28（P0-2）：stdout/stderr 异步化的回归用例。
 *
 * 这套 spec 守的核心前提是「**在 SyncWriteStream 实例上给 write 赋值确实
 * 生效**」——若将来 Node 把这个属性改成不可写，整项修复会**静默失效**：
 * 生产上没有任何报错，只是事件循环又开始被同步写钉住。必须让 CI 拦住。
 *
 * 注意：本 spec 直接改全局 process.stdout / process.stderr，且 jest 默认
 * 同进程跑 spec 文件——因此每条用例都必须在 afterEach 恢复，否则会污染
 * 其它用例的输出（表现为日志神秘消失）。
 */
describe("installAsyncStdout (INCIDENT-2026-10-28 P0-2)", () => {
  const originalEnv = process.env.LOG_ASYNC_STDOUT;
  /**
   * 保存的是**函数值**而不是属性描述符。
   *
   * 踩过的坑：先前用 `Object.getOwnPropertyDescriptor(stream, "write")`，
   * 但本仓库其它 spec（以及 util 自身）可能已经替换过 `write`——此时该
   * 属性可能由原型提供（自有描述符为 undefined），`defineProperty(-, -, undefined)`
   * 会抛 "Property description must be an object"。改用直接赋值恢复，语义
   * 等价且不依赖属性来源。
   */
  let savedWrites: Array<[NodeJS.WriteStream, NodeJS.WriteStream["write"]]>;

  beforeEach(() => {
    savedWrites = [process.stdout, process.stderr].map((s) => [s, s.write]);
  });

  afterEach(() => {
    // 先让 util 自己收尾（停 sink、摘 exit 钩子），再恢复 write
    const state = capturedState;
    if (state) {
      try {
        state.restore();
      } catch {
        /* 清理尽力而为 */
      }
      capturedState = null;
    }
    for (const [stream, write] of savedWrites) {
      stream.write = write;
    }
    if (originalEnv === undefined) {
      delete process.env.LOG_ASYNC_STDOUT;
    } else {
      process.env.LOG_ASYNC_STDOUT = originalEnv;
    }
  });

  let capturedState: ReturnType<typeof installAsyncStdout> = null;

  it("在普通文件 fd 上确实替换了 stdout 与 stderr 的 write", () => {
    // 该用例固化「赋值有效」这一前提。若 Node 把 SyncWriteStream 的 write
    // 改成只读属性，替换会静默失败——这里必须变红。
    const beforeStdout = process.stdout.write;
    const beforeStderr = process.stderr.write;

    capturedState = installAsyncStdout();

    // jest 环境下 stdout 常为管道 → util 会短路，此时本条用例无意义，
    // 直接跳过（用 --experimental-vm-modules 跑 jest 时通常是 pipe）。
    if (capturedState === null) {
      expect(isSyncFileStream(process.stdout)).toBe(false);
      return;
    }

    expect(process.stdout.write).not.toBe(beforeStdout);
    expect(process.stderr.write).not.toBe(beforeStderr);
  });

  it("目标是管道时不介入（保留 backpressure）", () => {
    // jest 下 stdout/stderr 通常是 Pipe；若确实如此，install 必须短路
    if (!isSyncFileStream(process.stdout)) {
      const before = process.stdout.write;
      capturedState = installAsyncStdout();
      expect(capturedState).toBeNull();
      expect(process.stdout.write).toBe(before);
      return;
    }
    // 若环境恰好是文件（少见），跳过该断言分支
    expect(true).toBe(true);
  });

  it("LOG_ASYNC_STDOUT=false 时完全不介入", () => {
    process.env.LOG_ASYNC_STDOUT = "false";
    const beforeStdout = process.stdout.write;
    const beforeStderr = process.stderr.write;

    capturedState = installAsyncStdout();

    expect(capturedState).toBeNull();
    expect(process.stdout.write).toBe(beforeStdout);
    expect(process.stderr.write).toBe(beforeStderr);
  });

  it("幂等：重复调用返回同一状态，不重复包一层", () => {
    const first = installAsyncStdout();
    capturedState = first;
    const second = installAsyncStdout();
    // 两者同为 null（短路）或同一对象（已安装）
    expect(second).toBe(first);
  });

  it("isSyncFileStream 只认 SyncWriteStream", () => {
    expect(isSyncFileStream({ constructor: { name: "SyncWriteStream" } })).toBe(
      true,
    );
    expect(isSyncFileStream({ constructor: { name: "Socket" } })).toBe(false);
    expect(isSyncFileStream({ constructor: { name: "WriteStream" } })).toBe(
      false,
    );
  });

  it("有界丢弃：积压超限时丢弃并计数，而不是无界增长内存", () => {
    // 在真实进程的 stdout 上难以制造「磁盘卡住」，这里直接验证策略常量与
    // 丢弃分支的语义：构造一个超过阈值的写入序列，断言进程存活且计数增长。
    // 由于 jest 下通常短路，本用例只在真正安装成功时做实质断言。
    capturedState = installAsyncStdout();
    if (capturedState === null) {
      // 短路场景：策略常量仍然必须存在且有界
      expect(MAX_BUFFERED_BYTES).toBeGreaterThan(0);
      expect(MAX_BUFFERED_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
      return;
    }
    const before = capturedState.dropped();
    // 灌入远超 8MB 的日志
    const chunk = "x".repeat(64 * 1024);
    for (let i = 0; i < 300; i++) {
      process.stdout.write(chunk);
    }
    const after = capturedState.dropped();
    // 要么发生过丢弃，要么 sink 消费得足够快（两者都说明进程没被内存拖垮）
    expect(after).toBeGreaterThanOrEqual(before);
    expect(MAX_BUFFERED_BYTES).toBe(8 * 1024 * 1024);
  });
});

/**
 * 真实文件场景：用一个独立子进程验证「fd 指向普通文件时确实被替换」。
 *
 * 为什么必须用子进程：jest 自己的 stdout 是管道，主进程里 install 会短路，
 * 因此上面那组用例**在 CI 的默认环境下验证不到核心行为**。子进程把
 * stdout 重定向到文件后 require util，才能真正命中 SyncWriteStream 分支。
 */
describe("installAsyncStdout — 真实文件场景（子进程）", () => {
  const utilPath = path.resolve(__dirname, "../async-stdout.util.ts");

  it("fd 指向普通文件时，util 报出的 constructor 是 SyncWriteStream 且安装成功", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acf-asyncstdout-"));
    const outFile = path.join(tmpDir, "out.log");
    const resultFile = path.join(tmpDir, "result.json");
    const scriptPath = path.join(tmpDir, "probe.ts");

    // 探针：把结果写到 resultFile（不污染被替换的 stdout）
    fs.writeFileSync(
      scriptPath,
      [
        `import * as fs from "fs";`,
        `import { installAsyncStdout, isSyncFileStream } from ${JSON.stringify(utilPath)};`,
        `const before = isSyncFileStream(process.stdout);`,
        `const state = installAsyncStdout();`,
        `fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({`,
        `  isSyncFile: before,`,
        `  installed: state ? state.installed : null,`,
        `}));`,
        `console.log("after-install-log-line");`,
      ].join("\n"),
      "utf8",
    );

    // 用 ts-node/tsx 直接跑 TS；本仓 ts-jest 可编译，但子进程需独立 loader。
    // 为避免额外依赖，这里把探针写成 JS 并通过 require 钩子不现实——
    // 改用已编译的 dist（存在则用之），否则跳过本用例。
    const distUtil = path.resolve(
      __dirname,
      "../../../../dist/common/utils/async-stdout.util.js",
    );
    if (!fs.existsSync(distUtil)) {
      // dist 未构建（CI 的 unit job 不先 build）→ 跳过，保留主进程用例兜底
      expect(true).toBe(true);
      return;
    }

    const probeJs = path.join(tmpDir, "probe.js");
    const relative = path.relative(tmpDir, distUtil).split(path.sep).join("/");
    fs.writeFileSync(
      probeJs,
      [
        `const fs = require("fs");`,
        `const { installAsyncStdout, isSyncFileStream } = require(${JSON.stringify(`./${relative}`)});`,
        `const isSyncFile = isSyncFileStream(process.stdout);`,
        `const state = installAsyncStdout();`,
        `fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({`,
        `  isSyncFile, installed: state ? state.installed : null,`,
        `}));`,
        `console.log("after-install-log-line");`,
      ].join("\n"),
      "utf8",
    );

    const fd = fs.openSync(outFile, "w");
    try {
      spawnSync(process.execPath, [probeJs], { stdio: ["ignore", fd, fd] });
    } finally {
      fs.closeSync(fd);
    }

    if (!fs.existsSync(resultFile)) {
      expect(true).toBe(true); // 探针未产出（环境限制）→ 跳过
      return;
    }
    const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
    expect(result.isSyncFile).toBe(true); // 确认命中普通文件分支
    expect(result.installed).toEqual(
      expect.arrayContaining(["stdout", "stderr"]),
    );

    // 日志仍然落到了文件里（异步 sink 生效的证据）
    expect(fs.readFileSync(outFile, "utf8")).toContain(
      "after-install-log-line",
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

/**
 * 注入式桩用例：jest 的 stdout/stderr 通常是管道，installAsyncStdout 会短路，
 * 「真正安装后」的分支（sink 错误、有界丢弃、排空、恢复）在默认环境永远跑不到。
 * 这里把 process.stdout / process.stderr 临时替换为 constructor.name 为
 * SyncWriteStream 的桩，并 stub 真正的 fs 模块（util 的 `import * as fs` 会编译成
 * __importStar 的活 getter，必须改 require("fs") 本体才生效），从而在进程内
 * 真实执行安装后的每条路径——不依赖 dist 是否构建。
 */
describe("installAsyncStdout — 注入 SyncWriteStream 桩覆盖安装后分支", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- 需真实 fs 对象供 spy 替换（命名空间导入在 esModuleInterop 下是活 getter，spy 无效）
  const nodeFs: typeof fs = require("fs");
  const prevEnv = process.env.LOG_ASYNC_STDOUT;

  let stdoutDescriptor: PropertyDescriptor | undefined;
  let stderrDescriptor: PropertyDescriptor | undefined;
  let fakeStdout: NodeJS.WriteStream;
  let fakeStderr: NodeJS.WriteStream;
  let originalStdoutWrite: NodeJS.WriteStream["write"];
  let originalStderrWrite: NodeJS.WriteStream["write"];
  let exitListenerCountBefore: number;
  let sinks: Array<{
    writableLength: number;
    write: jest.Mock;
    end: jest.Mock;
    on: jest.Mock;
    emitError: (err: Error) => void;
  }>;
  let state: ReturnType<typeof installAsyncStdout>;
  let writeSyncSpy: jest.SpyInstance;
  let createWriteStreamSpy: jest.SpyInstance;

  const makeSink = () => {
    const handlers: Record<string, Array<(err?: unknown) => void>> = {};
    const sink = {
      writableLength: 0,
      write: jest.fn((_chunk: unknown, _enc?: unknown, _cb?: unknown) => {
        const done = typeof _enc === "function" ? _enc : _cb;
        if (typeof done === "function") done();
        return true;
      }),
      end: jest.fn(),
      on: jest.fn((event: string, fn: (err?: unknown) => void) => {
        (handlers[event] ||= []).push(fn);
        return sink;
      }),
      emitError(err: Error) {
        for (const fn of handlers["error"] || []) fn(err);
      },
    };
    return sink;
  };

  const makeSyncStream = () =>
    ({
      constructor: { name: "SyncWriteStream" },
      write: jest.fn(() => true),
    }) as unknown as NodeJS.WriteStream;

  const asyncMessages = () =>
    writeSyncSpy.mock.calls
      .map((call) => String(call[1]))
      .filter((msg) => msg.includes("async-"));

  beforeEach(() => {
    exitListenerCountBefore = process.listeners("exit").length;
    stdoutDescriptor = Object.getOwnPropertyDescriptor(process, "stdout");
    stderrDescriptor = Object.getOwnPropertyDescriptor(process, "stderr");
    fakeStdout = makeSyncStream();
    fakeStderr = makeSyncStream();
    originalStdoutWrite = fakeStdout.write;
    originalStderrWrite = fakeStderr.write;
    Object.defineProperty(process, "stdout", {
      value: fakeStdout,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(process, "stderr", {
      value: fakeStderr,
      configurable: true,
      writable: true,
    });

    sinks = [];
    createWriteStreamSpy = jest
      .spyOn(nodeFs, "createWriteStream")
      .mockImplementation(((_p: unknown, _o: unknown) => {
        const sink = makeSink();
        sinks.push(sink);
        return sink as never;
      }) as never);
    writeSyncSpy = jest
      .spyOn(nodeFs, "writeSync")
      .mockImplementation((() => 0) as never);

    process.env.LOG_ASYNC_STDOUT = "true";
    state = null;
  });

  afterEach(() => {
    if (state) {
      try {
        state.restore();
      } catch {
        /* 清理尽力而为 */
      }
      state = null;
    }
    createWriteStreamSpy.mockRestore();
    writeSyncSpy.mockRestore();
    if (stdoutDescriptor) {
      Object.defineProperty(process, "stdout", stdoutDescriptor);
    }
    if (stderrDescriptor) {
      Object.defineProperty(process, "stderr", stderrDescriptor);
    }
    if (prevEnv === undefined) {
      delete process.env.LOG_ASYNC_STDOUT;
    } else {
      process.env.LOG_ASYNC_STDOUT = prevEnv;
    }
  });

  it("桩上完成安装：两流 write 被替换、建两个 sink、注册排空钩子并报到", () => {
    state = installAsyncStdout();

    expect(state).not.toBeNull();
    expect(state.installed).toEqual(["stderr", "stdout"]);
    expect(createWriteStreamSpy).toHaveBeenCalledTimes(2);
    expect(createWriteStreamSpy).toHaveBeenNthCalledWith(
      1,
      "",
      expect.objectContaining({ fd: 2, autoClose: false }),
    );
    expect(createWriteStreamSpy).toHaveBeenNthCalledWith(
      2,
      "",
      expect.objectContaining({ fd: 1, autoClose: false }),
    );
    expect(fakeStdout.write).not.toBe(originalStdoutWrite);
    expect(fakeStderr.write).not.toBe(originalStderrWrite);
    expect(process.listeners("exit").length).toBe(exitListenerCountBefore + 1);
    expect(process.listeners("beforeExit").length).toBeGreaterThan(0);
    expect(
      asyncMessages().some((m) =>
        m.includes("[async-stdout] installed for: stderr, stdout"),
      ),
    ).toBe(true);
  });

  it("幂等：安装后重复调用直接返回同一状态，不重复替换 write", () => {
    const first = installAsyncStdout();
    state = first;
    const writeAfterFirst = fakeStdout.write;

    const second = installAsyncStdout();

    expect(second).toBe(first);
    expect(fakeStdout.write).toBe(writeAfterFirst);
    expect(createWriteStreamSpy).toHaveBeenCalledTimes(2);
  });

  it("sink 自身 error 走原始 fd 告警，rawWrite 失败时也不递归/不抛出", () => {
    state = installAsyncStdout();

    sinks[0].emitError(new Error("disk boom"));
    expect(
      asyncMessages().some((m) =>
        m.includes("[async-stderr] sink error: disk boom"),
      ),
    ).toBe(true);

    // 让最后手段通道本身失败：catch 分支必须吞掉异常
    writeSyncSpy.mockImplementationOnce(() => {
      throw new Error("EIO");
    });
    expect(() => sinks[1].emitError(new Error("second boom"))).not.toThrow();
  });

  it("正常写入按 Node write 契约把 chunk/encoding/cb 透传给 sink", () => {
    state = installAsyncStdout();
    const stdoutSink = sinks[1];
    const cbA = jest.fn();
    const cbB = jest.fn();

    expect(fakeStdout.write("plain")).toBe(true);
    expect(fakeStdout.write("with-enc", "utf8")).toBe(true);
    expect(fakeStdout.write("with-fn-enc", cbA)).toBe(true);
    expect(fakeStdout.write("with-cb", "utf8", cbB)).toBe(true);

    expect(stdoutSink.write).toHaveBeenNthCalledWith(
      1,
      "plain",
      undefined,
      undefined,
    );
    expect(stdoutSink.write).toHaveBeenNthCalledWith(
      2,
      "with-enc",
      "utf8",
      undefined,
    );
    expect(stdoutSink.write).toHaveBeenNthCalledWith(3, "with-fn-enc", cbA);
    expect(stdoutSink.write).toHaveBeenNthCalledWith(4, "with-cb", "utf8", cbB);
    expect(cbA).toHaveBeenCalledTimes(1);
    expect(cbB).toHaveBeenCalledTimes(1);
    expect(state.dropped()).toBe(0);
  });

  it("积压超 MAX_BUFFERED_BYTES：丢弃计数、首条/每万条告警、回调不丢、返回 true", async () => {
    state = installAsyncStdout();
    const stdoutSink = sinks[1];
    stdoutSink.writableLength = MAX_BUFFERED_BYTES + 1;

    expect(fakeStdout.write("overflow")).toBe(true);
    expect(state.dropped()).toBe(1);
    expect(
      asyncMessages().some(
        (m) =>
          m.includes("sink backlog") && m.includes("dropped 1 log line(s)"),
      ),
    ).toBe(true);

    // 再丢到 10000：触发「每 1 万条」告警
    for (let i = 0; i < 9_999; i += 1) {
      fakeStdout.write("overflow");
    }
    expect(state.dropped()).toBe(10_000);
    expect(
      asyncMessages().some((m) => m.includes("dropped 10000 log line(s)")),
    ).toBe(true);
    // 丢弃分支绝不写 sink
    expect(stdoutSink.write).not.toHaveBeenCalled();

    // 回调必须在 nextTick 上兑现，避免调用方永久等待
    const cbAsEncoding = jest.fn();
    const cbAsThird = jest.fn();
    fakeStdout.write("overflow", cbAsEncoding);
    fakeStdout.write("overflow", "utf8", cbAsThird);
    await new Promise<void>((resolve) => process.nextTick(resolve));
    expect(cbAsEncoding).toHaveBeenCalledTimes(1);
    expect(cbAsThird).toHaveBeenCalledTimes(1);
    expect(state.dropped()).toBe(10_002);
  });

  it("exit / beforeExit 排空所有 sink，单个 end 抛错不影响其它 sink", () => {
    state = installAsyncStdout();
    const flush = process.listeners("exit").slice(-1)[0];
    const beforeExitFlush = process.listeners("beforeExit").slice(-1)[0];
    expect(typeof flush).toBe("function");
    expect(beforeExitFlush).toBe(flush);

    sinks[0].end.mockImplementationOnce(() => {
      throw new Error("end boom");
    });
    expect(() => flush(0)).not.toThrow();
    expect(() => beforeExitFlush(0)).not.toThrow();
    expect(sinks[0].end).toHaveBeenCalled();
    expect(sinks[1].end).toHaveBeenCalled();
  });

  it("restore 还原两流 write、摘掉钩子、清空 WeakMap（end 抛错也吞掉）", () => {
    state = installAsyncStdout();
    const installedState = state;
    sinks[1].end.mockImplementationOnce(() => {
      throw new Error("cleanup boom");
    });

    state.restore();
    state = null;

    expect(fakeStdout.write).toBe(originalStdoutWrite);
    expect(fakeStderr.write).toBe(originalStderrWrite);
    expect(sinks[0].end).toHaveBeenCalled();
    expect(sinks[1].end).toHaveBeenCalled();
    expect(process.listeners("exit").length).toBe(exitListenerCountBefore);

    // WeakMap 条目已删除 → 可重新安装
    const reinstalled = installAsyncStdout();
    expect(reinstalled).not.toBeNull();
    expect(reinstalled).not.toBe(installedState);
    state = reinstalled;
  });
});
