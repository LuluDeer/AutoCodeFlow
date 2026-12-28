import { createHmac } from "node:crypto";

import { ApprovalImCardService } from "../approval-im.service";
import { AlertChannel } from "../../notification/notification.service";

function memoryRepo<T extends Record<string, any>>(rows: T[] = []) {
  const state: T[] = [...rows];
  return {
    state,
    findOne: jest.fn(
      async (opts?: { where?: Record<string, unknown> }) =>
        state.find((r) =>
          Object.entries(opts?.where ?? {}).every(([k, v]) => r[k] === v),
        ) ?? null,
    ),
    save: jest.fn(async (row: T) => {
      const saved = { id: row.id ?? `card-${state.length}`, ...row };
      state.push(saved);
      return saved;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Record<string, unknown>,
      ) => {
        const row = state.find((r) =>
          Object.entries(criteria).every(([k, v]) => r[k] === v),
        );
        if (row) Object.assign(row, partial);
        return { affected: row ? 1 : 0 };
      },
    ),
  };
}

function sign(secret: string, timestamp: string, body: Buffer): string {
  return (
    "sha256=" +
    createHmac("sha256", secret)
      .update(Buffer.concat([Buffer.from(`${timestamp}.`), body]))
      .digest("hex")
  );
}

const user = {
  id: 101,
  username: "alice",
  email: "alice@x.local",
  role: "admin",
  isActive: true,
};

function buildService(opts: {
  cards?: any[];
  replays?: any[];
  batchDecide?: jest.Mock;
  listItems?: jest.Mock;
  resolveIdentity?: jest.Mock;
  secret?: string;
}) {
  const cardRepo = memoryRepo(opts.cards ?? []);
  const replayRepo = memoryRepo(opts.replays ?? []);
  const approvalCenter = {
    listItems: opts.listItems ?? jest.fn(async () => ({ items: [] })),
    batchDecide: opts.batchDecide ?? jest.fn(async () => ({ results: [] })),
  };
  const imIdentity = {
    resolveIdentity:
      opts.resolveIdentity ??
      jest.fn(async () => ({ verified: true, platformUserId: 101 })),
  };
  const usersService = { findByIdOrNull: jest.fn(async () => user) };
  const cardSender = { send: jest.fn(async () => "sent") };
  const configService = {
    get: jest.fn((key: string) =>
      key === "APPROVAL_IM_CALLBACK_SECRET"
        ? (opts.secret ?? "test-secret")
        : undefined,
    ),
  };
  const service = new ApprovalImCardService(
    cardRepo as any,
    replayRepo as any,
    approvalCenter as any,
    imIdentity as any,
    usersService as any,
    cardSender as any,
    configService as any,
  );
  return {
    service,
    cardRepo,
    replayRepo,
    approvalCenter,
    imIdentity,
    cardSender,
  };
}

describe("ApprovalImCardService.sendCard", () => {
  it("从审批中心读到审批单 → 构造卡片投递 → 落 pending 记录", async () => {
    const listItems = jest.fn(async () => ({
      items: [
        {
          id: "ap-1",
          source: "agent_approval",
          title: "update_task",
          summary: "需要部署",
        },
      ],
    }));
    const cardSender = { send: jest.fn(async () => "sent") };
    const service = new ApprovalImCardService(
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      { listItems, batchDecide: jest.fn() } as any,
      { resolveIdentity: jest.fn() } as any,
      { findByIdOrNull: jest.fn() } as any,
      cardSender as any,
    );

    const card = await service.sendCard({
      source: "agent_approval",
      id: "ap-1",
      channel: AlertChannel.DINGTALK,
    });
    expect(card.status).toBe("pending");
    expect(card.approvalId).toBe("ap-1");
    expect(cardSender.send).toHaveBeenCalledTimes(1);
  });

  it("审批单不存在 → CARD_NOT_FOUND", async () => {
    const { service } = buildService({
      listItems: jest.fn(async () => ({ items: [] })),
    });
    await expect(
      service.sendCard({ source: "agent_approval", id: "missing" }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_IM_CARD_NOT_FOUND" });
  });
});

describe("ApprovalImCardService.handleCallback", () => {
  const cards = [
    {
      id: "card-1",
      source: "agent_approval",
      approvalId: "ap-1",
      actionNonce: "nonce-1",
      status: "pending",
      expiresAt: null,
    },
  ];

  it("未配置密钥 → 503 端点关闭（fail-closed）", async () => {
    const service = new ApprovalImCardService(
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      { listItems: jest.fn(), batchDecide: jest.fn() } as any,
      { resolveIdentity: jest.fn() } as any,
      { findByIdOrNull: jest.fn() } as any,
      { send: jest.fn() } as any,
      { get: jest.fn(() => undefined) } as any,
    );
    await expect(
      service.handleCallback({ nonce: "n", action: "approve" }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_IM_CALLBACK_DISABLED" });
  });

  it("签名校验失败 → 401", async () => {
    const { service } = buildService({ cards, secret: "s" });
    const body = Buffer.from(
      JSON.stringify({ nonce: "nonce-1", action: "approve" }),
    );
    await expect(
      service.handleCallback(
        { nonce: "nonce-1", action: "approve", senderId: "ext-1" },
        body,
        "sha256=deadbeef",
        String(Date.now()),
      ),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_IM_SIGNATURE_INVALID" });
  });

  it("外部身份未绑定内部用户 → 403，不调决策", async () => {
    const resolveIdentity = jest.fn(async () => ({
      verified: false,
      platformUserId: null,
    }));
    const batchDecide = jest.fn();
    const { service } = buildService({ cards, resolveIdentity, batchDecide });
    const timestamp = String(Date.now());
    const body = Buffer.from(
      JSON.stringify({
        nonce: "nonce-1",
        action: "approve",
        senderId: "ext-1",
      }),
    );
    await expect(
      service.handleCallback(
        { nonce: "nonce-1", action: "approve", senderId: "ext-1" },
        body,
        sign("test-secret", timestamp, body),
        timestamp,
      ),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_IM_IDENTITY_UNBOUND" });
    expect(batchDecide).not.toHaveBeenCalled();
  });

  it("同 nonce 重放：幂等返回已存结果，不重复调决策", async () => {
    const replays = [
      {
        cardId: "card-1",
        actionNonce: "nonce-1",
        decisionStatus: "approved",
        message: "已批准",
      },
    ];
    const batchDecide = jest.fn();
    const { service } = buildService({ cards, replays, batchDecide });
    const timestamp = String(Date.now());
    const body = Buffer.from(
      JSON.stringify({
        nonce: "nonce-1",
        action: "approve",
        senderId: "ext-1",
      }),
    );
    const res = await service.handleCallback(
      { nonce: "nonce-1", action: "approve", senderId: "ext-1" },
      body,
      sign("test-secret", timestamp, body),
      timestamp,
    );
    expect(res.replayed).toBe(true);
    expect(res.decisionStatus).toBe("approved");
    expect(batchDecide).not.toHaveBeenCalled();
  });

  it("批准成功：复用审批中心决策，卡片落 approved，账本落库", async () => {
    const batchDecide = jest.fn(async () => ({
      results: [{ source: "agent_approval", id: "ap-1", ok: true }],
    }));
    const { service, replayRepo, cardRepo } = buildService({
      cards,
      batchDecide,
    });
    const timestamp = String(Date.now());
    const body = Buffer.from(
      JSON.stringify({
        nonce: "nonce-1",
        action: "approve",
        senderId: "ext-1",
      }),
    );
    const res = await service.handleCallback(
      { nonce: "nonce-1", action: "approve", senderId: "ext-1" },
      body,
      sign("test-secret", timestamp, body),
      timestamp,
    );
    expect(res.decisionStatus).toBe("approved");
    expect(batchDecide).toHaveBeenCalledTimes(1);
    const [, dto] = (
      batchDecide.mock.calls as unknown as Array<
        [unknown, { items: unknown[] }]
      >
    )[0];
    expect(dto.items).toEqual([{ source: "agent_approval", id: "ap-1" }]);
    expect(replayRepo.state[0].actionNonce).toBe("nonce-1");
    expect(cardRepo.state[0].status).toBe("approved");
  });

  it("审批中心拒绝：卡片落 failed，账本留错误码，如实抛 DECISION_FAILED", async () => {
    const batchDecide = jest.fn(async () => ({
      results: [
        {
          source: "agent_approval",
          id: "ap-1",
          ok: false,
          errorCode: "SELF_APPROVAL",
          message: "四眼原则：不可自批",
        },
      ],
    }));
    const { service, cardRepo, replayRepo } = buildService({
      cards,
      batchDecide,
    });
    const timestamp = String(Date.now());
    const body = Buffer.from(
      JSON.stringify({ nonce: "nonce-1", action: "deny", senderId: "ext-1" }),
    );
    await expect(
      service.handleCallback(
        { nonce: "nonce-1", action: "deny", senderId: "ext-1" },
        body,
        sign("test-secret", timestamp, body),
        timestamp,
      ),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_IM_DECISION_FAILED" });
    expect(cardRepo.state[0].status).toBe("failed");
    expect(replayRepo.state[0].decisionStatus).toBe("failed");
    expect(replayRepo.state[0].errorCode).toBe("SELF_APPROVAL");
  });
});
