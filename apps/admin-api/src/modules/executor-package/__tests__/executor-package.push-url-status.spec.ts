/**
 * 错误码 status 审计（R183 判据补漏）· push 面两个 `ADMIN_API_URL` 配置错误码。
 *
 * ## 反证目标
 *
 * 这两条码在 R178「无可用执行器族统一 503」时被连带设成 503，但它们与
 * `EXECUTOR_INSTALL_CMD_NOT_CONFIGURED`（R183 已从 503 修成 500）是**同一语义**：
 * `ADMIN_API_URL` 没配 / 配错 ⇒ 服务端配置缺失，「重试能不能好」= 不能。
 * 按 R183 判据「能 → 503；不能 → 500」应为 **500**。
 *
 * 本 spec 的断言在**旧码表（status=503）下必红**，修后转绿——即为反证。
 *
 * ## 为什么必须改（不是为改而改）
 *
 * 503 在 R183 之后单列 `status_class="5xx-temporary"`，不进「服务端故障率」告警
 * ⇒ 一个**真的配错了**的状态反而永远不告警（R183 修 install-cmd 时记录的代价）。
 * 与上方 `EXECUTOR_PACKAGE_PUSH_NO_TARGETS`（503：下一次心跳即上线，可重试）
 * 刻意不同——「容量暂时不足」与「配置写错」必须分开。
 *
 * 只改状态码：**文案逐字不变**，抛点不变。
 */
import { InternalServerErrorException } from "@nestjs/common";
import { AppError } from "../../../common/errors/app-error";
import { ERROR_CATALOG } from "../../../common/errors/error-codes";

const CONFIG_CODES = [
  "EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED",
  "EXECUTOR_PACKAGE_PUSH_URL_INVALID",
] as const;

describe("push 面 ADMIN_API_URL 配置错误 = 500（不可自愈，不是 503）", () => {
  it.each(CONFIG_CODES)(
    "① %s 码表 status 是 500（重试无用 ⇒ 不该是 503）",
    (code) => {
      expect(ERROR_CATALOG[code].status).toBe(500);
    },
  );

  it.each(CONFIG_CODES)(
    "② %s 抛出 InternalServerErrorException（500）",
    (code) => {
      const err = new AppError(code);
      expect(err.getStatus()).toBe(500);
      expect(err).toBeInstanceOf(InternalServerErrorException);
    },
  );

  it("③ 文案逐字不变（只换状态码，不改对外提示）", () => {
    expect(
      new AppError("EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED").message,
    ).toMatch(/未配置 ADMIN_API_URL/);
    expect(new AppError("EXECUTOR_PACKAGE_PUSH_URL_INVALID").message).toMatch(
      /ADMIN_API_URL/,
    );
  });

  it("④ 与真正暂时性的 NO_TARGETS（503）刻意不同——分界是「重试能不能好」", () => {
    expect(ERROR_CATALOG.EXECUTOR_PACKAGE_PUSH_NO_TARGETS.status).toBe(503);
    expect(ERROR_CATALOG.EXECUTOR_INSTALL_CMD_NOT_CONFIGURED.status).toBe(500);
  });
});
