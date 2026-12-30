/**
 * R86-V1 · 迁移 463 / 464 的真实 PostgreSQL 证据（级别 3：真 PG）。
 *
 * 463 AddChatGroupMessageIdempotency：chat_group_messages 增 client_message_id 可空列 +
 *   非空 CHECK + 部分唯一索引 (group_id, sender_key, client_message_id) WHERE NOT NULL。
 * 464 AddEmployeeDeliveryNoticeState：employee_delivery_replies 增 notice_status /
 *   notice_error / notice_attempted_at，回填三分支（reply_message_id 非空→sent；
 *   source_kind<>chat_group→sent；其余→pending）；notice_attempted_at 仅在有 message id 时回填。
 *
 * 做法：每例独占一个随机 schema（事务内 CREATE SCHEMA + SET LOCAL search_path），先跑 461/462
 * 建基表（462 的 FK 指向 employee_delegations，本 spec 建最小占位表），再跑被测迁移；
 * afterEach 回滚事务即清理（schema 随事务消失）。约束拒绝用 SAVEPOINT 恢复事务，
 * 避免「一次失败把整个事务打成 aborted」。硬门禁：只允许连 *_test 库。
 */
import { DataSource, QueryRunner } from "typeorm";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AddChatGroups1790000000461 } from "../src/migrations/1790000000461-AddChatGroups";
import { AddEmployeeDeliveryReplies1790000000462 } from "../src/migrations/1790000000462-AddEmployeeDeliveryReplies";
import { AddChatGroupMessageIdempotency1790000000463 } from "../src/migrations/1790000000463-AddChatGroupMessageIdempotency";
import { AddEmployeeDeliveryNoticeState1790000000464 } from "../src/migrations/1790000000464-AddEmployeeDeliveryNoticeState";

function pickDbEnv(key: string): string | undefined {
  const fromEnv = process.env[key];
  if (fromEnv) return fromEnv;
  for (const rel of ["../../.env", "../../../.env"]) {
    try {
      const line = readFileSync(join(__dirname, rel), "utf-8")
        .split("\n")
        .find((l) => l.startsWith(`${key}=`));
      if (line) return line.slice(key.length + 1).trim();
    } catch {
      /* 文件不存在就走下一个候选 */
    }
  }
  return undefined;
}

const DB = {
  host: (() => {
    const h = pickDbEnv("DB_HOST");
    // `.env` 里是 compose 服务名 `postgres`，宿主机上解析不到 → 回落 127.0.0.1
    return !h || h === "postgres" || h === "localhost" ? "127.0.0.1" : h;
  })(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const IDX_463 = "uq_chat_group_messages_group_sender_client_id";

describe("R86-V1 · 迁移 463 / 464 真 PG 证据", () => {
  let ds: DataSource;
  let qr: QueryRunner;
  let schema: string;

  beforeAll(async () => {
    if (!/_test$/.test(DB.database)) {
      throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
    }
    ds = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [],
      synchronize: false,
      installExtensions: false,
      extra: { max: 2 },
    }).initialize();
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  beforeEach(async () => {
    schema = `r86mig_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    qr = ds.createQueryRunner();
    await qr.startTransaction();
    await qr.query(`CREATE SCHEMA "${schema}"`);
    await qr.query(`SET LOCAL search_path TO "${schema}"`);
    // 462 的 FK 指向 employee_delegations：最小占位表（本 spec 不测该表本身）
    await qr.query(
      `CREATE TABLE "employee_delegations" ("id" uuid PRIMARY KEY)`,
    );
    await new AddChatGroups1790000000461().up(qr);
    await new AddEmployeeDeliveryReplies1790000000462().up(qr);
  });

  afterEach(async () => {
    try {
      if (qr?.isTransactionActive) await qr.rollbackTransaction();
    } finally {
      if (qr) await qr.release();
    }
  });

  /** 在 SAVEPOINT 内执行语句并取回 PG 错误码；随后回滚到该 SAVEPOINT 让事务恢复。 */
  async function pgErrorCode(
    fn: () => Promise<unknown>,
  ): Promise<string | undefined> {
    await qr.query("SAVEPOINT r86_sp");
    let code: string | undefined;
    let failed = false;
    try {
      await fn();
    } catch (e) {
      failed = true;
      const err = e as { code?: string; driverError?: { code?: string } };
      code = err.code ?? err.driverError?.code;
    }
    await qr.query("ROLLBACK TO SAVEPOINT r86_sp");
    expect(failed).toBe(true);
    return code;
  }

  async function columnShape(table: string, column: string) {
    return qr.query(
      `SELECT data_type, character_maximum_length AS len, is_nullable
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 AND column_name = $3`,
      [schema, table, column],
    );
  }

  describe("463 AddChatGroupMessageIdempotency", () => {
    const groupId = randomUUID();

    beforeEach(async () => {
      await qr.query(
        `INSERT INTO chat_groups (id, name, created_by) VALUES ($1, 'g', 'user:1')`,
        [groupId],
      );
    });

    const insertMsg = (seq: number, sender: string, key: string | null) =>
      qr.query(
        `INSERT INTO chat_group_messages (group_id, seq, sender_type, sender_key, sender_label, content, client_message_id)
         VALUES ($1, $2, 'human', $3, 'u', 'hello', $4)`,
        [groupId, seq, sender, key],
      );

    it("up 建列/CHECK/部分唯一索引；同键二次插入 23505；NULL 键可多行；down 干净且可再 up", async () => {
      expect(
        await columnShape("chat_group_messages", "client_message_id"),
      ).toEqual([]);

      await new AddChatGroupMessageIdempotency1790000000463().up(qr);

      expect(
        await columnShape("chat_group_messages", "client_message_id"),
      ).toEqual([
        { data_type: "character varying", len: 64, is_nullable: "YES" },
      ]);

      const idx = await qr.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2`,
        [schema, IDX_463],
      );
      expect(idx).toHaveLength(1);
      expect(idx[0].indexdef).toContain("client_message_id IS NOT NULL");

      const valid = await qr.query(
        `SELECT i.indisvalid FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, IDX_463],
      );
      expect(valid).toHaveLength(1);
      expect(valid[0].indisvalid).toBe(true);

      // 首次插入成功；同 (group, sender, key) 第二次被部分唯一索引拒绝（23505）
      await insertMsg(1, "user:1", "key-A");
      expect(await pgErrorCode(() => insertMsg(2, "user:1", "key-A"))).toBe(
        "23505",
      );

      // 不同 sender / 不同 key 允许
      await insertMsg(3, "user:2", "key-A");
      await insertMsg(4, "user:1", "key-B");

      // NULL 键可多行（部分唯一索引只约束非 NULL）
      await insertMsg(5, "user:1", null);
      await insertMsg(6, "user:1", null);

      // 空白键被非空 CHECK 拒绝（23514）
      expect(await pgErrorCode(() => insertMsg(7, "user:1", "   "))).toBe(
        "23514",
      );

      const count = await qr.query(
        `SELECT count(*)::int AS n FROM chat_group_messages`,
      );
      expect(count[0].n).toBe(5);

      await new AddChatGroupMessageIdempotency1790000000463().down(qr);
      expect(
        await columnShape("chat_group_messages", "client_message_id"),
      ).toEqual([]);
      const idxAfter = await qr.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = $2`,
        [schema, IDX_463],
      );
      expect(idxAfter).toHaveLength(0);

      // down 之后可再 up（幂等往返）
      await new AddChatGroupMessageIdempotency1790000000463().up(qr);
      expect(
        await columnShape("chat_group_messages", "client_message_id"),
      ).toHaveLength(1);
    });
  });

  describe("464 AddEmployeeDeliveryNoticeState", () => {
    const dA = randomUUID();
    const dB = randomUUID();
    const dC = randomUUID();
    const replyMsgId = randomUUID();
    const updatedAt = "2026-01-02T03:04:05.000Z";

    beforeEach(async () => {
      await qr.query(
        `INSERT INTO employee_delegations (id) VALUES ($1), ($2), ($3)`,
        [dA, dB, dC],
      );
      // A：chat_group + reply_message_id 非空 → sent，且 attempted_at = updated_at
      await qr.query(
        `INSERT INTO employee_delivery_replies (delegation_id, source_kind, source_ref, reply_message_id, title, updated_at)
         VALUES ($1, 'chat_group', 'grp-1', $2, 't-A', $3::timestamptz)`,
        [dA, replyMsgId, updatedAt],
      );
      // B：employee_session + 无 message id → sent，attempted_at NULL
      await qr.query(
        `INSERT INTO employee_delivery_replies (delegation_id, source_kind, source_ref, title, updated_at)
         VALUES ($1, 'employee_session', 'sess-1', 't-B', $2::timestamptz)`,
        [dB, updatedAt],
      );
      // C：chat_group + 无 message id → pending，attempted_at NULL
      await qr.query(
        `INSERT INTO employee_delivery_replies (delegation_id, source_kind, source_ref, title, updated_at)
         VALUES ($1, 'chat_group', 'grp-2', 't-C', $2::timestamptz)`,
        [dC, updatedAt],
      );
    });

    it("up 回填三分支 + attempted_at 仅 message id 时回填 + NOT NULL/DEFAULT/CHECK；down 干净可再 up", async () => {
      await new AddEmployeeDeliveryNoticeState1790000000464().up(qr);

      const rows = await qr.query(
        `SELECT title, notice_status, notice_error, notice_attempted_at
           FROM employee_delivery_replies ORDER BY title`,
      );
      expect(rows.map((r: { title: string }) => r.title)).toEqual([
        "t-A",
        "t-B",
        "t-C",
      ]);
      expect(
        rows.map((r: { notice_status: string }) => r.notice_status),
      ).toEqual(["sent", "sent", "pending"]);
      expect(rows[0].notice_attempted_at).toEqual(new Date(updatedAt));
      expect(rows[1].notice_attempted_at).toBeNull();
      expect(rows[2].notice_attempted_at).toBeNull();
      expect(rows[0].notice_error).toBeNull();

      const shape = await qr.query(
        `SELECT column_name, data_type, character_maximum_length AS len, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'employee_delivery_replies'
            AND column_name IN ('notice_status', 'notice_error', 'notice_attempted_at')`,
        [schema],
      );
      const byName: Record<
        string,
        {
          data_type: string;
          len: number | null;
          is_nullable: string;
          column_default: string | null;
        }
      > = {};
      for (const row of shape) byName[row.column_name] = row;
      expect(byName.notice_status.data_type).toBe("character varying");
      expect(byName.notice_status.len).toBe(16);
      expect(byName.notice_status.is_nullable).toBe("NO");
      expect(String(byName.notice_status.column_default)).toContain("pending");
      expect(byName.notice_error.data_type).toBe("text");
      expect(byName.notice_error.is_nullable).toBe("YES");
      expect(byName.notice_attempted_at.data_type).toBe(
        "timestamp with time zone",
      );
      expect(byName.notice_attempted_at.is_nullable).toBe("YES");

      // NOT NULL + DEFAULT：新行不写 notice_status → 默认 pending
      const dD = randomUUID();
      await qr.query(`INSERT INTO employee_delegations (id) VALUES ($1)`, [dD]);
      await qr.query(
        `INSERT INTO employee_delivery_replies (delegation_id, source_kind, source_ref, title)
         VALUES ($1, 'chat_group', 'grp-3', 't-D')`,
        [dD],
      );
      const dRow = await qr.query(
        `SELECT notice_status FROM employee_delivery_replies WHERE title = 't-D'`,
      );
      expect(dRow[0].notice_status).toBe("pending");

      // CHECK 三值：非法值被拒绝（23514）
      expect(
        await pgErrorCode(() =>
          qr.query(
            `UPDATE employee_delivery_replies SET notice_status = 'bogus' WHERE title = 't-A'`,
          ),
        ),
      ).toBe("23514");

      await new AddEmployeeDeliveryNoticeState1790000000464().down(qr);
      expect(
        await columnShape("employee_delivery_replies", "notice_status"),
      ).toEqual([]);
      expect(
        await columnShape("employee_delivery_replies", "notice_error"),
      ).toEqual([]);
      expect(
        await columnShape("employee_delivery_replies", "notice_attempted_at"),
      ).toEqual([]);

      // down 之后可再 up：回填三分支再次成立
      await new AddEmployeeDeliveryNoticeState1790000000464().up(qr);
      const again = await qr.query(
        `SELECT title, notice_status FROM employee_delivery_replies WHERE title IN ('t-A', 't-B', 't-C') ORDER BY title`,
      );
      expect(
        again.map((r: { notice_status: string }) => r.notice_status),
      ).toEqual(["sent", "sent", "pending"]);
    });
  });
});
