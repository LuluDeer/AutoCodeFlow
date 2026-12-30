/**
 * R87-A2 · 真 Nest HTTP + 真 PG e2e：补测 R86-V2 自报未覆盖的四个分支（AGENTS §4.4 第 3 级）。
 *
 * 覆盖（全部断言真实副作用）：
 *  1) 一句话雇员工成功路径：未过期草稿令牌 + 已 seed 能力 key → 201；employee 行（status=draft）
 *     + employee_version 行（status=draft、version=1、capability_set 含 key）+ 响应 pendingGrants。
 *  2) 读游标并发 upsert：Promise.all 两路 POST（seq=5 / seq=7）→ 最终 lastReadSeq=7（GREATEST 单调），
 *     DB 行=7；再 POST seq=3 → 仍 7。
 *  3) 交付回执非 admin 可见：from_user_id 命中 → 200；employee_grant（userId + principal_kind=user
 *     + status=active）命中 → 200；无关系用户 → 404 STATUS_NOT_FOUND。
 *  4) 群聊唤醒回帖（offline fallback，不接 AI）：employee 成员 listen_mode=active →
 *     回帖行存在（reply_to_message_id=原消息 id、sender_type=employee、content 含兜底特征）。
 *
 * 隔离：独立 schema 前缀 r87e2e_，只连 *_test 库，结束 DROP SCHEMA … CASCADE。
 * 迁移：103 / 209 / 235 / 382 / 457 / 461 / 462 / 463 / 464（真 DDL 跑在真 PG 上）。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand r87-a2
 */
import { randomUUID } from "node:crypto";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import request from "supertest";

import { CreateCapabilities1790000000103 } from "../src/migrations/1790000000103-CreateCapabilities";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddAgentSessionReadCursors1790000000457 } from "../src/migrations/1790000000457-AddAgentSessionReadCursors";
import { AddChatGroups1790000000461 } from "../src/migrations/1790000000461-AddChatGroups";
import { AddEmployeeDeliveryReplies1790000000462 } from "../src/migrations/1790000000462-AddEmployeeDeliveryReplies";
import { AddChatGroupMessageIdempotency1790000000463 } from "../src/migrations/1790000000463-AddChatGroupMessageIdempotency";
import { AddEmployeeDeliveryNoticeState1790000000464 } from "../src/migrations/1790000000464-AddEmployeeDeliveryNoticeState";

import { ChatGroup } from "../src/modules/group-chat/entities/chat-group.entity";
import { ChatGroupMember } from "../src/modules/group-chat/entities/chat-group-member.entity";
import { ChatGroupMessage } from "../src/modules/group-chat/entities/chat-group-message.entity";
import { GroupChatController } from "../src/modules/group-chat/group-chat.controller";
import { GroupChatService } from "../src/modules/group-chat/group-chat.service";
import { EmployeeDeliveryReply } from "../src/modules/employee-delivery/entities/employee-delivery-reply.entity";
import { EmployeeDeliveryController } from "../src/modules/employee-delivery/employee-delivery.controller";
import { EmployeeDeliveryService } from "../src/modules/employee-delivery/employee-delivery.service";
import { EmployeeDelegation } from "../src/modules/employee-delegation/entities/employee-delegation.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeTrigger } from "../src/modules/employee/entities/employee-trigger.entity";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
import { EmployeeTriggerService } from "../src/modules/employee/trigger/employee-trigger.service";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { EmployeeOnboardingController } from "../src/modules/employee-onboarding/employee-onboarding.controller";
import { EmployeeOnboardingService } from "../src/modules/employee-onboarding/employee-onboarding.service";
import { signOnboardingDraftToken } from "../src/modules/employee-onboarding/onboarding-draft.util";
import { AgentInteractionController } from "../src/modules/agent/agent-interaction.controller";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AgentToolCallTimelineService } from "../src/modules/agent/runtime/agent-tool-call-timeline.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { AppError } from "../src/common/errors/app-error";
import {
  DB,
  countRows,
  createDbHarness,
  destroyDbHarness,
  exec,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";

const SCHEMA = `r87e2e_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
const SECRET = "r87-a2-e2e-jwt-refresh-secret";
const CAP_KEY = "r87-cap-alpha";

const ADMIN = {
  id: 8710,
  username: "r87a2-admin",
  email: "r87a2-admin@autoflow.local",
  role: "admin",
} as const;
const OWNER = {
  id: 8711,
  username: "r87a2-owner",
  email: "r87a2-owner@autoflow.local",
  role: "user",
} as const;
const OTHER = {
  id: 8712,
  username: "r87a2-other",
  email: "r87a2-other@autoflow.local",
  role: "user",
} as const;
const STRANGER = {
  id: 8713,
  username: "r87a2-stranger",
  email: "r87a2-stranger@autoflow.local",
  role: "user",
} as const;
const USERS = new Map<
  number,
  typeof ADMIN | typeof OWNER | typeof OTHER | typeof STRANGER
>([
  [ADMIN.id, ADMIN],
  [OWNER.id, OWNER],
  [OTHER.id, OTHER],
  [STRANGER.id, STRANGER],
]);

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    const user = USERS.get(Number(raw));
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  },
};

const configStub = {
  get: (key: string) => (key === "jwt.refreshSecret" ? SECRET : undefined),
};

let h: DbHarness | null = null;

const sessionsStub = {
  requireById: async (id: string) => {
    const rows = (await h!.ds.query(
      `SELECT "id", "createdBy", "assignedToUserId" FROM "agent_sessions" WHERE "id" = $1::uuid`,
      [id],
    )) as Array<{
      id: string;
      createdBy: string | null;
      assignedToUserId: number | null;
    }>;
    if (!rows[0]) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
    }
    return rows[0];
  },
};

const ENTITIES = [
  ChatGroup,
  ChatGroupMember,
  ChatGroupMessage,
  EmployeeDeliveryReply,
  EmployeeDelegation,
  EmployeeGrant,
  Capability,
  Employee,
  EmployeeVersion,
  EmployeeTrigger,
];

async function buildApp(): Promise<INestApplication> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: ENTITIES,
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature(ENTITIES),
    ],
    controllers: [
      GroupChatController,
      EmployeeDeliveryController,
      EmployeeOnboardingController,
      AgentInteractionController,
    ],
    providers: [
      GroupChatService,
      EmployeeDeliveryService,
      EmployeeOnboardingService,
      EmployeeService,
      EmployeeVersionService,
      { provide: EmployeeTriggerService, useValue: {} },
      { provide: ConfigService, useValue: configStub },
      {
        provide: AgentEventStreamService,
        useFactory: (ds: DataSource) =>
          new AgentEventStreamService(
            configStub as any,
            sessionsStub as any,
            ds,
          ),
        inject: [DataSource],
      },
      { provide: AgentToolCallTimelineService, useValue: {} },
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  return app;
}

const asUser = (userId: number, r: request.Test): request.Test =>
  r.set("x-test-user", String(userId));

beforeAll(async () => {
  h = await createDbHarness(SCHEMA);

  // 462 的 FK 指向 employee_delegations：按 EmployeeDelegation 实体列建最小表。
  await h.qr.query(`
    CREATE TABLE "employee_delegations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "from_employee_id" uuid NOT NULL,
      "to_employee_id" uuid NOT NULL,
      "from_user_id" int NOT NULL,
      "root_id" uuid NULL,
      "depth" int NOT NULL DEFAULT 1,
      "parent_delegation_id" uuid NULL,
      "title" varchar(200) NOT NULL,
      "handoff_note" text NOT NULL,
      "expected_outcome" text NULL,
      "status" varchar(16) NOT NULL DEFAULT 'pending',
      "work_item_id" uuid NULL,
      "decided_by_user_id" int NULL,
      "decided_at" timestamptz NULL,
      "reject_reason" text NULL,
      "return_reason" text NULL,
      "due_at" timestamptz NULL,
      "dispatch_status" varchar(32) NOT NULL DEFAULT 'pending_dispatch',
      "orchestration_run_id" uuid NULL,
      "node_run_id" uuid NULL,
      "dispatched_at" timestamptz NULL,
      "dispatch_last_error" varchar(500) NULL,
      "deliverable_ids" jsonb NULL,
      "structured_context" jsonb NULL,
      "source_session_id" uuid NULL,
      "saved_graph_id" uuid NULL,
      "roundtable_project_id" uuid NULL,
      "roundtable_room_id" uuid NULL,
      "roundtable_turn_id" uuid NULL,
      "roundtable_action_item_id" varchar(64) NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      "version" int NOT NULL DEFAULT 1
    )
  `);

  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddAgentSessionReadCursors1790000000457(),
    new AddChatGroups1790000000461(),
    new AddEmployeeDeliveryReplies1790000000462(),
    new AddChatGroupMessageIdempotency1790000000463(),
    new AddEmployeeDeliveryNoticeState1790000000464(),
  ]) {
    await migration.up(h.qr);
  }

  // Capability 实体在 103 之后还有列（107 / 248 / 253 等）——按实体列补 nullable 列，供真 repo 查询。
  for (const ddl of [
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "owner" varchar(128) NULL`,
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "backer" varchar(128) NULL`,
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "versionPin" varchar(64) NULL`,
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "attestation" jsonb NULL`,
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "contentHash" varchar(64) NULL`,
    `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "publishedVersionId" uuid NULL`,
  ]) {
    await h.qr.query(ddl);
  }

  // base harness 的 agent_sessions 只有 id：补归属校验读的两列；agent_events 只建被未读计数查的两列。
  await h.qr.query(
    `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "createdBy" varchar(64) NULL`,
  );
  await h.qr.query(
    `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "assignedToUserId" int NULL`,
  );
  await h.qr.query(
    `CREATE TABLE "agent_events" ("id" bigserial PRIMARY KEY, "sessionId" uuid NOT NULL, "seq" int NOT NULL)`,
  );

  // employee_grant：按 EmployeeGrant 实体列建最小表（不跑 211 的整包迁移）。
  await h.qr.query(`
    CREATE TABLE "employee_grant" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "employee_id" uuid NOT NULL,
      "user_id" int NULL,
      "principal_kind" varchar(16) NOT NULL DEFAULT 'user',
      "principal_ref" varchar(64) NULL,
      "parent_grant_id" uuid NULL,
      "capability_subset" jsonb NOT NULL DEFAULT '[]'::jsonb,
      "scope_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
      "quota" jsonb NOT NULL DEFAULT '{}'::jsonb,
      "device_binding" jsonb NOT NULL DEFAULT '[]'::jsonb,
      "expiry_at" timestamptz NULL,
      "status" varchar(16) NOT NULL DEFAULT 'active',
      "granted_by" varchar(64) NULL,
      "granted_at" timestamptz NOT NULL DEFAULT now(),
      "revoked_at" timestamptz NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);

  for (const user of [ADMIN, OWNER, OTHER, STRANGER]) {
    await seedUser(h, { ...user, password: "r87a2-not-a-real-password" });
  }

  // 合法能力 key（enabled 默认 true）——onboarding 成功路径的 assertCapabilitiesExist 要查到它。
  await exec(
    h,
    `INSERT INTO "capabilities" ("key", "kind", "label", "manifest") VALUES ($1, 'tool', $2, '{}'::jsonb)`,
    [CAP_KEY, "R87 能力"],
  );
});

afterAll(async () => {
  await destroyDbHarness(h, SCHEMA);
  h = null;
});

describe("R87-A2 真 Nest HTTP + 真 PG：R86-V2 未覆盖的四个分支", () => {
  it("1) 一句话雇员工成功路径：有效令牌 + 合法能力 key → 201；employee 行 + 版本草稿行 + pendingGrants", async () => {
    const app = await buildApp();
    const token = signOnboardingDraftToken(
      {
        v: 1,
        exp: Date.now() + 10 * 60_000,
        projectId: null,
        source: "heuristic",
        name: "R87 入职员工",
        title: "R87 岗位",
        personaPrompt: "R87 人格",
        capabilitySet: [CAP_KEY],
        triggerConfig: [],
        memoryPolicy: {},
        approvalPolicy: {},
      },
      SECRET,
    );

    const res = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(
        `/api/employee-onboarding/draft/${encodeURIComponent(token)}/apply`,
      ),
    )
      .send({})
      .expect(201);

    expect(res.body.pendingGrants).toEqual([CAP_KEY]);
    expect(typeof res.body.employeeId).toBe("string");
    expect(typeof res.body.versionId).toBe("string");

    const emp = (await exec(
      h!,
      `SELECT "name", "status", "created_by" AS "createdBy" FROM "employee" WHERE "id" = $1`,
      [res.body.employeeId],
    )) as Array<{ name: string; status: string; createdBy: string | null }>;
    expect(emp).toHaveLength(1);
    expect(emp[0]).toMatchObject({
      name: "R87 入职员工",
      status: "draft",
      createdBy: OWNER.username,
    });

    const ver = (await exec(
      h!,
      `SELECT "employee_id" AS "employeeId", "version", "status", "capability_set" AS "capabilitySet" FROM "employee_version" WHERE "id" = $1`,
      [res.body.versionId],
    )) as Array<{
      employeeId: string;
      version: number;
      status: string;
      capabilitySet: string[];
    }>;
    expect(ver).toHaveLength(1);
    expect(ver[0].employeeId).toBe(res.body.employeeId);
    expect(Number(ver[0].version)).toBe(1);
    expect(ver[0].status).toBe("draft");
    expect(ver[0].capabilitySet).toEqual([CAP_KEY]);

    await app.close();
  });

  it("2) 读游标并发 upsert：Promise.all 两路 POST → 最终 lastReadSeq = max 且不倒退", async () => {
    const sessionId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "agent_sessions" ("id", "createdBy", "assignedToUserId") VALUES ($1, $2, NULL)`,
      [sessionId, `user:${OWNER.id}`],
    );
    await exec(
      h!,
      `INSERT INTO "agent_events" ("sessionId", "seq") SELECT $1::uuid, g FROM generate_series(1, 10) AS g`,
      [sessionId],
    );

    const app = await buildApp();
    const url = `/api/agent/sessions/${sessionId}/read-cursor`;
    const post = (seq: number) =>
      asUser(OWNER.id, request(app.getHttpServer()).post(url)).send({ seq });

    const [r5, r7] = await Promise.all([post(5), post(7)]);
    expect([r5.status, r7.status].every((s) => s === 201)).toBe(true);

    const got = await asUser(
      OWNER.id,
      request(app.getHttpServer()).get(url),
    ).expect(200);
    expect(got.body.lastReadSeq).toBe(7);
    expect(got.body.unread).toBe(3);

    const dbRow = (await exec(
      h!,
      `SELECT "last_read_seq" AS seq FROM "agent_session_read_cursors" WHERE "session_id" = $1::uuid AND "subject_key" = $2`,
      [sessionId, `user:${OWNER.id}`],
    )) as Array<{ seq: string | number }>;
    expect(Number(dbRow[0].seq)).toBe(7);

    // 低 seq 再写：GREATEST 单调，不倒退。
    const back = await post(3).expect(201);
    expect(back.body.lastReadSeq).toBe(7);
    const got2 = await asUser(
      OWNER.id,
      request(app.getHttpServer()).get(url),
    ).expect(200);
    expect(got2.body.lastReadSeq).toBe(7);

    await app.close();
  });

  it("3) 交付回执非 admin 可见：from_user_id 命中 / employee_grant 命中 → 200；无关系 → 404", async () => {
    const groupId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "chat_groups" ("id", "name", "created_by") VALUES ($1, $2, $3)`,
      [groupId, "R87 回执群", `user:${OWNER.id}`],
    );
    const fromEmployeeId = randomUUID();
    const toEmployeeId = randomUUID();
    const delegationId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "employee_delegations" ("id", "from_employee_id", "to_employee_id", "from_user_id", "title", "handoff_note", "status") VALUES ($1, $2, $3, $4, $5, $6, 'completed')`,
      [
        delegationId,
        fromEmployeeId,
        toEmployeeId,
        OWNER.id,
        "R87 委派",
        "handoff",
      ],
    );
    const replyId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "employee_delivery_replies" ("id", "delegation_id", "source_kind", "source_ref", "title", "summary", "deliverable_ids", "delivery_status", "notice_status", "notice_error", "notice_attempted_at") VALUES ($1, $2, 'chat_group', $3, $4, $5, '[]'::jsonb, 'delivered', 'failed', 'r87 failure', now())`,
      [replyId, delegationId, groupId, "R87 周报", "r87 summary"],
    );

    const app = await buildApp();
    const replayAs = (uid: number) =>
      asUser(
        uid,
        request(app.getHttpServer()).post(
          `/api/employee-deliveries/${replyId}/notice/replay`,
        ),
      );

    // 无关系用户（非 admin、非 fromUser、无 grant）→ 404。
    const denied = await replayAs(STRANGER.id).expect(404);
    expect(denied.body.errorCode).toBe("STATUS_NOT_FOUND");

    // 授权：employee_grant（userId=OTHER、principal_kind=user、status=active）覆盖 from_employee → OTHER 可见。
    await exec(
      h!,
      `INSERT INTO "employee_grant" ("employee_id", "user_id", "principal_kind", "status") VALUES ($1, $2, 'user', 'active')`,
      [fromEmployeeId, OTHER.id],
    );

    const before = await countRows(h!, "chat_group_messages", "group_id = $1", [
      groupId,
    ]);
    const ok = await replayAs(OTHER.id).expect(200);
    expect(ok.body.duplicated).toBe(false);
    expect(ok.body.reply.noticeStatus).toBe("sent");
    expect(typeof ok.body.messageId).toBe("string");
    const after = await countRows(h!, "chat_group_messages", "group_id = $1", [
      groupId,
    ]);
    expect(after).toBe(before + 1);

    // from_user_id 命中：OWNER 可见（已 sent → duplicated）。
    const dup = await replayAs(OWNER.id).expect(200);
    expect(dup.body.duplicated).toBe(true);
    expect(dup.body.messageId).toBe(ok.body.messageId);

    await app.close();
  });

  it("4) 群聊唤醒回帖（offline fallback）：employee 成员 listen_mode=active → 回帖行存在且指向原消息", async () => {
    const groupId = randomUUID();
    const employeeId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "employee" ("id", "name", "title") VALUES ($1, $2, $3)`,
      [employeeId, "R87 员工", "客服"],
    );
    await exec(
      h!,
      `INSERT INTO "chat_groups" ("id", "name", "created_by") VALUES ($1, $2, $3)`,
      [groupId, "R87 唤醒群", `user:${OWNER.id}`],
    );
    await exec(
      h!,
      `INSERT INTO "chat_group_members" ("group_id", "member_type", "member_key", "member_ref", "display_name") VALUES ($1, 'human', $2, $3, $4)`,
      [groupId, `user:${OWNER.id}`, String(OWNER.id), "R87 Owner"],
    );
    await exec(
      h!,
      `INSERT INTO "chat_group_members" ("group_id", "member_type", "member_key", "member_ref", "display_name", "listen_mode", "notification_level") VALUES ($1, 'employee', $2, $3, $4, 'active', 'all')`,
      [groupId, `employee:${employeeId}`, employeeId, "R87 员工"],
    );

    const app = await buildApp();
    const res = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(`/api/chat-groups/${groupId}/messages`),
    )
      .send({ content: "r87 wake hello" })
      .expect(201);

    expect(res.body.wakeMemberKeys).toContain(`employee:${employeeId}`);
    expect(Array.isArray(res.body.replies)).toBe(true);
    expect(res.body.replies).toHaveLength(1);
    const reply = res.body.replies[0];
    expect(reply.replyToMessageId).toBe(res.body.message.id);
    expect(reply.senderType).toBe("employee");
    expect(reply.content).toContain("离线兜底回复");

    const rows = (await exec(
      h!,
      `SELECT "sender_type" AS "senderType", "sender_key" AS "senderKey", "content", "reply_to_message_id" AS "replyToMessageId" FROM "chat_group_messages" WHERE "group_id" = $1 AND "reply_to_message_id" = $2`,
      [groupId, res.body.message.id],
    )) as Array<{
      senderType: string;
      senderKey: string;
      content: string;
      replyToMessageId: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].senderType).toBe("employee");
    expect(rows[0].senderKey).toBe(`employee:${employeeId}`);
    expect(rows[0].content).toContain("AI 暂不可用");
    expect(rows[0].replyToMessageId).toBe(res.body.message.id);
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(2);

    await app.close();
  });
});
