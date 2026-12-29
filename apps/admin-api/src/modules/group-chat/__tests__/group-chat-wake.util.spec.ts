import {
  buildGroupRoster,
  countGroupUnreadForMember,
  isGroupMessageVisibleTo,
  resolveGroupRecipients,
} from "../group-chat-wake.util";

/**
 * Wave 62 群聊纯函数测试：roster 投影/洪峰降级、唤醒集合与预览同源、私语可见性、未读计数。
 */
describe("group-chat-wake.util", () => {
  const rosterInputs = [
    {
      memberKey: "user:2",
      memberType: "human" as const,
      displayName: "alice",
      listenMode: "active" as const,
      notificationLevel: "all" as const,
    },
    {
      memberKey: "employee:11111111-1111-4111-8111-111111111111",
      memberType: "employee" as const,
      displayName: "SRE",
      roleLabel: "SRE",
      listenMode: "active" as const,
      notificationLevel: "all" as const,
    },
    {
      memberKey: "employee:22222222-2222-4222-8222-222222222222",
      memberType: "employee" as const,
      displayName: "Quiet",
      listenMode: "passive" as const,
      notificationLevel: "all" as const,
    },
    {
      memberKey: "employee:33333333-3333-4333-8333-333333333333",
      memberType: "employee" as const,
      displayName: "Muted",
      listenMode: "active" as const,
      notificationLevel: "none" as const,
    },
  ];

  it("builds roster with effective listen mode and flood downgrade", () => {
    const normal = buildGroupRoster(rosterInputs, 0);
    expect(normal).toHaveLength(4);
    expect(normal[0]).toMatchObject({
      memberId: "user:2",
      memberKey: "user:2",
      kind: "human",
      memberType: "human",
      listenMode: "active",
      notificationLevel: "all",
      active: true,
    });
    const flooded = buildGroupRoster(rosterInputs, 20);
    expect(flooded[0].listenMode).toBe("passive");
    expect(flooded[1].listenMode).toBe("passive");
    expect(flooded[2].listenMode).toBe("passive");
    // 不修改入参
    expect(rosterInputs[0].listenMode).toBe("active");
  });

  it("resolves wake keys and preview from the same predicate (preview == wake)", () => {
    const roster = buildGroupRoster(rosterInputs, 0);
    const plain = resolveGroupRecipients(
      { senderId: "user:2", senderKind: "human" },
      roster,
    );
    expect(plain.wakeKeys).toEqual([
      "employee:11111111-1111-4111-8111-111111111111",
    ]);
    expect(plain.preview.recipientIds).toEqual(plain.wakeKeys);
    expect(plain.employeeWakeKeys).toEqual(plain.wakeKeys);

    const mention = resolveGroupRecipients(
      {
        senderId: "user:2",
        senderKind: "human",
        mentionedMemberIds: ["employee:22222222-2222-4222-8222-222222222222"],
      },
      roster,
    );
    // 定向 @ 不排斥 active 成员：普通群发会唤醒的 active 员工仍然入选
    expect(mention.wakeKeys).toEqual([
      "employee:11111111-1111-4111-8111-111111111111",
      "employee:22222222-2222-4222-8222-222222222222",
    ]);
    expect(mention.preview.recipientIds).toEqual(mention.wakeKeys);

    const emptyTo = resolveGroupRecipients(
      { senderId: "user:2", senderKind: "human", toMemberIds: [] },
      roster,
    );
    expect(emptyTo.wakeKeys).toEqual([]);
    expect(emptyTo.preview.recipientIds).toEqual([]);

    const unknown = resolveGroupRecipients(
      {
        senderId: "user:2",
        senderKind: "human",
        mentionedMemberIds: ["employee:99999999-9999-4999-8999-999999999999"],
      },
      roster,
    );
    expect(unknown.preview.incomplete).toBe(true);
    expect(unknown.preview.unknownMemberKeys).toEqual([
      "employee:99999999-9999-4999-8999-999999999999",
    ]);
    // 未知成员只影响 incomplete 标记，不改变 active 成员的普通唤醒
    expect(unknown.wakeKeys).toEqual([
      "employee:11111111-1111-4111-8111-111111111111",
    ]);
  });

  it("never wakes the sender and lets a passive member only be woken by directed signals", () => {
    const roster = buildGroupRoster(rosterInputs, 0);
    const self = resolveGroupRecipients(
      {
        senderId: "employee:11111111-1111-4111-8111-111111111111",
        senderKind: "employee",
        mentionedMemberIds: ["employee:11111111-1111-4111-8111-111111111111"],
      },
      roster,
    );
    expect(self.wakeKeys).not.toContain(
      "employee:11111111-1111-4111-8111-111111111111",
    );
    const passivePlain = resolveGroupRecipients(
      {
        senderId: "employee:11111111-1111-4111-8111-111111111111",
        senderKind: "employee",
      },
      roster,
    );
    expect(passivePlain.wakeKeys).toEqual([]);
  });

  it("maps preview fields and keeps whisper visibility private", () => {
    const roster = buildGroupRoster(rosterInputs, 0);
    const whisper = resolveGroupRecipients(
      {
        senderId: "user:2",
        senderKind: "human",
        whisperToMemberIds: ["employee:22222222-2222-4222-8222-222222222222"],
      },
      roster,
    );
    expect(whisper.wakeKeys).toEqual([
      "employee:22222222-2222-4222-8222-222222222222",
    ]);
    expect(whisper.preview).toMatchObject({
      directed: true,
      everyone: false,
      recipientIds: ["employee:22222222-2222-4222-8222-222222222222"],
      unknownMemberKeys: [],
      incomplete: false,
    });

    const message = {
      senderKey: "user:2",
      whisperToMemberKeys: ["employee:22222222-2222-4222-8222-222222222222"],
    };
    expect(isGroupMessageVisibleTo(message, "user:2")).toBe(true);
    expect(
      isGroupMessageVisibleTo(
        message,
        "employee:22222222-2222-4222-8222-222222222222",
      ),
    ).toBe(true);
    expect(
      isGroupMessageVisibleTo(
        message,
        "employee:11111111-1111-4111-8111-111111111111",
      ),
    ).toBe(false);
    expect(
      isGroupMessageVisibleTo(
        { senderKey: "user:2", whisperToMemberKeys: null },
        "employee:11111111-1111-4111-8111-111111111111",
      ),
    ).toBe(true);
  });

  it("counts unread visible non-self messages after the cursor", () => {
    const messages = [
      { seq: 1, senderKey: "user:2", whisperToMemberKeys: null },
      {
        seq: 2,
        senderKey: "employee:11111111-1111-4111-8111-111111111111",
        whisperToMemberKeys: null,
      },
      {
        seq: 3,
        senderKey: "user:2",
        whisperToMemberKeys: ["employee:22222222-2222-4222-8222-222222222222"],
      },
      {
        seq: 4,
        senderKey: "employee:11111111-1111-4111-8111-111111111111",
        whisperToMemberKeys: null,
      },
    ];
    expect(
      countGroupUnreadForMember(
        messages,
        "employee:11111111-1111-4111-8111-111111111111",
        0,
      ),
    ).toBe(1);
    expect(
      countGroupUnreadForMember(
        messages,
        "employee:11111111-1111-4111-8111-111111111111",
        1,
      ),
    ).toBe(0);
    expect(countGroupUnreadForMember(messages, "user:2", 0)).toBe(2);
    expect(
      countGroupUnreadForMember(
        messages,
        "employee:22222222-2222-4222-8222-222222222222",
        0,
      ),
    ).toBe(4);
  });
});
