/**
 * R355 · MemoryController 升格端点单测（第 2 级：内存替身）。
 *
 * 断言五个新端点的委托参数与响应投影，尤其是：
 * 团队行 promotedFrom 不丢、管理行 join 字段不丢、理由/decisionNote 从 body 透传。
 */
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { MemoryPromotionController } from "../memory-promotion.controller";
import type { MemoryPromotionService } from "../memory-promotion.service";
import type { MemoryService } from "../memory.service";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";

const ADMIN = { id: 1, username: "admin", role: "admin" } as AuthUser;
const USER = { id: 7, username: "alice", role: "user" } as AuthUser;
const CREATED = new Date("2026-12-11T00:00:00Z");

function makeController() {
  const memoryService = {
    listTeam: jest.fn(),
    listPrivate: jest.fn(),
    searchPrivate: jest.fn(),
    rememberPrivate: jest.fn(),
    deletePrivate: jest.fn(),
  };
  const promotionService = {
    requestPromotion: jest.fn(),
    listPromotions: jest.fn(),
    approve: jest.fn(),
    reject: jest.fn(),
  };
  const controller = new MemoryPromotionController(
    memoryService as unknown as MemoryService,
    promotionService as unknown as MemoryPromotionService,
  );
  return { controller, memoryService, promotionService };
}

describe("MemoryController · 团队记忆升格", () => {
  it("POST promote：body.reason 与 JWT 用户透传，返回 request row", async () => {
    const { controller, promotionService } = makeController();
    promotionService.requestPromotion.mockResolvedValue({
      id: "req-1",
      memoryId: "mem-1",
      employeeId: "emp-1",
      requesterUserId: 7,
      teamId: DEFAULT_PROJECT_ID,
      status: "pending",
      reason: "理由",
      decisionNote: null,
      decidedAt: null,
      decidedBy: null,
      promotedMemoryId: null,
      createdAt: CREATED,
      updatedAt: CREATED,
    });
    const result = await controller.promote(
      "emp-1",
      "mem-1",
      { reason: "理由" },
      USER,
    );
    expect(promotionService.requestPromotion).toHaveBeenCalledWith(
      "emp-1",
      "mem-1",
      USER,
      "理由",
    );
    expect(result).toMatchObject({
      id: "req-1",
      status: "pending",
      requesterUserId: 7,
    });
  });

  it("GET team：ADMIN 标志来自 JWT，响应含 promotedFrom", async () => {
    const { controller, memoryService } = makeController();
    memoryService.listTeam.mockResolvedValue({
      data: [
        {
          id: "team-1",
          employeeId: "emp-1",
          scope: "team",
          content: "共享事实",
          sensitivity: "internal",
          createdAt: CREATED,
          promotedFrom: "mem-1",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const result = await controller.listTeam(
      "emp-1",
      { page: 1, pageSize: 20 },
      ADMIN,
    );
    expect(memoryService.listTeam).toHaveBeenCalledWith(
      "emp-1",
      1,
      true,
      1,
      20,
    );
    expect(result.data[0]).toEqual({
      id: "team-1",
      employeeId: "emp-1",
      scope: "team",
      content: "共享事实",
      sensitivity: "internal",
      createdAt: CREATED,
      promotedFrom: "mem-1",
    });
  });

  it("GET team：普通用户走 grant 分支（isAdmin=false）", async () => {
    const { controller, memoryService } = makeController();
    memoryService.listTeam.mockResolvedValue({
      data: [],
      total: 0,
      page: 2,
      pageSize: 10,
    });
    await controller.listTeam("emp-1", { page: 2, pageSize: 10 }, USER);
    expect(memoryService.listTeam).toHaveBeenCalledWith(
      "emp-1",
      7,
      false,
      2,
      10,
    );
  });

  it("GET admin list：status 透传，join 字段进入响应行", async () => {
    const { controller, promotionService } = makeController();
    promotionService.listPromotions.mockResolvedValue({
      data: [
        {
          id: "req-1",
          memoryId: "mem-1",
          employeeId: "emp-1",
          requesterUserId: 7,
          teamId: DEFAULT_PROJECT_ID,
          status: "pending",
          reason: "理由",
          decisionNote: null,
          decidedAt: null,
          decidedBy: null,
          promotedMemoryId: null,
          createdAt: CREATED,
          updatedAt: CREATED,
          requesterUsername: "alice",
          memoryContent: "私人正文",
          memorySensitivity: "internal",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const result = await controller.listPromotions("emp-1", {
      page: 1,
      pageSize: 20,
      status: "pending",
    });
    expect(promotionService.listPromotions).toHaveBeenCalledWith(
      "emp-1",
      "pending",
      1,
      20,
    );
    expect(result.data[0]).toMatchObject({
      requesterUsername: "alice",
      memoryContent: "私人正文",
      memorySensitivity: "internal",
    });
  });

  it("POST approve/reject：decisionNote 与 ADMIN 身份透传", async () => {
    const { controller, promotionService } = makeController();
    promotionService.approve.mockResolvedValue({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    promotionService.reject.mockResolvedValue({
      requestId: "req-2",
      status: "rejected",
    });
    await expect(
      controller.approve("emp-1", "req-1", { decisionNote: "同意" }, ADMIN),
    ).resolves.toEqual({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    expect(promotionService.approve).toHaveBeenCalledWith(
      "emp-1",
      "req-1",
      ADMIN,
      "同意",
    );
    await expect(
      controller.reject("emp-1", "req-2", { decisionNote: "拒绝" }, ADMIN),
    ).resolves.toEqual({ requestId: "req-2", status: "rejected" });
    expect(promotionService.reject).toHaveBeenCalledWith(
      "emp-1",
      "req-2",
      ADMIN,
      "拒绝",
    );
  });
});
