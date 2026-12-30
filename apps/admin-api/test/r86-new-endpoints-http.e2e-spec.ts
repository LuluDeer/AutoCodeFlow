/**
 * R86-V2 · 真 Nest HTTP + 真 PG e2e：R79–R82 四个新后端行为（AGENTS §4.4 第 3 级）。
 *
 * 覆盖（全部断言真实副作用，不只看 2xx）：
 *  1) 群消息幂等：POST /api/chat-groups/:id/messages 同 clientMessageId 两次 →
 *     chat_group_messages 只 1 行、第二次 duplicated:true；**新建第二个 app 实例**
 *     （清进程内幂等 Map）再发 → 走 DB 回读：有回帖时 replies 回填，无回帖时
 *     repliesOmitted:true（空数组不冒充「没有回帖」）。
 *  2) 交付回执重放：POST /api/employee-deliveries/:id/notice/replay →
 *     failed 行 replay 成功：群消息计数 +1、noticeStatus=sent、replyMessageId 落库；
 *     再 replay 一次 → duplicated:true 且群消息计数不变。
 *  3) 一句话雇员工：POST /api/employee-onboarding/draft/:draftId/apply 用**已过期**的
 *     签名草稿令牌（同密钥签、exp 已过去）→ 400 且 body.params.reason=DRAFT_EXPIRED；
 *     篡改签名 → DRAFT_INVALID。
 *  4) 会话读游标：POST /api/agent/sessions/:id/read-cursor seq=5 → GET 一致；
 *     再 POST seq=3 → 仍 5（GREATEST 单调）；非属主与不存在同形 404
 *     AGENT_SESSION_NOT_FOUND。
 *
 * 隔离：独立 schema（前缀 r86v2w2_），只连 *_test 库，结束 DROP SCHEMA … CASCADE。
 * 迁移：457 / 461 / 462 / 463 / 464（真 DDL 跑在真 PG 上）。
 * 夹具：employee_delegations 按 EmployeeDelegation 实体列建最小表（462 的 FK 指向它）；
 *       agent_sessions 补 createdBy / assignedToUserId 两列（base harness 只有 id）；
 *       agent_events 只建被未读计数查询的两列（"sessionId" / "seq"）。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand r86-new-endpoints-http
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
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { EmployeeOnboardingController } from "../src/modules/employee-onboarding/employee-onboarding.controller";
import { EmployeeOnboardingService } from "../src/modules/employee-onboarding/employee-onboarding.service";
import { signOnboardingDraftToken } from "../src/modules/employee-onboarding/onboarding-draft.util";
import { EmployeeService } from "../src/modules/employee/employee.service";
import { EmployeeVersionService } from "../src/modules/employee/employee-version.service";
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

const SCHEMA = `r86v2w2_${Date.now().toString(36)}_${Math.floor(
  Math.random() * 1e6,
).toString(36)}`;
const SECRET = "r86-v2-e2e-jwt-refresh-secret";

const ADMIN = {
  id: 8610,
  username: "r86v2-admin",
  email: "r86v2-admin@autoflow.local",
  role: "admin",
} as const;
const OWNER = {
  id: 8611,
  username: "r86v2-owner",
  email: "r86v2-owner@autoflow.local",
  role: "user",
} as const;
const OTHER = {
  id: 8612,
  username: "r86v2-other",
  email: "r86v2-other@autoflow.local",
  role: "user",
} as const;
const USERS = new Map<number, typeof ADMIN | typeof OWNER | typeof OTHER>([
  [ADMIN.id, ADMIN],
  [OWNER.id, OWNER],
  [OTHER.id, OTHER],
]);

/** 鉴权传输桩（同既有真 PG 夹具口径）：x-test-user 选已 seed 的真实用户；RolesGuard 用真实 role。 */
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
let groupId = "";

/** 会话归属查询：只读 agent_sessions 的归属列（真 PG 读，不是内存假数据）。 */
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
      { provide: EmployeeService, useValue: {} },
      { provide: EmployeeVersionService, useValue: {} },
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
    new AddAgentSessionReadCursors1790000000457(),
    new AddChatGroups1790000000461(),
    new AddEmployeeDeliveryReplies1790000000462(),
    new AddChatGroupMessageIdempotency1790000000463(),
    new AddEmployeeDeliveryNoticeState1790000000464(),
  ]) {
    await migration.up(h.qr);
  }

  // base harness 的 agent_sessions 只有 id：补归属校验读的两列。
  await h.qr.query(
    `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "createdBy" varchar(64) NULL`,
  );
  await h.qr.query(
    `ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "assignedToUserId" int NULL`,
  );

  // 未读计数查询的 agent_events（只建被查的两列）。
  await h.qr.query(
    `CREATE TABLE "agent_events" ("id" bigserial PRIMARY KEY, "sessionId" uuid NOT NULL, "seq" int NOT NULL)`,
  );

  for (const user of [ADMIN, OWNER, OTHER]) {
    await seedUser(h, { ...user, password: "r86v2-not-a-real-password" });
  }
});

afterAll(async () => {
  await destroyDbHarness(h, SCHEMA);
  h = null;
});

describe("R86-V2 真 Nest HTTP + 真 PG：四个新后端行为", () => {
  it("1) 群消息幂等：同 clientMessageId 两次只落 1 行；新 app 实例走 DB 回读（有回帖回填 / 无回帖 repliesOmitted）", async () => {
    groupId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "chat_groups" ("id", "name", "created_by") VALUES ($1, $2, $3)`,
      [groupId, "R86V2 群聊", `user:${OWNER.id}`],
    );
    await exec(
      h!,
      `INSERT INTO "chat_group_members" ("group_id", "member_type", "member_key", "member_ref", "display_name") VALUES ($1, 'human', $2, $3, $4)`,
      [groupId, `user:${OWNER.id}`, String(OWNER.id), "R86V2 Owner"],
    );

    const appA = await buildApp();
    const key1 = randomUUID();
    const key2 = randomUUID();
    const postMessage = (app: INestApplication, body: object) =>
      asUser(
        OWNER.id,
        request(app.getHttpServer()).post(
          `/api/chat-groups/${groupId}/messages`,
        ),
      ).send(body);

    const first = await postMessage(appA, {
      content: "r86v2 hello",
      clientMessageId: key1,
    }).expect(201);
    expect(first.body.duplicated).toBe(false);
    const msg1Id = first.body.message.id;
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(1);

    const second = await postMessage(appA, {
      content: "r86v2 hello",
      clientMessageId: key1,
    }).expect(201);
    expect(second.body.duplicated).toBe(true);
    expect(second.body.message.id).toBe(msg1Id);
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(1);

    // 第二条消息（无回帖），给后面的 repliesOmitted 分支用。
    const noReply = await postMessage(appA, {
      content: "r86v2 no-reply",
      clientMessageId: key2,
    }).expect(201);
    expect(noReply.body.duplicated).toBe(false);
    const msg2Id = noReply.body.message.id;
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(2);

    // 给 msg1 造一条真实形状的回帖（reply_to_message_id 指向原消息）。
    const replyId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "chat_group_messages" ("id", "group_id", "seq", "sender_type", "sender_key", "sender_label", "content", "mode", "reply_to_message_id") VALUES ($1, $2, 3, 'employee', 'employee:r86v2', 'R86V2 员工', '离线兜底回复', 'request', $3)`,
      [replyId, groupId, msg1Id],
    );

    // 第二个 app 实例：进程内幂等 Map 为空 → 必须走 DB 回读。
    const appB = await buildApp();
    const back1 = await postMessage(appB, {
      content: "r86v2 hello",
      clientMessageId: key1,
    }).expect(201);
    expect(back1.body.duplicated).toBe(true);
    expect(back1.body.message.id).toBe(msg1Id);
    expect(Array.isArray(back1.body.replies)).toBe(true);
    expect(back1.body.replies).toHaveLength(1);
    expect(back1.body.replies[0].id).toBe(replyId);
    expect(back1.body.replies[0].replyToMessageId).toBe(msg1Id);
    expect(back1.body.repliesOmitted).toBeUndefined();

    const back2 = await postMessage(appB, {
      content: "r86v2 no-reply",
      clientMessageId: key2,
    }).expect(201);
    expect(back2.body.duplicated).toBe(true);
    expect(back2.body.message.id).toBe(msg2Id);
    expect(back2.body.replies).toEqual([]);
    expect(back2.body.repliesOmitted).toBe(true);

    // 回读不新增任何群消息（2 条人 + 1 条回帖）。
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(3);

    await appA.close();
    await appB.close();
  });

  it("2) 交付回执 replay：failed → sent（群消息 +1，replyMessageId 落库）；再 replay → duplicated 且群消息数不变", async () => {
    const delegationId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "employee_delegations" ("id", "from_employee_id", "to_employee_id", "from_user_id", "title", "handoff_note", "status") VALUES ($1, $2, $3, $4, $5, $6, 'completed')`,
      [
        delegationId,
        randomUUID(),
        randomUUID(),
        ADMIN.id,
        "R86V2 委派",
        "handoff",
      ],
    );
    const replyId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "employee_delivery_replies" ("id", "delegation_id", "source_kind", "source_ref", "title", "summary", "deliverable_ids", "delivery_status", "notice_status", "notice_error", "notice_attempted_at") VALUES ($1, $2, 'chat_group', $3, $4, $5, '[]'::jsonb, 'delivered', 'failed', 'r86v2 failure', now())`,
      [replyId, delegationId, groupId, "R86V2 周报", "r86v2 summary"],
    );

    const before = await countRows(h!, "chat_group_messages", "group_id = $1", [
      groupId,
    ]);
    const app = await buildApp();
    const replay = () =>
      asUser(
        ADMIN.id,
        request(app.getHttpServer()).post(
          `/api/employee-deliveries/${replyId}/notice/replay`,
        ),
      );

    const r1 = await replay().expect(200);
    expect(r1.body.duplicated).toBe(false);
    expect(r1.body.reply.noticeStatus).toBe("sent");
    expect(typeof r1.body.messageId).toBe("string");
    const after1 = await countRows(h!, "chat_group_messages", "group_id = $1", [
      groupId,
    ]);
    expect(after1).toBe(before + 1);

    // 落库事实：notice_status=sent、reply_message_id=新群消息 id、该消息是 system/notice。
    const rows = (await exec(
      h!,
      `SELECT "notice_status" AS "noticeStatus", "reply_message_id" AS "replyMessageId" FROM "employee_delivery_replies" WHERE "id" = $1`,
      [replyId],
    )) as Array<{ noticeStatus: string; replyMessageId: string }>;
    expect(rows[0].noticeStatus).toBe("sent");
    expect(rows[0].replyMessageId).toBe(r1.body.messageId);

    const notice = (await exec(
      h!,
      `SELECT "sender_type" AS "senderType", "mode" FROM "chat_group_messages" WHERE "id" = $1`,
      [r1.body.messageId],
    )) as Array<{ senderType: string; mode: string }>;
    expect(notice[0]).toMatchObject({ senderType: "system", mode: "notice" });

    const r2 = await replay().expect(200);
    expect(r2.body.duplicated).toBe(true);
    expect(r2.body.messageId).toBe(r1.body.messageId);
    expect(
      await countRows(h!, "chat_group_messages", "group_id = $1", [groupId]),
    ).toBe(after1);

    await app.close();
  });

  it("3) 一句话雇员工：过期草稿令牌 → 400 且 params.reason=DRAFT_EXPIRED；篡改签名 → DRAFT_INVALID", async () => {
    const app = await buildApp();
    const expired = signOnboardingDraftToken(
      {
        v: 1,
        exp: Date.now() - 60_000,
        projectId: null,
        source: "heuristic",
        name: "R86V2 过期草稿",
        title: "岗位",
        personaPrompt: "人格",
        capabilitySet: [],
        triggerConfig: [],
        memoryPolicy: {},
        approvalPolicy: {},
      },
      SECRET,
    );

    const res = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(
        `/api/employee-onboarding/draft/${encodeURIComponent(expired)}/apply`,
      ),
    )
      .send({})
      .expect(400);
    expect(res.body.errorCode).toBe("VALIDATION_FAILED");
    expect(res.body.params?.reason).toBe("DRAFT_EXPIRED");

    const tampered = `${expired.slice(0, expired.length - 4)}AAAA`;
    const res2 = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(
        `/api/employee-onboarding/draft/${encodeURIComponent(tampered)}/apply`,
      ),
    )
      .send({})
      .expect(400);
    expect(res2.body.errorCode).toBe("VALIDATION_FAILED");
    expect(res2.body.params?.reason).toBe("DRAFT_INVALID");

    await app.close();
  });

  it("4) 会话读游标：POST 5 → GET 一致；POST 3 不回退（GREATEST）；非属主与不存在同形 404", async () => {
    const sessionId = randomUUID();
    await exec(
      h!,
      `INSERT INTO "agent_sessions" ("id", "createdBy", "assignedToUserId") VALUES ($1, $2, NULL)`,
      [sessionId, `user:${OWNER.id}`],
    );
    await exec(
      h!,
      `INSERT INTO "agent_events" ("sessionId", "seq") SELECT $1::uuid, g FROM generate_series(1, 8) AS g`,
      [sessionId],
    );

    const app = await buildApp();
    const cursorUrl = `/api/agent/sessions/${sessionId}/read-cursor`;

    const ack = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(cursorUrl),
    )
      .send({ seq: 5 })
      .expect(201);
    expect(ack.body).toMatchObject({ sessionId, lastReadSeq: 5, unread: 3 });

    const got = await asUser(
      OWNER.id,
      request(app.getHttpServer()).get(cursorUrl),
    ).expect(200);
    expect(got.body).toMatchObject({ sessionId, lastReadSeq: 5, unread: 3 });

    const ackBack = await asUser(
      OWNER.id,
      request(app.getHttpServer()).post(cursorUrl),
    )
      .send({ seq: 3 })
      .expect(201);
    expect(ackBack.body.lastReadSeq).toBe(5);
    expect(ackBack.body.unread).toBe(3);

    const dbRow = (await exec(
      h!,
      `SELECT "last_read_seq" AS seq FROM "agent_session_read_cursors" WHERE "session_id" = $1::uuid AND "subject_key" = $2`,
      [sessionId, `user:${OWNER.id}`],
    )) as Array<{ seq: string | number }>;
    expect(Number(dbRow[0].seq)).toBe(5);

    // 非属主 → 与「不存在」同形 404 AGENT_SESSION_NOT_FOUND。
    const denied = await asUser(
      OTHER.id,
      request(app.getHttpServer()).get(cursorUrl),
    ).expect(404);
    expect(denied.body.errorCode).toBe("AGENT_SESSION_NOT_FOUND");

    const missing = await asUser(
      OTHER.id,
      request(app.getHttpServer()).get(
        `/api/agent/sessions/${randomUUID()}/read-cursor`,
      ),
    ).expect(404);
    expect(missing.body.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(denied.body.code).toBe(missing.body.code);

    await app.close();
  });
});
