import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSessionTitleController } from "../agent-session-title.controller";
import { SetSessionTitleDto } from "../dto/session-title.dto";

const user = { id: 1, username: "alice", role: UserRole.USER } as AuthUser;

describe("AgentSessionTitleController 路由与权限声明", () => {
  it("前缀 agent/session-title；GET/PATCH/POST regenerate 路径与方法正确", () => {
    const proto = AgentSessionTitleController.prototype;
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentSessionTitleController),
    ).toBe("agent/session-title");
    expect(Reflect.getMetadata(PATH_METADATA, proto.getTitle)).toBe(
      ":sessionId",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.getTitle)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.setUserTitle)).toBe(
      ":sessionId",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.setUserTitle)).toBe(
      RequestMethod.PATCH,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.regenerate)).toBe(
      ":sessionId/regenerate",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.regenerate)).toBe(
      RequestMethod.POST,
    );
  });

  it("class 级 JwtAuthGuard + RolesGuard，Roles(ADMIN, USER)", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AgentSessionTitleController,
    );
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
    expect(Reflect.getMetadata(ROLES_KEY, AgentSessionTitleController)).toEqual(
      [UserRole.ADMIN, UserRole.USER],
    );
  });

  it("三个 handler 均委托 service 并带 viewer", async () => {
    const view = {
      title: "标题",
      titleSource: "auto",
      titleGeneratedAt: null,
    };
    const titles = {
      getTitle: jest.fn().mockResolvedValue(view),
      setUserTitle: jest.fn().mockResolvedValue(view),
      regenerate: jest.fn().mockResolvedValue(view),
    };
    const controller = new AgentSessionTitleController(titles as never);

    await controller.getTitle("s-1", user);
    await controller.setUserTitle("s-1", { title: "标题" }, user);
    await controller.regenerate("s-1", user);

    expect(titles.getTitle).toHaveBeenCalledWith("s-1", user);
    expect(titles.setUserTitle).toHaveBeenCalledWith("s-1", "标题", user);
    expect(titles.regenerate).toHaveBeenCalledWith("s-1", user);
  });
});

describe("SetSessionTitleDto 校验", () => {
  it("合法标题通过", async () => {
    const dto = plainToInstance(SetSessionTitleDto, { title: " 新标题 " });
    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.title).toBe("新标题");
  });

  it("空/纯空白/缺失标题被拒", async () => {
    for (const raw of [{ title: "" }, { title: "   " }, {}]) {
      const dto = plainToInstance(SetSessionTitleDto, raw);
      const errors = await validate(dto);
      expect(errors.some((e) => e.property === "title")).toBe(true);
    }
  });

  it("超过 255 字被拒", async () => {
    const dto = plainToInstance(SetSessionTitleDto, {
      title: "字".repeat(256),
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === "title")).toBe(true);
  });
});
