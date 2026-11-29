import { ApiProperty } from "@nestjs/swagger";

/** Binding view returned by register-for-user and binding-request decide. */
export class ExecutorUserBindingBriefDto {
  @ApiProperty({ format: "uuid" })
  executorId: string;

  @ApiProperty()
  userId: number;

  @ApiProperty({ enum: ["login", "direct"] })
  source: "login" | "direct";

  @ApiProperty()
  bound: boolean;
}

/** Binding view returned by GET /executors/mine (carries createdAt, no bound). */
export class ExecutorUserBindingMineDto {
  @ApiProperty({ format: "uuid" })
  executorId: string;

  @ApiProperty()
  userId: number;

  @ApiProperty({ enum: ["login", "direct"] })
  source: "login" | "direct";

  @ApiProperty({ type: Date })
  createdAt: Date;
}

/** Mirror of the AgentApproval entity returned verbatim by the binding endpoints. */
export class ExecutorBindingApprovalDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  approvalKey: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty()
  toolName: string;

  @ApiProperty()
  reason: string;

  @ApiProperty({ type: String, nullable: true })
  argsDigest: string | null;

  @ApiProperty({ type: String, nullable: true })
  preview: string | null;

  @ApiProperty({
    enum: ["pending", "granted", "consumed", "denied", "expired"],
  })
  status: "pending" | "granted" | "consumed" | "denied" | "expired";

  @ApiProperty({ enum: ["once", "session"] })
  scope: "once" | "session";

  @ApiProperty({ type: String, nullable: true })
  policyFingerprint: string | null;

  @ApiProperty({ type: Date, nullable: true })
  expiresAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  decidedBy: string | null;

  @ApiProperty({ type: Date, nullable: true })
  decidedAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  consumedAt: Date | null;

  @ApiProperty({ type: Date })
  createdAt: Date;
}
