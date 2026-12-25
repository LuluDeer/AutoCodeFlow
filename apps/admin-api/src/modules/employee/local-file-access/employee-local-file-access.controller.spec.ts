/**
 * Wave 24 / w24-dir-backend · C6：controller 的可选 scope body 只做透传。
 *
 * 旧调用（不传 dto）→ service 第三参 undefined → service 缺省 'file'；
 * body {scope:'directory'} → 原样传给 service；body {} → 仍走缺省。
 */
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { EmployeeLocalFileAnalysis } from "./employee-local-file-analysis";
import { EmployeeLocalFileAccessController } from "./employee-local-file-access.controller";
import type { EmployeeLocalFileAccessService } from "./employee-local-file-access.service";

const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const user = { id: 42 } as AuthUser;

function setup() {
  const create = jest.fn().mockResolvedValue({
    requestId: "ticket-1",
    expiresAt: "2026-12-25T10:05:00.000Z",
  });
  const controller = new EmployeeLocalFileAccessController(
    { create } as unknown as EmployeeLocalFileAccessService,
    {} as unknown as EmployeeLocalFileAnalysis,
  );
  return { controller, create };
}

describe("EmployeeLocalFileAccessController.create scope body", () => {
  it("无 body 的旧调用仍工作：第三参 undefined，由 service 缺省为 file", async () => {
    const { controller, create } = setup();
    await expect(controller.create(SESSION_ID, user)).resolves.toEqual({
      requestId: "ticket-1",
      expiresAt: "2026-12-25T10:05:00.000Z",
    });
    expect(create).toHaveBeenCalledWith(SESSION_ID, user, undefined);
  });

  it("body {scope:'directory'} 原样传给 service", async () => {
    const { controller, create } = setup();
    await controller.create(SESSION_ID, user, { scope: "directory" });
    expect(create).toHaveBeenCalledWith(SESSION_ID, user, "directory");
  });

  it("空 body {} 走 service 缺省", async () => {
    const { controller, create } = setup();
    await controller.create(SESSION_ID, user, {});
    expect(create).toHaveBeenCalledWith(SESSION_ID, user, undefined);
  });
});
