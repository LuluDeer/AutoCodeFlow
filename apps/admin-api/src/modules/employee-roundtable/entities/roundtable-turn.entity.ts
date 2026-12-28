import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** Speaker categories within a roundtable transcript. */
export const ROUNDTABLE_SPEAKER_TYPES = [
  "human",
  "employee",
  "moderator",
] as const;
export type RoundtableSpeakerType = (typeof ROUNDTABLE_SPEAKER_TYPES)[number];

/** Structured stance tags carried on roundtable turns. */
export const ROUNDTABLE_TURN_STANCES = [
  "support",
  "concern",
  "proposal",
  "neutral",
] as const;
export type RoundtableTurnStance = (typeof ROUNDTABLE_TURN_STANCES)[number];

/**
 * Roundtable transcript turn entity (`roundtable_turns`, migration 444).
 *
 * Conventions:
 *  - `speakerUserId` is `integer` aligned with `users.id` (SERIAL, never `uuid`);
 *  - `content` and `speakerLabel` are scrubbed via `sanitizeSecrets` before save;
 *  - All indexes are declared exclusively in migration 444 DDL (no `@Index`
 *    or `@Unique` decorators on this entity, preserving `check-index-drift`).
 */
@Entity("roundtable_turns")
export class RoundtableTurn {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** Parent roundtable room UUID (`ON DELETE CASCADE`). */
  @Column({ name: "room_id", type: "uuid" })
  roomId: string;

  /** Discussion round index (0 = opening moderator brief, 1..maxRounds = turns). */
  @Column({ name: "round_no", type: "integer" })
  roundNo: number;

  /** Speaker category (`human` | `employee` | `moderator`). */
  @Column({ name: "speaker_type", type: "varchar", length: 24 })
  speakerType: RoundtableSpeakerType;

  /** Human speaker user ID (aligned with `users.id`, integer). */
  @Column({ name: "speaker_user_id", type: "integer", nullable: true })
  speakerUserId: number | null;

  /** Digital employee speaker UUID (populated when `speakerType === "employee"`). */
  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  /** Human-readable speaker display label (scrubbed). */
  @Column({ name: "speaker_label", type: "varchar", length: 120 })
  speakerLabel: string;

  /** Scrubbed turn transcript text. */
  @Column({ name: "content", type: "text" })
  content: string;

  /** Digital employee UUIDs referenced via `@mention` or explicit selection. */
  @Column({
    name: "mentioned_employee_ids",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  mentionedEmployeeIds: string[];

  /** Optional structured engineering stance (`support|concern|proposal|neutral`). */
  @Column({ name: "stance", type: "varchar", length: 24, nullable: true })
  stance: RoundtableTurnStance | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
