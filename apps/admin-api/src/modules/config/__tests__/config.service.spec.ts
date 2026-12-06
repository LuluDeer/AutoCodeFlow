import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { NotFoundException, BadRequestException } from "@nestjs/common";
import { SystemConfigService } from "../config.service";
import { SystemConfig } from "../entities/system-config.entity";
import { ConfigHistory } from "../entities/config-history.entity";

const mockRepo = () => ({
  find: jest.fn(),
  findOneBy: jest.fn(),
  upsert: jest.fn(),
  remove: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
  createQueryBuilder: jest.fn(),
  // WIKI-OPT-2: batchUpsert 事务化经 repo.manager.transaction 承载
  manager: {
    transaction: jest.fn(),
  },
});

const mockHistoryRepo = () => ({
  findOneBy: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
  createQueryBuilder: jest.fn(),
});

describe("SystemConfigService", () => {
  let service: SystemConfigService;
  let repo: ReturnType<typeof mockRepo>;
  let historyRepo: ReturnType<typeof mockHistoryRepo>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SystemConfigService,
        { provide: getRepositoryToken(SystemConfig), useFactory: mockRepo },
        {
          provide: getRepositoryToken(ConfigHistory),
          useFactory: mockHistoryRepo,
        },
      ],
    }).compile();

    service = module.get<SystemConfigService>(SystemConfigService);
    repo = module.get(getRepositoryToken(SystemConfig));
    historyRepo = module.get(getRepositoryToken(ConfigHistory));
  });

  describe("findAll", () => {
    it("should return all configs ordered by key", async () => {
      const configs = [{ key: "a" }, { key: "b" }] as SystemConfig[];
      repo.find.mockResolvedValue(configs);
      const result = await service.findAll();
      expect(repo.find).toHaveBeenCalledWith({ order: { key: "ASC" } });
      expect(result).toEqual(configs);
    });
  });

  describe("findOne", () => {
    it("should return config when key exists", async () => {
      const config = { key: "myKey", value: "myVal" } as SystemConfig;
      repo.findOneBy.mockResolvedValue(config);
      const result = await service.findOne("myKey");
      expect(result).toEqual(config);
    });

    it("should throw NotFoundException when key does not exist", async () => {
      repo.findOneBy.mockResolvedValue(null);
      await expect(service.findOne("missing")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe("upsert", () => {
    const baseDto = {
      key: "k1",
      value: "v1",
      valueType: "string",
      isSecret: false,
    };

    beforeEach(() => {
      repo.findOneBy.mockResolvedValue(null);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});
      repo.findOneBy
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ key: "k1", value: "v1" } as SystemConfig);
    });

    it("should create a config and record history", async () => {
      const result = await service.upsert(baseDto);
      expect(repo.upsert).toHaveBeenCalled();
      expect(historyRepo.save).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it("should throw BadRequestException for invalid valueType", async () => {
      await expect(
        service.upsert({ key: "k", value: "v", valueType: "invalid" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException for invalid JSON value", async () => {
      await expect(
        service.upsert({ key: "k", value: "not-json", valueType: "json" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException for invalid boolean value", async () => {
      await expect(
        service.upsert({ key: "k", value: "yes", valueType: "boolean" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("should throw BadRequestException for invalid number value", async () => {
      await expect(
        service.upsert({ key: "k", value: "abc", valueType: "number" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("should accept valid JSON value", async () => {
      repo.findOneBy.mockResolvedValue(null);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});
      repo.findOneBy
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ key: "k", value: '{"a":1}' } as SystemConfig);
      await expect(
        service.upsert({ key: "k", value: '{"a":1}', valueType: "json" }),
      ).resolves.toBeDefined();
    });

    // S3: a '***' masked echo on an isSecret item means "unchanged" — the
    // stored secret must survive the admin-web edit round-trip instead of
    // being clobbered with the mask (e.g. executor.sharedToken).
    it("S3: keeps the stored value when an isSecret item is saved with the '***' sentinel", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "real-secret",
          isSecret: true,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "real-secret",
          isSecret: true,
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);

      const result = await service.upsert({
        key: "executor.sharedToken",
        value: "***",
        valueType: "string",
        isSecret: true,
      });

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          key: "executor.sharedToken",
          value: "real-secret",
        }),
        expect.anything(),
      );
      // history must record the preserved value as newValue too
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          oldValue: "real-secret",
          newValue: "real-secret",
        }),
      );
      expect(result).toBeDefined();
    });

    it("S3: overwrites with the real new value when a secret is actually changed", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "old-secret",
          isSecret: true,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "new-secret",
          isSecret: true,
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);

      await service.upsert({
        key: "executor.sharedToken",
        value: "new-secret",
        valueType: "string",
        isSecret: true,
      });

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "new-secret" }),
        expect.anything(),
      );
    });

    it("S3: a literal '***' on a non-secret item is stored as-is", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy.mockResolvedValue(null);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k",
        value: "***",
        isSecret: false,
      } as SystemConfig);

      await service.upsert({
        key: "k",
        value: "***",
        valueType: "string",
        isSecret: false,
      });

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "***" }),
        expect.anything(),
      );
    });

    it("S3: the preserved value still passes valueType validation (json secret survives an edit)", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "k",
          value: '{"a":1}',
          isSecret: true,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "k",
          value: '{"a":1}',
          isSecret: true,
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);

      await expect(
        service.upsert({
          key: "k",
          value: "***",
          valueType: "json",
          isSecret: true,
        }),
      ).resolves.toBeDefined();
      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: '{"a":1}' }),
        expect.anything(),
      );
    });

    // R32-A2: S3 哨兵的**另一半**——判据必须来自"库里这行是不是密钥"，
    // 而不是"本次请求有没有带 isSecret"。否则一次省略 isSecret 的 PUT（只带
    // key/value，常见于脚本/API 直调，DTO 里 isSecret 是 optional）会：
    //   ① 把读面回显的 '***' 当成真实值写进库（密钥被"***"覆盖，不可逆）；
    //   ② 同时把 isSecret 降级为 false——读面随即明文回显该密钥。
    // 两句合起来正是 S3 想防的数据破坏 + 一次静默解密。
    it("R32-A2: 省略 isSecret 的 PUT 仍把 '***' 解析为库中真值，且不降级密钥分类", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "real-secret",
          isSecret: true,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "executor.sharedToken",
          value: "real-secret",
          isSecret: true,
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);

      // 没有 isSecret 字段（DTO 里 optional，缺省语义是 false）
      await service.upsert({
        key: "executor.sharedToken",
        value: "***",
        valueType: "string",
      });

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "real-secret", isSecret: true }),
        expect.anything(),
      );
      // 历史行同样不得把掩码记成"新值"
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          oldValue: "real-secret",
          newValue: "real-secret",
          isSecret: true,
        }),
      );
    });

    // 反证的另一半：新建（库里没有该 key）时 isSecret 缺省仍按 DTO 契约落 false。
    it("R32-A2: 新建条目缺省 isSecret 仍按 DTO 契约落 false", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ key: "plain", value: "v" } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);

      await service.upsert({ key: "plain", value: "v", valueType: "string" });

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "v", isSecret: false }),
        expect.anything(),
      );
    });

    // WIKI-OPT-2: 历史行持久化元数据快照——upsert 路径记落库后的最终值。
    it("WIKI-OPT-2: 历史行记录落库后的 valueType/isSecret 终值（缺省回退 string/false）", async () => {
      await service.upsert(baseDto);
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "create",
          valueType: "string",
          isSecret: false,
        }),
      );
    });

    it("WIKI-OPT-2: 显式 valueType/isSecret 随 upsert 落进历史行", async () => {
      repo.findOneBy.mockReset();
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k-num",
        value: "42",
      } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.upsert({
        key: "k-num",
        value: "42",
        valueType: "number",
        isSecret: false,
      });

      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ valueType: "number", isSecret: false }),
      );
    });
  });

  describe("remove", () => {
    it("should remove config and return { deleted: true }", async () => {
      const config = { key: "k1", value: "v1" } as SystemConfig;
      repo.findOneBy.mockResolvedValue(config);
      repo.remove.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});
      const result = await service.remove("k1");
      expect(result).toEqual({ deleted: true });
      expect(repo.remove).toHaveBeenCalledWith(config);
    });

    it("should throw NotFoundException when key does not exist", async () => {
      repo.findOneBy.mockResolvedValue(null);
      await expect(service.remove("missing")).rejects.toThrow(
        NotFoundException,
      );
    });

    // WIKI-OPT-2: delete 历史行记录被删配置行的原元数据（回滚可如实在原）。
    it("WIKI-OPT-2: delete 历史行记录被删配置行的 valueType/isSecret", async () => {
      const config = {
        key: "k1",
        value: "v1",
        valueType: "json",
        isSecret: true,
      } as SystemConfig;
      repo.findOneBy.mockResolvedValue(config);
      repo.remove.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.remove("k1");

      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "delete",
          oldValue: "v1",
          valueType: "json",
          isSecret: true,
        }),
      );
    });
  });

  describe("rollback", () => {
    // FEAT-08: every rollback writes its own action='rollback' history row
    // (never a masquerading 'update'/'create'), the write goes through the
    // same repo.upsert shape and validateConfig as the normal upsert path,
    // and the mask/no-oldValue/404 edges are explicit.
    it("should throw NotFoundException when history not found", async () => {
      historyRepo.findOneBy.mockResolvedValue(null);
      await expect(service.rollback(999)).rejects.toThrow(NotFoundException);
    });

    it("rolls a non-delete entry back to oldValue via the same upsert write path and records an action='rollback' history", async () => {
      const history = {
        id: 1,
        configKey: "k1",
        oldValue: "old",
        newValue: "new",
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "k1",
          value: "new",
          description: "desc-current",
          valueType: "string",
          isSecret: false,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "k1",
          value: "old",
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      const result = await service.rollback(1, { username: "admin" });

      // same write shape as upsert (validateConfig already passed: "old" is a
      // plain string with the row's current valueType)
      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ key: "k1", value: "old" }),
        { conflictPaths: ["key"], skipUpdateIfNoValuesChanged: true },
      );
      // the rollback itself leaves a trace with action='rollback'
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          configKey: "k1",
          oldValue: "new",
          newValue: "old",
          action: "rollback",
          username: "admin",
        }),
      );
      expect(result).toMatchObject({ key: "k1", value: "old" });
    });

    it("rejects with BadRequestException when a secret key's history only holds the '***' mask (S3 rollback mirror)", async () => {
      const history = {
        id: 2,
        configKey: "executor.sharedToken",
        oldValue: "***",
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce({
        key: "executor.sharedToken",
        value: "real-secret",
        isSecret: true,
      } as SystemConfig);

      await expect(service.rollback(2)).rejects.toThrow(BadRequestException);
      // the mask must never reach the real config store
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    it("a '***' oldValue on a NON-secret key is a literal value and rolls back fine", async () => {
      const history = {
        id: 3,
        configKey: "k",
        oldValue: "***",
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "k",
          value: "x",
          isSecret: false,
          valueType: "string",
        } as SystemConfig)
        .mockResolvedValueOnce({ key: "k", value: "***" } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await expect(service.rollback(3)).resolves.toBeDefined();
      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "***" }),
        expect.anything(),
      );
    });

    it("throws BadRequestException for an update entry with empty oldValue (no rollback value)", async () => {
      const history = {
        id: 4,
        configKey: "k1",
        oldValue: null,
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);

      await expect(service.rollback(4)).rejects.toThrow(BadRequestException);
      expect(repo.upsert).not.toHaveBeenCalled();
    });

    it("a create entry rolls back to deletion (oldValue is null by definition)", async () => {
      const history = {
        id: 5,
        configKey: "k-new",
        oldValue: null,
        action: "create",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      const existing = {
        key: "k-new",
        value: "v",
        description: "d",
      } as SystemConfig;
      repo.findOneBy.mockResolvedValue(existing);
      repo.remove.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      const result = await service.rollback(5);

      expect(result).toEqual({ deleted: true });
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          configKey: "k-new",
          oldValue: "v",
          newValue: null,
          action: "rollback",
        }),
      );
      expect(repo.remove).toHaveBeenCalledWith(existing);
      expect(repo.upsert).not.toHaveBeenCalled();
    });

    it("a create entry for an already-deleted key is idempotent (no history written)", async () => {
      const history = {
        id: 6,
        configKey: "k-gone",
        oldValue: null,
        action: "create",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValue(null);
      repo.remove.mockResolvedValue(undefined);

      const result = await service.rollback(6);

      expect(result).toEqual({ deleted: true });
      expect(repo.remove).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    it("a delete entry restores the recorded oldValue (and its description when the row is gone)", async () => {
      const history = {
        id: 7,
        configKey: "k-del",
        oldValue: "restored",
        description: "orig-desc",
        action: "delete",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k-del",
        value: "restored",
      } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.rollback(7);

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          key: "k-del",
          value: "restored",
          description: "orig-desc",
          valueType: "string",
          isSecret: false,
        }),
        expect.anything(),
      );
    });

    it("a delete entry whose recorded value is null restores an empty-value row (400 path is for update entries only)", async () => {
      const history = {
        id: 8,
        configKey: "k-null",
        oldValue: null,
        action: "delete",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k-null",
        value: null,
      } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await expect(service.rollback(8)).resolves.toBeDefined();
      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: null }),
        expect.anything(),
      );
    });

    it("an invalid restored value still passes validateConfig (json entry)", async () => {
      const history = {
        id: 9,
        configKey: "k-json",
        oldValue: "not-json",
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce({
        key: "k-json",
        value: '{"a":1}',
        valueType: "json",
      } as SystemConfig);

      await expect(service.rollback(9)).rejects.toThrow(BadRequestException);
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    // WIKI-OPT-2: 已删配置回滚的元数据保真——历史行持久化了 valueType/
    // isSecret 时优先采用，存量旧行（NULL=不可知）才回退默认值。
    it("WIKI-OPT-2: 已删配置回滚——历史行有元数据时优先采用（不再落默认值 string/false）", async () => {
      const history = {
        id: 10,
        configKey: "k-meta",
        oldValue: '{"a":1}',
        description: "orig-desc",
        valueType: "json",
        isSecret: true,
        action: "delete",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy
        .mockResolvedValueOnce(null) // 行已删除
        .mockResolvedValueOnce({
          key: "k-meta",
          value: '{"a":1}',
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.rollback(10);

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          key: "k-meta",
          value: '{"a":1}',
          description: "orig-desc",
          valueType: "json",
          isSecret: true,
        }),
        expect.anything(),
      );
      // 回滚自身的历史行也记录回滚后的最终元数据
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "rollback",
          valueType: "json",
          isSecret: true,
        }),
      );
    });

    it("WIKI-OPT-2: 已删配置回滚——存量旧行（历史行元数据 NULL）回退默认值 string/false", async () => {
      const history = {
        id: 11,
        configKey: "k-legacy",
        oldValue: "restored",
        description: "orig-desc",
        valueType: null,
        isSecret: null,
        action: "delete",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k-legacy",
        value: "restored",
      } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.rollback(11);

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          valueType: "string",
          isSecret: false,
        }),
        expect.anything(),
      );
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ valueType: "string", isSecret: false }),
      );
    });

    it("WIKI-OPT-2: 行仍在时保留当前行元数据（历史行元数据不覆盖现状）", async () => {
      const history = {
        id: 12,
        configKey: "k-live",
        oldValue: "old",
        valueType: "json",
        isSecret: true,
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy
        .mockResolvedValueOnce({
          key: "k-live",
          value: "new",
          description: "current-desc",
          valueType: "string",
          isSecret: false,
        } as SystemConfig)
        .mockResolvedValueOnce({
          key: "k-live",
          value: "old",
        } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await service.rollback(12);

      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          description: "current-desc",
          valueType: "string",
          isSecret: false,
        }),
        expect.anything(),
      );
    });

    it("WIKI-OPT-2: 行已删除且历史行标记 isSecret 时，'***' oldValue 同样拒绝回滚（行级守卫延伸）", async () => {
      const history = {
        id: 13,
        configKey: "k-gone-secret",
        oldValue: "***",
        isSecret: true,
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValue(null); // 行已删除

      await expect(service.rollback(13)).rejects.toThrow(BadRequestException);
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    it("WIKI-OPT-2: 行已删除且历史行 isSecret=false 时，'***' 是字面值可回滚", async () => {
      const history = {
        id: 14,
        configKey: "k-literal",
        oldValue: "***",
        isSecret: false,
        action: "update",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      repo.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
        key: "k-literal",
        value: "***",
      } as SystemConfig);
      repo.upsert.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      await expect(service.rollback(14)).resolves.toBeDefined();
      expect(repo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ value: "***", isSecret: false }),
        expect.anything(),
      );
    });

    it("WIKI-OPT-2: create 回滚（删除条目）的历史行记录被删行的 valueType/isSecret", async () => {
      const history = {
        id: 15,
        configKey: "k-new2",
        oldValue: null,
        action: "create",
      };
      historyRepo.findOneBy.mockResolvedValue(history);
      const existing = {
        key: "k-new2",
        value: "true",
        description: "d",
        valueType: "boolean",
        isSecret: false,
      } as SystemConfig;
      repo.findOneBy.mockResolvedValue(existing);
      repo.remove.mockResolvedValue(undefined);
      historyRepo.create.mockImplementation((d) => d);
      historyRepo.save.mockResolvedValue({});

      const result = await service.rollback(15);

      expect(result).toEqual({ deleted: true });
      expect(historyRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "rollback",
          oldValue: "true",
          valueType: "boolean",
          isSecret: false,
        }),
      );
    });
  });

  describe("getHistory", () => {
    it("should return paginated history", async () => {
      const data = [{ id: 1 }] as ConfigHistory[];
      const qb = {
        orderBy: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([data, 1]),
      };
      historyRepo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.getHistory(undefined, 1, 20);
      expect(result.total).toBe(1);
      expect(result.data).toEqual(data);
    });

    it("should filter by key when provided", async () => {
      const data = [{ id: 2 }] as ConfigHistory[];
      const qb = {
        orderBy: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([data, 1]),
      };
      historyRepo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.getHistory("myKey", 1, 10);
      expect(qb.where).toHaveBeenCalledWith("h.configKey = :key", {
        key: "myKey",
      });
      expect(result.data).toEqual(data);
    });
  });

  describe("getByPrefix", () => {
    /** 模拟 PG LIKE 的默认反斜杠转义，用来断言"字面值只匹配字面值"。 */
    const likeMatches = (pattern: string, value: string): boolean => {
      let re = "^";
      for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === "\\") {
          // 转义后的下一个字符按字面量处理
          re += (pattern[++i] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          continue;
        }
        if (ch === "%") re += ".*";
        else if (ch === "_") re += ".";
        else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      return new RegExp(`${re}$`, "s").test(value);
    };

    /** 取 getByPrefix 绑定的 LIKE 模式串。 */
    const boundPattern = async (prefix: string): Promise<string> => {
      const qb = {
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      };
      repo.createQueryBuilder.mockReturnValue(qb);
      await service.getByPrefix(prefix);
      const [, params] = qb.where.mock.calls[0] as [string, { prefix: string }];
      return params.prefix;
    };

    it("should query configs by prefix", async () => {
      const configs = [{ key: "app.name" }] as SystemConfig[];
      const qb = {
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(configs),
      };
      repo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.getByPrefix("app.");
      expect(qb.where).toHaveBeenCalledWith("c.key LIKE :prefix", {
        prefix: "app.%",
      });
      expect(result).toEqual(configs);
    });

    it("普通前缀不变（不误伤既有 app. / ai. 查询）", async () => {
      expect(await boundPattern("app.")).toBe("app.%");
      expect(await boundPattern("ai.openai")).toBe("ai.openai%");
    });

    it("字面 % 被转义：搜 ai.% 只命中字面前缀，不命中 ai.<任意>", async () => {
      const pattern = await boundPattern("ai.%");
      expect(pattern).toBe("ai.\\%%");
      // 反证：旧写法 `${prefix}%` 得到 `ai.%%`，会命中任意 ai.* 键。
      expect(likeMatches("ai.%%", "ai.openaiBaseUrl")).toBe(true);
      expect(likeMatches(pattern, "ai.openaiBaseUrl")).toBe(false);
      expect(likeMatches(pattern, "ai.%")).toBe(true);
      expect(likeMatches(pattern, "ai.%extra")).toBe(true);
    });

    it("字面 _ 被转义：搜 app._ 不命中 app.X", async () => {
      const pattern = await boundPattern("app._");
      expect(pattern).toBe("app.\\_%");
      expect(likeMatches("app._%", "app.X")).toBe(true); // 旧写法
      expect(likeMatches(pattern, "app.X")).toBe(false);
      expect(likeMatches(pattern, "app._x")).toBe(true);
      expect(likeMatches(pattern, "app.zx")).toBe(false);
    });

    it("反斜杠先转义：`a\\%` 前缀只匹配字面反斜杠+百分号", async () => {
      const pattern = await boundPattern("a\\%");
      // \ → \\（先），% → \%，再补尾部 % ⇒ a\\\%%
      expect(pattern).toBe("a\\\\\\%%");
      expect(likeMatches(pattern, "a\\%")).toBe(true);
      expect(likeMatches(pattern, "a\\XYZ")).toBe(false);
    });
  });

  describe("getByTag", () => {
    it("should query configs by tag pattern", async () => {
      const configs = [{ key: "k1" }] as SystemConfig[];
      const qb = {
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(configs),
      };
      repo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.getByTag("mytag");
      expect(qb.where).toHaveBeenCalled();
      expect(result).toEqual(configs);
    });
  });

  describe("validateConfig", () => {
    it("should pass for valid string type", async () => {
      await expect(
        service.validateConfig({ key: "k", value: "any", valueType: "string" }),
      ).resolves.toBeUndefined();
    });

    it("should pass for valid boolean true", async () => {
      await expect(
        service.validateConfig({
          key: "k",
          value: "true",
          valueType: "boolean",
        }),
      ).resolves.toBeUndefined();
    });

    it("should pass for valid number", async () => {
      await expect(
        service.validateConfig({ key: "k", value: "42", valueType: "number" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("batchUpsert", () => {
    // WIKI-OPT-2: batchUpsert 事务化——写入全部经事务级 manager 仓储。
    // 回调收到独立的 tx 仓储 mock（getRepository 按实体分流），外部
    // this.repo/this.historyRepo 全程零写入。
    const makeTxEm = () => {
      const txConfigRepo = {
        findOneBy: jest.fn(),
        upsert: jest.fn(),
      };
      const txHistoryRepo = {
        create: jest.fn((d) => d),
        save: jest.fn(),
      };
      const em = {
        getRepository: jest.fn((entity) =>
          entity === SystemConfig ? txConfigRepo : txHistoryRepo,
        ),
      };
      return { em, txConfigRepo, txHistoryRepo };
    };

    it("should upsert each item inside one transaction and return results", async () => {
      const { em, txConfigRepo, txHistoryRepo } = makeTxEm();
      txConfigRepo.findOneBy
        .mockResolvedValueOnce(null) // k1 existing lookup
        .mockResolvedValueOnce({ key: "k1", value: "v1" } as SystemConfig) // k1 final read
        .mockResolvedValueOnce(null) // k2 existing lookup
        .mockResolvedValueOnce({ key: "k2", value: "v2" } as SystemConfig); // k2 final read
      txConfigRepo.upsert.mockResolvedValue(undefined);
      txHistoryRepo.save.mockResolvedValue({});
      repo.manager.transaction.mockImplementation(async (cb) => cb(em));

      const result = await service.batchUpsert([
        { key: "k1", value: "v1" },
        { key: "k2", value: "v2" },
      ]);

      expect(result).toHaveLength(2);
      expect(txConfigRepo.upsert).toHaveBeenCalledTimes(2);
      expect(txHistoryRepo.save).toHaveBeenCalledTimes(2);
      // 不混用外部仓储
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    it("WIKI-OPT-2: 中途失败整体回滚——错误上抛、事务回调以异常收场（触发 ROLLBACK）、外部仓储零残留", async () => {
      const { em, txConfigRepo, txHistoryRepo } = makeTxEm();
      txConfigRepo.findOneBy.mockResolvedValue(null);
      txConfigRepo.upsert.mockResolvedValue(undefined);
      // 第 1 条历史写入成功、第 2 条失败 → 整批必须失败
      txHistoryRepo.save
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error("tx boom"));
      let rolledBack = false;
      repo.manager.transaction.mockImplementation(async (cb) => {
        try {
          return await cb(em);
        } catch (e) {
          // 模拟真实事务管理器：回调 reject 即 ROLLBACK
          rolledBack = true;
          throw e;
        }
      });

      await expect(
        service.batchUpsert([
          { key: "k1", value: "v1" },
          { key: "k2", value: "v2" },
        ]),
      ).rejects.toThrow("tx boom");

      expect(rolledBack).toBe(true);
      // 全部写入都落在事务级仓储上（含失败前已完成的第 1 条）
      expect(txConfigRepo.upsert).toHaveBeenCalledTimes(2);
      expect(txHistoryRepo.save).toHaveBeenCalledTimes(2);
      // 外部仓储零写入 → 失败批次不留任何部分写入
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });

    it("WIKI-OPT-2: 校验失败同样令整批失败（第二个 item 非法 json，第一条不外泄）", async () => {
      const { em, txConfigRepo, txHistoryRepo } = makeTxEm();
      txConfigRepo.findOneBy.mockResolvedValue(null);
      txConfigRepo.upsert.mockResolvedValue(undefined);
      txHistoryRepo.save.mockResolvedValue({});
      repo.manager.transaction.mockImplementation(async (cb) => cb(em));

      await expect(
        service.batchUpsert([
          { key: "ok", value: "v" },
          { key: "bad", value: "not-json", valueType: "json" },
        ]),
      ).rejects.toThrow(BadRequestException);

      // 第一条的写入只发生在事务内，事务整体回滚 → 无残留
      expect(txConfigRepo.upsert).toHaveBeenCalledTimes(1);
      expect(txHistoryRepo.save).toHaveBeenCalledTimes(1);
      expect(repo.upsert).not.toHaveBeenCalled();
      expect(historyRepo.save).not.toHaveBeenCalled();
    });
  });
});
