import {
  ROUNDTABLE_DELIVERY_ENVELOPE_SCHEMA_VERSION,
  ROUNDTABLE_SHARED_GROUP_RULES,
  buildRoundtableDeliveryEnvelope,
  buildRoundtableNoticeEnvelope,
  buildRoundtableRoster,
  isActionableRoundtableEnvelope,
  previewRoundtableRecipients,
  type RoundtableRosterMember,
} from "../roundtable-delivery-envelope";
import {
  selectWakeRecipientIds,
  type WakeMessage,
} from "../wake-recipients.util";

const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const EMP_C = "33333333-3333-4333-8333-333333333333";
const EMP_UNKNOWN = "99999999-9999-4999-8999-999999999999";

const ROSTER: RoundtableRosterMember[] = buildRoundtableRoster([
  { employeeId: EMP_A, displayName: "SRE", roleLabel: "SRE", sortOrder: 0 },
  {
    employeeId: EMP_B,
    displayName: "Sec",
    roleLabel: "Security",
    sortOrder: 1,
  },
  { employeeId: EMP_C, displayName: "DBA", roleLabel: "DBA", sortOrder: 2 },
]);

describe("R16 roundtable roster projection", () => {
  it("maps feasible seats deterministically with employeeId as stable memberId", () => {
    const roster = buildRoundtableRoster([
      {
        employeeId: EMP_B,
        displayName: "Sec",
        roleLabel: "Security",
        sortOrder: 2,
      },
      { employeeId: EMP_A, displayName: "SRE", roleLabel: "SRE", sortOrder: 1 },
      {
        employeeId: EMP_A,
        displayName: "Duplicate",
        roleLabel: "Dup",
        sortOrder: 9,
      },
      { employeeId: "   ", displayName: "Blank", roleLabel: "Blank" },
    ]);
    expect(roster.map((m) => m.memberId)).toEqual([EMP_A, EMP_B]);
    expect(roster.every((m) => m.kind === "employee")).toBe(true);
    expect(roster.every((m) => m.listenMode === "active")).toBe(true);
    expect(roster.every((m) => m.notificationLevel === "all")).toBe(true);
    expect(roster.every((m) => m.active === true)).toBe(true);
  });

  it("honours explicit passive / important listeners for preview-only overrides", () => {
    const roster = buildRoundtableRoster(
      [{ employeeId: EMP_A, displayName: "SRE", roleLabel: "SRE" }],
      { listenMode: "passive", notificationLevel: "important" },
    );
    expect(roster[0].listenMode).toBe("passive");
    expect(roster[0].notificationLevel).toBe("important");
  });
});

describe("R16 previewRoundtableRecipients uses the single wake predicate", () => {
  const toWake = (
    patch: Partial<{
      mentionedMemberIds: string[];
      mentionAll: boolean;
      replyToMemberId: string | null;
      whisperToMemberIds: string[] | null;
      toMemberIds: string[] | null;
      important: boolean;
    }>,
  ): WakeMessage => ({
    senderId: "user:10",
    senderKind: "human",
    ...patch,
  });

  it("preview recipientIds === selectWakeRecipients for the same message (single source of truth)", () => {
    const cases: Array<{
      label: string;
      preview: Parameters<typeof previewRoundtableRecipients>[1];
      wake: WakeMessage;
    }> = [
      {
        label: "plain human broadcast",
        preview: { senderId: "user:10", senderKind: "human" },
        wake: toWake({}),
      },
      {
        label: "@mention",
        preview: {
          senderId: "user:10",
          senderKind: "human",
          mentionedMemberIds: [EMP_B],
        },
        wake: toWake({ mentionedMemberIds: [EMP_B] }),
      },
      {
        label: "@all",
        preview: { senderId: "user:10", senderKind: "human", mentionAll: true },
        wake: toWake({ mentionAll: true }),
      },
      {
        label: "reply target",
        preview: {
          senderId: "user:10",
          senderKind: "human",
          replyToMemberId: EMP_C,
        },
        wake: toWake({ replyToMemberId: EMP_C }),
      },
      {
        label: "whisper scope",
        preview: {
          senderId: "user:10",
          senderKind: "human",
          whisperToMemberIds: [EMP_C],
          mentionAll: true,
        },
        wake: toWake({ whisperToMemberIds: [EMP_C], mentionAll: true }),
      },
      {
        label: "empty to-member envelope (notice only)",
        preview: { senderId: "user:10", senderKind: "human", toMemberIds: [] },
        wake: toWake({ toMemberIds: [] }),
      },
      {
        label: "employee broadcast without explicit recipients",
        preview: { senderId: EMP_A, senderKind: "employee" },
        wake: { senderId: EMP_A, senderKind: "employee" },
      },
    ];

    for (const c of cases) {
      const preview = previewRoundtableRecipients(ROSTER, c.preview);
      const wakeIds = selectWakeRecipientIds(c.wake, ROSTER);
      expect({ label: c.label, ids: preview.recipientIds }).toEqual({
        label: c.label,
        ids: wakeIds,
      });
    }
  });

  it("plain human broadcast is everyone=true, directed=false and wakes all active seats", () => {
    const preview = previewRoundtableRecipients(ROSTER, {
      senderId: "user:10",
      senderKind: "human",
    });
    expect(preview.directed).toBe(false);
    expect(preview.everyone).toBe(true);
    expect(preview.recipientIds).toEqual([EMP_A, EMP_B, EMP_C]);
    expect(preview.activeIds).toEqual([EMP_A, EMP_B, EMP_C]);
    expect(preview.blockedCount).toBe(0);
    expect(preview.incomplete).toBe(false);
    expect(preview.unknownMemberIds).toEqual([]);
  });

  it("empty toMemberIds envelope is directed, wakes nobody and blocks everyone", () => {
    const preview = previewRoundtableRecipients(ROSTER, {
      senderId: "user:10",
      senderKind: "human",
      toMemberIds: [],
    });
    expect(preview.directed).toBe(true);
    expect(preview.everyone).toBe(false);
    expect(preview.recipientIds).toEqual([]);
    expect(preview.blockedCount).toBe(ROSTER.length);
    expect(preview.incomplete).toBe(false);
  });

  it("whisper only wakes the whisper recipients even under @all", () => {
    const preview = previewRoundtableRecipients(ROSTER, {
      senderId: "user:10",
      senderKind: "human",
      whisperToMemberIds: [EMP_C],
      mentionAll: true,
    });
    expect(preview.recipientIds).toEqual([EMP_C]);
    expect(preview.directed).toBe(true);
    expect(preview.everyone).toBe(false);
  });

  it("unknown referenced members make the roster incomplete and omit activeIds", () => {
    const preview = previewRoundtableRecipients(ROSTER, {
      senderId: "user:10",
      senderKind: "human",
      toMemberIds: [EMP_UNKNOWN],
      mentionAll: true,
    });
    expect(preview.incomplete).toBe(true);
    expect(preview.everyone).toBe(false);
    expect(preview.activeIds).toBeUndefined();
    expect(preview.unknownMemberIds).toEqual([EMP_UNKNOWN]);
    expect(preview.recipientIds).toEqual([]);
  });

  it("empty roster is incomplete and never advertises everyone", () => {
    const preview = previewRoundtableRecipients([], {
      senderId: "user:10",
      senderKind: "human",
    });
    expect(preview.incomplete).toBe(true);
    expect(preview.everyone).toBe(false);
    expect(preview.recipientIds).toEqual([]);
    expect(preview.activeIds).toBeUndefined();
  });

  it("passive roster only wakes explicit mentions", () => {
    const passive = buildRoundtableRoster(
      [
        { employeeId: EMP_A, displayName: "SRE", roleLabel: "SRE" },
        { employeeId: EMP_B, displayName: "Sec", roleLabel: "Security" },
      ],
      { listenMode: "passive" },
    );
    const plain = previewRoundtableRecipients(passive, {
      senderId: "user:10",
      senderKind: "human",
    });
    expect(plain.recipientIds).toEqual([]);
    const mentioned = previewRoundtableRecipients(passive, {
      senderId: "user:10",
      senderKind: "human",
      mentionedMemberIds: [EMP_B],
    });
    expect(mentioned.recipientIds).toEqual([EMP_B]);
  });
});

describe("R16 buildRoundtableDeliveryEnvelope", () => {
  const baseInput = {
    roomId: "room-1",
    roomTitle: "Release readiness",
    messageId: "msg-1",
    seq: 3,
    senderKind: "human" as const,
    senderId: "user:10",
    senderLabel: "alice",
    recipientId: EMP_A,
    recipientDisplayName: "SRE",
    recipientRoleLabel: "SRE",
  };

  it("builds a versioned fact envelope separate from the message body", () => {
    const mentioned = [EMP_A];
    const envelope = buildRoundtableDeliveryEnvelope({
      ...baseInput,
      mentionedMemberIds: mentioned,
      replyToMessageId: "msg-0",
      replyToSenderId: "user:20",
      whisperToMemberIds: null,
      toMemberIds: [EMP_A],
      groupRules: ROUNDTABLE_SHARED_GROUP_RULES,
      then: "follow-up",
      inReplyTo: "msg-1",
      important: true,
    });
    mentioned.push(EMP_B);

    expect(envelope.schemaVersion).toBe(
      ROUNDTABLE_DELIVERY_ENVELOPE_SCHEMA_VERSION,
    );
    expect(envelope.mode).toBe("request");
    expect(envelope.roomId).toBe("room-1");
    expect(envelope.messageId).toBe("msg-1");
    expect(envelope.seq).toBe(3);
    expect(envelope.sender).toEqual({
      kind: "human",
      id: "user:10",
      label: "alice",
    });
    expect(envelope.recipient).toEqual({
      memberId: EMP_A,
      displayName: "SRE",
      roleLabel: "SRE",
      listenMode: "active",
      notificationLevel: "all",
    });
    expect(envelope.replyTo).toEqual({
      messageId: "msg-0",
      senderId: "user:20",
    });
    // input array mutation must not leak into the envelope
    expect(envelope.mentionedMemberIds).toEqual([EMP_A]);
    expect(envelope.toMemberIds).toEqual([EMP_A]);
    expect(envelope.groupRules).toBe(ROUNDTABLE_SHARED_GROUP_RULES);
    expect(envelope.then).toBe("follow-up");
    expect(envelope.inReplyTo).toBe("msg-1");
    expect(envelope.important).toBe(true);
    expect(isActionableRoundtableEnvelope(envelope)).toBe(true);
  });

  it("keeps the empty recipient array meaningful and omits replyTo when absent", () => {
    const envelope = buildRoundtableDeliveryEnvelope({
      ...baseInput,
      toMemberIds: [],
      seq: -4,
    });
    expect(envelope.toMemberIds).toEqual([]);
    expect(envelope.replyTo).toBeNull();
    expect(envelope.seq).toBe(0);
    expect(envelope.whisperToMemberIds).toBeNull();
    expect(envelope.groupRules).toBeNull();
  });

  it("notice envelopes are non-actionable (no pending item / work item)", () => {
    const notice = buildRoundtableNoticeEnvelope({
      ...baseInput,
      senderKind: "system",
      senderId: null,
      senderLabel: "system",
    });
    expect(notice.mode).toBe("notice");
    expect(isActionableRoundtableEnvelope(notice)).toBe(false);
    expect(isActionableRoundtableEnvelope({ mode: "request" })).toBe(true);
    // facts only: no instruction-like fields travel in the envelope
    const blob = JSON.stringify(notice).toLowerCase();
    expect(blob).not.toContain("instruction");
    expect(blob).not.toContain("you must");
    expect(Object.keys(notice)).not.toContain("instructions");
    expect(Object.keys(notice)).not.toContain("actions");
  });
});
