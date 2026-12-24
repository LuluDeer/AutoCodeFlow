import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { ServiceRequestEventAction } from "../service-requests.constants";

/**
 * 服务台申请时间线事件（`service_request_events`，迁移 1790000000311）。
 *
 * append-only：只 INSERT，不 UPDATE / DELETE；每次状态迁移（含提交）写一行，
 * 详情端点按 `createdAt` 正序返回。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引与 DDL 同名同列。
 */
@Entity("service_request_events")
@Index("idx_service_request_events_request_created", ["requestId", "createdAt"])
export class ServiceRequestEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  requestId: string;

  @Column({ type: "varchar", length: 64 })
  actorUserId: string;

  @Column({ type: "varchar", length: 32 })
  action: ServiceRequestEventAction;

  @Column({ type: "varchar", length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
