import { Test } from "@nestjs/testing";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { AppClientsController } from "../app-clients.controller";
import { AppClientsService } from "../app-clients.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";

/**
 * 接入客户端控制器契约：整面 ADMIN + JWT，路由形状固定，明文 secret 只在
 * 创建响应里扁平回显（与 POST /api-keys 同形）。
 */

const ROW = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "jira-bridge",
  clientId: "acfc_" + "a".repeat(32),
  secretPrefix: "acfcs_bb",
  redirectUris: ["https://a.com/cb"],
  ownerUserId: 7,
  status: "active",
  createdBy: 7,
  revokedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const svcMock = () => ({
  list: jest.fn(async () => ({
    list: [ROW],
    items: [ROW],
    total: 1,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  })),
  create: jest.fn(async () => ({
    appClient: ROW,
    secret: "acfcs_" + "b".repeat(64),
  })),
  getById: jest.fn(async (id: string) => (id === "missing" ? null : ROW)),
  updateRedirectUris: jest.fn(async (id: string) =>
    id === "missing" ? null : ROW,
  ),
  revoke: jest.fn(async (id: string) => (id === "missing" ? null : ROW)),
});

const ADMIN = { id: 7, username: "root", role: "admin" } as any;
const REQ = { ip: "127.0.0.1" } as any;

describe("AppClientsController", () => {
  let controller: AppClientsController;
  let svc: ReturnType<typeof svcMock>;

  beforeEach(async () => {
    svc = svcMock();
    const moduleRef = await Test.createTestingModule({
      controllers: [AppClientsController],
      providers: [{ provide: AppClientsService, useValue: svc }],
    }).compile();
    controller = moduleRef.get(AppClientsController);
  });

  it("挂在 JwtAuthGuard 下（与全局守卫双保险）", () => {
    const found = ["guards", "self:guards", "__guards__"]
      .map((k) => Reflect.getMetadata(k, AppClientsController))
      .find((v) => Array.isArray(v));
    expect(found).toBeDefined();
    expect(found.flat()).toContain(JwtAuthGuard);
  });

  it("五个端点全部 @Roles(ADMIN)（注册接入方 = 定义平台对外身份）", () => {
    const proto = AppClientsController.prototype as any;
    for (const m of [
      "list",
      "create",
      "detail",
      "updateRedirectUris",
      "revoke",
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[m])).toEqual([
        UserRole.ADMIN,
      ]);
    }
  });

  it("路由形状：GET / , POST / , GET /:id , PATCH /:id/redirect-uris , POST /:id/revoke", () => {
    const proto = AppClientsController.prototype as any;
    const shape = (m: string) =>
      [
        Reflect.getMetadata(METHOD_METADATA, proto[m]),
        Reflect.getMetadata(PATH_METADATA, proto[m]),
      ] as const;
    expect(Reflect.getMetadata(PATH_METADATA, AppClientsController)).toBe(
      "app-clients",
    );
    expect(shape("list")).toEqual([RequestMethod.GET, "/"]);
    expect(shape("create")).toEqual([RequestMethod.POST, "/"]);
    expect(shape("detail")).toEqual([RequestMethod.GET, ":id"]);
    expect(shape("updateRedirectUris")).toEqual([
      RequestMethod.PATCH,
      ":id/redirect-uris",
    ]);
    expect(shape("revoke")).toEqual([RequestMethod.POST, ":id/revoke"]);
  });

  it("create：明文 secret 扁平展开进视图（不是嵌套），并透传 actor/owner", async () => {
    const res = (await controller.create(
      { name: "jira-bridge", redirectUris: ["https://a.com/cb"] } as any,
      ADMIN,
      REQ,
    )) as any;
    expect(res.secret).toMatch(/^acfcs_/);
    expect(res.id).toBe(ROW.id);
    expect(res.secretPrefix).toBe(ROW.secretPrefix);
    expect(svc.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "jira-bridge",
        ownerUserId: null,
        actor: expect.objectContaining({ userId: 7, ip: "127.0.0.1" }),
      }),
    );
  });

  it("detail：不存在 → APP_CLIENT_NOT_FOUND(404)", async () => {
    await expect(controller.detail("missing")).rejects.toMatchObject({
      errorCode: "APP_CLIENT_NOT_FOUND",
      status: 404,
    });
  });

  it("updateRedirectUris：不存在 → 404", async () => {
    await expect(
      controller.updateRedirectUris(
        "missing",
        { redirectUris: [] } as any,
        ADMIN,
        REQ,
      ),
    ).rejects.toMatchObject({ errorCode: "APP_CLIENT_NOT_FOUND" });
  });

  it("revoke：回执 { success, appClient }；不存在 → 404", async () => {
    await expect(controller.revoke(ROW.id, ADMIN, REQ)).resolves.toEqual({
      success: true,
      appClient: ROW,
    });
    await expect(
      controller.revoke("missing", ADMIN, REQ),
    ).rejects.toMatchObject({ errorCode: "APP_CLIENT_NOT_FOUND" });
  });

  it("list：透传分页与过滤参数（不吞参数、不改信封）", async () => {
    const res = (await controller.list({
      page: 2,
      pageSize: 10,
      status: "active",
      name: "jira",
    } as any)) as any;
    expect(svc.list).toHaveBeenCalledWith({
      page: 2,
      pageSize: 10,
      status: "active",
      name: "jira",
    });
    expect(res.totalPages).toBe(1);
  });
});
