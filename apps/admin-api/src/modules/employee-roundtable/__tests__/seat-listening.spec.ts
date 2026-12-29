import "reflect-metadata";
import type { QueryRunner } from "typeorm";

import { AddRoundtableSeatListening1790000000460 } from "../../../migrations/1790000000460-AddRoundtableSeatListening";
import {
  DEFAULT_FLOOD_DOWNGRADE_POLICY,
  applyFloodDowngrade,
  normalizeSeatListenMode,
  normalizeSeatNotificationLevel,
  resolveEffectiveListenMode,
  resolveFloodPolicy,
  validateEmployeeGroupMessage,
} from "../seat-listening.util";
import { buildRoundtableRoster } from "../roundtable-delivery-envelope";
import { selectWakeRecipientIds } from "../wake-recipients.util";

const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const EMP_C = "33333333-3333-4333-8333-333333333333";
const EMP_UNKNOWN = "99999999-9999-4999-8999-999999999999";

describe("R16 seat listening normalization & flood downgrade", () => {
  it("normalizes unknown seat settings to safe defaults", () => {
    expect(normalizeSeatListenMode("passive")).toBe("passive");
    expect(normalizeSeatListenMode("active")).toBe("active");
    expect(normalizeSeatListenMode(undefined)).toBe("active");
    expect(normalizeSeatListenMode("weird")).toBe("active");
    expect(normalizeSeatNotificationLevel("important")).toBe("important");
    expect(normalizeSeatNotificationLevel("none")).toBe("none");
    expect(normalizeSeatNotificationLevel(undefined)).toBe("all");
    expect(normalizeSeatNotificationLevel("weird")).toBe("all");
  });

  it("resolves flood policy defaults and overrides", () => {
    expect(resolveFloodPolicy()).toEqual(DEFAULT_FLOOD_DOWNGRADE_POLICY);
    expect(resolveFloodPolicy({ threshold: 5 })).toEqual({
      threshold: 5,
      windowMs: DEFAULT_FLOOD_DOWNGRADE_POLICY.windowMs,
    });
    expect(resolveFloodPolicy({ windowMs: 1000, threshold: 0 })).toEqual({
      threshold: DEFAULT_FLOOD_DOWNGRADE_POLICY.threshold,
      windowMs: 1000,
    });
  });

  it("downgrades active to passive only when the flood threshold is reached", () => {
    expect(resolveEffectiveListenMode({ listenMode: "active" }, 0)).toBe(
      "active",
    );
    expect(resolveEffectiveListenMode({ listenMode: "active" }, 19)).toBe(
      "active",
    );
    expect(resolveEffectiveListenMode({ listenMode: "active" }, 20)).toBe(
      "passive",
    );
    // passive never gets upgraded by a quiet window
    expect(resolveEffectiveListenMode({ listenMode: "passive" }, 0)).toBe(
      "passive",
    );
    // explicit policy override
    expect(
      resolveEffectiveListenMode({ listenMode: "active" }, 3, {
        threshold: 3,
      }),
    ).toBe("passive");
  });

  it("applyFloodDowngrade returns a new roster without mutating the input", () => {
    const roster = [
      {
        memberId: EMP_A,
        kind: "employee" as const,
        listenMode: "active" as const,
      },
      {
        memberId: EMP_B,
        kind: "employee" as const,
        listenMode: "passive" as const,
      },
    ];
    const out = applyFloodDowngrade(roster, 20);
    expect(out.map((m) => m.listenMode)).toEqual(["passive", "passive"]);
    expect(roster.map((m) => m.listenMode)).toEqual(["active", "passive"]);
    expect(applyFloodDowngrade(roster, 0).map((m) => m.listenMode)).toEqual([
      "active",
      "passive",
    ]);
  });

  it("buildRoundtableRoster honours persisted seat settings and flood downgrade", () => {
    const roster = buildRoundtableRoster([
      {
        employeeId: EMP_A,
        displayName: "SRE",
        roleLabel: "SRE",
        sortOrder: 0,
        listenMode: "passive",
        notificationLevel: "important",
      },
      {
        employeeId: EMP_B,
        displayName: "Sec",
        roleLabel: "Security",
        sortOrder: 1,
        listenMode: "active",
        notificationLevel: "all",
      },
    ]);
    expect(roster[0].listenMode).toBe("passive");
    expect(roster[0].notificationLevel).toBe("important");
    expect(roster[1].listenMode).toBe("active");

    const flooded = buildRoundtableRoster(
      [
        {
          employeeId: EMP_A,
          displayName: "SRE",
          roleLabel: "SRE",
          sortOrder: 0,
          listenMode: "active",
          notificationLevel: "all",
        },
      ],
      { recentMessageCount: 20 },
    );
    expect(flooded[0].listenMode).toBe("passive");

    // Plain human broadcast wakes nothing once every active seat is downgraded.
    const wake = selectWakeRecipientIds(
      { senderId: "user:10", senderKind: "human" },
      flooded,
    );
    expect(wake).toEqual([]);
  });
});

describe("R16 employee group message write-side validation", () => {
  const roster = buildRoundtableRoster([
    { employeeId: EMP_A, displayName: "SRE", roleLabel: "SRE", sortOrder: 0 },
    {
      employeeId: EMP_B,
      displayName: "Sec",
      roleLabel: "Security",
      sortOrder: 1,
    },
    { employeeId: EMP_C, displayName: "DBA", roleLabel: "DBA", sortOrder: 2 },
  ]);

  it("requires toMemberIds explicitly (undefined / null rejected)", () => {
    const missing = validateEmployeeGroupMessage({ senderId: EMP_A }, roster);
    expect(missing.ok).toBe(false);
    if ("violation" in missing) {
      expect(missing.violation.code).toBe("recipients_required");
    }
    const nulled = validateEmployeeGroupMessage(
      { senderId: EMP_A, toMemberIds: null },
      roster,
    );
    expect(nulled.ok).toBe(false);
    if ("violation" in nulled) {
      expect(nulled.violation.code).toBe("recipients_required");
    }
  });

  it("accepts an explicit empty toMemberIds as notice-only (no wake)", () => {
    const check = validateEmployeeGroupMessage(
      { senderId: EMP_A, toMemberIds: [] },
      roster,
    );
    expect(check.ok).toBe(true);
    if ("wakeIds" in check) {
      expect(check.toMemberIds).toEqual([]);
      expect(check.wakeIds).toEqual([]);
    }
  });

  it("rejects self-wake via recipients, mentions, whisper or reply target", () => {
    for (const input of [
      { senderId: EMP_A, toMemberIds: [EMP_A] },
      { senderId: EMP_A, toMemberIds: [EMP_B], mentionedMemberIds: [EMP_A] },
      { senderId: EMP_A, toMemberIds: [EMP_B], whisperToMemberIds: [EMP_A] },
      { senderId: EMP_A, toMemberIds: [EMP_B], replyToMemberId: EMP_A },
    ]) {
      const check = validateEmployeeGroupMessage(input, roster);
      expect(check.ok).toBe(false);
      if ("violation" in check) {
        expect(check.violation.code).toBe("self_wake");
      }
    }
  });

  it("rejects unknown recipients when a roster is supplied", () => {
    const check = validateEmployeeGroupMessage(
      { senderId: EMP_A, toMemberIds: [EMP_UNKNOWN] },
      roster,
    );
    expect(check.ok).toBe(false);
    if ("violation" in check) {
      expect(check.violation.code).toBe("unknown_recipient");
    }
  });

  it("computes wakeIds with the same selectWakeRecipients predicate", () => {
    const check = validateEmployeeGroupMessage(
      { senderId: EMP_A, toMemberIds: [EMP_B], mentionedMemberIds: [EMP_C] },
      roster,
    );
    expect(check.ok).toBe(true);
    if ("wakeIds" in check) {
      expect(check.wakeIds).toEqual(
        selectWakeRecipientIds(
          {
            senderId: EMP_A,
            senderKind: "employee",
            toMemberIds: [EMP_B],
            mentionedMemberIds: [EMP_C],
          },
          roster,
        ),
      );
      // toMemberIds is a hard envelope: only EMP_B is woken even with @C
      expect(check.wakeIds).toEqual([EMP_B]);
    }
  });
});

describe("Migration 460 AddRoundtableSeatListening", () => {
  it("declares symmetric idempotent up()/down() with CHECK constraints", async () => {
    const migration = new AddRoundtableSeatListening1790000000460();
    expect(migration.name).toBe("AddRoundtableSeatListening1790000000460");
    const upSqls: string[] = [];
    const downSqls: string[] = [];
    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upSqls.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downSqls.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const up = upSqls.join("\n");
    const down = downSqls.join("\n");
    expect(up).toContain(
      "ADD COLUMN IF NOT EXISTS \"listen_mode\" varchar(16) NOT NULL DEFAULT 'active'",
    );
    expect(up).toContain(
      "ADD COLUMN IF NOT EXISTS \"notification_level\" varchar(16) NOT NULL DEFAULT 'all'",
    );
    expect(up).toContain("chk_roundtable_participants_listen_mode");
    expect(up).toContain("chk_roundtable_participants_notification_level");
    expect(up).not.toMatch(/CONCURRENTLY/i);
    expect(down).toContain(
      'DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_notification_level"',
    );
    expect(down).toContain(
      'DROP CONSTRAINT IF EXISTS "chk_roundtable_participants_listen_mode"',
    );
    expect(down).toContain('DROP COLUMN IF EXISTS "notification_level"');
    expect(down).toContain('DROP COLUMN IF EXISTS "listen_mode"');
    // up creates before down drops, and down is reverse-ordered
    const upIdx = upSqls.findIndex((s) => s.includes("listen_mode"));
    expect(upIdx).toBeGreaterThanOrEqual(0);
    const downLast = downSqls[downSqls.length - 1];
    expect(downLast).toContain('DROP COLUMN IF EXISTS "listen_mode"');
  });
});
