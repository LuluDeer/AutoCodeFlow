/**
 * A10（R37, P2）：task-template 的 API Key 主体归一与损坏属主键 fail-closed。
 *
 * 根因：`ApiKeyUser` 只有 `userId`，controller 原样透传 `user.id/username/role`
 * ⇒ `createdBy="user:undefined|"` 孤儿模板，同名用户可借 legacy 分支接管。
 *
 * 本档断言：
 *  - controller 归一 API Key → `userId`；审计用户名 `api-key:<prefix>`；
 *  - service 落正确属主键，API Key 主体可自管，他人不可；
 *  - `buildTemplateOwnerKey` / `isTemplateOwner` 对非有限 id fail-closed；
 *  - `user:undefined|` 损坏行不可被注册同名用户借 legacy 分支接管。
 */
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { BadRequestException, ForbiddenException } from "@nestjs/common";

import { TaskTemplateController } from "../task-template.controller";
import { TaskTemplateService } from "../task-template.service";
import { TaskTemplate } from "../entities/task-template.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskService } from "../../task/task.service";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import type { ApiKeyScope } from "../../api-keys/entities/api-key.entity";
import type {
  ApiKeyUser,
  RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { buildTemplateOwnerKey, isTemplateOwner } from "../task-template.util";

const VALID_CONFIG = {
  triggerType: "manual",
  runtime: "node",
  entrypoint: "x.js",
};

type Any = Record<string, any>;

const apiKey = (over: Partial<ApiKeyUser> = {}): ApiKeyUser => ({
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_live_abc",
  apiKeyId: 3,
  scope: "manage" as ApiKeyScope,
  ...over,
});

async function makeHarness() {
  const store = new Map<string, TaskTemplate>();
  let seq = 0;
  const repo = {
    find: jest.fn(async () => Array.from(store.values())),
    findOne: jest.fn(async (opts: Any) => {
      const where: Any = opts?.where ?? {};
      if (where.id) return store.get(where.id) ?? null;
      if (where.key) {
        for (const row of store.values()) if (row.key === where.key) return row;
      }
      return null;
    }),
    create: jest.fn(
      (d: Any) => ({ id: `tpl-${++seq}`, ...d }) as unknown as TaskTemplate,
    ),
    save: jest.fn(async (e: TaskTemplate) => {
      store.set(e.id, e);
      return e;
    }),
    delete: jest.fn(async (crit: Any) => {
      store.delete(crit.id);
      return { affected: 1 };
    }),
  };
  const taskService = {
    create: jest.fn(async (dto: Any) => ({ id: "t1", ...dto })),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const moduleRef = await Test.createTestingModule({
    providers: [
      TaskTemplateService,
      { provide: getRepositoryToken(TaskTemplate), useValue: repo },
      { provide: getRepositoryToken(Task), useValue: { findOne: jest.fn() } },
      { provide: TaskService, useValue: taskService },
    ],
  }).compile();
  const svc = moduleRef.get(TaskTemplateService);
  const controller = new TaskTemplateController(
    svc,
    audit as unknown as AuditService,
  );
  return { controller, svc, repo, taskService, audit, store };
}

describe("A10 · 属主键对非有限 id fail-closed", () => {
  it("buildTemplateOwnerKey 拒绝 undefined/NaN/0/负数 id", () => {
    for (const bad of [undefined, null, NaN, 0, -1, 1.5, "42"]) {
      expect(() =>
        buildTemplateOwnerKey({ id: bad as never, username: "alice" }),
      ).toThrow(BadRequestException);
    }
    expect(buildTemplateOwnerKey({ id: 42, username: "alice" })).toBe(
      "user:42|alice",
    );
  });

  it("user:undefined| 损坏行不可被同名用户借 legacy 分支接管", () => {
    const attacker = { id: 7, username: "user:undefined|" };
    expect(isTemplateOwner("user:undefined|", attacker)).toBe(false);
    expect(
      isTemplateOwner("user:undefined|", {
        id: undefined as never,
        username: "user:undefined|",
      }),
    ).toBe(false);
    // 正常 legacy 行仍按 username 兼容
    expect(isTemplateOwner("alice", { id: 7, username: "alice" })).toBe(true);
  });
});

describe("A10 · controller 主体归一", () => {
  it("API Key 创建模板 → createdBy 落 user:<userId>|api-key:<prefix>，可自管", async () => {
    const h = await makeHarness();
    const key = apiKey();
    const created = await h.controller.create(
      { name: "CI Template", config: { ...VALID_CONFIG } },
      key,
    );
    expect(created.createdBy).toBe("user:42|api-key:acf_live_abc");
    // 同一 Key 的 userId 可自管
    await h.controller.remove(created.id, key);
    expect(h.store.has(created.id)).toBe(false);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "api-key:acf_live_abc",
        action: "task_template.delete",
      }),
    );
  });

  it("其他用户（含注册名 user:undefined| 的账号）不能接管/删除 API Key 模板或损坏行", async () => {
    const h = await makeHarness();
    const created = await h.controller.create(
      { name: "CI Template", config: { ...VALID_CONFIG } },
      apiKey(),
    );
    const attacker = {
      id: 99,
      username: "user:undefined|",
      role: UserRole.USER,
    } as RequestUser;
    await expect(h.controller.remove(created.id, attacker)).rejects.toThrow(
      ForbiddenException,
    );
    expect(h.store.has(created.id)).toBe(true);

    const orphan = {
      id: "orphan-1",
      key: "orphan",
      name: "orphan",
      config: { ...VALID_CONFIG },
      isOfficial: false,
      createdBy: "user:undefined|",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as TaskTemplate;
    h.store.set(orphan.id, orphan);
    await expect(h.controller.remove(orphan.id, attacker)).rejects.toThrow(
      ForbiddenException,
    );
    expect(h.store.has(orphan.id)).toBe(true);
  });

  it("instantiate 传 userId 归一后的 id，避免实例化任务无主", async () => {
    const h = await makeHarness();
    const created = await h.controller.create(
      { name: "CI Template", config: { ...VALID_CONFIG } },
      apiKey(),
    );
    await h.controller.instantiate(created.id, { name: "job-1" }, apiKey());
    expect(h.taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "job-1" }),
      { id: 42 },
    );
  });

  it("API Key 的 userId 非法 → 400 fail-closed，零写入", async () => {
    const h = await makeHarness();
    await expect(async () =>
      h.controller.create(
        { name: "Broken", config: { ...VALID_CONFIG } },
        apiKey({ userId: undefined as never }),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.repo.save).not.toHaveBeenCalled();
  });
});
