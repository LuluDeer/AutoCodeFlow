import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Exclude } from "class-transformer";

/** SCIM Bearer 凭据记录；只存 SHA-256 摘要与前缀，明文仅创建时返回一次。 */
@Index("uq_scim_tokens_tokenHash", ["tokenHash"], { unique: true })
@Entity("scim_tokens")
export class ScimToken {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 120 })
  name: string;

  @Column({ type: "varchar", length: 64, select: false })
  @Exclude()
  tokenHash: string;

  @Column({ type: "varchar", length: 16 })
  prefix: string;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @Column({ type: "timestamptz", nullable: true })
  lastUsedAt: Date | null;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
