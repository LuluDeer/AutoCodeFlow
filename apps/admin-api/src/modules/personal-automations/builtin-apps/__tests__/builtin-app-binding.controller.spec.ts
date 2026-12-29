import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { BuiltinAppBindingController } from "../builtin-app-binding.controller";

/**
 * Wave 60：内置 App 控制器接线单测（只验委托与只读清单，不启 Nest）。
 */
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

describe("BuiltinAppBindingController", () => {
  it("manifest / listBindings / bind 都委托给服务，且带回当前用户", async () => {
    const manifestView = { manifestVersion: "v", apps: [] };
    const listView = { items: [], total: 0 };
    const receipt = { status: "applied", operationId: "op-1" };
    const service: any = {
      getManifest: jest.fn(() => manifestView),
      listBindings: jest.fn(async () => listView),
      applyBinding: jest.fn(async () => receipt),
    };
    const controller = new BuiltinAppBindingController(service);
    const body = { operationId: "op-1" };

    expect(controller.manifest()).toBe(manifestView);
    await expect(controller.listBindings(ALICE)).resolves.toBe(listView);
    await expect(controller.bind(ALICE, body)).resolves.toBe(receipt);

    expect(service.listBindings).toHaveBeenCalledWith(ALICE);
    expect(service.applyBinding).toHaveBeenCalledWith(ALICE, body);
  });
});
