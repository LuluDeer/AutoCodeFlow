/**
 * R257（控制面 ambiguous 审计）：executor-package 的 update-package 下发路径。
 *
 * 同址多行 + 无 executorId（legacy 行）时 resolveExecutorTransport →
 * unresolved/executor-address-ambiguous。逐台结果必须是 error/success:false，
 * 且绝不对陈旧快照地址发 HTTP（与 row-missing 同口径）。
 */
import axios from "axios";
import { ExecutorPackageService } from "../executor-package.service";
import { ExecutorPackageStatus } from "../executor-package.entity";

jest.mock("../../executor/executor.service", () => ({
  ExecutorService: jest.fn(),
}));
jest.mock("axios");
jest.mock("fs", () => ({
  existsSync: jest.fn(() => true),
  mkdirSync: jest.fn(),
}));

const pkg = {
  id: "pkg-r257",
  name: "my-executor",
  version: "1.0.0",
  type: "node",
  checksum: "a".repeat(64),
  status: ExecutorPackageStatus.ACTIVE,
} as any;

const targets = [
  { id: "legacy-exec", address: "198.18.0.1:8002", status: "online" },
] as any;

const makeService = (reason: string) => {
  const repo = { findOne: jest.fn().mockResolvedValue(pkg) } as any;
  const config = {
    get: jest.fn((key: string) =>
      key === "app.adminApiUrl" ? "http://host:3002/api" : undefined,
    ),
  } as any;
  const executorService = {
    deliverControlCommand: jest.fn().mockResolvedValue({
      delivered: "unresolved",
      reason,
    }),
  } as any;
  const svc = new ExecutorPackageService(repo, config, executorService);
  jest.spyOn(svc["logger"], "log").mockImplementation(() => undefined);
  return { svc, executorService };
};

describe("R257 · update-package 对 unresolved/ambiguous 必须 fail-closed", () => {
  beforeEach(() => {
    jest.mocked(axios.post).mockReset();
  });

  it.each([
    ["executor-address-ambiguous", "multiple executor rows"] as const,
    ["executor-row-missing", "no longer exists"] as const,
  ])(
    "unresolved/%s → error/success:false 且不发 HTTP",
    async (reason, phrase) => {
      const { svc, executorService } = makeService(reason);

      const results = await svc.pushToExecutors(
        pkg.id,
        ["legacy-exec"],
        targets,
        undefined,
      );

      expect(executorService.deliverControlCommand).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        expect.objectContaining({
          executorId: "legacy-exec",
          status: "error",
          success: false,
        }),
      ]);
      // 稳定原因码决定文案：ambiguous 不谎称"记录已不存在"。
      expect(String(results[0].error)).toContain(phrase);
      expect(axios.post).not.toHaveBeenCalled();
    },
  );
});
