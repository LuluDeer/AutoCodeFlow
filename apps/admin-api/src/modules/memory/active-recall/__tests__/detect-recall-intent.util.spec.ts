import { estimateTextTokens } from "../../../agent/runtime/agent-context";
import {
  ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
  type ActiveRecallCitation,
} from "../active-memory-recall.types";
import {
  detectRecallIntent,
  extractRecallIntentSignals,
  extractRecallSearchTerms,
  isInteractiveRecallTurnKind,
  renderActiveMemoryCapsule,
} from "../detect-recall-intent.util";

describe("detect-recall-intent.util (BE-10 active memory recall)", () => {
  describe("isInteractiveRecallTurnKind", () => {
    it("accepts only interactive turn kinds (chat | employee_chat)", () => {
      expect(isInteractiveRecallTurnKind("chat")).toBe(true);
      expect(isInteractiveRecallTurnKind("employee_chat")).toBe(true);
      expect(isInteractiveRecallTurnKind("  CHAT  ")).toBe(true);
    });

    it("rejects cron, duty, unattended, headless, and subagent kinds", () => {
      for (const kind of [
        "cron",
        "duty",
        "ops_watch",
        "employee_run",
        "task_trigger",
        "headless",
        "subagent",
        "incident",
        "plan",
        "sop_review",
        "",
        null,
        undefined,
      ]) {
        expect(isInteractiveRecallTurnKind(kind)).toBe(false);
      }
    });
  });

  describe("extractRecallIntentSignals", () => {
    it("detects CJK temporal, prior-decision, incident, and workaround signals without redundant substrings", () => {
      const signals = extractRecallIntentSignals(
        "上周我们之前决定的 Redis 绕过方案和上次故障怎么解决的？",
      );
      expect(signals).toEqual([
        "上周",
        "之前决定",
        "绕过方案",
        "上次故障",
        "怎么解决的",
      ]);
      // Must NOT redundantly emit "之前" or "上次" when covered by more specific phrases.
      expect(signals).not.toContain("之前");
      expect(signals).not.toContain("上次");
    });

    it("detects EN temporal, prior-decision, incident, and workaround signals", () => {
      const signals = extractRecallIntentSignals(
        "Last week we previously agreed on a workaround we used after the earlier incident.",
      );
      expect(signals).toEqual([
        "last week",
        "previously agreed",
        "workaround we used",
        "earlier incident",
      ]);
      expect(signals).not.toContain("previously");
      expect(signals).not.toContain("earlier");
    });

    it("returns empty array for present-tense operational questions with no recall cues", () => {
      expect(
        extractRecallIntentSignals("请帮我查看当前 Redis 集群 CPU 使用率"),
      ).toEqual([]);
      expect(
        extractRecallIntentSignals("Check current queue depth on prod-eu"),
      ).toEqual([]);
    });
  });

  describe("detectRecallIntent", () => {
    it("escalates on interactive turn when recall signal exists and flat overlap < 0.35", () => {
      const res = detectRecallIntent(
        "上次我们之前决定的发布回滚流程是什么？",
        0.2,
      );
      expect(res.decision).toBe("escalate");
      expect(res.reason).toBe("deep_recall_triggered");
      expect(res.intentSignals).toEqual(["上次", "之前决定"]);
      expect(res.overlapThreshold).toBe(0.35);
      expect(res.turnKind).toBe("chat");
    });

    it("escalates for employee_chat interactive turn as well", () => {
      const res = detectRecallIntent(
        "What was the workaround we used for the earlier incident?",
        0.34,
        { turnKind: "employee_chat" },
      );
      expect(res.decision).toBe("escalate");
      expect(res.intentSignals).toContain("workaround we used");
      expect(res.intentSignals).toContain("earlier incident");
    });

    it("skips when flat overlap >= 0.35 even if recall signals are present", () => {
      const atBoundary = detectRecallIntent("last week incident notes", 0.35);
      expect(atBoundary.decision).toBe("skip");
      expect(atBoundary.reason).toBe("flat_overlap_sufficient");
      expect(atBoundary.intentSignals).toEqual(["last week"]);

      const aboveBoundary = detectRecallIntent("上周的会议纪要", 0.72);
      expect(aboveBoundary.decision).toBe("skip");
      expect(aboveBoundary.reason).toBe("flat_overlap_sufficient");
    });

    it("skips cron, duty, ops_watch, employee_run, headless, and subagent turns regardless of signals", () => {
      for (const turnKind of [
        "cron",
        "duty",
        "ops_watch",
        "employee_run",
        "task_trigger",
        "headless",
        "subagent",
      ]) {
        const res = detectRecallIntent(
          "上周之前决定的方案 last week previously agreed",
          0.0,
          { turnKind },
        );
        expect(res.decision).toBe("skip");
        expect(res.reason).toBe("non_interactive_turn");
        expect(res.intentSignals).toEqual([]);
      }
    });

    it("skips empty messages and non-recall messages", () => {
      expect(detectRecallIntent("   ", 0).reason).toBe("empty_message");
      expect(
        detectRecallIntent("Summarize active pods in prod", 0).reason,
      ).toBe("no_recall_intent_signals");
    });
  });

  describe("extractRecallSearchTerms", () => {
    it("extracts technical identifiers and CJK content nouns while omitting temporal boilerplate", () => {
      const terms = extractRecallSearchTerms(
        "上周我们之前决定的 prod-eu Redis 集群限流方案是什么？",
      );
      expect(terms).toEqual(expect.arrayContaining(["prod-eu", "Redis"]));
      expect(terms.some((t) => t.includes("集群") || t.includes("限流"))).toBe(
        true,
      );
      expect(terms).not.toContain("上周");
      expect(terms).not.toContain("之前决定");
    });
  });

  describe("renderActiveMemoryCapsule", () => {
    it("renders XML-escaped <active-memory-capsule> strictly within 500-token budget", () => {
      const longBody =
        'Redis cluster failover runbook & <script>alert("xss")</script> ' +
        "详情说明 ".repeat(260);
      const citations: ActiveRecallCitation[] = Array.from(
        { length: 8 },
        (_, idx) => ({
          source: idx % 2 === 0 ? "memory" : "kb_docs",
          id: `doc-${idx + 1}`,
          title: `Title <${idx + 1}> & "quote"`,
          snippet: longBody,
          updatedAt: "2026-12-20T10:00:00.000Z",
          score: 0.9 - idx * 0.05,
          redacted: false,
          sensitivity: "internal",
        }),
      );

      const rendered = renderActiveMemoryCapsule(
        citations,
        ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
      );
      expect(rendered.capsuleText).toContain("<active-memory-capsule ");
      expect(rendered.capsuleText).toContain("</active-memory-capsule>");
      expect(rendered.capsuleText).not.toContain("<script>");
      expect(rendered.capsuleText).toContain("&lt;script&gt;");
      expect(rendered.capsuleTokens).toBeLessThanOrEqual(
        ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
      );
      expect(estimateTextTokens(rendered.capsuleText)).toBeLessThanOrEqual(
        ACTIVE_RECALL_MAX_CAPSULE_TOKENS,
      );
      expect(rendered.includedCitations.length).toBeGreaterThan(0);
    });

    it("returns empty output for empty citation list", () => {
      expect(renderActiveMemoryCapsule([])).toEqual({
        capsuleText: "",
        capsuleTokens: 0,
        includedCitations: [],
      });
    });
  });
});
