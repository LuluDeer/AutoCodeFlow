/**
 * 把 `src/routes/deploy-app-start.selftest.ts`（CLI 入口：模块加载底部即
 * `void main()`）在 jest 进程内**真跑**一遍，使其 8 个 case 与 main() 的源码
 * 进入覆盖率统计。
 *
 * 可测性判断：
 *   · 该脚本不是 electron/真机依赖的入口，只依赖 node 内建 fs/os/path/assert
 *     与 `./deploy` 的纯逻辑 `startDeployedApp`；
 *   · 每个 case 都把 `capture.fn` 作为 `startApp` 替身注入 ⇒ 真实 spawn 不会发生；
 *   · 唯一进程级副作用是 main() 的 console 输出与失败时的 `process.exitCode`。
 *
 * 因此用 `jest.doMock` 替换带副作用的重模块（config/logger/admin-client），
 * 再用 `jest.isolateModules` 在干净模块表里 require 入口触发真跑，并 spy 掉
 * console / 还原 exitCode，使测试确定且不污染 jest 进程。
 *
 * 两个用例分别覆盖 main() 的成功路径（8/8 全绿）与失败汇总路径
 * （startDeployedApp 抛错 ⇒ FAIL 日志 + exitCode=1），合起来覆盖整个文件。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

describe('deploy-app-start.selftest — CLI 入口进程内真跑', () => {
  const originalExitCode = process.exitCode;
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let mockWorkDir: string;

  beforeEach(() => {
    process.exitCode = undefined;
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-appstart-selftest-spec-'));

    // 运行时 mock（非 hoist）：工厂可安全闭包 mockWorkDir。
    jest.doMock('../../config', () => ({
      config: {
        workDir: mockWorkDir,
        adminApiUrl: '',
        adminApiUrlInternal: '',
        adminApiUrlExternal: '',
        adminUrls: [],
        executorAddress: '',
        executorAddressPublic: '',
        token: 'test-shared-token',
        allowPrivateNetwork: true,
      },
    }));
    jest.doMock('../../logger', () => ({
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    }));
    jest.doMock('../../admin-client', () => ({ post: jest.fn(async () => ({ data: {} })) }));
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    process.exitCode = originalExitCode;
    fs.rmSync(mockWorkDir, { recursive: true, force: true });
    jest.dontMock('../../config');
    jest.dontMock('../../logger');
    jest.dontMock('../../admin-client');
    jest.dontMock('../deploy');
    jest.resetModules();
  });

  /** 在隔离模块表里 require 入口（触发 void main()），等其微任务跑完再返回。 */
  function runEntry(): Promise<void> {
    return new Promise<void>((resolve) => {
      jest.isolateModules(() => {
        // require 即触发模块底部的 `void main()`
        require('../deploy-app-start.selftest');
      });
      // 所有 case 的 run() 都是同步的，main() 里的 await void 只产生微任务；
      // setImmediate 在所有微任务排空后触发 ⇒ 此时 main() 已打印最终结果。
      setImmediate(() => resolve());
    });
  }

  it('成功路径：8 个 case 全绿，打印 OK 且不改 process.exitCode', async () => {
    await runEntry();

    const logs = logSpy.mock.calls.map((args) => String(args[0]));
    const errors = errorSpy.mock.calls.map((args) => String(args[0]));

    expect(errors.some((line) => line.includes('FAIL'))).toBe(false);
    expect(process.exitCode).toBeUndefined();
    expect(logs.filter((line) => line.startsWith('✓'))).toHaveLength(8);
    expect(logs).toContain('app-start selftest OK (8/8)');
  });

  it('防御分支：意外的 ok 翻转 / 非 Error 抛出都被 main() 汇总为 FAIL', async () => {
    // 每个 case 都有“结果方向与预期相反就抛错”的防御守卫；真实 happy path
    // 永远走不到它们。用按 deploymentId 分派的替身逐一触发：
    //   · 期望成功的 case → 返回 ok:false，触发 `if (!result.ok) throw`
    //   · 期望失败的 case → 返回 ok:true，  触发 `if (result.ok) throw`
    //   · 路径穿越 case 抛普通字符串 → 覆盖 `err instanceof Error ? … : String(err)` 的 else 分支
    jest.doMock('../deploy', () => ({
      startDeployedApp: jest.fn((id: string) => {
        if (id === '../evil') throw 'non-error boom';
        if (['dep-missing', 'dep-shell'].includes(id) || id.startsWith('.')) {
          return { ok: true };
        }
        return { ok: false, error: 'forced not-ok' };
      }),
    }));

    await runEntry();

    const errors = errorSpy.mock.calls.map((args) => String(args[0]));
    expect(errors).toContain('app-start selftest FAIL (8/8)');
    // 非 Error 抛出经 String(err) 进入失败原因。
    expect(errors.some((line) => line.includes('non-error boom'))).toBe(true);
    expect(process.exitCode).toBe(1);
  });
});
