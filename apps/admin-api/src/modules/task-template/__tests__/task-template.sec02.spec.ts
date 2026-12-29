/**
 * A7（R37, P1）：task-template 明文 secrets 的写入拒绝与读面收口。
 *
 * 根因：`CreateTaskDto.secrets` 是合法字段，模板域此前只做 CreateTaskDto 校验
 * 就原样落 JSONB，且 list/one 对全站已认证主体回传 ⇒ SEC-02 绕过。
 *
 * 本档断言：
 *  - 三条写路径（create / importManifest / update）含 secrets 或 /secret/i 键 → 400 且零写入；
 *  - 存量带 secrets 的 config 在读取、实例化和更新响应中不泄漏明文；
 *  - 实例化请求体显式携带 secrets 仍可走任务域加密路径（不误伤正常任务凭据）。
 */
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { BadRequestException } from "@nestjs/common";

import { TaskTemplateService } from "../task-template.service";
import { TaskTemplate } from "../entities/task-template.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskService } from "../../task/task.service";
import { UserRole } from "../../users/entities/user.entity";
import { assertValidTaskTemplateConfig } from "../task-template.util";

const VALID_CONFIG = {
  triggerType: "manual",
  runtime: "node",
  entrypoint: "x.js",
};

const VALID_MANIFEST = {
  name: "sec02_manifest",
  version: "1.0.0",
  description: "secret-free manifest",
  capabilities: [],
  params: {},
  entrypoints: [],
};

type Any = Record<string, any>;

async function makeService() {
  const store = new Map<string, TaskTemplate>();
  let seq = 0;
  const repo = {
    find: jest.fn(async () => Array.from(store.values())),
    findOne: jest.fn(async (opts: Any) => {
      const where: Any = opts?.where ?? {};
      if (where.id) return store.get(where.id) ?? null;
      if (where.key) {
        for (const row of store.values()) {
          if (row.key === where.key) return row;
        }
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
  const taskRepo = { findOne: jest.fn(async () => null) };
  const taskService = {
    create: jest.fn(async (dto: Any) => ({ id: "t1", ...dto })),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      TaskTemplateService,
      { provide: getRepositoryToken(TaskTemplate), useValue: repo },
      { provide: getRepositoryToken(Task), useValue: taskRepo },
      { provide: TaskService, useValue: taskService },
    ],
  }).compile();
  return {
    svc: moduleRef.get(TaskTemplateService),
    repo,
    taskService,
    store,
    seed(row: Partial<TaskTemplate>) {
      const full = {
        id: "legacy-secret-1",
        key: "legacy_secret",
        name: "legacy",
        description: null,
        category: null,
        config: { ...VALID_CONFIG },
        isOfficial: false,
        createdBy: "user:1|alice",
        createdAt: new Date(),
        updatedAt: new Date(),
        ...row,
      } as unknown as TaskTemplate;
      store.set(full.id, full);
      return full;
    },
  };
}

const alice = { id: 1, username: "alice", role: UserRole.USER };

describe("A7 · 模板 config 拒绝 secret 形态键", () => {
  it("assertValidTaskTemplateConfig 拒绝顶层 secrets 与嵌套 /secret/i 键", async () => {
    const top = assertValidTaskTemplateConfig({
      ...VALID_CONFIG,
      secrets: { API_TOKEN: "sk-live-xxx" },
    });
    await expect(top).rejects.toThrow(BadRequestException);
    await expect(top).rejects.toMatchObject({
      errorCode: "TASK_TEMPLATE_CONFIG_INVALID",
    });

    const nested = assertValidTaskTemplateConfig({
      ...VALID_CONFIG,
      params: { webhookSecret: "whsec-123" },
    });
    await expect(nested).rejects.toThrow(BadRequestException);
    await expect(nested).rejects.toMatchObject({
      errorCode: "TASK_TEMPLATE_CONFIG_INVALID",
    });
  });

  it("create 含 secrets → 400 且零落库", async () => {
    const h = await makeService();
    await expect(
      h.svc.create(
        {
          name: "Sync",
          config: { ...VALID_CONFIG, secrets: { API_TOKEN: "sk-live-xxx" } },
        },
        alice,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.repo.save).not.toHaveBeenCalled();
    expect(h.store.size).toBe(0);
  });

  it("importManifest 的显式 config 含 secrets → 400 且零落库", async () => {
    const h = await makeService();
    await expect(
      h.svc.importManifest(
        {
          ...VALID_MANIFEST,
          config: { ...VALID_CONFIG, secrets: { DB_PASSWORD: "p@ss" } },
        },
        alice,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.repo.save).not.toHaveBeenCalled();
    expect(h.store.size).toBe(0);
  });

  it("update 传入 secrets → 400 且零写入（旧 config 保持不变）", async () => {
    const h = await makeService();
    const tpl = h.seed({ config: { ...VALID_CONFIG } });
    await expect(
      h.svc.update(
        tpl.id,
        { config: { ...VALID_CONFIG, secrets: { API_TOKEN: "sk-live-xxx" } } },
        alice,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(h.repo.save).not.toHaveBeenCalled();
    expect(h.store.get(tpl.id)?.config).toEqual(VALID_CONFIG);
  });
});

describe("A7 · 存量明文 config 的读面与实例化收口", () => {
  const LEGACY_CONFIG = {
    ...VALID_CONFIG,
    secrets: { API_TOKEN: "sk-live-legacy" },
    params: { clientSecret: "nested-legacy", keep: "ok" },
  };

  it("findAll / findOne / getTemplateConfig 均剔除 secret 键，不回传明文", async () => {
    const h = await makeService();
    const tpl = h.seed({ config: LEGACY_CONFIG });
    const [listed] = await h.svc.findAll();
    const one = await h.svc.findOne(tpl.id);
    const cfg = await h.svc.getTemplateConfig(tpl.id);

    for (const config of [listed.config, one.config, cfg]) {
      expect(config).not.toHaveProperty("secrets");
      expect((config as Any).params).toEqual({ keep: "ok" });
      expect(JSON.stringify(config)).not.toContain("sk-live-legacy");
      expect(JSON.stringify(config)).not.toContain("nested-legacy");
    }
    // 不把脱敏结果回写数据库（避免破坏存量真实凭据）。
    expect(h.store.get(tpl.id)?.config).toEqual(LEGACY_CONFIG);
  });

  it("仅更新说明：保存原配置，响应与现有读面使用同一脱敏投影", async () => {
    const h = await makeService();
    const tpl = h.seed({ config: LEGACY_CONFIG });

    const updated = await h.svc.update(
      tpl.id,
      { description: "新说明" },
      alice,
    );

    expect(h.repo.save).toHaveBeenCalledTimes(1);
    expect(h.store.get(tpl.id)?.config).toBe(LEGACY_CONFIG);
    expect(h.store.get(tpl.id)?.description).toBe("新说明");
    expect(updated).toEqual(await h.svc.findOne(tpl.id));
    expect(updated.config).not.toHaveProperty("secrets");
  });

  it("替换业务配置保留旧声明原值，但不在更新响应回显敏感形态键", async () => {
    const h = await makeService();
    const skillManifest = {
      version: "1.0.0",
      capabilities: [],
      params: {
        exampleSecret: { type: "string", default: "synthetic-placeholder" },
        scope: { type: "string" },
      },
    };
    const tpl = h.seed({
      config: { ...LEGACY_CONFIG, metadata: { skillManifest } },
    });

    const updated = await h.svc.update(tpl.id, { config: VALID_CONFIG }, alice);

    expect(h.repo.save).toHaveBeenCalledTimes(1);
    expect(h.store.get(tpl.id)?.config).toStrictEqual({
      ...VALID_CONFIG,
      metadata: { skillManifest },
    });
    expect(updated.config).toStrictEqual({
      ...VALID_CONFIG,
      metadata: {
        skillManifest: {
          version: "1.0.0",
          capabilities: [],
          params: { scope: { type: "string" } },
        },
      },
    });
  });

  it("instantiate 不继承存量模板 secrets；请求体显式 secrets 仍交任务域加密", async () => {
    const h = await makeService();
    const tpl = h.seed({ config: LEGACY_CONFIG });

    await h.svc.instantiate(tpl.id, { name: "job-1" }, alice);
    const first = h.taskService.create.mock.calls[0][0];
    expect(first).not.toHaveProperty("secrets");
    expect(first.params).toEqual({ keep: "ok" });

    await h.svc.instantiate(
      tpl.id,
      { name: "job-2", secrets: { TASK_TOKEN: "task-scoped" } },
      alice,
    );
    const second = h.taskService.create.mock.calls[1][0];
    expect(second.secrets).toEqual({ TASK_TOKEN: "task-scoped" });
  });
});
