import { ILike, type Repository } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import type { ExecutorService } from "../../executor/executor.service";
import type { SopService } from "../../sop/sop.service";
import type { TaskTemplateService } from "../../task-template/task-template.service";
import { UserRole } from "../../users/entities/user.entity";
import type { RunPreset } from "../entities/run-preset.entity";
import { RunPresetsService } from "../run-presets.service";

const owner: AuthUser = {
  id: 7,
  username: "alice",
  email: "",
  role: UserRole.USER,
  isActive: true,
};
const peer = { ...owner, id: 8, username: "bob" };
const target = { targetKind: "task_template", targetId: "t" } as const;
const sopDto = { targetKind: "sop" as const, targetId: "s", paramsSchema: [] };
const paramsSchema: RunPreset["paramsSchema"] = [
  { name: "count", label: "次数", type: "number", min: 1 },
  { name: "env", label: "环境", type: "text" },
];

function fixture() {
  const row: RunPreset = {
    id: "p",
    name: "deploy",
    description: null,
    ...target,
    paramsSchema,
    values: { count: 1, env: "dev" },
    visibility: "team",
    ownerUserId: owner.id,
    createdBy: "user:7",
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const repo: Partial<Repository<RunPreset>> = {
    findAndCount: jest.fn().mockResolvedValue([[row], 11]),
    findOne: jest.fn().mockResolvedValue(row),
    create: jest
      .fn()
      .mockImplementation((data: Partial<RunPreset>) => ({ ...row, ...data })),
    save: jest.fn().mockImplementation(async (data: RunPreset) => data),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn(),
  };
  const sop: Pick<SopService, "getSop" | "assign"> = {
    getSop: jest
      .fn()
      .mockResolvedValue({ id: "s", title: "guide", bodyMarkdown: "{{env}}" }),
    assign: jest.fn().mockResolvedValue({ id: "job" }),
  };
  const config = { args: ["{{env}}", { repeat: "{{count}}:{{env}}" }, true] };
  const templates: Pick<TaskTemplateService, "findOne" | "instantiate"> = {
    findOne: jest.fn().mockResolvedValue({ name: "default", config }),
    instantiate: jest.fn().mockResolvedValue({ id: "task" }),
  };
  const executors: Pick<ExecutorService, "findByAddress"> = {
    findByAddress: jest.fn().mockResolvedValue({ id: "worker" }),
  };
  const audit: Pick<AuditService, "log"> = { log: jest.fn() };
  const service = new RunPresetsService(
    repo as Repository<RunPreset>,
    sop as SopService,
    templates as TaskTemplateService,
    executors as ExecutorService,
    audit as AuditService,
  );
  return { service, row, repo, templates, sop, executors, audit };
}

describe("RunPresetsService", () => {
  it("同时收窄团队和本人两个查询分支，按页返回视图", async () => {
    const { service, repo } = fixture();
    const page = { page: 2, pageSize: 10 };
    const query = { ...target, keyword: " deploy ", ...page };
    const result = await service.list(peer, query);
    const filter = { ...target, name: ILike("%deploy%") };
    expect(repo.findAndCount).toHaveBeenCalledWith({
      where: [
        { visibility: "team", ...filter },
        { ownerUserId: peer.id, ...filter },
      ],
      skip: 10,
      take: 10,
      order: { createdAt: "DESC", id: "DESC" },
    });
    expect(result).toMatchObject({ total: 11, items: [{ id: "p" }] });
    expect(result.items[0]).not.toHaveProperty("createdBy");
    await service.list(owner, page);
    expect(jest.mocked(repo.findAndCount).mock.calls[1][0].where).toEqual([
      { visibility: "team" },
      { ownerUserId: 7 },
    ]);
  });

  it("私有预设对他人与缺失同为 404，属主仍可读", async () => {
    const { service, repo, row } = fixture();
    row.visibility = "private";
    jest.mocked(repo.findOne).mockResolvedValueOnce(null);
    const hidden = { status: 404, errorCode: "RUN_PRESET_NOT_FOUND" };
    await expect(service.detail(peer, "missing")).rejects.toMatchObject(hidden);
    await expect(service.detail(peer, row.id)).rejects.toMatchObject(hidden);
    expect((await service.detail(owner, row.id)).id).toBe(row.id);
  });

  it("团队成员不能改删共享预设", async () => {
    const { service, repo, audit } = fixture();
    const denied = { status: 403, errorCode: "RUN_PRESET_FORBIDDEN" };
    await expect(service.update(peer, "p", {})).rejects.toMatchObject(denied);
    await expect(service.remove(peer, "p")).rejects.toMatchObject(denied);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("保存归一化默认值和属主，审计失败不回滚创建", async () => {
    const { service, repo, audit } = fixture();
    jest.mocked(audit.log).mockRejectedValueOnce(new Error("offline"));
    const values = { count: "2", extra: true };
    const dto = { ...target, name: " test ", paramsSchema, values };
    const saved = await service.create(owner, dto);
    const normalized = {
      name: "test",
      values: { count: 2 },
      visibility: "private",
    };
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        ...normalized,
        ownerUserId: 7,
        createdBy: "user:7",
      }),
    );
    expect(saved).toMatchObject(normalized);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("按属主条件更新、重读并删除", async () => {
    const { service, repo, row } = fixture();
    const where = { id: "p", ownerUserId: 7 };
    const patch = {
      name: "next",
      description: "notes",
      paramsSchema,
      values: { count: 3 },
      visibility: "private",
    } as const;
    jest
      .mocked(repo.findOne)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ ...row, ...patch });
    const dto = { ...patch, name: " next ", values: { count: "3" } };
    expect(await service.update(owner, "p", dto)).toMatchObject(patch);
    expect(repo.update).toHaveBeenCalledWith(where, patch);
    await service.remove(owner, "p");
    expect(repo.delete).toHaveBeenCalledWith(where);
  });

  it("模式和取值错误均在写入或派发前返回字段信息", async () => {
    const { service, repo, templates, audit } = fixture();
    const dto = { ...target, name: "x", paramsSchema: [{}], values: {} };
    await expect(service.create(owner, dto)).rejects.toMatchObject({
      errorCode: "RUN_PRESET_SCHEMA_INVALID",
      params: { detail: expect.stringContaining("#1") },
    });
    await expect(
      service.runById(owner, "p", { values: { count: 0 } }),
    ).rejects.toMatchObject({
      errorCode: "RUN_PRESET_INVALID_PARAMS",
      params: { fieldErrors: { count: expect.stringContaining("次数") } },
    });
    expect(repo.save).not.toHaveBeenCalled();
    expect(templates.instantiate).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("从 SOP 正文和嵌套配置生成按首次出现排序的唯一字段", async () => {
    const { service } = fixture();
    const sop = await service.schemaTemplate("sop", "s");
    const task = await service.schemaTemplate("task_template", "t");
    expect(sop.paramsSchema[0]).toMatchObject({ name: "env", type: "text" });
    expect(task.paramsSchema.map((f) => f.name)).toEqual(["env", "count"]);
  });

  it("共享运行以调用者实例化，合并覆盖值不污染原预设", async () => {
    const { service, row, templates, audit } = fixture();
    await service.runById(peer, "p", { values: { count: "02" } });
    expect(templates.instantiate).toHaveBeenCalledWith(
      "t",
      { name: "deploy", args: ["dev", { repeat: "2:dev" }, true] },
      { id: 8 },
    );
    expect(row.values.count).toBe(1);
    expect(audit.log).toHaveBeenCalledWith({
      action: "run_preset.run",
      resource: "run_preset",
      resourceId: "p",
      detail: { ...target, resultKind: "task", resultId: "task" },
    });
  });

  it("临时触发用模板名兜底，不保存预设", async () => {
    const { service, repo, templates } = fixture();
    await service.runAdhoc(owner, { ...target, paramsSchema });
    expect(templates.instantiate).toHaveBeenCalledWith(
      "t",
      expect.objectContaining({ name: "default" }),
      { id: 7 },
    );
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("按地址解析 SOP 执行器，并传入指派人审计上下文", async () => {
    const { service, sop, executors } = fixture();
    const dto = { ...sopDto, executorAddress: "host" };
    const result = await service.runAdhoc(peer, dto);
    expect(executors.findByAddress).toHaveBeenCalledWith("host");
    expect(sop.assign).toHaveBeenCalledWith({
      sopId: "s",
      executorId: "worker",
      assignedBy: "user:8",
      audit: { userId: 8, username: "bob", ip: null },
    });
    expect(result).toEqual({ kind: "sop_assignment", id: "job" });
  });

  it("SOP 派发（POST /run-presets/run 与预设运行）透传规范化后的参数 values 至 sopService.assign (P0-2)", async () => {
    const { service, sop } = fixture();
    const adhocRes = await service.runAdhoc(peer, {
      targetKind: "sop",
      targetId: "s",
      paramsSchema: [{ name: "env", label: "环境", type: "text" }],
      values: { env: "prod" },
      executorId: "worker-1",
    });
    expect(adhocRes).toEqual({ kind: "sop_assignment", id: "job" });
    expect(sop.assign).toHaveBeenCalledWith({
      sopId: "s",
      executorId: "worker-1",
      assignedBy: "user:8",
      params: { env: "prod" },
      audit: { userId: 8, username: "bob", ip: null },
    });
  });

  it.each([undefined, "missing"])(
    "缺失执行器不指派或写成功审计：%s",
    async (executorAddress) => {
      const { service, sop, executors, audit } = fixture();
      jest.mocked(executors.findByAddress).mockResolvedValueOnce(null);
      await expect(
        service.runAdhoc(owner, { ...sopDto, executorAddress }),
      ).rejects.toMatchObject({ errorCode: "RUN_PRESET_RUN_REJECTED" });
      expect(sop.assign).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    },
  );
});
