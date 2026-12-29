import {
  buildHeuristicOnboardingDraft,
  buildOnboardingDraftPayload,
  extractJsonObject,
  inferHeuristicTriggerConfig,
  inspectOnboardingDraftToken,
  normalizeAiOnboardingDraft,
  pickHeuristicCapabilities,
  sanitizeTriggerConfig,
  signOnboardingDraftToken,
  verifyOnboardingDraftToken,
  type OnboardingCapabilityCandidate,
} from "../onboarding-draft.util";

const SECRET = "onboarding-test-secret-0123456789abcdef";
const NOW = 1_700_000_000_000;
const TTL = 30 * 60 * 1000;

const CANDIDATES: OnboardingCapabilityCandidate[] = [
  { key: "alert.triage", label: "告警分诊", description: "告警分类与分诊" },
  { key: "kb.search", label: "知识库检索", description: "检索知识库文档" },
  { key: "notify.im", label: "IM 通知", description: "发送即时消息" },
  { key: "unrelated.cron", label: "定时任务", description: "定时执行" },
];

describe("onboarding draft token", () => {
  const fields = buildHeuristicOnboardingDraft(
    "每天早上 9 点总结昨日告警，并查询知识库",
    CANDIDATES,
  );
  const payload = buildOnboardingDraftPayload({
    fields,
    projectId: null,
    nowMs: NOW,
  });

  it("round-trips a signed payload", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    const verified = verifyOnboardingDraftToken(token, SECRET, NOW);
    expect(verified).not.toBeNull();
    expect(verified?.name).toBe(fields.name);
    expect(verified?.title).toBe(fields.title);
    expect(verified?.personaPrompt).toBe(fields.personaPrompt);
    expect(verified?.capabilitySet).toEqual(fields.capabilitySet);
    expect(verified?.triggerConfig).toEqual(fields.triggerConfig);
    expect(verified?.exp).toBe(NOW + TTL);
  });

  it("rejects a tampered payload", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    const [body, sig] = token.split(".");
    const decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    decoded.name = "被篡改";
    const forged = `${Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url")}.${sig}`;
    expect(verifyOnboardingDraftToken(forged, SECRET, NOW)).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    const [body, sig] = token.split(".");
    const flipped = sig.endsWith("A") ? "B" : "A";
    const bad = `${body}.${sig.slice(0, -1)}${flipped}`;
    expect(verifyOnboardingDraftToken(bad, SECRET, NOW)).toBeNull();
  });

  it("rejects a wrong secret", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    expect(verifyOnboardingDraftToken(token, "another-secret", NOW)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    expect(verifyOnboardingDraftToken(token, SECRET, NOW + TTL + 1)).toBeNull();
  });

  it("inspectOnboardingDraftToken distinguishes expired from invalid", () => {
    const token = signOnboardingDraftToken(payload, SECRET);
    expect(inspectOnboardingDraftToken(token, SECRET, NOW).ok).toBe(true);
    expect(inspectOnboardingDraftToken(token, SECRET, NOW + TTL + 1)).toEqual({
      ok: false,
      reason: "DRAFT_EXPIRED",
    });
    expect(inspectOnboardingDraftToken("no-dot", SECRET, NOW)).toEqual({
      ok: false,
      reason: "DRAFT_INVALID",
    });
    expect(inspectOnboardingDraftToken(token, "another-secret", NOW)).toEqual({
      ok: false,
      reason: "DRAFT_INVALID",
    });
  });

  it("rejects malformed tokens", () => {
    expect(verifyOnboardingDraftToken("", SECRET, NOW)).toBeNull();
    expect(verifyOnboardingDraftToken("no-dot", SECRET, NOW)).toBeNull();
    expect(verifyOnboardingDraftToken("a.b.c", SECRET, NOW)).toBeNull();
    expect(verifyOnboardingDraftToken(null, SECRET, NOW)).toBeNull();
    expect(
      verifyOnboardingDraftToken("x".repeat(20_000), SECRET, NOW),
    ).toBeNull();
  });
});

describe("heuristic onboarding draft", () => {
  it("infers a daily 9am cron, capabilities and risks deterministically", () => {
    const description = "每天早上 9 点总结昨日告警，并查询知识库";
    const draft = buildHeuristicOnboardingDraft(description, CANDIDATES);
    expect(draft.source).toBe("heuristic");
    expect(draft.name.length).toBeGreaterThan(0);
    expect(draft.title.length).toBeGreaterThan(0);
    expect(draft.triggerConfig).toEqual([
      {
        kind: "cron",
        expression: "0 9 * * *",
        timezone: "Asia/Shanghai",
        params: { goal: description },
      },
    ]);
    expect(draft.capabilitySet).toEqual(["kb.search", "alert.triage"]);
    expect(draft.grantRequests.map((g) => g.capabilityKey)).toEqual(
      draft.capabilitySet,
    );
    expect(draft.risks.length).toBeGreaterThan(0);
    expect(buildHeuristicOnboardingDraft(description, CANDIDATES)).toEqual(
      draft,
    );
  });

  it("returns an empty capability set with a risk note when nothing matches", () => {
    const draft = buildHeuristicOnboardingDraft("写一首诗", CANDIDATES);
    expect(draft.capabilitySet).toEqual([]);
    expect(draft.triggerConfig).toEqual([]);
    expect(draft.risks.join(" ")).toContain("未匹配到可用能力");
  });

  it("picks capabilities by explicit key mention", () => {
    expect(
      pickHeuristicCapabilities("请调用 kb.search 查资料", CANDIDATES),
    ).toEqual(["kb.search"]);
  });

  it("infers hourly / weekly / weekday triggers", () => {
    expect(inferHeuristicTriggerConfig("每小时巡检一次")[0].expression).toBe(
      "0 * * * *",
    );
    expect(inferHeuristicTriggerConfig("每周一 8 点发周报")[0].expression).toBe(
      "0 8 * * 1",
    );
    expect(inferHeuristicTriggerConfig("工作日 18:30 汇总")[0].expression).toBe(
      "30 18 * * 1-5",
    );
  });

  it("sanitizes invalid trigger configs", () => {
    expect(
      sanitizeTriggerConfig([
        { kind: "cron", expression: "not a cron", timezone: "Asia/Shanghai" },
        {
          kind: "interval",
          expression: "0 8 * * *",
          timezone: "Asia/Shanghai",
        },
        { kind: "cron", expression: "0 8 * * *", timezone: "Not/AZone" },
      ]),
    ).toEqual([
      { kind: "cron", expression: "0 8 * * *", timezone: "Asia/Shanghai" },
    ]);
  });
});

describe("normalizeAiOnboardingDraft", () => {
  const fallback = buildHeuristicOnboardingDraft(
    "每天早上汇总告警",
    CANDIDATES,
  );
  const candidateKeys = new Set(CANDIDATES.map((c) => c.key));

  it("filters unknown capability keys, dedupes, and validates cron entries", () => {
    const content = JSON.stringify({
      name: " 告警小助 ",
      title: "告警值守",
      personaPrompt: "负责每日告警值守与汇总",
      capabilitySet: ["alert.triage", "ghost.cap", "alert.triage", "kb.search"],
      triggerConfig: [
        { kind: "cron", expression: "0 8 * * *", timezone: "Asia/Shanghai" },
        { kind: "cron", expression: "not a cron", timezone: "Asia/Shanghai" },
        {
          kind: "interval",
          expression: "0 8 * * *",
          timezone: "Asia/Shanghai",
        },
      ],
      memoryPolicy: { keepDays: 7 },
      approvalPolicy: { mode: "ask" },
      grantRequests: [
        { capabilityKey: "alert.triage", reason: "需要告警数据" },
      ],
      risks: ["需要人工复核"],
    });
    const result = normalizeAiOnboardingDraft(content, candidateKeys, fallback);
    expect(result).not.toBeNull();
    expect(result?.source).toBe("ai");
    expect(result?.name).toBe("告警小助");
    expect(result?.capabilitySet).toEqual(["alert.triage", "kb.search"]);
    expect(result?.triggerConfig).toHaveLength(1);
    expect(result?.triggerConfig[0]?.expression).toBe("0 8 * * *");
    expect(result?.memoryPolicy).toEqual({ keepDays: 7 });
    expect(result?.approvalPolicy).toEqual({ mode: "ask" });
    expect(result?.grantRequests).toEqual([
      { capabilityKey: "alert.triage", reason: "需要告警数据" },
      expect.objectContaining({ capabilityKey: "kb.search" }),
    ]);
    expect(result?.risks).toEqual(["需要人工复核"]);
  });

  it("parses fenced JSON output", () => {
    const content =
      "```json\n" +
      JSON.stringify({
        name: "小助",
        personaPrompt: "负责值守",
        capabilitySet: ["kb.search"],
      }) +
      "\n```";
    const result = normalizeAiOnboardingDraft(content, candidateKeys, fallback);
    expect(result?.source).toBe("ai");
    expect(result?.title).toBe(fallback.title);
    expect(result?.capabilitySet).toEqual(["kb.search"]);
  });

  it("returns null when required fields are missing or JSON is invalid", () => {
    expect(
      normalizeAiOnboardingDraft("not json", candidateKeys, fallback),
    ).toBeNull();
    expect(
      normalizeAiOnboardingDraft(
        JSON.stringify({ name: "小助", capabilitySet: [] }),
        candidateKeys,
        fallback,
      ),
    ).toBeNull();
    expect(
      normalizeAiOnboardingDraft(
        JSON.stringify({ personaPrompt: "负责值守" }),
        candidateKeys,
        fallback,
      ),
    ).toBeNull();
  });

  it("extractJsonObject handles prose around a JSON object", () => {
    expect(extractJsonObject('prefix {"a":1} suffix')).toEqual({ a: 1 });
  });
});
