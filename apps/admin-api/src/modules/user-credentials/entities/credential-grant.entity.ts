import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 授权主体三类：人、数字员工、Agent 会话（值域由迁移 255 的 CHECK 收口）。 */
export type GrantSubjectKind = "user" | "employee" | "agent_session";

export const GRANT_SUBJECT_KINDS: readonly GrantSubjectKind[] = [
  "user",
  "employee",
  "agent_session",
];

/** 授权行的读面。 */
export interface CredentialGrantView {
  id: string;
  credentialId: string;
  subjectKind: GrantSubjectKind;
  subjectId: string;
  /** 主机白名单（`host[:port]` 或 `http(s)://host[:port]` 的规范化形态）。 */
  allow: string[];
  expiresAt: Date | null;
  expired: boolean;
  revokedAt: Date | null;
  createdAt: Date;
}

/**
 * 「把这个凭据授给谁、只许打哪些主机」。
 *
 * ## 为什么 `allow` 是必填且不可为空数组
 *
 * 空集不构成授权证据（对齐 `capability-scope.gate` 的空集 fail-closed 口径）：
 * 缺了白名单，「凭据外送 + 内网探测」就只剩 SSRF 开关一道闸（P0-3 利用路径 ④）。
 * 服务层在写库前逐项校验形态，任何一项不合格整请求拒。
 *
 * ## 唯一性为什么是部分索引
 *
 * `ux_credential_grants_cred_subject` 只约束 `revokedAt IS NULL` 的行：撤销是终态
 * （旧行保留作历史），但同一主体必须能**重新授权**——写成普通唯一索引会让撤销过的
 * 主体永久占槽（迁移 255 头注 ③）。
 */
@Entity("credential_grants")
@Index(
  "ux_credential_grants_cred_subject",
  ["credentialId", "subjectKind", "subjectId"],
  { unique: true },
)
@Index("idx_credential_grants_subject", [
  "subjectKind",
  "subjectId",
  "revokedAt",
])
export class CredentialGrant {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /**
   * 指向凭据行。这是外键引用而不是秘密本身，但**默认不读**：授权行的读面只需要
   * 自身元数据（凭据 id 由路由给出），把引用列也挡在默认读面之外，任何一次
   * 「顺手返回授权实体」都不会把「谁拿着哪份凭据」这条关联带到日志/导出/模型上下文里。
   */
  @Column({ type: "uuid", select: false })
  credentialId: string;

  @Column({ type: "varchar", length: 16 })
  subjectKind: GrantSubjectKind;

  /** 多态主体标识（user ⇒ 十进制用户 id；employee / agent_session ⇒ uuid）。 */
  @Column({ type: "varchar", length: 128 })
  subjectId: string;

  @Column({ type: "text", array: true })
  allow: string[];

  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** 撤销是终态：只写不清。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
