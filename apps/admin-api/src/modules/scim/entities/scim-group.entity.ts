import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** SCIM 组：members 保存 SCIM member 对象数组（value / display / $ref）。 */
@Index("uq_scim_groups_externalId", ["externalId"], { unique: true })
@Entity("scim_groups")
export class ScimGroup {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 128 })
  externalId: string;

  @Column({ type: "varchar", length: 160 })
  displayName: string;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  members: ScimGroupMember[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}

export interface ScimGroupMember {
  value: string;
  display?: string | null;
  $ref?: string | null;
}
