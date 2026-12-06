/**
 * N9 — reachability-probe.adapter 的单测（safeHttpProbe）。
 *
 * 目标：把 safe-http 的 SSRF 校验结果映射成 ProbeFn 需要的 {status, ok}，
 * 自身不发真实网络请求（assertAndPinHttpUrl 用替身）。
 * 验收级别：单测 / 依赖替身，非真实 DNS / Nest DI / 真机网络。
 */
import {
  assertAndPinHttpUrl,
  type PinnedHttpTarget,
} from "../../../common/utils/safe-http.util";
import { safeHttpProbe } from "../reachability-probe.adapter";

jest.mock("../../../common/utils/safe-http.util", () => ({
  assertAndPinHttpUrl: jest.fn(),
}));

const mockedPin = assertAndPinHttpUrl as jest.MockedFunction<
  typeof assertAndPinHttpUrl
>;

const pinnedTarget = (pinned: boolean): PinnedHttpTarget => ({
  url: new URL("https://example.com"),
  pinnedIp: "93.184.216.34",
  pinned,
});

describe("safeHttpProbe (reachability-probe.adapter)", () => {
  beforeEach(() => {
    mockedPin.mockReset();
  });

  it("happy path: pinned http(s) target -> reachable/ok:true", async () => {
    mockedPin.mockResolvedValue(pinnedTarget(true));

    await expect(safeHttpProbe("https://example.com")).resolves.toEqual({
      status: "reachable",
      ok: true,
    });
    expect(mockedPin).toHaveBeenCalledTimes(1);
    expect(mockedPin).toHaveBeenCalledWith("https://example.com");
  });

  it("un-pinned target (e.g. IP literal) -> unknown without ok", async () => {
    mockedPin.mockResolvedValue(pinnedTarget(false));

    await expect(safeHttpProbe("https://93.184.216.34/")).resolves.toEqual({
      status: "unknown",
    });
  });

  it("SSRF guard rejects/throws -> denied/ok:false (fail-closed evidence)", async () => {
    mockedPin.mockRejectedValue(new Error("SSRF_HOST_DENIED_PINNED"));

    await expect(safeHttpProbe("https://169.254.169.254/")).resolves.toEqual({
      status: "denied",
      ok: false,
    });
  });

  it.each([
    ["non-string target", 42 as unknown as string],
    ["empty string", ""],
    ["malformed URL", "not a url"],
    ["non-http(s) protocol", "capability://browser"],
  ])(
    "boundary: %s -> unknown/ok:false without invoking the SSRF guard",
    async (_label, target) => {
      await expect(safeHttpProbe(target)).resolves.toEqual({
        status: "unknown",
        ok: false,
      });
      expect(mockedPin).not.toHaveBeenCalled();
    },
  );
});
