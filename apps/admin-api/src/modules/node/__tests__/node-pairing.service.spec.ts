import { BadRequestException, RequestMethod } from "@nestjs/common";
import {
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { FindOperator } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { Node } from "../entities/node.entity";
import { NodePairingRequest } from "../entities/node-pairing-request.entity";
import { NodeController } from "../node.controller";
import { NodeModule } from "../node.module";
import { NodePairingController } from "../node-pairing.controller";
import {
  NODE_PAIRING_TTL_MS,
  NodeGovernanceActor,
  NodePairingService,
} from "../node-pairing.service";
import {
  computeEffectiveCommands,
  diffDeclaredCommandSurface,
  publicKeyDigestsEqual,
} from "../node-surface-policy.util";

const PUBKEY_A = "a".repeat(64);
const PUBKEY_B = "b".repeat(64);

const OWNER: NodeGovernanceActor = {
  id: 101,
  username: "alice",
  role: UserRole.USER,
};

const OTHER_USER: NodeGovernanceActor = {
  id: 202,
  username: "bob",
  role: UserRole.USER,
};

const ADMIN: NodeGovernanceActor = {
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
};

function matchCondition(cond: unknown, actual: unknown): boolean {
  if (cond instanceof FindOperator) {
    if (cond.type === "in") {
      return (cond.value as unknown[]).includes(actual);
    }
    if (cond.type === "not") {
      return actual !== cond.value;
    }
    if (cond.type === "lessThanOrEqual") {
      if (actual instanceof Date && cond.value instanceof Date) {
        return actual.getTime() <= cond.value.getTime();
      }
      return (actual as number) <= (cond.value as number);
    }
    if (cond.type === "moreThan") {
      if (actual instanceof Date && cond.value instanceof Date) {
        return actual.getTime() > cond.value.getTime();
      }
      return (actual as number) > (cond.value as number);
    }
    throw new Error(`unsupported FindOperator in spec: ${cond.type}`);
  }
  return actual === cond;
}

function matchWhere(
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(where ?? {}).every(([key, cond]) =>
    matchCondition(cond, row[key]),
  );
}

function makeMemoryRepo<T extends Record<string, unknown>>(initial: T[] = []) {
  const rows: T[] = initial.map((r) => ({ ...r }));

  const repo = {
    rows,
    findOne: jest.fn(async ({ where }: { where?: Record<string, unknown> }) => {
      const hit = rows.find((r) => matchWhere(where, r));
      return hit ? ({ ...hit } as T) : null;
    }),
    find: jest.fn(
      async ({
        where,
        take,
      }: {
        where?: Record<string, unknown>;
        order?: Record<string, unknown>;
        take?: number;
      }) => {
        const matched = rows
          .filter((r) => matchWhere(where, r))
          .sort((a, b) => {
            const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
            const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
            return tb - ta;
          });
        const sliced =
          typeof take === "number" ? matched.slice(0, take) : matched;
        return sliced.map((r) => ({ ...r }) as T);
      },
    ),
    insert: jest.fn(async (row: Partial<T>) => {
      rows.push({ ...row } as T);
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          if (matchWhere(where, row)) {
            Object.assign(row, patch, { updatedAt: new Date() });
            affected += 1;
          }
        }
        return { affected };
      },
    ),
    manager: undefined as unknown,
  };

  return repo;
}

function createHarness(
  options: {
    initialTime?: Date;
    allowlist?: readonly string[];
    initialNodes?: Partial<Node>[];
  } = {},
) {
  let currentTime = new Date(options.initialTime ?? "2026-12-26T10:00:00.000Z");
  const pairingRepo = makeMemoryRepo<
    NodePairingRequest & Record<string, unknown>
  >([]);
  const nodeRepo = makeMemoryRepo<Node & Record<string, unknown>>(
    (options.initialNodes ?? []).map(
      (n) =>
        ({
          id: "node-1",
          deviceFingerprint: "fp-macbook-1",
          machineTokenHash: "0".repeat(64),
          ownerUserId: OWNER.id,
          executorId: null,
          capabilityProfile: "personal",
          assetOwnership: "personal",
          status: "online",
          resourceLimits: {},
          clientVersion: "1.0.0",
          lastHeartbeatAt: currentTime,
          declaredCommandsJson: [],
          approvedCommandsJson: [],
          pendingCommandsJson: [],
          surfaceReviewedAt: null,
          createdAt: currentTime,
          updatedAt: currentTime,
          ...n,
        }) as Node & Record<string, unknown>,
    ),
  );

  // 简易内存事务：异常时回滚两张内存表，验证真实原子语义。
  const manager = {
    transaction: jest.fn(
      async <T>(work: (em: unknown) => Promise<T>): Promise<T> => {
        const pairingSnapshot = pairingRepo.rows.map((r) => ({ ...r }));
        const nodeSnapshot = nodeRepo.rows.map((r) => ({ ...r }));
        const txManager = {
          getRepository: (entity: unknown) => {
            if (entity === NodePairingRequest) return pairingRepo;
            if (entity === Node) return nodeRepo;
            throw new Error(
              `unexpected entity in transaction: ${String(entity)}`,
            );
          },
        };
        try {
          return await work(txManager);
        } catch (err) {
          pairingRepo.rows.splice(
            0,
            pairingRepo.rows.length,
            ...pairingSnapshot,
          );
          nodeRepo.rows.splice(0, nodeRepo.rows.length, ...nodeSnapshot);
          throw err;
        }
      },
    ),
  };
  pairingRepo.manager = manager;
  nodeRepo.manager = manager;

  const audit = { log: jest.fn(async () => undefined) };

  const service = new NodePairingService(
    pairingRepo as never,
    nodeRepo as never,
    audit as never,
    options.allowlist ?? [
      "fs.read",
      "fs.list",
      "gui.click",
      "browser.navigate",
      "shell.exec",
    ],
    () => new Date(currentTime.getTime()),
  );

  return {
    service,
    pairingRepo,
    nodeRepo,
    audit,
    advanceMs: (ms: number) => {
      currentTime = new Date(currentTime.getTime() + ms);
    },
    now: () => new Date(currentTime.getTime()),
  };
}

describe("node-surface-policy.util（三方交集与零漂移差集）", () => {
  it("computeEffectiveCommands 严格执行 declared ∩ approved ∩ platformAllowlist 且 fail-closed", () => {
    expect(
      computeEffectiveCommands(
        ["FS.Read", "gui.click", "shell.exec", "custom.forbidden"],
        ["fs.read", "shell.exec", "custom.forbidden", "removed.cmd"],
        ["fs.read", "gui.click", "shell.exec"],
      ),
    ).toEqual(["fs.read", "shell.exec"]);

    // 平台白名单为空必须 fail-closed 返回空，绝非全放行。
    expect(computeEffectiveCommands(["fs.read"], ["fs.read"], [])).toEqual([]);
    expect(computeEffectiveCommands(["fs.read"], [], ["fs.read"])).toEqual([]);
    expect(computeEffectiveCommands([], ["fs.read"], ["fs.read"])).toEqual([]);
  });

  it("diffDeclaredCommandSurface 保留既有已批命令，仅将新增命令挂入 newlyPending", () => {
    const diff = diffDeclaredCommandSurface(
      ["fs.read", "fs.list"],
      ["fs.list", "fs.read", "gui.click", "shell.exec", "browser.navigate"],
    );
    expect(diff.preservedApproved).toEqual(["fs.list", "fs.read"]);
    expect(diff.activeApproved).toEqual(["fs.list", "fs.read"]);
    expect(diff.newlyPending).toEqual([
      "browser.navigate",
      "gui.click",
      "shell.exec",
    ]);
    expect(diff.removedFromDeclared).toEqual([]);
    expect(diff.hasPendingDrift).toBe(true);
  });

  it("publicKeyDigestsEqual 正确区分一致、大小写归一与变更", () => {
    expect(publicKeyDigestsEqual(null, null)).toBe(true);
    expect(publicKeyDigestsEqual(PUBKEY_A, PUBKEY_A.toUpperCase())).toBe(true);
    expect(publicKeyDigestsEqual(PUBKEY_A, PUBKEY_B)).toBe(false);
    expect(publicKeyDigestsEqual(PUBKEY_A, null)).toBe(false);
  });
});

describe("NodePairingService（两阶段配对 + 命令面零漂移）", () => {
  it("同公钥重连滑动刷新 5 分钟 TTL 且不产生重复行", async () => {
    const h = createHarness();

    const first = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-laptop-1",
      deviceName: "Alice MacBook",
      platform: "darwin",
      publicKeySha256: PUBKEY_A,
      requestedCommands: ["fs.read", "fs.list"],
    });
    expect(first.action).toBe("created");
    expect(first.supersededRequestId).toBeNull();
    expect(h.pairingRepo.rows).toHaveLength(1);
    const firstExpires = first.request.expiresAt.getTime();
    expect(firstExpires - h.now().getTime()).toBe(NODE_PAIRING_TTL_MS);

    // 3 分钟后笔记本休眠重连，公钥未变 → 复用同一行并滑动顺延 5 分钟。
    h.advanceMs(3 * 60 * 1000);
    const second = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-laptop-1",
      deviceName: "Alice MacBook Pro",
      platform: "darwin",
      publicKeySha256: PUBKEY_A,
      requestedCommands: ["fs.read", "fs.list", "gui.click"],
    });
    expect(second.action).toBe("refreshed");
    expect(second.request.id).toBe(first.request.id);
    expect(second.request.deviceName).toBe("Alice MacBook Pro");
    expect(second.request.requestedCommands).toEqual([
      "fs.list",
      "fs.read",
      "gui.click",
    ]);
    expect(second.request.expiresAt.getTime()).toBe(
      h.now().getTime() + NODE_PAIRING_TTL_MS,
    );
    expect(h.pairingRepo.rows).toHaveLength(1);
  });

  it("公钥摘要变化时将前序 pending 置为 superseded 并签发新请求", async () => {
    const h = createHarness();

    const first = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-laptop-1",
      deviceName: "Alice MacBook",
      platform: "darwin",
      publicKeySha256: PUBKEY_A,
      requestedCommands: ["fs.read"],
    });

    h.advanceMs(60 * 1000);
    const rotated = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-laptop-1",
      deviceName: "Alice MacBook",
      platform: "darwin",
      publicKeySha256: PUBKEY_B,
      requestedCommands: ["fs.read", "shell.exec"],
    });

    expect(rotated.action).toBe("superseded_and_created");
    expect(rotated.supersededRequestId).toBe(first.request.id);
    expect(rotated.request.id).not.toBe(first.request.id);
    expect(rotated.request.status).toBe("pending");
    expect(rotated.request.publicKeySha256).toBe(PUBKEY_B);

    const prior = h.pairingRepo.rows.find((r) => r.id === first.request.id);
    expect(prior?.status).toBe("superseded");
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "node.pairing.superseded",
        resourceId: rotated.request.id,
      }),
    );
  });

  it("审批配对支持初始放行子集、自动建节点并计算严格三方交集，同时隔离跨用户访问", async () => {
    const h = createHarness({
      allowlist: ["fs.read", "fs.list", "gui.click"],
    });

    const submitted = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-laptop-2",
      deviceName: "Alice Work Mac",
      platform: "darwin",
      publicKeySha256: PUBKEY_A,
      requestedCommands: ["fs.read", "fs.list", "gui.click", "shell.exec"],
    });

    // 非属主普通用户既看不到，也无法审批（422 不泄露存在性）。
    expect(await h.service.listPairingRequests(OTHER_USER, {})).toEqual([]);
    await expect(
      h.service.approvePairingRequest(submitted.request.id, OTHER_USER, {}),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RELATED_RESOURCE_NOT_FOUND,
    });

    // ADMIN 可以看到全部申请。
    expect(await h.service.listPairingRequests(ADMIN, {})).toHaveLength(1);

    // 审批仅放行 fs.read 与 shell.exec（其中 shell.exec 不在平台白名单内）。
    const approved = await h.service.approvePairingRequest(
      submitted.request.id,
      ADMIN,
      {
        approvedCommands: ["fs.read", "shell.exec"],
        reviewNote: "Initial minimal approval",
      },
    );

    expect(approved.request.status).toBe("approved");
    expect(approved.request.nodeId).toBe(approved.nodeId);
    expect(approved.declaredCommands).toEqual([
      "fs.list",
      "fs.read",
      "gui.click",
      "shell.exec",
    ]);
    expect(approved.approvedCommands).toEqual(["fs.read", "shell.exec"]);
    expect(approved.pendingCommands).toEqual(["fs.list", "gui.click"]);
    // 严格三方交集：shell.exec 虽被批准但不在平台白名单 → 被裁剪！
    expect(approved.effectiveCommands).toEqual(["fs.read"]);
    expect(h.nodeRepo.rows).toHaveLength(1);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "node.pairing.approve",
        resourceId: submitted.request.id,
      }),
    );
  });

  it("超时未批的配对请求自动转为 expired，禁止再审批或拒绝", async () => {
    const h = createHarness();

    const submitted = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-expired-1",
      deviceName: "Temp Mac",
      platform: "darwin",
      requestedCommands: ["fs.read"],
    });

    h.advanceMs(NODE_PAIRING_TTL_MS + 1000);

    await expect(
      h.service.approvePairingRequest(submitted.request.id, OWNER, {}),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });
    await expect(
      h.service.rejectPairingRequest(submitted.request.id, OWNER, {}),
    ).rejects.toBeInstanceOf(BadRequestException);

    const row = h.pairingRepo.rows.find((r) => r.id === submitted.request.id);
    expect(row?.status).toBe("expired");
  });

  it("拒绝配对请求写入 rejected 状态与审计记录", async () => {
    const h = createHarness();

    const submitted = await h.service.submitPairingRequest(OWNER, {
      deviceFingerprint: "fp-reject-1",
      deviceName: "Unknown Device",
      platform: "linux",
      requestedCommands: ["shell.exec"],
    });

    const rejected = await h.service.rejectPairingRequest(
      submitted.request.id,
      OWNER,
      { reviewNote: "Unrecognized device" },
    );

    expect(rejected.status).toBe("rejected");
    expect(rejected.reviewedByUserId).toBe(OWNER.id);
    expect(rejected.reviewNote).toBe("Unrecognized device");
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "node.pairing.reject",
        resourceId: submitted.request.id,
      }),
    );
  });

  it("桌面升级申报新敏感命令：已批命令零中断，仅新增命令挂入 pending，分批审批与撤权生效", async () => {
    const h = createHarness({
      allowlist: ["fs.read", "fs.list", "gui.click", "browser.navigate"],
      initialNodes: [
        {
          id: "node-upgrade-1",
          ownerUserId: OWNER.id,
          status: "online",
          declaredCommandsJson: ["fs.list", "fs.read"],
          approvedCommandsJson: ["fs.list", "fs.read"],
          pendingCommandsJson: [],
        },
      ],
    });

    // 桌面升级新增 gui.click / browser.navigate / shell.exec
    const declared = await h.service.declareCommandSurface(
      "node-upgrade-1",
      OWNER,
      {
        declaredCommands: [
          "fs.read",
          "fs.list",
          "gui.click",
          "browser.navigate",
          "shell.exec",
        ],
      },
    );

    // 已批命令完全不中断！
    expect(declared.approvedCommands).toEqual(["fs.list", "fs.read"]);
    expect(declared.effectiveCommands).toEqual(["fs.list", "fs.read"]);
    // 仅新增的 3 个命令进入 pending
    expect(declared.pendingCommands).toEqual([
      "browser.navigate",
      "gui.click",
      "shell.exec",
    ]);
    expect(declared.hasPendingDrift).toBe(true);

    // 仅批准 gui.click，明确拒绝 shell.exec，browser.navigate 留在 pending
    const partial = await h.service.approveCommandSurface(
      "node-upgrade-1",
      OWNER,
      {
        approveCommands: ["gui.click"],
        rejectCommands: ["shell.exec"],
        reviewNote: "Allow GUI click only",
      },
    );

    expect(partial.approvedCommands).toEqual([
      "fs.list",
      "fs.read",
      "gui.click",
    ]);
    expect(partial.pendingCommands).toEqual(["browser.navigate"]);
    expect(partial.effectiveCommands).toEqual([
      "fs.list",
      "fs.read",
      "gui.click",
    ]);
    expect(partial.surfaceReviewedAt).toBeInstanceOf(Date);

    // 不允许凭空批准节点未声明的命令
    await expect(
      h.service.approveCommandSurface("node-upgrade-1", OWNER, {
        approveCommands: ["app.launch"],
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
    });

    // 即时回收已批命令 gui.click，同时批准剩余 pending（browser.navigate）
    const finalSurface = await h.service.approveCommandSurface(
      "node-upgrade-1",
      ADMIN,
      {
        approveCommands: ["browser.navigate"],
        revokeCommands: ["gui.click"],
      },
    );
    expect(finalSurface.approvedCommands).toEqual([
      "browser.navigate",
      "fs.list",
      "fs.read",
    ]);
    expect(finalSurface.pendingCommands).toEqual([]);
    expect(finalSurface.effectiveCommands).toEqual([
      "browser.navigate",
      "fs.list",
      "fs.read",
    ]);
    expect(finalSurface.hasPendingDrift).toBe(false);
  });
});

describe("NodePairingController 与 NodeModule 路由顺序及鉴权声明", () => {
  it("NodeModule 中 NodePairingController 注册在 NodeController 之前（防 :id 遮蔽）", () => {
    const controllers = Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      NodeModule,
    ) as unknown[];
    expect(controllers.indexOf(NodePairingController)).toBeGreaterThanOrEqual(
      0,
    );
    expect(controllers.indexOf(NodeController)).toBeGreaterThanOrEqual(0);
    expect(controllers.indexOf(NodePairingController)).toBeLessThan(
      controllers.indexOf(NodeController),
    );
  });

  it("控制器全部写端点仅声明 @WriteGuard(scope=authenticated) 且不与 @Roles 共存", () => {
    expect(Reflect.getMetadata(PATH_METADATA, NodePairingController)).toBe(
      "nodes",
    );

    const writeHandlers = [
      "submitPairingRequest",
      "approvePairingRequest",
      "rejectPairingRequest",
      "declareCommandSurface",
      "approveCommandSurface",
    ] as const;

    for (const name of writeHandlers) {
      const fn = NodePairingController.prototype[name];
      expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(ROLES_KEY, fn)).toBeUndefined();
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, fn)).toMatchObject({
        scope: "authenticated",
      });
    }
  });
});
