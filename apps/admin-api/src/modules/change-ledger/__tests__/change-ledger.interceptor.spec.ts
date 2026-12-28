import { Logger } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import { setImmediate } from "node:timers/promises";
import { firstValueFrom, from, of, throwError } from "rxjs";

import { ChangeLedgerInterceptor } from "../change-ledger.interceptor";
import type {
  ChangeLedgerService,
  RecordChangeInput,
} from "../change-ledger.service";
import { ChangeLedgerEntry } from "../entities/change-ledger-entry.entity";

type RequestStub = {
  method?: string;
  path?: string;
  params?: Record<string, string>;
  body?: unknown;
  user?: { id: number };
};

function setup() {
  const docs = new Map<string, { title: string }>();
  const config = new Map<string, { value: string }>();
  const changes: RecordChangeInput[] = [];
  const ledger = {
    readKbDocSnapshot: jest.fn((id: string) =>
      Promise.resolve(docs.get(id) ?? null),
    ),
    readConfigSnapshot: jest.fn((key: string) =>
      Promise.resolve(config.get(key) ?? null),
    ),
    recordChange: jest.fn((input: RecordChangeInput) => {
      changes.push(input);
      return Promise.resolve(new ChangeLedgerEntry());
    }),
  } satisfies Pick<
    ChangeLedgerService,
    "readKbDocSnapshot" | "readConfigSnapshot" | "recordChange"
  >;
  const service: Partial<ChangeLedgerService> = ledger;
  const interceptor = new ChangeLedgerInterceptor(
    service as ChangeLedgerService,
  );

  async function run(
    req: RequestStub | null,
    handle = () => of<unknown>({ ok: true }),
  ) {
    const context = new ExecutionContextHost([req]);
    try {
      return await firstValueFrom(interceptor.intercept(context, { handle }));
    } finally {
      // tap 不等待采集；让内存读写的 Promise 链跑完再检查副作用。
      await setImmediate();
    }
  }

  return { docs, config, changes, ledger, run };
}

describe("ChangeLedgerInterceptor", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("创建文章从响应取 ID，写入的是库内快照而非响应体", async () => {
    const { docs, ledger, changes, run } = setup();
    const response = { id: "doc-1" };
    const req = { method: "POST", path: "/api/kb-docs/", user: { id: 7 } };
    const result = await run(req, () => {
      docs.set(response.id, { title: "已保存" });
      return of(response);
    });
    expect(result).toBe(response);
    expect(ledger.readKbDocSnapshot).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([
      {
        assetType: "kb_article",
        assetId: "doc-1",
        action: "create",
        before: {},
        after: { title: "已保存" },
        actorId: 7,
      },
    ]);
  });

  it.each([null, { id: 42 }, { ok: true }])(
    "创建响应 %p 无字符串 ID 时不查文章",
    async (response) => {
      const { ledger, changes, run } = setup();
      await run({ method: "POST", path: "/kb-docs" }, () => of(response));
      expect(ledger.readKbDocSnapshot).not.toHaveBeenCalled();
      expect(changes).toMatchObject([{ assetId: "", before: {}, after: null }]);
    },
  );

  it.each([{ title: "原文" }, undefined])(
    "更新优先使用路径参数，保留 handler 前快照 %p",
    async (before) => {
      const { docs, changes, run } = setup();
      if (before) docs.set("a", before);
      const req = { method: "PATCH", path: "/kb-docs/a", params: { id: "a" } };
      await run(req, () => {
        docs.set("a", { title: "修订" });
        return of({ id: "other" });
      });
      expect(changes).toEqual([
        {
          assetType: "kb_article",
          assetId: "a",
          action: "update",
          before: before ?? {},
          after: { title: "修订" },
          actorId: null,
        },
      ]);
    },
  );

  it("更新缺少路由参数时回退到响应 ID，不臆测快照", async () => {
    const { ledger, changes, run } = setup();
    await run({ method: "PATCH", path: "/kb-docs/a" }, () => of({ id: "a" }));
    expect(ledger.readKbDocSnapshot).not.toHaveBeenCalled();
    expect(changes).toMatchObject([
      { assetId: "a", action: "update", before: {}, after: null },
    ]);
  });

  it("同一配置的新增和删除均记作 update，缺失侧为 null", async () => {
    const { config, changes, run } = setup();
    const key = "theme";
    const value = { value: "dark" };
    await run({ method: "PUT", path: "/config", body: { key } }, () => {
      config.set(key, value);
      return of(value);
    });
    await run(
      { method: "DELETE", path: "/api/config/theme", params: { key } },
      () => {
        config.delete(key);
        return of(undefined);
      },
    );
    const entry = {
      assetType: "system_config",
      assetId: key,
      action: "update",
      actorId: null,
    };
    expect(changes).toEqual([
      { ...entry, before: null, after: value },
      { ...entry, before: value, after: null },
    ]);
  });

  it("批量配置过滤无效项，按键关联前后快照并保留操作者", async () => {
    const { config, changes, run } = setup();
    config.set("a", { value: "old" });
    const body = [{ key: "a" }, null, { key: 2 }, { key: "b" }];
    const req = {
      method: "POST",
      path: "/config/batch",
      body,
      user: { id: 9 },
    };
    await run(req, () =>
      from(
        setImmediate().then(() => {
          config.set("a", { value: "new" });
          config.set("b", { value: "added" });
        }),
      ),
    );
    const entry = { assetType: "system_config", action: "update", actorId: 9 };
    expect(changes).toEqual([
      {
        ...entry,
        assetId: "a",
        before: { value: "old" },
        after: { value: "new" },
      },
      { ...entry, assetId: "b", before: null, after: { value: "added" } },
    ]);
  });

  it.each([
    null,
    {},
    { path: "/kb-docs" },
    { method: "POST", path: "/change-ledger/1/rollback" },
    { method: "POST", path: "/other" },
    { method: "POST", path: "/kb-docs/a/copy" },
    { method: "PATCH", path: "/kb-docs" },
    { method: "GET", path: "/config" },
    { method: "PUT", path: "/config", body: { key: 0 } },
    { method: "PUT", path: "/config/key", body: { key: "key" } },
    { method: "POST", path: "/config/batch", body: { key: "a" } },
    { method: "POST", path: "/config/batch", body: [null, {}] },
    { method: "POST", path: "/config", body: [{ key: "a" }] },
    { method: "DELETE", path: "/config/a" },
    { method: "DELETE", path: "/config", params: { key: "a" } },
  ])("非目标或无效请求 %p 直通，不读写账本", async (req) => {
    const { ledger, changes, run } = setup();
    const handle = jest.fn(() => of("passed"));
    expect(await run(req, handle)).toBe("passed");
    expect(handle).toHaveBeenCalledTimes(1);
    expect(ledger.readConfigSnapshot).not.toHaveBeenCalled();
    expect(ledger.readKbDocSnapshot).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
  });

  it("handler 抛错时原样传播，不读取后快照或记账", async () => {
    const { ledger, changes, run } = setup();
    const error = new Error("conflict");
    const req = { method: "PUT", path: "/config", body: { key: "theme" } };
    await expect(run(req, () => throwError(() => error))).rejects.toBe(error);
    expect(ledger.readConfigSnapshot).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([]);
  });

  it.each(["readConfigSnapshot", "recordChange"] as const)(
    "%s 失败只告警，不改变业务响应",
    async (method) => {
      const { ledger, changes, run } = setup();
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      ledger[method].mockRejectedValueOnce(
        method === "recordChange" ? new Error(method) : method,
      );
      const req = { method: "PUT", path: "/config", body: { key: "theme" } };
      await expect(run(req)).resolves.toEqual({ ok: true });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(method));
      expect(changes).toEqual([]);
    },
  );
});
