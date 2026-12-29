import {
  selectWakeRecipientIds,
  selectWakeRecipients,
  type WakeMessage,
  type WakeRosterMember,
} from "../wake-recipients.util";

/**
 * R16 真值表：`selectWakeRecipients(message, roster)`。
 *
 * 固定花名册覆盖各格：human/employee × active/passive × all/important/none + 停用成员 + 发送者本人。
 * notification_level=none 与停用成员永不唤醒；发送者本人永不因自发消息唤醒。
 */
const ROSTER: WakeRosterMember[] = [
  {
    memberId: "sender-human",
    kind: "human",
    listenMode: "active",
    notificationLevel: "all",
  },
  {
    memberId: "h-active-all",
    kind: "human",
    listenMode: "active",
    notificationLevel: "all",
  },
  {
    memberId: "h-active-important",
    kind: "human",
    listenMode: "active",
    notificationLevel: "important",
  },
  {
    memberId: "h-active-none",
    kind: "human",
    listenMode: "active",
    notificationLevel: "none",
  },
  {
    memberId: "h-passive-all",
    kind: "human",
    listenMode: "passive",
    notificationLevel: "all",
  },
  {
    memberId: "h-passive-important",
    kind: "human",
    listenMode: "passive",
    notificationLevel: "important",
  },
  {
    memberId: "e-active-all",
    kind: "employee",
    listenMode: "active",
    notificationLevel: "all",
  },
  {
    memberId: "e-passive-all",
    kind: "employee",
    listenMode: "passive",
    notificationLevel: "all",
  },
  {
    memberId: "e-active-none",
    kind: "employee",
    listenMode: "active",
    notificationLevel: "none",
  },
  {
    memberId: "inactive",
    kind: "human",
    active: false,
    listenMode: "active",
    notificationLevel: "all",
  },
];

const humanMessage = (patch: Partial<WakeMessage> = {}): WakeMessage => ({
  senderId: "sender-human",
  senderKind: "human",
  ...patch,
});

const employeeMessage = (patch: Partial<WakeMessage> = {}): WakeMessage => ({
  senderId: "e-active-all",
  senderKind: "employee",
  ...patch,
});

const ids = (message: WakeMessage, roster: WakeRosterMember[] = ROSTER) =>
  selectWakeRecipients(message, roster).map((m) => m.memberId);

const PUSH_WAKE_TARGETS = (
  message: WakeMessage,
  roster: WakeRosterMember[] = ROSTER,
) => selectWakeRecipients(message, roster).map((m) => m.memberId);

/**
 * pull 路径（成员按需拉取唤醒列表）与 push 路径共用同一个谓词函数：
 * 这里只做结果投影，不复制任何判定分支。
 */
const PULL_WAKE_TARGETS = (
  message: WakeMessage,
  roster: WakeRosterMember[] = ROSTER,
) => {
  const selected = new Set(
    selectWakeRecipients(message, roster).map((m) => m.memberId),
  );
  return roster.filter((m) => selected.has(m.memberId)).map((m) => m.memberId);
};

interface TruthTableRow {
  name: string;
  message: WakeMessage;
  expected: string[];
}

const TRUTH_TABLE: TruthTableRow[] = [
  {
    name: "human 普通群发（非重要）：仅 active+all 唤醒",
    message: humanMessage(),
    expected: ["h-active-all", "e-active-all"],
  },
  {
    name: "human 普通群发（重要）：active+all 与 active+important 唤醒，passive 不唤醒",
    message: humanMessage({ important: true }),
    expected: ["h-active-all", "h-active-important", "e-active-all"],
  },
  {
    name: "human 显式 @ 某 passive 成员：被 @ 者唤醒，active+all 同时因普通群发唤醒",
    message: humanMessage({ mentionedMemberIds: ["h-passive-all"] }),
    expected: ["h-active-all", "h-passive-all", "e-active-all"],
  },
  {
    name: "@ 到 notification_level=none 的成员也不唤醒（静音优先）",
    message: humanMessage({ mentionedMemberIds: ["h-active-none"] }),
    expected: ["h-active-all", "e-active-all"],
  },
  {
    name: "回复某 passive 成员：仅被回复者定向唤醒（其余仍按普通群发规则）",
    message: humanMessage({ replyToMemberId: "h-passive-important" }),
    expected: ["h-active-all", "h-passive-important", "e-active-all"],
  },
  {
    name: "私语限定收件人：即使同时 @all 也只唤醒私语对象",
    message: humanMessage({
      whisperToMemberIds: ["e-passive-all"],
      mentionAll: true,
    }),
    expected: ["e-passive-all"],
  },
  {
    name: "human @all：所有未静音/启用成员都唤醒（含 passive）",
    message: humanMessage({ mentionAll: true }),
    expected: [
      "h-active-all",
      "h-active-important",
      "h-passive-all",
      "h-passive-important",
      "e-active-all",
      "e-passive-all",
    ],
  },
  {
    name: "toMemberIds: [] 仅告知不唤醒（即使带 @all 与重要标记）",
    message: humanMessage({
      toMemberIds: [],
      mentionAll: true,
      important: true,
    }),
    expected: [],
  },
  {
    name: "非空 toMemberIds：仅收件人唤醒，被列入收件人本身即定向唤醒（含 passive）",
    message: humanMessage({
      toMemberIds: ["e-passive-all", "h-passive-important"],
    }),
    expected: ["h-passive-important", "e-passive-all"],
  },
  {
    name: "toMemberIds 指向静音成员：不唤醒",
    message: humanMessage({ toMemberIds: ["h-active-none"] }),
    expected: [],
  },
  {
    name: "员工普通群发（非重要）：无人唤醒（员工群发必须显式收件人）",
    message: employeeMessage(),
    expected: [],
  },
  {
    name: "员工普通群发（重要）：仍无人唤醒",
    message: employeeMessage({ important: true }),
    expected: [],
  },
  {
    name: "员工显式 @：仅被 @ 成员唤醒，不触发普通群发广播",
    message: employeeMessage({ mentionedMemberIds: ["h-passive-all"] }),
    expected: ["h-passive-all"],
  },
  {
    name: "员工 @all：显式 @all 属于显式信号，所有未静音启用成员唤醒（发送者本人除外）",
    message: employeeMessage({ mentionAll: true }),
    expected: [
      "sender-human",
      "h-active-all",
      "h-active-important",
      "h-passive-all",
      "h-passive-important",
      "e-passive-all",
    ],
  },
  {
    name: "员工 toMemberIds 非空：仅显式收件人唤醒（发送者本人即使被列入也不唤醒）",
    message: employeeMessage({ toMemberIds: ["h-active-all", "e-active-all"] }),
    expected: ["h-active-all"],
  },
  {
    name: "员工 reply：仅被回复者唤醒",
    message: employeeMessage({ replyToMemberId: "h-active-important" }),
    expected: ["h-active-important"],
  },
  {
    name: "自发不唤醒：@自己 + 回复自己 + 收件人含自己 → 自己永不入选",
    message: humanMessage({
      mentionedMemberIds: ["sender-human"],
      replyToMemberId: "sender-human",
      toMemberIds: ["sender-human"],
    }),
    expected: [],
  },
  {
    name: "自发不唤醒：私语只发给自己 → 无人唤醒",
    message: humanMessage({ whisperToMemberIds: ["sender-human"] }),
    expected: [],
  },
];

describe("R16 wake recipients truth table", () => {
  it.each(TRUTH_TABLE)("$name", ({ message, expected }) => {
    expect(ids(message)).toEqual(expected);
  });

  it("push 目标集 === pull 目标集（同一 selectWakeRecipients 函数复用，覆盖整张真值表）", () => {
    for (const row of TRUTH_TABLE) {
      const push = PUSH_WAKE_TARGETS(row.message);
      const pull = PULL_WAKE_TARGETS(row.message);
      expect(push).toEqual(pull);
      expect(push).toEqual(row.expected);
      // 反序花名册仍是同一个集合（顺序无关的真值表）
      const reversedPull = PULL_WAKE_TARGETS(
        row.message,
        [...ROSTER].reverse(),
      );
      expect([...reversedPull].sort()).toEqual([...row.expected].sort());
    }
  });

  it("未知成员 id 被忽略、重复 id 只返回一次且保持花名册顺序", () => {
    const duplicated: WakeRosterMember[] = [
      ...ROSTER,
      {
        memberId: "h-active-all",
        kind: "human",
        listenMode: "active",
        notificationLevel: "all",
      },
    ];
    const message = humanMessage({
      toMemberIds: ["h-active-all", "ghost-member", "e-passive-all"],
    });
    expect(ids(message, duplicated)).toEqual(["h-active-all", "e-passive-all"]);
  });

  it("缺省值：listenMode 缺省 passive、notificationLevel 缺省 all、active 缺省 true", () => {
    const defaults: WakeRosterMember[] = [
      { memberId: "default-passive", kind: "human" },
      { memberId: "default-active", kind: "human", listenMode: "active" },
    ];
    // 普通群发：缺省 passive 不唤醒，缺省 all 的 active 唤醒
    expect(ids(humanMessage(), defaults)).toEqual(["default-active"]);
    // 定向 @：缺省 passive 也会唤醒
    expect(
      ids(humanMessage({ mentionedMemberIds: ["default-passive"] }), defaults),
    ).toEqual(["default-passive", "default-active"]);
  });

  it("selectWakeRecipientIds 与 selectWakeRecipients 投影一致", () => {
    for (const row of TRUTH_TABLE) {
      expect(selectWakeRecipientIds(row.message, ROSTER)).toEqual(
        ids(row.message),
      );
    }
  });

  it("空花名册 / 畸形消息返回空数组且不修改入参", () => {
    expect(selectWakeRecipients(humanMessage(), [])).toEqual([]);
    const snapshot = JSON.stringify(ROSTER);
    const message = humanMessage({ toMemberIds: ["h-active-all"] });
    const messageSnapshot = JSON.stringify(message);
    void selectWakeRecipients(message, ROSTER);
    expect(JSON.stringify(ROSTER)).toBe(snapshot);
    expect(JSON.stringify(message)).toBe(messageSnapshot);
    // 空 memberId / 非对象条目被跳过，不产生幽灵收件人
    expect(
      selectWakeRecipients(humanMessage({ toMemberIds: [""] }), [
        { memberId: "", kind: "human", listenMode: "active" },
        null as unknown as WakeRosterMember,
      ]),
    ).toEqual([]);
  });
});
