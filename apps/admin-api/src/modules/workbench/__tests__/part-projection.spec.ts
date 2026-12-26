import {
  WORKBENCH_PART_KINDS,
  isStaleGeneration,
  type GenerationToken,
  type WorkbenchPart,
  type WorkbenchPartKind,
} from "../part-model";
import {
  InMemoryWorkbenchPartProvider,
  PartProjectionService,
} from "../part-projection.service";
import { S3LogStorage } from "../../task/log-storage/s3-log-storage";
import {
  WORKBENCH_BLOB_MEMORY_MAX_BYTES_DEFAULT,
  WorkbenchBlobStore,
} from "../workbench-blob.store";

const CURRENT: GenerationToken = "aaaaaaaaaaaaaaaa";
const OLD: GenerationToken = "bbbbbbbbbbbbbbbb";

function fakeConfig(driver: "memory" | "s3" = "memory"): never {
  return {
    get: (key: string): unknown => {
      if (key === "logStorage.driver") return driver;
      if (key === "logStorage.endpoint") return "127.0.0.1:9000";
      return undefined;
    },
  } as never;
}

function basePart(kind: WorkbenchPartKind, id: string, sessionId: string) {
  return {
    kind,
    id,
    sessionId,
    generation: CURRENT,
  } as Record<string, unknown>;
}

function makePart(
  kind: WorkbenchPartKind,
  id: string,
  generation: GenerationToken | undefined = CURRENT,
  sessionId = "s1",
): WorkbenchPart {
  const base = basePart(kind, id, sessionId);
  base.generation = generation;
  switch (kind) {
    case "text":
      base.text = "hello";
      break;
    case "reasoning":
      base.text = "think";
      break;
    case "tool":
      Object.assign(base, {
        toolCallId: `c-${id}`,
        toolName: "read",
        state: "completed",
      });
      break;
    case "step-start":
      base.step = 1;
      break;
    case "step-finish":
      Object.assign(base, { step: 1, reason: "done" });
      break;
    case "file":
      Object.assign(base, { mime: "text/plain", filename: "a.txt" });
      break;
    case "agent":
      base.name = "reviewer";
      break;
    case "subtask":
      base.subtaskId = `t-${id}`;
      break;
    case "compaction":
      break;
    case "snapshot":
      base.snapshotId = `snap-${id}`;
      break;
    case "patch":
      Object.assign(base, { hash: "h1", files: ["a.ts"] });
      break;
    case "retry":
      base.attempt = 2;
      break;
  }
  return base as unknown as WorkbenchPart;
}

function makeService() {
  const blobs = new WorkbenchBlobStore(fakeConfig());
  const parts = new InMemoryWorkbenchPartProvider();
  const service = new PartProjectionService(blobs, parts);
  return { blobs, parts, service };
}

describe("N10 Part blob + 投影接线", () => {
  it("大字段写入后内联内容被 BlobRef 替换，get 能读回原文", async () => {
    const { blobs, parts, service } = makeService();
    const content = "行".repeat(2048);
    const tool = {
      ...makePart("tool", "p-tool", CURRENT, "s-tool"),
      output: content,
    } as unknown as WorkbenchPart;

    const stored = await service.ingestPart({ part: tool });
    const key = "part:p-tool:output";

    expect(
      (stored as unknown as Record<string, unknown>).output,
    ).toBeUndefined();
    expect(stored.blobRefs).toEqual([
      { blobKey: key, byteLength: Buffer.byteLength(content, "utf8") },
    ]);
    expect(await blobs.get(key)).toBe(content);
    expect(await parts.getPart("p-tool")).toEqual(stored);
  });

  it("visible=false 的投影完全不含 blob 正文，也不读 blob 后端", async () => {
    const { blobs, parts, service } = makeService();
    const content = "private-secret-body";
    const part = {
      ...makePart("tool", "p-private", CURRENT, "s-private"),
      output: content,
      share: { visibility: "private" },
    } as unknown as WorkbenchPart;
    await service.ingestPart({ part });
    parts.setOwners("s-private", ["user:owner", "1"]);

    const getSpy = jest.spyOn(blobs, "get");
    const outsider = await service.projectById("p-private", CURRENT, {
      id: 9,
      username: "viewer",
    });

    expect(outsider?.visible).toBe(false);
    expect(outsider && "blobContent" in outsider).toBe(false);
    expect(JSON.stringify(outsider)).not.toContain(content);
    expect(getSpy).not.toHaveBeenCalled();

    const owner = await service.projectById("p-private", CURRENT, {
      id: 1,
      username: "owner",
    });
    expect(owner?.visible).toBe(true);
    expect(owner?.blobContent?.["part:p-private:output"]).toBe(content);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("remove 后 get 抛错（内存降级后端）", async () => {
    const { blobs } = makeService();
    const key = "part:p-remove:content";
    await blobs.put(key, "abc", "text/plain");
    expect(await blobs.get(key)).toBe("abc");

    await blobs.remove(key);
    await expect(blobs.get(key)).rejects.toThrow(/不存在/);
  });

  it("12 类 kind 均可投影，stale 与 part-model.isStaleGeneration 同判", async () => {
    const { service } = makeService();
    const parts = WORKBENCH_PART_KINDS.map((kind, index) =>
      makePart(kind, `p${index}`, index === 3 ? OLD : CURRENT),
    );
    parts[4] = { ...parts[4], generation: undefined } as WorkbenchPart;

    const projections = await service.projectMany(parts, {
      currentGeneration: CURRENT,
      viewerIsOwner: true,
    });

    expect(projections.map((item) => item.kind)).toEqual([
      ...WORKBENCH_PART_KINDS,
    ]);
    projections.forEach((projection, index) => {
      expect(projection.stale).toBe(isStaleGeneration(parts[index], CURRENT));
      expect(projection.visible).toBe(true);
    });

    // 空串是合法 opaque token，只有严格相等才算同代。
    const emptyGeneration = await service.projectOne(
      { ...makePart("text", "p-empty", ""), generation: "" } as WorkbenchPart,
      { currentGeneration: "", viewerIsOwner: true },
    );
    expect(emptyGeneration.stale).toBe(false);
  });

  it("s3 配置走 S3LogStorage.fromConfig，对象 key 与逻辑 blobKey 分离", async () => {
    const put = jest.fn(async (key: string, _content: string) => key);
    const get = jest.fn(async (key: string) => `read:${key}`);
    const remove = jest.fn(async (_key: string) => undefined);
    const fakeStorage = {
      objectKey: (key: string) => `execution-logs/${key}.log.gz`,
      put,
      get,
      remove,
    } as unknown as S3LogStorage;
    const spy = jest
      .spyOn(S3LogStorage, "fromConfig")
      .mockReturnValue(fakeStorage);
    try {
      const blobs = new WorkbenchBlobStore(fakeConfig("s3"));
      const ref = await blobs.put("part:x:output", "abc", "text/plain");

      expect(ref).toEqual({
        blobKey: "part:x:output",
        byteLength: 3,
        mimeType: "text/plain",
      });
      expect(put).toHaveBeenCalledWith("part:x:output", "abc");
      expect(await blobs.get(ref.blobKey)).toBe(
        "read:execution-logs/part:x:output.log.gz",
      );
      expect(get).toHaveBeenCalledWith("execution-logs/part:x:output.log.gz");
      await blobs.remove(ref.blobKey);
      expect(remove).toHaveBeenCalledWith(
        "execution-logs/part:x:output.log.gz",
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("WorkbenchBlobStore · 无 S3 内存字节预算与 LRU 淘汰（PERF-06）", () => {
  it("默认预算为 64 MiB，且支持构造参数与环境变量覆盖", () => {
    const prevEnv = process.env.WORKBENCH_BLOB_MEMORY_MAX_BYTES;
    try {
      delete process.env.WORKBENCH_BLOB_MEMORY_MAX_BYTES;
      const defaultStore = new WorkbenchBlobStore(fakeConfig());
      expect(defaultStore.maxMemoryBytes).toBe(
        WORKBENCH_BLOB_MEMORY_MAX_BYTES_DEFAULT,
      );
      expect(defaultStore.maxMemoryBytes).toBe(64 * 1024 * 1024);

      process.env.WORKBENCH_BLOB_MEMORY_MAX_BYTES = "4096";
      const envStore = new WorkbenchBlobStore(fakeConfig());
      expect(envStore.maxMemoryBytes).toBe(4096);

      const ctorStore = new WorkbenchBlobStore(fakeConfig(), 1024);
      expect(ctorStore.maxMemoryBytes).toBe(1024);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.WORKBENCH_BLOB_MEMORY_MAX_BYTES;
      } else {
        process.env.WORKBENCH_BLOB_MEMORY_MAX_BYTES = prevEnv;
      }
    }
  });

  it("按 UTF-8 字节预算 LRU 淘汰最旧 blob，get 命中刷新活跃序，remove/覆写精确记账", async () => {
    // 预算 100 字节，每条 40 字节 → 最多同时保留 2 条（80 <= 100）
    const blobs = new WorkbenchBlobStore(fakeConfig(), 100);
    await blobs.put("k1", "a".repeat(40));
    await blobs.put("k2", "b".repeat(40));
    expect(blobs.currentMemoryBytes).toBe(80);
    expect(blobs.currentMemoryCount).toBe(2);

    // 读取 k1 刷新 LRU 序，再写 k3（40 字节）→ 最久未用的 k2 被淘汰，k1/k3 保留
    expect(await blobs.get("k1")).toBe("a".repeat(40));
    await blobs.put("k3", "c".repeat(40));
    expect(blobs.currentMemoryBytes).toBe(80);
    expect(blobs.currentMemoryCount).toBe(2);
    expect(await blobs.get("k1")).toBe("a".repeat(40));
    expect(await blobs.get("k3")).toBe("c".repeat(40));
    await expect(blobs.get("k2")).rejects.toThrow(/不存在/);

    // 覆写 k1 为 60 字节（60 + 40 = 100，刚好不超预算）
    await blobs.put("k1", "d".repeat(60));
    expect(blobs.currentMemoryBytes).toBe(100);
    expect(blobs.currentMemoryCount).toBe(2);

    // remove 精确扣减字节数
    await blobs.remove("k1");
    expect(blobs.currentMemoryBytes).toBe(40);
    expect(blobs.currentMemoryCount).toBe(1);
  });

  it("单条超大 blob 超过总预算时不撑爆堆内存（跳过本地滞留，预算不变量恒成立）", async () => {
    const blobs = new WorkbenchBlobStore(fakeConfig(), 64);
    await blobs.put("small", "x".repeat(32));
    const ref = await blobs.put("huge", "y".repeat(128));
    expect(ref.byteLength).toBe(128);
    expect(blobs.currentMemoryBytes).toBe(32);
    expect(await blobs.get("small")).toBe("x".repeat(32));
    await expect(blobs.get("huge")).rejects.toThrow(/不存在/);
  });
});
