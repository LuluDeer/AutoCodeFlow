import { Injectable, Logger } from "@nestjs/common";
import { randomInt } from "node:crypto";
import * as bcrypt from "bcrypt";
import { DataSource, In } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  ImportedUserDto,
  ImportUserRowDto,
  ImportUsersResponseDto,
} from "./dto/import-users.dto";
import { User, UserRole } from "./entities/user.entity";

const INITIAL_PASSWORD_LENGTH = 16;
const UPPERCASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*";
const ALL_CHARS = UPPERCASE + LOWERCASE + DIGITS + SYMBOLS;

function pick(chars: string): string {
  return chars[randomInt(chars.length)];
}

/**
 * R348（用户批量导入 v1）：生成 16 位强初始口令。
 *
 * 固定先取四类字符各一（大写/小写/数字/`!@#$%^&*`），其余从全集补齐，
 * 再用 `randomInt` 做 Fisher-Yates 洗牌——保证每一份都满足既有
 * `UsersService.validatePasswordStrength`（≥8 位、含大写/数字/特殊字符），
 * 且不依赖 `Math.random`。导出仅为单测直接覆盖生成规则。
 */
export function generateInitialPassword(): string {
  const chars = [
    pick(UPPERCASE),
    pick(LOWERCASE),
    pick(DIGITS),
    pick(SYMBOLS),
    ...Array.from({ length: INITIAL_PASSWORD_LENGTH - 4 }, () =>
      pick(ALL_CHARS),
    ),
  ];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

function findDuplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicated.add(value);
    else seen.add(value);
  }
  return [...duplicated];
}

/**
 * R348 用户批量导入 v1（契约 `docs/plan/user-import-v1.md` §2.1 A-2）。
 *
 * 语义：同批重复/库内已存在/事务内唯一约束冲突一律 409
 * `USER_IMPORT_CONFLICT`，**整批零写入**；成功时同一事务逐行
 * `bcrypt.hash(12)` + `insert`（role=user、isActive=true），响应一次性携带
 * 明文初始口令。事务提交后 best-effort 写 `user.import` 审计，detail 只有
 * 计数与身份字段，绝不出现口令/哈希；审计失败只 warn，不回滚导入。
 */
@Injectable()
export class UserImportService {
  private readonly logger = new Logger(UserImportService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async importUsers(
    rows: ImportUserRowDto[],
    actor: Pick<AuthUser, "id" | "username">,
  ): Promise<ImportUsersResponseDto> {
    const normalized = rows.map((row) => ({
      username: row.username.trim(),
      email: row.email.trim(),
    }));
    const usernames = normalized.map((row) => row.username);
    const emails = normalized.map((row) => row.email);

    // 同批内重复：先于任何 DB 访问拒绝，保证零写入。
    const duplicateUsernames = findDuplicates(usernames);
    const duplicateEmails = findDuplicates(emails);
    if (duplicateUsernames.length > 0 || duplicateEmails.length > 0) {
      throw this.conflict(duplicateUsernames, duplicateEmails);
    }

    // 存在性预检：一次 find（username IN / email IN），任一命中整批拒绝。
    const existing = await this.dataSource.getRepository(User).find({
      where: [{ username: In(usernames) }, { email: In(emails) }],
      select: { username: true, email: true },
    });
    const existingUsernames = existing
      .map((user) => user.username)
      .filter((username) => usernames.includes(username));
    const existingEmails = existing
      .map((user) => user.email)
      .filter((email) => emails.includes(email));
    if (existingUsernames.length > 0 || existingEmails.length > 0) {
      throw this.conflict(existingUsernames, existingEmails);
    }

    let created: ImportedUserDto[];
    try {
      // 单事务逐行 hash + insert：任何一行失败（含 23505）整批回滚。
      created = await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(User);
        const imported: ImportedUserDto[] = [];
        for (const row of normalized) {
          const initialPassword = generateInitialPassword();
          const hashed = await bcrypt.hash(initialPassword, 12);
          const inserted = await repository.insert({
            username: row.username,
            email: row.email,
            password: hashed,
            role: UserRole.USER,
            isActive: true,
          });
          const id = Number(
            inserted.identifiers[0]?.id ?? inserted.generatedMaps[0]?.id,
          );
          imported.push({
            id,
            username: row.username,
            email: row.email,
            initialPassword,
          });
        }
        return imported;
      });
    } catch (err) {
      // 预检与落库之间的并发竞态：唯一索引 23505 翻译为同一业务码。
      if (isUniqueViolation(err)) {
        throw this.conflict(usernames, emails);
      }
      throw err;
    }

    await this.writeAudit(actor, created);
    return { count: created.length, users: created };
  }

  /** 构造 409：params 同时保留结构化值（usernames/emails）与展示串。 */
  private conflict(usernames: string[], emails: string[]): AppError {
    return new AppError("USER_IMPORT_CONFLICT", {
      usernames,
      emails,
      usernamesText: usernames.length > 0 ? usernames.join(", ") : "-",
      emailsText: emails.length > 0 ? emails.join(", ") : "-",
    });
  }

  /** 事务提交后的 best-effort 审计：失败只 warn，不影响已完成的导入。 */
  private async writeAudit(
    actor: Pick<AuthUser, "id" | "username">,
    users: ImportedUserDto[],
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action: "user.import",
        resource: "user",
        resourceId: "batch",
        detail: {
          count: users.length,
          userIds: users.map((user) => user.id),
          usernames: users.map((user) => user.username),
        },
      });
    } catch (err: unknown) {
      // 只记录条数与错误文本：绝不把响应里的初始口令写进日志。
      this.logger.warn(
        `Audit write failed for user.import (count=${users.length}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
