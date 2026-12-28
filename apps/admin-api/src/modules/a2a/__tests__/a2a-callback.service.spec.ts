/**
 * A2A 出站回调服务单测（R40-W2）：
 *
 * · HMAC 签名计算格式与头字段正确；
 * · 非 2xx 按指数退避更新 nextAttemptAt；第 5 次仍失败置 dead；
 * · 条件抢占 affected=0 不重复发；
 * · 任务不可见/不存在 ⇒ 404；明文 secret 不落库；
 * · SSRF 元数据地址恒拒并直接置 dead。
 *
 * 仓库/密钥/下游服务全部打桩；axios 打桩，不发真实公网请求。SSRF 判定复用真实
 * safe-http.util（IP 字面量分支不做 DNS）。
 */
import { createHmac } from "crypto";
import axios from "axios";

import { A2aCallbackService } from "../a2a-callback.service";
import { ErrorCode } from "../../../common/errors/error-codes";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn(), isAxiosError: jest.fn(() => false) },
}));
const axiosPost = axios.post as jest.Mock;

const PUBLIC_IP = "http://93.184.216.34/hook";
const METADATA_URL = "http://169.254.169.254/";

function match(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

function makeSecretsStub() {
  return {
    encryptionEnabled: true,
    encryptValue: jest.fn((plaintext: string) => `enc:v1:${plaintext}`),
    decryptValue: jest.fn((envelope: string) =>
      envelope.replace(/^enc:v1:/, ""),
    ),
  };
}

function makeRepos() {
  const callbacks: Record<string, unknown>[] = [];
  const deliveries: Record<string, unknown>[] = [];
  const tasks: Record<string, unknown>[] = [
    {
      id: "task-1",
      workItemId: "wi-1",
      agentSessionId: null,
      failureCode: null,
    },
  ];
  let callbackSeq = 0;
  let deliverySeq = 0;

  const persist = (
    rows: Record<string, unknown>[],
    row: Record<string, unknown>,
    seq: number,
    prefix: string,
  ) => {
    const existing = rows.find((r) => r === row);
    if (!existing) {
      row.id = `${prefix}-${seq}`;
      rows.push(row);
    }
    return row;
  };

  const callbacksRepo = {
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        callbacks.find((c) => match(c, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      callbacks.filter((c) => match(c, where)),
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(async (x: Record<string, unknown>) => {
      callbackSeq += 1;
      return persist(callbacks, x, callbackSeq, "callback");
    }),
    findAndCount: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const rows = callbacks.filter((c) => match(c, where));
        return [rows, rows.length];
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown> | string,
        partial: Record<string, unknown>,
      ) => {
        const where =
          typeof criteria === "string" ? { id: criteria } : criteria;
        const rows = callbacks.filter((c) => match(c, where));
        rows.forEach((c) => Object.assign(c, partial));
        return { affected: rows.length };
      },
    ),
  };

  const deliveriesRepo = {
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        deliveries.find((d) => match(d, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      deliveries.filter((d) => match(d, where)),
    ),
    create: jest.fn((x: Record<string, unknown>) => ({ ...x })),
    save: jest.fn(async (x: Record<string, unknown>) => {
      deliverySeq += 1;
      return persist(deliveries, x, deliverySeq, "delivery");
    }),
    findAndCount: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const rows = deliveries.filter((d) => match(d, where));
        return [rows, rows.length];
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown> | string,
        partial: Record<string, unknown>,
      ) => {
        const where =
          typeof criteria === "string" ? { id: criteria } : criteria;
        const rows = deliveries.filter((d) => match(d, where));
        rows.forEach((d) => Object.assign(d, partial));
        return { affected: rows.length };
      },
    ),
  };

  const tasksRepo = {
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        tasks.find((t) => match(t, where)) ?? null,
    ),
  };

  return { callbacks, deliveries, callbacksRepo, deliveriesRepo, tasksRepo };
}

function buildService(secrets = makeSecretsStub()) {
  const repos = makeRepos();
  const service = new A2aCallbackService(
    repos.callbacksRepo as never,
    repos.deliveriesRepo as never,
    repos.tasksRepo as never,
    secrets as never,
    undefined,
    undefined,
    undefined,
  );
  return { service, repos, secrets };
}

describe("A2aCallbackService · 登记", () => {
  it("任务不存在 ⇒ 404 A2A_CALLBACK_TASK_NOT_FOUND（不留枚举口）", async () => {
    const { service } = buildService();
    await expect(
      service.registerForTask({ taskId: "nope", callbackUrl: PUBLIC_IP }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.A2A_CALLBACK_TASK_NOT_FOUND,
    });
  });

  it("明文 secret 不进库：密文不等于明文，保存行不含明文字段；响应一次性回明文", async () => {
    const { service, repos } = buildService();
    const plaintext = "super-secret-key-123";
    const { callback, plaintextSecret } = await service.registerForTask({
      taskId: "task-1",
      callbackUrl: PUBLIC_IP,
      secret: plaintext,
    });
    expect(plaintextSecret).toBe(plaintext);
    expect(callback.secretCiphertext).not.toBe(plaintext);
    const saved = repos.callbacks[0];
    expect(saved.secret).toBeUndefined();
    expect(saved.plaintextSecret).toBeUndefined();
    expect(saved.secretCiphertext).toContain("enc:v1:");
  });

  it("未给 secret 时平台生成随机密钥并加密落库，响应回明文", async () => {
    const { service, repos } = buildService();
    const { plaintextSecret } = await service.registerForTask({
      taskId: "task-1",
      callbackUrl: PUBLIC_IP,
    });
    expect(plaintextSecret).toBeTruthy();
    expect(typeof plaintextSecret).toBe("string");
    expect(repos.callbacks[0].secretCiphertext).toBeTruthy();
  });

  it("事件子集之外的事件不投递（enqueue 返回 null）", async () => {
    const { service } = buildService();
    await service.registerForTask({
      taskId: "task-1",
      callbackUrl: PUBLIC_IP,
      events: ["done"],
    });
    await expect(
      service.enqueueForTask("task-1", "failed"),
    ).resolves.toBeNull();
  });

  it("同一任务重复登记走幂等 upsert（更新 URL，不新增第二行）", async () => {
    const { service, repos } = buildService();
    await service.registerForTask({ taskId: "task-1", callbackUrl: PUBLIC_IP });
    await service.registerForTask({
      taskId: "task-1",
      callbackUrl: "http://93.184.216.34/other",
    });
    expect(repos.callbacks).toHaveLength(1);
    expect(repos.callbacks[0].callbackUrl).toBe("http://93.184.216.34/other");
  });
});

describe("A2aCallbackService · 投递与签名", () => {
  beforeEach(() => {
    axiosPost.mockReset();
    axiosPost.mockResolvedValue({ status: 200 });
  });

  async function seedCallbackAndDelivery(
    overrides: {
      callbackUrl?: string;
      events?: string[];
      delivery?: Partial<Record<string, unknown>>;
    } = {},
  ) {
    const { service, repos, secrets } = buildService();
    await service.registerForTask({
      taskId: "task-1",
      callbackUrl: overrides.callbackUrl ?? PUBLIC_IP,
      secret: "hmac-secret",
      events: overrides.events ?? ["done"],
    });
    const callback = repos.callbacks[0];
    const delivery = {
      id: "delivery-1",
      callbackId: callback.id,
      taskId: "task-1",
      event: "done",
      payloadJson: { taskId: "task-1", event: "done", outputs: null },
      status: "pending",
      attemptCount: 1,
      nextAttemptAt: null,
      lastStatusCode: null,
      lastError: null,
      lastDurationMs: null,
      succeededAt: null,
      ...(overrides.delivery ?? {}),
    };
    repos.deliveries.push(delivery);
    return { service, repos, secrets, delivery };
  }

  it("2xx：签名头/任务头/事件头/时间戳齐全，HMAC 计算正确，账本置 succeeded", async () => {
    const { service, repos } = await seedCallbackAndDelivery();
    await service.sweep();

    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = axiosPost.mock.calls[0];
    expect(url).toBe(PUBLIC_IP);
    expect(config.headers["Content-Type"]).toBe("application/json");
    expect(config.headers["X-ACF-Task-Id"]).toBe("task-1");
    expect(config.headers["X-ACF-Event"]).toBe("done");
    const ts = String(config.headers["X-ACF-Timestamp"]);
    expect(Number.isInteger(Number(ts))).toBe(true);
    const expected =
      "sha256=" +
      createHmac("sha256", "hmac-secret").update(`${ts}.${body}`).digest("hex");
    expect(config.headers["X-ACF-Signature"]).toBe(expected);
    expect(config.maxRedirects).toBe(0);
    expect(config.timeout).toBe(10_000);

    const succeededUpdate = repos.deliveriesRepo.update.mock.calls.find(
      (call) => call[1]?.status === "succeeded",
    );
    expect(succeededUpdate).toBeDefined();
    expect(succeededUpdate[1].succeededAt).not.toBeNull();
  });

  it("非 2xx（500）：attemptCount=1 ⇒ pending，nextAttemptAt 落在 30s 退避窗口", async () => {
    axiosPost.mockResolvedValue({ status: 500 });
    const { service, repos } = await seedCallbackAndDelivery({
      delivery: { attemptCount: 0 },
    });
    const before = Date.now();
    await service.sweep();

    const retryUpdate = repos.deliveriesRepo.update.mock.calls.find(
      (call) => call[1]?.status === "pending",
    );
    expect(retryUpdate).toBeDefined();
    const next = retryUpdate[1].nextAttemptAt as Date;
    const delayMs = next.getTime() - before;
    expect(delayMs).toBeGreaterThanOrEqual(29_000);
    expect(delayMs).toBeLessThanOrEqual(31_000);
    expect(retryUpdate[1].lastStatusCode).toBe(500);
  });

  it("第 5 次仍失败 ⇒ 置 dead，不再排期", async () => {
    axiosPost.mockResolvedValue({ status: 500 });
    const { service, repos } = await seedCallbackAndDelivery({
      delivery: { attemptCount: 4 },
    });
    await service.sweep();
    const deadUpdate = repos.deliveriesRepo.update.mock.calls.find(
      (call) => call[1]?.status === "dead",
    );
    expect(deadUpdate).toBeDefined();
    expect(deadUpdate[1].nextAttemptAt).toBeUndefined();
  });

  it("条件抢占 affected=0：不发出请求（多副本不双发）", async () => {
    const { service, repos } = await seedCallbackAndDelivery();
    repos.deliveriesRepo.update.mockResolvedValue({ affected: 0 });
    await service.sweep();
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it("SSRF 元数据地址：投递前闸拒绝 ⇒ 直接置 dead，不发请求", async () => {
    const { service, repos } = buildService();
    repos.callbacks.push({
      id: "callback-1",
      taskId: "task-1",
      callbackUrl: METADATA_URL,
      events: ["done"],
      enabled: true,
      secretCiphertext: "enc:v1:hmac-secret",
    });
    repos.deliveries.push({
      id: "delivery-1",
      callbackId: "callback-1",
      taskId: "task-1",
      event: "done",
      payloadJson: { taskId: "task-1", event: "done", outputs: null },
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: null,
      lastStatusCode: null,
      lastError: null,
      lastDurationMs: null,
      succeededAt: null,
    });
    await service.sweep();
    expect(axiosPost).not.toHaveBeenCalled();
    const deadUpdate = repos.deliveriesRepo.update.mock.calls.find(
      (call) => call[1]?.status === "dead",
    );
    expect(deadUpdate).toBeDefined();
    expect(String(deadUpdate[1].lastError)).toContain("ssrf_rejected");
  });

  it("登记时 SSRF 闸拒绝元数据地址 ⇒ 400 A2A_CALLBACK_URL_REJECTED", async () => {
    const { service } = buildService();
    await expect(
      service.registerForTask({ taskId: "task-1", callbackUrl: METADATA_URL }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.A2A_CALLBACK_URL_REJECTED,
    });
  });

  it("手动重投：重置 pending + nextAttemptAt=now，并异步投递一次", async () => {
    const { service, repos } = await seedCallbackAndDelivery({
      delivery: { status: "dead", attemptCount: 5, succeededAt: null },
    });
    await service.redeliver("delivery-1");
    const reset = repos.deliveriesRepo.update.mock.calls.find(
      (call) => call[1]?.status === "pending" && call[1].nextAttemptAt,
    );
    expect(reset).toBeDefined();
    // redeliver 的异步投递走微任务 + 打桩 axios promise；等待一轮事件循环后断言
    await new Promise((r) => setTimeout(r, 5));
    expect(axiosPost).toHaveBeenCalled();
  });

  it("testUrl：2xx 返回 ok 与耗时，不落账本", async () => {
    const { service, repos } = buildService();
    const result = await service.testUrl({ callbackUrl: PUBLIC_IP });
    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(repos.deliveries).toHaveLength(0);
  });
});
