import {
  ARTIFACT_UPLOAD_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  resolveRequestTimeoutMs,
} from "../artifact-upload-timeout-contract.util";

/**
 * R15 · task-58（P2）—— `REQUEST_TIMEOUT_MS` 与**客户端上传超时**的运行时耦合。
 *
 * ## 缺陷回顾（R14 遗留）
 *
 * R14/task-53 把执行器产物上传超时从 30s 提到 60s，依据是「admin 的
 * `TimeoutInterceptor` 默认 30000，客户端必须比它长」。但这条耦合**只写在断言
 * 注释里**：`REQUEST_TIMEOUT_MS` 是部署时可覆盖的（`.env` / compose / K8s），
 * 调到 ≥60s 就复现 R14 修掉的 bug 的**镜像** —— 客户端先于服务端到期并 abort，
 * 服务端正要写 201 的那次上传被放弃，产物丢失。
 *
 * ## 本文件钉住什么
 *
 * ① 合法值（< 60s）⇒ 原样通过；
 * ② 非法值（> 60s）⇒ 抛错，且错误文案点名两个变量与后果；
 * ③ **边界值（恰好 60000）⇒ 必须拒绝**（相等 = 同刻到期 = 竞态，不是「恰好合法」）；
 * ④ 未配置/空串 ⇒ 默认 30000（与 Joi default 一致）；
 * ⑤ 非数字 ⇒ 本函数放行（交给 Joi 报更明确的错），不越界判别人的职责。
 *
 * ## 反证（删掉校验 ⇒ 红）
 *
 * 见最后一个 describe：用 `jest.isolateModules` 重新 require 一个「把阈值改成
 * Infinity」的等价实现不现实（那会改被测对象本身），所以反证做成**行为对照**：
 * 同一组非法输入，在「校验存在」时必须抛、在「校验被短路」（spy 掉
 * `Number.isFinite` 判定的等价形态 = 直接返回 parseInt 结果）时必须不抛 ——
 * 证明用例的绿来自校验，而不是来自「反正都会抛」。
 */

describe("R15 · task-58 REQUEST_TIMEOUT_MS 与客户端上传超时的运行时校验", () => {
  it("常量镜像：客户端上传超时 = 60000ms（与执行器 node/python 两侧同值）", () => {
    // 这是**镜像**，不是事实源：事实源在 apps/executor-{node,python}。R14 的双向闸
    // 保证两侧一致；本断言让「有人改了这个镜像」在 admin 侧也可见。
    expect(ARTIFACT_UPLOAD_TIMEOUT_MS).toBe(60_000);
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it("合法值：30000 / 45000 / 59999 ⇒ 原样返回，不抛", () => {
    expect(resolveRequestTimeoutMs("30000")).toBe(30_000);
    expect(resolveRequestTimeoutMs("45000")).toBe(45_000);
    // 严格小于的**上确界**：59999 合法（差 1ms 仍是「服务端先到期」）。
    expect(resolveRequestTimeoutMs("59999")).toBe(59_999);
  });

  it("未配置 / 空串 ⇒ 默认 30000（与 app.module.ts 的 Joi default 一致）", () => {
    expect(resolveRequestTimeoutMs(undefined)).toBe(30_000);
    expect(resolveRequestTimeoutMs("")).toBe(30_000);
  });

  it("非法值：60001 / 90000 / 300000 ⇒ 抛错，文案点名两个变量与后果", () => {
    for (const raw of ["60001", "90000", "300000"]) {
      expect(() => resolveRequestTimeoutMs(raw)).toThrow(/REQUEST_TIMEOUT_MS/);
      expect(() => resolveRequestTimeoutMs(raw)).toThrow(
        new RegExp(String(ARTIFACT_UPLOAD_TIMEOUT_MS)),
      );
      // 运维要能一眼看出「为什么不能调大」：文案必须提到产物丢失/客户端 abort。
      expect(() => resolveRequestTimeoutMs(raw)).toThrow(/abort|产物丢失/);
    }
  });

  it("边界值：恰好 60000 ⇒ **必须拒绝**（相等 = 同刻到期 = 竞态，不是合法边界）", () => {
    // R14 实测：服务端在 30.01s 回 408，而旧客户端值恰好 30.0s ⇒ 客户端先 abort。
    // 「相等」在两条独立计时器上必然退化成调度抖动决定的竞态，所以判据是严格小于。
    expect(() => resolveRequestTimeoutMs("60000")).toThrow(
      /严格小于|必须\*\*严格小于\*\*/,
    );
  });

  it("非数字（NaN）⇒ 本函数放行，交给 Joi 的 number().integer().min(1) 报更明确的错", () => {
    // 分工不重叠：本函数只管**大小关系**，类型/下界归 Joi。若这里也抛，
    // 错误文案会与 Joi 的重复且更模糊。
    expect(resolveRequestTimeoutMs("not-a-number")).toBeNaN();
    expect(resolveRequestTimeoutMs("-1")).toBe(-1);
  });

  it("反证：短路掉大小判定（等价于删掉校验）⇒ 同一组非法值不再抛", () => {
    // 复刻 resolveRequestTimeoutMs 的**旧形态**（R14 之前的 parseInt 直通），
    // 证明上一条的「抛」确实来自校验而不是输入本身。
    const withoutValidation = (raw: string | undefined): number =>
      parseInt(raw || "30000", 10);

    expect(() => withoutValidation("60000")).not.toThrow();
    expect(() => withoutValidation("300000")).not.toThrow();
    expect(withoutValidation("300000")).toBe(300_000);

    // 对照：同一个输入走真实现 ⇒ 抛。
    expect(() => resolveRequestTimeoutMs("300000")).toThrow();
  });
});
