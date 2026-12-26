import {
  NotFoundException,
  PayloadTooLargeException,
  type CanActivate,
} from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { createHmac, randomUUID } from "crypto";
import type { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import { UserRole } from "../../users/entities/user.entity";
import type { InboundTriggerDelivery } from "../entities/inbound-trigger-delivery.entity";
import type { InboundTrigger } from "../entities/inbound-trigger.entity";
import { InboundTriggerSimulatorController } from "../inbound-trigger-simulator.controller";
import {
  INBOUND_SIMULATION_STAGES,
  InboundTriggerSimulatorService,
  SimulateInboundTriggerDto,
} from "../inbound-trigger-simulator.service";
import {
  INBOUND_TRIGGER_MAX_PAYLOAD_BYTES,
  INBOUND_TRIGGER_SECRET_PREFIX,
} from "../inbound-trigger.types";

function signHmac(rawBody: Buffer, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

function makeTrigger(overrides: Partial<InboundTrigger> = {}): InboundTrigger {
  const now = new Date();
  return {
    id: overrides.id ?? randomUUID(),
    projectId: null,
    name: "PR Reviewer Webhook",
    sourceType: "github",
    secretEncrypted: `${INBOUND_TRIGGER_SECRET_PREFIX}${"a1b2c3d4".repeat(8)}`,
    matchRules: [{ path: "action", op: "eq", value: "opened" }],
    dedupKeyPath: "pull_request.number",
    coalesceWindowSec: 60,
    targetKind: "employee",
    targetId: randomUUID(),
    sessionStrategy: "isolated",
    promptTemplate:
      "请评审仓库 {{payload.repository.full_name}} 的 PR #{{payload.pull_request.number}}：{{payload.pull_request.title}}",
    enabled: true,
    createdBy: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeReadOnlyRepos(
  initialTriggers: InboundTrigger[] = [],
  initialDeliveries: InboundTriggerDelivery[] = [],
) {
  const triggers = new Map<string, InboundTrigger>(
    initialTriggers.map((t) => [t.id, t]),
  );
  const deliveries: InboundTriggerDelivery[] = [...initialDeliveries];

  const triggerRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = triggers.get(where.id);
      if (!row) return null;
      const clone = { ...row } as Partial<InboundTrigger>;
      delete clone.secretEncrypted;
      return clone as InboundTrigger;
    }),
    createQueryBuilder: jest.fn(() => {
      let filterId: string | undefined;
      let includeSecret = false;
      const qb = {
        addSelect: jest.fn((field: string) => {
          if (field.includes("secretEncrypted")) includeSecret = true;
          return qb;
        }),
        where: jest.fn((_sql: string, params: Record<string, unknown>) => {
          if (typeof params.id === "string") filterId = params.id;
          return qb;
        }),
        getOne: jest.fn(async () => {
          if (!filterId) return null;
          const row = triggers.get(filterId);
          if (!row) return null;
          if (includeSecret) return { ...row };
          const clone = { ...row } as Partial<InboundTrigger>;
          delete clone.secretEncrypted;
          return clone as InboundTrigger;
        }),
      };
      return qb;
    }),
    // 写方法哨兵：任何调用都意味着违反“零落库”不变量
    save: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    remove: jest.fn(),
  };

  const deliveryRepo = {
    createQueryBuilder: jest.fn(() => {
      let triggerId: string | undefined;
      let deliveryId: string | undefined;
      let dedupKey: string | undefined;
      let cutoff: Date | undefined;
      let statuses: string[] | undefined;
      let excludeStatus: string | undefined;
      let requireSession = false;
      let orderDir: "ASC" | "DESC" = "DESC";

      const qb = {
        where: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("triggerId") && params?.triggerId) {
            triggerId = String(params.triggerId);
          }
          return qb;
        }),
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("deliveryId") && params?.deliveryId) {
            deliveryId = String(params.deliveryId);
          }
          if (sql.includes("dedupKey") && params?.dedupKey) {
            dedupKey = String(params.dedupKey);
          }
          if (sql.includes("receivedAt >=") && params?.cutoff instanceof Date) {
            cutoff = params.cutoff;
          }
          if (sql.includes("status IN") && Array.isArray(params?.statuses)) {
            statuses = params.statuses.map(String);
          }
          if (sql.includes("status <>") && params?.dupStatus) {
            excludeStatus = String(params.dupStatus);
          }
          if (sql.includes("sessionId IS NOT NULL")) {
            requireSession = true;
          }
          return qb;
        }),
        orderBy: jest.fn((_col: string, dir?: "ASC" | "DESC") => {
          if (dir) orderDir = dir;
          return qb;
        }),
        limit: jest.fn(() => qb),
        getOne: jest.fn(async () => {
          const matches = deliveries
            .filter((d) => {
              if (triggerId && d.triggerId !== triggerId) return false;
              if (deliveryId && d.deliveryId !== deliveryId) return false;
              if (dedupKey && d.dedupKey !== dedupKey) return false;
              if (cutoff && d.receivedAt.getTime() < cutoff.getTime()) {
                return false;
              }
              if (statuses && !statuses.includes(d.status)) return false;
              if (excludeStatus && d.status === excludeStatus) return false;
              if (requireSession && !d.sessionId) return false;
              return true;
            })
            .sort((a, b) =>
              orderDir === "ASC"
                ? a.receivedAt.getTime() - b.receivedAt.getTime()
                : b.receivedAt.getTime() - a.receivedAt.getTime(),
            );
          return matches[0] ?? null;
        }),
      };
      return qb;
    }),
    save: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    remove: jest.fn(),
  };

  return { triggers, deliveries, triggerRepo, deliveryRepo };
}

function assertZeroDbMutations(repos: ReturnType<typeof makeReadOnlyRepos>) {
  expect(repos.triggerRepo.save).not.toHaveBeenCalled();
  expect(repos.triggerRepo.insert).not.toHaveBeenCalled();
  expect(repos.triggerRepo.update).not.toHaveBeenCalled();
  expect(repos.triggerRepo.delete).not.toHaveBeenCalled();
  expect(repos.triggerRepo.remove).not.toHaveBeenCalled();
  expect(repos.deliveryRepo.save).not.toHaveBeenCalled();
  expect(repos.deliveryRepo.insert).not.toHaveBeenCalled();
  expect(repos.deliveryRepo.update).not.toHaveBeenCalled();
  expect(repos.deliveryRepo.delete).not.toHaveBeenCalled();
  expect(repos.deliveryRepo.remove).not.toHaveBeenCalled();
}

describe("InboundTriggerSimulatorService & Controller (FEAT-INBOUND-SIMULATOR)", () => {
  describe("5-stage pipeline simulation (read-only, zero side effects)", () => {
    it("defaults skipSignatureCheck=true, skips secret read, and returns 5 structured stages", async () => {
      const trigger = makeTrigger();
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const result = await service.simulate(trigger.id, {
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "gh-deliv-101",
        },
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: {
            number: 418,
            title: "fix: harden webhook signature verification",
          },
        },
      });

      expect(result.trigger).toEqual({
        id: trigger.id,
        name: trigger.name,
        sourceType: "github",
        enabled: true,
        targetEmployeeId: trigger.targetId,
        targetKind: "employee",
        targetId: trigger.targetId,
        sessionStrategy: "isolated",
        coalesceWindowSec: 60,
      });
      expect(result.wouldDispatch).toBe(true);
      expect(result.stages.map((s) => s.stage)).toEqual([
        ...INBOUND_SIMULATION_STAGES,
      ]);
      expect(result.stages.map((s) => s.status)).toEqual([
        "pass",
        "skipped",
        "pass",
        "pass",
        "pass",
      ]);
      expect(result.computedDedupeKey).toBe("418");
      expect(result.deliveryId).toBe("gh-deliv-101");
      expect(result.eventType).toBe("pull_request");
      expect(result.renderedPrompt).toBe(
        "请评审仓库 acme/payments-service 的 PR #418：fix: harden webhook signature verification",
      );
      expect(result.coalesceConflict.hasConflict).toBe(false);
      expect(result.coalesceConflict.conflictKind).toBe("none");
      expect(result.sideEffects).toEqual({
        sessionCreated: false,
        databaseMutations: 0,
      });

      // skipSignatureCheck=true 时不读 secretEncrypted 列，且零写盘
      expect(repos.triggerRepo.findOne).toHaveBeenCalledTimes(1);
      expect(repos.triggerRepo.createQueryBuilder).not.toHaveBeenCalled();
      assertZeroDbMutations(repos);
    });

    it("sets targetEmployeeId=null when targetKind is task", async () => {
      const trigger = makeTrigger({ targetKind: "task" });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const result = await service.simulate(trigger.id, {
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 12, title: "chore: clean up" },
        },
      });

      expect(result.trigger.targetKind).toBe("task");
      expect(result.trigger.targetEmployeeId).toBeNull();
      expect(result.trigger.targetId).toBe(trigger.targetId);
    });

    it("throws NotFoundException when trigger does not exist", async () => {
      const repos = makeReadOnlyRepos();
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      await expect(
        service.simulate(randomUUID(), { payload: {} }),
      ).rejects.toThrow(NotFoundException);
    });

    it("marks enabled_check=fail and wouldDispatch=false on disabled trigger while still running all 5 stages", async () => {
      const trigger = makeTrigger({ enabled: false });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const result = await service.simulate(trigger.id, {
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 77, title: "feat: retry queue" },
        },
      });

      expect(result.wouldDispatch).toBe(false);
      expect(result.stages).toHaveLength(5);
      expect(result.stages[0]).toMatchObject({
        stage: "enabled_check",
        status: "fail",
      });
      expect(result.stages[4]).toMatchObject({
        stage: "prompt_render",
        status: "pass",
      });
      expect(result.renderedPrompt).toContain("PR #77");
      assertZeroDbMutations(repos);
    });

    it("marks filter_match=fail and wouldDispatch=false when match rules do not match", async () => {
      const trigger = makeTrigger({
        matchRules: [
          { path: "action", op: "eq", value: "opened" },
          { path: "pull_request.draft", op: "eq", value: "false" },
        ],
      });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const result = await service.simulate(trigger.id, {
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 99, title: "WIP", draft: true },
        },
      });

      expect(result.wouldDispatch).toBe(false);
      expect(result.stages[2]).toMatchObject({
        stage: "filter_match",
        status: "fail",
      });
      expect(result.ruleResults).toEqual([
        expect.objectContaining({
          path: "action",
          matched: true,
          actualPreview: "opened",
        }),
        expect.objectContaining({
          path: "pull_request.draft",
          matched: false,
          actualPreview: "true",
        }),
      ]);
      assertZeroDbMutations(repos);
    });
  });

  describe("real signature verification (skipSignatureCheck=false) & secret isolation", () => {
    it("verifies GitHub X-Hub-Signature-256 HMAC-SHA256 (valid & invalid) and never leaks secret", async () => {
      const secret = `${INBOUND_TRIGGER_SECRET_PREFIX}9f8e7d6c5b4a39281726354453627180aabbccddeeff00112233445566778899`;
      const trigger = makeTrigger({
        sourceType: "github",
        secretEncrypted: secret,
      });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const payload = {
        action: "opened",
        repository: { full_name: "acme/payments-service" },
        pull_request: { number: 418, title: "fix: harden signature check" },
      };
      const rawBodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
      const validSig = signHmac(rawBodyBuf, secret);

      const okRes = await service.simulate(trigger.id, {
        skipSignatureCheck: false,
        headers: {
          "x-github-event": "pull_request",
          "x-hub-signature-256": validSig,
        },
        payload,
      });
      expect(okRes.wouldDispatch).toBe(true);
      expect(okRes.stages[1]).toMatchObject({
        stage: "signature_check",
        status: "pass",
      });
      expect(JSON.stringify(okRes)).not.toContain(secret);

      const badRes = await service.simulate(trigger.id, {
        skipSignatureCheck: false,
        headers: {
          "x-github-event": "pull_request",
          "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
        },
        payload,
      });
      expect(badRes.wouldDispatch).toBe(false);
      expect(badRes.stages[1]).toMatchObject({
        stage: "signature_check",
        status: "fail",
      });
      expect(badRes.stages[1].detail).toContain("signature_mismatch");
      expect(JSON.stringify(badRes)).not.toContain(secret);
      expect(JSON.stringify(badRes)).not.toContain(validSig);
      assertZeroDbMutations(repos);
    });

    it("supports explicit rawBody when HMAC was signed over formatted JSON bytes", async () => {
      const secret = `${INBOUND_TRIGGER_SECRET_PREFIX}11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff`;
      const trigger = makeTrigger({
        sourceType: "hmac_generic",
        secretEncrypted: secret,
        matchRules: [{ path: "event", op: "eq", value: "deployment.failed" }],
        dedupKeyPath: "releaseId",
        promptTemplate: "发布失败：{{payload.service}} ({{payload.releaseId}})",
      });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const payload = {
        event: "deployment.failed",
        service: "order-worker",
        releaseId: "rel-20261226-04",
      };
      const prettyRaw = JSON.stringify(payload, null, 2);
      const sigOverPretty = signHmac(Buffer.from(prettyRaw, "utf8"), secret);

      const res = await service.simulate(trigger.id, {
        skipSignatureCheck: false,
        rawBody: prettyRaw,
        headers: {
          "x-acf-event-type": "deployment.failed",
          "x-acf-signature": sigOverPretty,
        },
        payload,
      });
      expect(res.wouldDispatch).toBe(true);
      expect(res.stages[1].status).toBe("pass");
      expect(res.computedDedupeKey).toBe("rel-20261226-04");
      expect(res.eventType).toBe("deployment.failed");
    });

    it("verifies GitLab X-Gitlab-Token and Alertmanager Bearer/HMAC with encrypted secret via SecretsCryptoService", async () => {
      const plainSecret = `${INBOUND_TRIGGER_SECRET_PREFIX}cafebabe00112233445566778899aabbccddeeff00112233445566778899aabb`;
      const encryptedEnvelope = "enc:v1:mock-iv:mock-tag:mock-ciphertext";
      const mockCrypto = {
        encryptionEnabled: true,
        decryptValue: jest.fn((v: string) =>
          v === encryptedEnvelope ? plainSecret : v,
        ),
      } as unknown as SecretsCryptoService;

      const gitlabTrigger = makeTrigger({
        sourceType: "gitlab",
        secretEncrypted: encryptedEnvelope,
        matchRules: [
          { path: "object_attributes.status", op: "eq", value: "failed" },
        ],
        dedupKeyPath: "object_attributes.id",
        promptTemplate:
          "GitLab 流水线 {{payload.object_attributes.id}} 失败（分支 {{payload.object_attributes.ref}}）",
      });
      const alertTrigger = makeTrigger({
        sourceType: "alertmanager",
        secretEncrypted: encryptedEnvelope,
        matchRules: [{ path: "status", op: "eq", value: "firing" }],
        dedupKeyPath: null,
        promptTemplate: "告警 {{payload.commonLabels.alertname}} 触发中",
      });

      const repos = makeReadOnlyRepos([gitlabTrigger, alertTrigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
        mockCrypto,
      );

      // GitLab token valid
      const glOk = await service.simulate(gitlabTrigger.id, {
        skipSignatureCheck: false,
        headers: {
          "x-gitlab-event": "Pipeline Hook",
          "x-gitlab-token": plainSecret,
        },
        payload: {
          object_kind: "pipeline",
          object_attributes: { id: 90215, ref: "main", status: "failed" },
        },
      });
      expect(glOk.wouldDispatch).toBe(true);
      expect(glOk.stages[1].status).toBe("pass");
      expect(JSON.stringify(glOk)).not.toContain(plainSecret);

      // GitLab token mismatch
      const glFail = await service.simulate(gitlabTrigger.id, {
        skipSignatureCheck: false,
        headers: {
          "x-gitlab-event": "Pipeline Hook",
          "x-gitlab-token": "wrong-token-value",
        },
        payload: {
          object_kind: "pipeline",
          object_attributes: { id: 90215, ref: "main", status: "failed" },
        },
      });
      expect(glFail.wouldDispatch).toBe(false);
      expect(glFail.stages[1].status).toBe("fail");
      expect(glFail.stages[1].detail).toContain("token_mismatch");
      expect(JSON.stringify(glFail)).not.toContain(plainSecret);

      // Alertmanager Bearer valid + default groupKey dedupKey
      const amOk = await service.simulate(alertTrigger.id, {
        skipSignatureCheck: false,
        headers: {
          authorization: `Bearer ${plainSecret}`,
        },
        payload: {
          status: "firing",
          groupKey: '{}:{alertname="HighErrorRate"}',
          commonLabels: { alertname: "HighErrorRate" },
        },
      });
      expect(amOk.wouldDispatch).toBe(true);
      expect(amOk.stages[1].status).toBe("pass");
      expect(amOk.computedDedupeKey).toBe('{}:{alertname="HighErrorRate"}');
      expect(JSON.stringify(amOk)).not.toContain(plainSecret);

      assertZeroDbMutations(repos);
    });

    it("fails signature_check gracefully without throwing 500 if encrypted secret cannot be decrypted", async () => {
      const trigger = makeTrigger({
        sourceType: "github",
        secretEncrypted: "enc:v1:iv:tag:ciphertext",
      });
      const repos = makeReadOnlyRepos([trigger]);
      // secretsCrypto 未配置
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        skipSignatureCheck: false,
        headers: { "x-hub-signature-256": `sha256=${"a".repeat(64)}` },
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 5, title: "test" },
        },
      });

      expect(res.wouldDispatch).toBe(false);
      expect(res.stages[1]).toMatchObject({
        stage: "signature_check",
        status: "fail",
      });
      expect(res.stages[1].detail).toContain("解密失败");
      expect(res.stages[4].status).toBe("pass");
    });
  });

  describe("dedupe & storm coalesce preview (read-only)", () => {
    it("detects coalesce_window conflict and suppresses wouldDispatch without DB writes", async () => {
      const trigger = makeTrigger({ coalesceWindowSec: 120 });
      const activeSessionId = randomUUID();
      const recentDelivery: InboundTriggerDelivery = {
        id: randomUUID(),
        triggerId: trigger.id,
        deliveryId: "prev-delivery-1",
        dedupKey: "418",
        status: "dispatched",
        payloadSummary: {},
        sessionId: activeSessionId,
        errorMessage: null,
        receivedAt: new Date(Date.now() - 15_000),
      };
      const repos = makeReadOnlyRepos([trigger], [recentDelivery]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "new-delivery-2",
        },
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 418, title: "duplicate storm event" },
        },
      });

      expect(res.wouldDispatch).toBe(false);
      expect(res.stages[3]).toMatchObject({
        stage: "dedupe_coalesce_preview",
        status: "warn",
      });
      expect(res.coalesceConflict).toMatchObject({
        hasConflict: true,
        conflictKind: "coalesce_window",
        matchedDeliveryRecordId: recentDelivery.id,
        activeSessionId,
        windowSec: 120,
      });
      expect(res.coalesceConflict.remainingWindowSec).toBeGreaterThan(0);
      expect(res.coalesceConflict.remainingWindowSec).toBeLessThanOrEqual(120);
      assertZeroDbMutations(repos);
    });

    it("detects delivery_id_deduplicated conflict before coalesce window", async () => {
      const trigger = makeTrigger({ coalesceWindowSec: 0 });
      const existingSessionId = randomUUID();
      const firstDelivery: InboundTriggerDelivery = {
        id: randomUUID(),
        triggerId: trigger.id,
        deliveryId: "gh-deliv-dup-99",
        dedupKey: "418",
        status: "dispatched",
        payloadSummary: {},
        sessionId: existingSessionId,
        errorMessage: null,
        receivedAt: new Date(Date.now() - 300_000),
      };
      const repos = makeReadOnlyRepos([trigger], [firstDelivery]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "gh-deliv-dup-99",
        },
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 418, title: "retry delivery" },
        },
      });

      expect(res.wouldDispatch).toBe(false);
      expect(res.coalesceConflict).toMatchObject({
        hasConflict: true,
        conflictKind: "delivery_id_deduplicated",
        matchedDeliveryRecordId: firstDelivery.id,
        activeSessionId: existingSessionId,
      });
      expect(res.stages[3].status).toBe("warn");
      assertZeroDbMutations(repos);
    });

    it("previews active_session_steer without suppressing dispatch when outside coalesce window", async () => {
      const trigger = makeTrigger({
        coalesceWindowSec: 30,
        sessionStrategy: "reuse_active_steer",
      });
      const steerSessionId = randomUUID();
      const olderActiveDelivery: InboundTriggerDelivery = {
        id: randomUUID(),
        triggerId: trigger.id,
        deliveryId: "prev-1",
        dedupKey: "418",
        status: "dispatched",
        payloadSummary: {},
        sessionId: steerSessionId,
        errorMessage: null,
        // 5 分钟前：已过 30s 合并窗口，但仍在 24h Steer 活跃回溯窗口内
        receivedAt: new Date(Date.now() - 5 * 60 * 1000),
      };
      const repos = makeReadOnlyRepos([trigger], [olderActiveDelivery]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        payload: {
          action: "opened",
          repository: { full_name: "acme/payments-service" },
          pull_request: { number: 418, title: "follow-up commit" },
        },
      });

      expect(res.wouldDispatch).toBe(true);
      expect(res.coalesceConflict).toMatchObject({
        hasConflict: false,
        conflictKind: "active_session_steer",
        matchedDeliveryRecordId: olderActiveDelivery.id,
        activeSessionId: steerSessionId,
      });
      expect(res.stages[3].status).toBe("pass");
      assertZeroDbMutations(repos);
    });
  });

  describe("RuntimeSecretScrubber redaction on renderedPrompt & diagnostics", () => {
    it("scrubs both static secrets (API keys/Bearer) and the trigger's own decrypted signing secret", async () => {
      const triggerSecret = `${INBOUND_TRIGGER_SECRET_PREFIX}deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb`;
      const leakedApiKey = "sk-live-secret9876543210abcdef";
      const trigger = makeTrigger({
        sourceType: "gitlab",
        secretEncrypted: triggerSecret,
        matchRules: [],
        promptTemplate: "处理事件：{{payload.note}}",
      });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        skipSignatureCheck: false,
        headers: {
          "x-gitlab-token": triggerSecret,
        },
        payload: {
          note: `echo key=${leakedApiKey} trigger=${triggerSecret}`,
        },
      });

      expect(res.wouldDispatch).toBe(true);
      expect(res.stages[4]).toMatchObject({
        stage: "prompt_render",
        status: "warn",
      });
      expect(res.renderedPrompt).not.toContain(leakedApiKey);
      expect(res.renderedPrompt).not.toContain(triggerSecret);
      expect(JSON.stringify(res)).not.toContain(triggerSecret);
      expect(JSON.stringify(res)).not.toContain(leakedApiKey);
    });

    it("marks prompt_render=fail and wouldDispatch=false if rendered prompt is empty", async () => {
      const trigger = makeTrigger({
        matchRules: [],
        promptTemplate: "{{payload.nonexistent_field}}",
      });
      const repos = makeReadOnlyRepos([trigger]);
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );

      const res = await service.simulate(trigger.id, {
        payload: { foo: "bar" },
      });

      expect(res.renderedPrompt).toBe("");
      expect(res.stages[4]).toMatchObject({
        stage: "prompt_render",
        status: "fail",
      });
      expect(res.wouldDispatch).toBe(false);
    });
  });

  describe("sample-payloads catalog, controller guards & DTO validation", () => {
    it("returns all 4 source categories (7 presets) and supports sourceType filtering with deep clones", () => {
      const repos = makeReadOnlyRepos();
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );
      const controller = new InboundTriggerSimulatorController(service);

      const all = controller.getSamplePayloads({});
      expect(all.items).toHaveLength(7);
      expect(all.bySourceType.github.map((i) => i.eventKey)).toEqual([
        "push",
        "pull_request",
        "issues",
      ]);
      expect(all.bySourceType.gitlab.map((i) => i.eventKey)).toEqual([
        "merge_request",
        "pipeline",
      ]);
      expect(all.bySourceType.alertmanager.map((i) => i.eventKey)).toEqual([
        "firing",
      ]);
      expect(all.bySourceType.hmac_generic).toHaveLength(1);

      for (const sample of all.items) {
        expect(Object.keys(sample.headers).length).toBeGreaterThan(0);
        expect(Object.keys(sample.payload).length).toBeGreaterThan(0);
      }

      // 确认返回深拷贝，避免调用方污染目录
      all.items[0].payload.ref = "mutated";
      const ghOnly = controller.getSamplePayloads({ sourceType: "github" });
      expect(ghOnly.items).toHaveLength(3);
      expect(ghOnly.items[0].payload.ref).toBe("refs/heads/main");
    });

    it("rejects oversized simulated payload (> 256 KiB) with PayloadTooLargeException", () => {
      const repos = makeReadOnlyRepos();
      const service = new InboundTriggerSimulatorService(
        repos.triggerRepo as unknown as Repository<InboundTrigger>,
        repos.deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
      );
      const controller = new InboundTriggerSimulatorController(service);

      expect(() =>
        controller.simulate(randomUUID(), {
          payload: {
            blob: "x".repeat(INBOUND_TRIGGER_MAX_PAYLOAD_BYTES + 1024),
          },
        }),
      ).toThrow(PayloadTooLargeException);
    });

    it("enforces class-level @UseGuards(JwtAuthGuard) + @Roles(UserRole.ADMIN) without @WriteGuard or @Public", () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        InboundTriggerSimulatorController,
      ) as Array<new (...args: unknown[]) => CanActivate>;
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        InboundTriggerSimulatorController,
      ) as UserRole[];
      const isPublic = Reflect.getMetadata(
        IS_PUBLIC_KEY,
        InboundTriggerSimulatorController,
      ) as boolean | undefined;
      const simulateWriteGuard = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        InboundTriggerSimulatorController.prototype.simulate,
      );

      expect(guards).toContain(JwtAuthGuard);
      expect(roles).toEqual([UserRole.ADMIN]);
      expect(isPublic).toBeUndefined();
      expect(simulateWriteGuard).toBeUndefined();
    });

    it("validates SimulateInboundTriggerDto headers strictly via class-validator", async () => {
      const validDto = plainToInstance(SimulateInboundTriggerDto, {
        payload: { event: "ping" },
        headers: { "x-acf-event-type": "ping" },
        skipSignatureCheck: false,
      });
      expect(await validate(validDto)).toHaveLength(0);

      const invalidDto = plainToInstance(SimulateInboundTriggerDto, {
        payload: { event: "ping" },
        headers: { "x-bad": 12345 },
      });
      const errors = await validate(invalidDto);
      expect(errors.length).toBeGreaterThan(0);
    });
  });
});
