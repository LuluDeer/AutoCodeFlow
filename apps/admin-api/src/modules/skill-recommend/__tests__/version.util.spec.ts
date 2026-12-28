import { isNewerVersion } from "../version.util";

describe("版本比较（W3-6）", () => {
  it("semver 逐段比较：严格更新才 true", () => {
    expect(isNewerVersion("1.1.0", "1.0.0")).toBe(true);
    expect(isNewerVersion("2.0.0", "1.9.9")).toBe(true);
    expect(isNewerVersion("1.0.10", "1.0.9")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0", "1.0.1")).toBe(false);
    expect(isNewerVersion("1.0.0", "2.0.0")).toBe(false);
  });

  it("段位不齐：长者在前缀相等时视为更新", () => {
    expect(isNewerVersion("1.1", "1.0.3")).toBe(true);
    expect(isNewerVersion("1.0", "1.0.0")).toBe(false);
  });

  it("hash / 非标版本保守不判新旧", () => {
    expect(isNewerVersion("a1b2c3d4", "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0", "a1b2c3d4")).toBe(false);
    expect(isNewerVersion("", "1.0.0")).toBe(false);
    expect(isNewerVersion(undefined as unknown as string, "1.0.0")).toBe(false);
  });
});
