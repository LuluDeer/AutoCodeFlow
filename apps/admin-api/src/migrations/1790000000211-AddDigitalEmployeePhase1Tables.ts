import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 数字员工 Phase 1 · 切片 A（R282-A）：按 ADR-047 §2 落 Phase 1 表结构。
 *
 * 来源：`docs/adr/adr-047-digital-employee-phase1-evaluation-and-grants.md`
 *   §2.1 `employee_grant`（D-42 收窄）、§2.2 `node`、§2.3 `agent_thread`、
 *   §2.4 `memory`（D-41 隔离）；对应「分步计划」第 1 步（只建表/索引/约束/触发器，
 *   **不接代码路径、不建实体**）。纯增量：四张新表，无存量行、零回填。
 *
 * ## 一、类型校正（以 ADR §6 校正项 C-1 为准）
 *
 * `users.id` 是 **integer**（`user.entity.ts:18`），不是 uuid；凡引用用户的外键列一律
 * `int REFERENCES "users"("id")`（`employee_grant.user_id` / `node.owner_user_id` /
 * `agent_thread.user_id` / `memory.owner_user_id`）。其余被引用主键按基线为 uuid：
 * `employee.id` / `employee_version.id` / `executors.id` / `agent_sessions.id`。
 *
 * ## 二、memory.embedding 本轮不落（ADR §2.4「pgvector 前置」条款，推迟 Phase 2）
 *
 * ADR §2.4 的 DDL 草案含 `"embedding" vector(1536) NULL`，但同节「前置条件」要求
 * **迁移切片开工前先确认运行库镜像提供 pgvector，不具备则该列推迟到 Phase 2**。
 *
 * 确认方式（R282 实测，非推测）：对运行库镜像 `postgres:16-alpine`（PG 16.15,
 * aarch64-unknown-linux-musl）执行 `SELECT name FROM pg_available_extensions`，
 * 结果只有 `pg_trgm` / `uuid-ossp` 等内置 contrib，**没有 `vector`**；`CREATE EXTENSION
 * vector` 必然失败。⇒ 本轮不建 `embedding` 列，Phase 1 记忆只做关键词/结构化检索，
 * 不阻塞主链路（ADR 已授权此路径）。
 *
 * 将来加列路径（Phase 2 检索层迁移，单独一条迁移，不改本文件）：
 *   1) 基础设施侧：运行库镜像换/补 `pgvector` 扩展（或 `CREATE EXTENSION vector`
 *      需镜像自带 .so），先 `SELECT 1 FROM pg_available_extensions WHERE name='vector'` 探活；
 *   2) 迁移侧：`CREATE EXTENSION IF NOT EXISTS vector` →
 *      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "embedding" vector(1536) NULL`；
 *   3) 索引侧：按检索实现选 HNSW/IVFFlat（`USING hnsw (embedding vector_cosine_ops)`），
 *      需与召回 SQL 的算子（`<=>` / `<->`）同口径，届时单独评审；
 *   4) 回滚侧：`DROP COLUMN`（索引随列级联），**不** `DROP EXTENSION`（可能被其它列依赖）。
 * 本文件与静态 spec 均显式断言「memory 无 embedding 列」，防止后续误以为已落。
 *
 * ## 三、与 ADR §2.1 草案的两处 DDL 偏差（均为可执行性/笔误修正，不改语义）
 *
 * 1) **CHECK 不允许子查询**：ADR 草案的
 *    `CONSTRAINT "chk_employee_grant_subset_array" CHECK (jsonb_typeof(...)='array' AND (SELECT bool_and(...) FROM jsonb_array_elements(...)))`
 *    在 PostgreSQL 里无法创建（`ERROR: cannot use subquery in check constraint`；
 *    set-returning function 同样不允许）。落地改为 **CHECK 只判结构**
 *    （`jsonb_typeof(col) = 'array'`，immutable 表达式），
 *    **元素必须是字符串**的校验放进同一触发器（`employee_grant_narrowing_guard`），
 *    错误 SQLSTATE 同为 `ACF42`。语义不变：非数组 / 非字符串元素的行都写不进去，
 *    只是拒绝点从 CHECK 挪到 BEFORE 触发器（触发器对任何写路径同样生效）。
 * 2) **ADR 约束名笔误**：草案里 `chk_employee_grant_scope_array` 判据检查的是
 *    `device_binding`（名字写成 scope，疑似从 `scope_json` 复制粘贴）。按字段真实语义
 *    落地为 `chk_employee_grant_device_binding_array`，判据仍是「必须是 jsonb 数组」。
 *    `scope_json` / `quota` 在 ADR 里没有结构 CHECK，本轮不加（不扩大约束面）。
 *
 * ## 四、D-42 收窄触发器语义（`employee_grant_narrowing_guard`，BEFORE INSERT OR UPDATE）
 *
 * 对 `employee_grant` 的**任何写路径**（管理 API / 批量导入 D-31 / 修复 SQL）生效：
 *
 *   A. 元素类型：`capability_subset` / `device_binding` 的每个元素必须是字符串
 *      （ADR 草案里被删掉的 `bool_and(jsonb_typeof(el)='string')` 的等价物）。
 *   B. 岗位能力上限（D-42 第一道闸）：取 `employee.current_version_id →
 *      employee_version.capability_set` 作为 E（与 ADR §3.2 E 层同口径：指针即权威，
 *      不额外要求版本 status）。
 *      · `capability_subset` 非空 ⇒ 每个 key 必须 ∈ E，否则拒绝；
 *      · 员工无 `current_version_id` / 版本行不存在 ⇒ **非空子集 fail-closed 拒绝**
 *        （空数组仍允许：空数组 = 不额外收窄，语义上是 E，不会放大任何东西）。
 *   C. 父授权链（`parent_grant_id IS NOT NULL` 时）：
 *      · 父行必须存在、同 `employee_id`、`status = 'active'`（否则拒绝）；
 *      · `capability_subset` 每个 key 必须 ∈ 父行 `capability_subset`（子集只能更小）；
 *      · 父行子集非空时，**子行子集不允许为空**：ADR §2.1 定义「空数组 = 不额外收窄
 *        = G 取 E」，挂在父行下就等于把授权放大回 E，与「只能收窄」直接冲突。
 *        空数组语义是「不额外收窄」而不是「放大」，故按 fail-closed 拒绝；要继承父行
 *        子集，写入侧把父行子集逐字复制即可（ADR 未规定「空子集 = 继承父行」这种第三语义）。
 *      · `parent.scope_json @> NEW.scope_json`：资源边界同样只能收窄。
 *      · 收窄链必然**跨 (employee_id, user_id)**：部分唯一索引 `uq_employee_grant_active`
 *        只允许同一员工 × 同一使用者一条 active 行，父行 active 时同 user 的子行会先撞
 *        23505。故父子链是「不同使用者/委托链」语义，写入侧（切片 2）按此设计。
 *   D. 空子集 + 无父行 = 合法（G = E，ADR §2.1 字段语义原文）。
 *
 * 错误消息（全部 `USING ERRCODE = 'ACF42'`，便于调用侧与测试按 SQLSTATE 归因）：
 *   · `employee_grant: capability_subset/device_binding must be arrays of strings`
 *   · `employee_grant: employee <id> has no current published version; non-empty capability_subset rejected (fail-closed)`
 *   · `employee_grant: capability "<key>" is outside employee current published capability set`
 *   · `employee_grant: parent grant <id> not found`
 *   · `employee_grant: parent grant <id> belongs to another employee`
 *   · `employee_grant: parent grant <id> is not active`
 *   · `employee_grant: parent grant has non-empty subset; child capability_subset must be non-empty and narrower`
 *   · `employee_grant: capability "<key>" is outside parent grant subset`
 *   · `employee_grant: scope_json is not contained by parent grant scope_json`
 *
 * **本触发器不覆盖的缺口（明确登记，供后续切片引用）**：触发器只在 grant 行写入时
 * 校验「⊆ 员工当前发布版本的 capability_set」。**发布新版本把 capability_set 收窄时，
 * 既有 active grant 可能瞬间变成越岗**（父行 `employee.current_version_id` 换了，旧
 * grant 子集不再 ⊆ 新 E）。该复核属 Phase 1 接线切片（发布路径必须复核既有 grant：
 * 要么发布前拒绝收窄到已有 grant 之下，要么同事务撤销/收窄这些 grant），**本轮不修**；
 * 同理，父行事后被撤销（status='revoked'）或收窄时，子行不会被回溯校验。
 *
 * ## 五、幂等与回滚
 *
 * up：`CREATE TABLE IF NOT EXISTS` / `CREATE [UNIQUE] INDEX IF NOT EXISTS` /
 * `CREATE OR REPLACE FUNCTION` / `DROP TRIGGER IF EXISTS + CREATE TRIGGER`
 * （PG 无 `CREATE TRIGGER IF NOT EXISTS`，先 DROP 再 CREATE 收敛到同一终态）。
 * down：按外键逆序先拆触发器/函数，再 `DROP INDEX IF EXISTS` + `DROP TABLE IF EXISTS`
 * （memory → agent_thread → node → employee_grant），可重复 revert。
 */
export class AddDigitalEmployeePhase1Tables1790000000211 implements MigrationInterface {
  name = "AddDigitalEmployeePhase1Tables1790000000211";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── §2.1 employee_grant：员工 × 使用者授权（D-42 收窄落库）───────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_grant" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "parent_grant_id" uuid NULL REFERENCES "employee_grant"("id") ON DELETE RESTRICT,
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
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_grant_status" CHECK ("status" IN ('active', 'revoked')),
        CONSTRAINT "chk_employee_grant_subset_array" CHECK (
          jsonb_typeof("capability_subset") = 'array'
        ),
        CONSTRAINT "chk_employee_grant_device_binding_array" CHECK (
          jsonb_typeof("device_binding") = 'array'
        ),
        CONSTRAINT "chk_employee_grant_revoked_ts" CHECK (
          ("status" = 'active' AND "revoked_at" IS NULL)
          OR ("status" = 'revoked' AND "revoked_at" IS NOT NULL)
        )
      )
    `);

    // 一个员工 × 使用者至多一条 active 授权；revoked 行保留作审计痕迹，不参与唯一竞争。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_active"
        ON "employee_grant" ("employee_id", "user_id")
        WHERE "status" = 'active'
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_grant_user" ON "employee_grant" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_grant_employee" ON "employee_grant" ("employee_id")`,
    );

    // ── D-42 收窄触发器（语义见文件头「四」）────────────────────────────────
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION "employee_grant_narrowing_guard"() RETURNS trigger AS $$
      DECLARE
        employee_set jsonb;
        parent_row "employee_grant"%ROWTYPE;
        bad_key text;
      BEGIN
        -- 结构判据由 CHECK 负责；这里只处理可迭代的数组形态，避免
        -- jsonb_array_length / jsonb_array_elements 对非数组抛 22023 掩盖 CHECK 错误。
        IF jsonb_typeof(NEW."capability_subset") <> 'array'
           OR jsonb_typeof(NEW."device_binding") <> 'array' THEN
          RETURN NEW;
        END IF;

        -- A. 元素必须是字符串（ADR 草案 CHECK 里被删掉的 bool_and 判据的等价物）。
        IF EXISTS (
          SELECT 1
          FROM jsonb_array_elements(NEW."capability_subset") AS el
          WHERE jsonb_typeof(el) <> 'string'
        ) THEN
          RAISE EXCEPTION 'employee_grant: capability_subset/device_binding must be arrays of strings (capability_subset has non-string element)'
            USING ERRCODE = 'ACF42';
        END IF;
        IF EXISTS (
          SELECT 1
          FROM jsonb_array_elements(NEW."device_binding") AS el
          WHERE jsonb_typeof(el) <> 'string'
        ) THEN
          RAISE EXCEPTION 'employee_grant: capability_subset/device_binding must be arrays of strings (device_binding has non-string element)'
            USING ERRCODE = 'ACF42';
        END IF;

        -- B. 岗位能力上限：E = employee.current_version_id → employee_version.capability_set
        --    （与 ADR §3.2 E 层同口径；员工无当前版本时 E 为 NULL ⇒ 非空子集 fail-closed）。
        SELECT ev."capability_set" INTO employee_set
        FROM "employee" e
        JOIN "employee_version" ev ON ev."id" = e."current_version_id"
        WHERE e."id" = NEW."employee_id";

        IF jsonb_array_length(NEW."capability_subset") > 0 THEN
          IF employee_set IS NULL OR jsonb_typeof(employee_set) <> 'array' THEN
            RAISE EXCEPTION 'employee_grant: employee % has no current published version; non-empty capability_subset rejected (fail-closed)', NEW."employee_id"
              USING ERRCODE = 'ACF42';
          END IF;
          SELECT k INTO bad_key
          FROM jsonb_array_elements_text(NEW."capability_subset") AS k
          WHERE NOT (employee_set ? k)
          LIMIT 1;
          IF bad_key IS NOT NULL THEN
            RAISE EXCEPTION 'employee_grant: capability "%" is outside employee current published capability set', bad_key
              USING ERRCODE = 'ACF42';
          END IF;
        END IF;

        -- C. 父授权链：同员工 + active + 子集 ⊆ 父行子集 + scope_json 只能收窄。
        IF NEW."parent_grant_id" IS NOT NULL THEN
          SELECT * INTO parent_row
          FROM "employee_grant"
          WHERE "id" = NEW."parent_grant_id";
          IF NOT FOUND THEN
            RAISE EXCEPTION 'employee_grant: parent grant % not found', NEW."parent_grant_id"
              USING ERRCODE = 'ACF42';
          END IF;
          IF parent_row."employee_id" <> NEW."employee_id" THEN
            RAISE EXCEPTION 'employee_grant: parent grant % belongs to another employee', NEW."parent_grant_id"
              USING ERRCODE = 'ACF42';
          END IF;
          IF parent_row."status" <> 'active' THEN
            RAISE EXCEPTION 'employee_grant: parent grant % is not active', NEW."parent_grant_id"
              USING ERRCODE = 'ACF42';
          END IF;
          IF jsonb_typeof(parent_row."capability_subset") = 'array'
             AND jsonb_array_length(parent_row."capability_subset") > 0 THEN
            IF jsonb_array_length(NEW."capability_subset") = 0 THEN
              RAISE EXCEPTION 'employee_grant: parent grant has non-empty subset; child capability_subset must be non-empty and narrower'
                USING ERRCODE = 'ACF42';
            END IF;
            SELECT k INTO bad_key
            FROM jsonb_array_elements_text(NEW."capability_subset") AS k
            WHERE NOT (parent_row."capability_subset" ? k)
            LIMIT 1;
            IF bad_key IS NOT NULL THEN
              RAISE EXCEPTION 'employee_grant: capability "%" is outside parent grant subset', bad_key
                USING ERRCODE = 'ACF42';
            END IF;
          END IF;
          IF NOT (parent_row."scope_json" @> NEW."scope_json") THEN
            RAISE EXCEPTION 'employee_grant: scope_json is not contained by parent grant scope_json'
              USING ERRCODE = 'ACF42';
          END IF;
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_employee_grant_narrowing" ON "employee_grant"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_employee_grant_narrowing"
      BEFORE INSERT OR UPDATE ON "employee_grant"
      FOR EACH ROW EXECUTE FUNCTION "employee_grant_narrowing_guard"()
    `);

    // ── §2.2 node：设备 / 工位节点 ─────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "node" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "device_fingerprint" varchar(128) NOT NULL,
        "machine_token_hash" varchar(128) NOT NULL,
        "owner_user_id" int NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "executor_id" uuid NULL REFERENCES "executors"("id") ON DELETE SET NULL,
        "capability_profile" varchar(16) NOT NULL DEFAULT 'personal',
        "asset_ownership" varchar(16) NOT NULL DEFAULT 'personal',
        "status" varchar(16) NOT NULL DEFAULT 'offline',
        "resource_limits" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "client_version" varchar(32) NULL,
        "last_heartbeat_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_node_profile" CHECK ("capability_profile" IN ('personal', 'shared')),
        CONSTRAINT "chk_node_asset" CHECK ("asset_ownership" IN ('corporate', 'personal', 'shared_workstation')),
        CONSTRAINT "chk_node_status" CHECK ("status" IN ('online', 'offline', 'orphaned', 'revoked')),
        CONSTRAINT "chk_node_owner_profile" CHECK (
          ("capability_profile" = 'personal' AND "owner_user_id" IS NOT NULL)
          OR ("capability_profile" = 'shared')
        )
      )
    `);

    // D-15：稳定硬件 ID 注册幂等；重装系统不得产生僵尸节点。
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_node_fingerprint" ON "node" ("device_fingerprint")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_owner" ON "node" ("owner_user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_status" ON "node" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_node_profile" ON "node" ("capability_profile")`,
    );

    // ── §2.3 agent_thread：员工会话锚点（版本锁定 + 会话隔离）─────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_thread" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "employee_version_id" uuid NOT NULL REFERENCES "employee_version"("id") ON DELETE RESTRICT,
        "node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL,
        "session_id" uuid NULL REFERENCES "agent_sessions"("id") ON DELETE SET NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "context_summary" text NULL,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "last_active_at" timestamptz NOT NULL DEFAULT now(),
        "closed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_thread_status" CHECK ("status" IN ('active', 'idle', 'closed')),
        CONSTRAINT "chk_thread_closed_ts" CHECK (
          ("status" <> 'closed' AND "closed_at" IS NULL)
          OR ("status" = 'closed' AND "closed_at" IS NOT NULL)
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_thread_employee_user" ON "agent_thread" ("employee_id", "user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_thread_user" ON "agent_thread" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_thread_status" ON "agent_thread" ("status")`,
    );

    // ── §2.4 memory：四域记忆（D-41 员工 × 用户隔离落库；embedding 见文件头「二」）
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "memory" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "scope" varchar(16) NOT NULL,
        "owner_user_id" int NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "team_id" uuid NULL,
        "thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE CASCADE,
        "content" text NOT NULL,
        "sensitivity" varchar(16) NOT NULL DEFAULT 'internal',
        "source_thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL,
        "promoted_from" uuid NULL REFERENCES "memory"("id") ON DELETE SET NULL,
        "ttl_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_memory_scope" CHECK ("scope" IN ('role', 'team', 'private', 'task')),
        CONSTRAINT "chk_memory_sensitivity" CHECK ("sensitivity" IN ('public', 'internal', 'sensitive')),
        CONSTRAINT "chk_memory_owner_by_scope" CHECK (
          ("scope" = 'private' AND "owner_user_id" IS NOT NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
          OR ("scope" = 'team' AND "team_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'task' AND "thread_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'role' AND "owner_user_id" IS NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
        ),
        CONSTRAINT "chk_memory_sensitive_not_team" CHECK (
          NOT ("scope" = 'team' AND "sensitivity" = 'sensitive')
        )
      )
    `);

    // D-41：private 记忆的检索路径前缀固定为 (employee_id, owner_user_id)。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_private_owner"
        ON "memory" ("employee_id", "owner_user_id")
        WHERE "scope" = 'private'
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_memory_employee_scope" ON "memory" ("employee_id", "scope")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_memory_thread" ON "memory" ("thread_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 外键逆序：先拆触发器/函数（依赖 employee_grant），再按引用方 → 被引用方拆表。
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_employee_grant_narrowing" ON "employee_grant"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "employee_grant_narrowing_guard"()`,
    );

    // memory → agent_thread → node → employee_grant
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_memory_thread"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_memory_employee_scope"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_memory_private_owner"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "memory"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "idx_thread_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_thread_user"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_thread_employee_user"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_thread"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "idx_node_profile"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_node_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_node_owner"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_node_fingerprint"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "node"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_grant_employee"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_grant_user"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_employee_grant_active"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_grant"`);
  }
}
