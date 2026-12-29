/**
 * CORE-03：TaskTemplateService CRUD + 从模板实例化。
 * 用桩 repo（getRepositoryToken）与桩 TaskService 隔离 DB / 队列依赖。
 */
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { TaskTemplateService } from "../task-template.service";
import { TaskTemplate } from "../entities/task-template.entity";
import { TaskService } from "../../task/task.service";
import { Task } from "../../task/entities/task.entity";
import { OFFICIAL_TASK_TEMPLATES } from "../task-template.constants";
import { UserRole } from "../../users/entities/user.entity";

const makeRepo = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  create: jest.fn((d) => ({ id: "tpl-1", ...d })),
  save: jest.fn((e) => Promise.resolve(e)),
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
});

// A2：Task repo 桩——默认「无同名任务」。
const makeTaskRepo = () => ({
  findOne: jest.fn().mockResolvedValue(null),
});

const official = (over: Partial<TaskTemplate> = {}): TaskTemplate => {
  const seed = OFFICIAL_TASK_TEMPLATES[0];
  return {
    id: "official-1",
    key: seed.key,
    name: seed.name,
    description: seed.description,
    category: seed.category,
    config: seed.config,
    isOfficial: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as TaskTemplate;
};

describe("TaskTemplateService (CORE-03)", () => {
  let svc: TaskTemplateService;
  let repo: ReturnType<typeof makeRepo>;
  let taskRepo: ReturnType<typeof makeTaskRepo>;
  let taskService: { create: jest.Mock };

  beforeEach(async () => {
    repo = makeRepo();
    taskRepo = makeTaskRepo();
    taskService = {
      create: jest.fn((dto) => Promise.resolve({ id: "task-1", ...dto })),
    };
    const module = await Test.createTestingModule({
      providers: [
        TaskTemplateService,
        { provide: getRepositoryToken(TaskTemplate), useValue: repo },
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: TaskService, useValue: taskService },
      ],
    }).compile();
    svc = module.get(TaskTemplateService);
  });

  it("findAll 透传 repo.find（官方在前由 order 决定）", async () => {
    const list = [official()];
    repo.find.mockResolvedValue(list);
    await expect(svc.findAll()).resolves.toBe(list);
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        order: { isOfficial: "DESC", createdAt: "DESC" },
      }),
    );
  });

  it("create 合法自定义模板：isOfficial 恒 false、落库", async () => {
    repo.findOne.mockResolvedValue(null); // key 未占用
    const created = await svc.create({
      name: "My Sync",
      description: "custom",
      category: "同步",
      config: {
        triggerType: "fixed_rate",
        fixedRate: 120,
        runtime: "python",
        entrypoint: "s.py",
      },
    });
    expect(repo.save).toHaveBeenCalled();
    expect(
      (repo.create.mock.calls[0][0] as { isOfficial: boolean }).isOfficial,
    ).toBe(false);
    expect(created.config.triggerType).toBe("fixed_rate");
  });

  it("create 缺省 key 时由 name 规整生成", async () => {
    repo.findOne.mockResolvedValue(null);
    await svc.create({
      name: "Nightly Rebuild",
      config: { triggerType: "manual", runtime: "node", entrypoint: "b.js" },
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ key: "nightly-rebuild" }),
    );
  });

  it("create 脏 config（白名单外字段）被拒且不落库", async () => {
    await expect(
      svc.create({
        name: "bad",
        config: {
          triggerType: "manual",
          runtime: "node",
          entrypoint: "x.js",
          bogus: 1,
        },
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("create key 冲突返回 409", async () => {
    repo.findOne.mockResolvedValue(official());
    await expect(
      svc.create({
        key: "scheduled_backup",
        name: "dup",
        config: { triggerType: "manual", runtime: "node", entrypoint: "x.js" },
      }),
    ).rejects.toThrow(ConflictException);
  });

  it("findOne 不存在 → 404", async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(svc.findOne("nope")).rejects.toThrow(NotFoundException);
  });

  it("remove 官方模板被拒 403", async () => {
    repo.findOne.mockResolvedValue(official());
    await expect(
      svc.remove("official-1", {
        id: 1,
        username: "alice",
        role: UserRole.USER,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("remove 自定义模板删除（属主放行）", async () => {
    repo.findOne.mockResolvedValue(
      official({
        id: "c-1",
        key: "mine",
        isOfficial: false,
        createdBy: "alice",
      }),
    );
    // R39-A1：createdBy 是裸 username = 历史行形态，仍按 username 放行（兼容路径）。
    await svc.remove("c-1", { id: 1, username: "alice", role: UserRole.USER });
    expect(repo.delete).toHaveBeenCalledWith({ id: "c-1" });
  });

  // E-P2-S1 归属矩阵
  it("remove：非属主非 ADMIN 删除 → 403", async () => {
    repo.findOne.mockResolvedValue(
      official({
        id: "c-1",
        key: "mine",
        isOfficial: false,
        createdBy: "alice",
      }),
    );
    await expect(
      svc.remove("c-1", { id: 2, username: "mallory", role: UserRole.USER }),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("remove：ADMIN 可删他人模板 → 放行", async () => {
    repo.findOne.mockResolvedValue(
      official({
        id: "c-1",
        key: "mine",
        isOfficial: false,
        createdBy: "alice",
      }),
    );
    await svc.remove("c-1", { id: 99, username: "root", role: UserRole.ADMIN });
    expect(repo.delete).toHaveBeenCalledWith({ id: "c-1" });
  });

  it("remove：createdBy=NULL 历史行仅 ADMIN 可删（普通用户 403）", async () => {
    repo.findOne.mockResolvedValue(
      official({
        id: "legacy",
        key: "legacy",
        isOfficial: false,
        createdBy: null,
      }),
    );
    await expect(
      svc.remove("legacy", { id: 1, username: "alice", role: UserRole.USER }),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it("remove：createdBy=NULL 历史行 ADMIN 可删 → 放行", async () => {
    repo.findOne.mockResolvedValue(
      official({
        id: "legacy",
        key: "legacy",
        isOfficial: false,
        createdBy: null,
      }),
    );
    await svc.remove("legacy", {
      id: 99,
      username: "root",
      role: UserRole.ADMIN,
    });
    expect(repo.delete).toHaveBeenCalledWith({ id: "legacy" });
  });

  // R39-A1：属主键必须是 `user:<id>|<username>`（id 权威），不再是裸 username。
  it("create：createdBy 落成属主键 user:<id>|<username>", async () => {
    repo.findOne.mockResolvedValue(null);
    await svc.create(
      {
        name: "Owned",
        config: { triggerType: "manual", runtime: "node", entrypoint: "x.js" },
      },
      { id: 42, username: "alice" },
    );
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: "user:42|alice" }),
    );
  });

  it("create：不传创建者 → createdBy=null（历史行语义，仅 ADMIN 可删）", async () => {
    repo.findOne.mockResolvedValue(null);
    await svc.create({
      name: "anon",
      config: { triggerType: "manual", runtime: "node", entrypoint: "x.js" },
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: null }),
    );
  });

  it("instantiate：模板 config 作默认、显式覆盖胜出、复用 TaskService.create", async () => {
    repo.findOne.mockResolvedValue(official());
    const task = await svc.instantiate("official-1", {
      name: "prod-backup",
      timeoutSeconds: 120, // 覆盖模板 3600
    });
    expect(taskService.create).toHaveBeenCalledTimes(1);
    const passed = taskService.create.mock.calls[0][0];
    expect(passed.name).toBe("prod-backup");
    expect(passed.timeoutSeconds).toBe(120); // 显式覆盖
    expect(passed.cronExpression).toBe("0 2 * * *"); // 模板默认
    expect(passed.triggerType).toBe("cron");
    expect(task.id).toBe("task-1");
  });

  it("instantiate 缺 name → 400（不建任务）", async () => {
    repo.findOne.mockResolvedValue(official());
    await expect(
      svc.instantiate("official-1", { timeoutSeconds: 60 }),
    ).rejects.toThrow(BadRequestException);
    expect(taskService.create).not.toHaveBeenCalled();
  });

  it("instantiate 剥离 body 内 templateId 防越权", async () => {
    repo.findOne.mockResolvedValue(official());
    await svc.instantiate("official-1", {
      name: "ok",
      templateId: "someone-else-template",
    });
    const passed = taskService.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(passed.templateId).toBeUndefined();
  });

  it("instantiate 模板不存在 → 404（不建任务）", async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(svc.instantiate("ghost", { name: "x" })).rejects.toThrow(
      NotFoundException,
    );
    expect(taskService.create).not.toHaveBeenCalled();
  });

  // A1（第二轮审计）：实例化必须透传请求方 → ownerUserId 落到创建者，
  // 否则非 ADMIN 创建者对自己刚建的任务写面 403。
  it("instantiate 透传 user 给 TaskService.create（owner 落创建者）", async () => {
    repo.findOne.mockResolvedValue(official());
    const alice = { id: 42, username: "alice", role: UserRole.USER };
    await svc.instantiate("official-1", { name: "mine" }, alice);
    expect(taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "mine" }),
      alice,
    );
  });

  it("instantiate 不传 user 保持旧行为（create 收 undefined）", async () => {
    repo.findOne.mockResolvedValue(official());
    await svc.instantiate("official-1", { name: "anon" });
    expect(taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "anon" }),
      undefined,
    );
  });

  // A2（第二轮审计）：name 无唯一约束，连续实例化会产出同构任务 → 409 防重。
  it("instantiate 同名任务已存在 → 409（错误信息含任务名，不建任务）", async () => {
    repo.findOne.mockResolvedValue(official());
    taskRepo.findOne.mockResolvedValue({ id: "dup-1", name: "prod-backup" });
    await expect(
      svc.instantiate("official-1", { name: "prod-backup" }),
    ).rejects.toThrow(/prod-backup/);
    await expect(
      svc.instantiate("official-1", { name: "prod-backup" }),
    ).rejects.toThrow(ConflictException);
    expect(taskService.create).not.toHaveBeenCalled();
  });

  it("instantiate 同名查重按合并后 payload 的 name 发起", async () => {
    repo.findOne.mockResolvedValue(official());
    taskRepo.findOne.mockResolvedValue({ id: "dup-1", name: "prod-backup" });
    await expect(
      svc.instantiate("official-1", {
        name: "prod-backup",
        timeoutSeconds: 120,
      }),
    ).rejects.toThrow(ConflictException);
    // 查重查询确实按合并后的任务名发起
    expect(taskRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: "prod-backup" } }),
    );
  });
});

describe("TaskTemplateService.update（P1-5 模板编辑闭环）", () => {
  const owner = { id: 42, username: "alice", role: UserRole.USER };
  let svc: TaskTemplateService;
  let repo: ReturnType<typeof makeRepo>;

  beforeEach(async () => {
    repo = makeRepo();
    const module = await Test.createTestingModule({
      providers: [
        TaskTemplateService,
        { provide: getRepositoryToken(TaskTemplate), useValue: repo },
        { provide: getRepositoryToken(Task), useValue: makeTaskRepo() },
        { provide: TaskService, useValue: { create: jest.fn() } },
      ],
    }).compile();
    svc = module.get(TaskTemplateService);
  });

  const owned = (over: Partial<TaskTemplate> = {}): TaskTemplate =>
    official({
      id: "c-1",
      key: "mine",
      isOfficial: false,
      createdBy: "user:42|alice",
      ...over,
    });

  it("属主更新名称/说明/分类/config：落库且 key/isOfficial/createdBy 不变", async () => {
    const tpl = owned();
    repo.findOne.mockResolvedValue(tpl);
    repo.save.mockImplementation(async (e) => e);

    const updated = await svc.update(
      "c-1",
      {
        name: "重命名后",
        description: "  新说明  ",
        category: "巡检",
        config: {
          triggerType: "manual",
          runtime: "python",
          entrypoint: "m.py",
        },
      },
      owner,
    );

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(updated.name).toBe("重命名后");
    expect(updated.description).toBe("新说明");
    expect(updated.category).toBe("巡检");
    expect(updated.config.entrypoint).toBe("m.py");
    // 不可变字段保持原值
    expect(updated.key).toBe("mine");
    expect(updated.isOfficial).toBe(false);
    expect(updated.createdBy).toBe("user:42|alice");
  });

  it("局部更新：只改 name 时 config / description 保持原值", async () => {
    const tpl = owned({
      description: "旧说明",
      config: { triggerType: "manual", runtime: "node", entrypoint: "old.js" },
    });
    repo.findOne.mockResolvedValue(tpl);
    repo.save.mockImplementation(async (e) => e);

    const updated = await svc.update("c-1", { name: "只改名" }, owner);

    expect(updated.name).toBe("只改名");
    expect(updated.description).toBe("旧说明");
    expect(updated.config.entrypoint).toBe("old.js");
  });

  it("整体替换业务 config，只保留原行的清单声明", async () => {
    const skillManifest = {
      version: "2.4.1",
      capabilities: ["filesystem"],
      params: { outDir: { type: "string", default: "reports" } },
      entrypoints: ["docs/example.txt"],
    };
    const tpl = owned({
      config: {
        triggerType: "fixed_rate",
        fixedRate: 60,
        params: { oldValue: 1 },
        metadata: { skillManifest, oldSibling: true },
      },
    });
    const config = { triggerType: "manual", params: { newValue: 2 } };
    const replacement = { ...config, metadata: { skillManifest } };
    repo.findOne.mockResolvedValue(tpl);

    const updated = await svc.update("c-1", { config }, owner);

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ config: replacement }),
    );
    expect(updated.config).toStrictEqual(replacement);
    expect(config).toStrictEqual({
      triggerType: "manual",
      params: { newValue: 2 },
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["没有 marker", { metadata: { oldSibling: true } }],
    [
      "metadata 继承自原型",
      Object.setPrototypeOf({}, { metadata: { skillManifest: {} } }),
    ],
    [
      "marker 继承自原型",
      { metadata: Object.setPrototypeOf({}, { skillManifest: {} }) },
    ],
    ["metadata 是数组", { metadata: [{ skillManifest: {} }] }],
    ["marker 是数组", { metadata: { skillManifest: [] } }],
    ["marker 是 null", { metadata: { skillManifest: null } }],
    ["marker 是标量", { metadata: { skillManifest: "legacy" } }],
    ["marker 不是普通对象", { metadata: { skillManifest: new Date(0) } }],
  ])("%s：仍整体替换为提交的业务 config", async (_label, oldFields) => {
    const oldConfig = Object.assign(oldFields, { triggerType: "manual" });
    repo.findOne.mockResolvedValue(owned({ config: oldConfig }));
    const config = { triggerType: "manual", entrypoint: "new.js" };

    expect((await svc.update("c-1", { config }, owner)).config).toBe(config);
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("拒绝请求携带 metadata.skillManifest，即使与原行声明一致", async () => {
    const config = {
      triggerType: "manual",
      metadata: { skillManifest: { version: "1.0.0" } },
    };
    const tpl = owned({ config });
    repo.findOne.mockResolvedValue(tpl);

    await expect(
      svc.update("c-1", { config, description: "不应更新" }, owner),
    ).rejects.toMatchObject({
      errorCode: "TASK_TEMPLATE_CONFIG_INVALID",
      params: { detail: "metadata: property metadata should not exist" },
    });
    expect(repo.save).not.toHaveBeenCalled();
    expect(tpl.config).toBe(config);
    expect(tpl.description).not.toBe("不应更新");
  });

  it("description / category 传 null → 清空", async () => {
    const tpl = owned({ description: "x", category: "y" });
    repo.findOne.mockResolvedValue(tpl);
    repo.save.mockImplementation(async (e) => e);

    const updated = await svc.update(
      "c-1",
      { description: null, category: null },
      owner,
    );

    expect(updated.description).toBeNull();
    expect(updated.category).toBeNull();
  });

  it("脏 config（白名单外字段）被拒且不落库", async () => {
    repo.findOne.mockResolvedValue(owned());
    await expect(
      svc.update(
        "c-1",
        {
          config: {
            triggerType: "manual",
            runtime: "node",
            entrypoint: "x.js",
            bogus: 1,
          },
        },
        owner,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("官方模板更新 → 403（与删除同闸门）", async () => {
    repo.findOne.mockResolvedValue(official());
    await expect(
      svc.update("official-1", { name: "x" }, owner),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("非属主非 ADMIN 更新 → 403", async () => {
    repo.findOne.mockResolvedValue(owned());
    await expect(
      svc.update(
        "c-1",
        { name: "x" },
        { id: 2, username: "mallory", role: UserRole.USER },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("createdBy=NULL 历史行：普通用户 403，ADMIN 放行", async () => {
    repo.findOne.mockResolvedValue(owned({ createdBy: null }));
    await expect(
      svc.update(
        "legacy",
        { name: "x" },
        { id: 1, username: "alice", role: UserRole.USER },
      ),
    ).rejects.toThrow(ForbiddenException);

    repo.findOne.mockResolvedValue(owned({ createdBy: null }));
    repo.save.mockImplementation(async (e) => e);
    await svc.update(
      "legacy",
      { name: "admin 改名" },
      { id: 99, username: "root", role: UserRole.ADMIN },
    );
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("ADMIN 可改他人自定义模板", async () => {
    repo.findOne.mockResolvedValue(owned());
    repo.save.mockImplementation(async (e) => e);
    await svc.update(
      "c-1",
      { name: "admin 调整" },
      { id: 99, username: "root", role: UserRole.ADMIN },
    );
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("模板不存在 → 404（不写库）", async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(svc.update("ghost", { name: "x" }, owner)).rejects.toThrow(
      NotFoundException,
    );
    expect(repo.save).not.toHaveBeenCalled();
  });
});
