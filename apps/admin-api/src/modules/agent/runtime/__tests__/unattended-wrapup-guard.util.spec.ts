import {
  computeSoftWrapUpStep,
  evaluateUnattendedWrapUp,
  hasExplicitNoActionRequiredMarker,
  isUnattendedWrapUpSessionKind,
  UNATTENDED_NO_ACTION_MARKER,
  UNATTENDED_WRAPUP_SESSION_KINDS,
} from "../unattended-wrapup-guard.util";

describe("unattended-wrapup-guard.util (BE-10 soft-budget wrap-up & substance gate)", () => {
  describe("session kind gating", () => {
    it("applies strictly to ops_watch, employee_run, task_trigger, and cron", () => {
      for (const kind of UNATTENDED_WRAPUP_SESSION_KINDS) {
        expect(isUnattendedWrapUpSessionKind(kind)).toBe(true);
      }
      for (const interactive of [
        "chat",
        "employee_chat",
        "plan",
        "incident",
        "sop_authoring",
        "sop_review",
        "app_scaffold",
        "",
        null,
        undefined,
      ]) {
        expect(isUnattendedWrapUpSessionKind(interactive)).toBe(false);
        const decision = evaluateUnattendedWrapUp({
          sessionKind: String(interactive ?? ""),
          currentStep: 19,
          maxSteps: 20,
          softNudgeAlreadySent: false,
          toolCallCount: 0,
          successfulToolCallCount: 0,
          artifactCount: 0,
          candidateFinalReply: "Everything looks good.",
          substanceRetryAlreadyUsed: false,
        });
        expect(decision.action).toBe("allow");
        expect(decision.reason).toBe("non_unattended_session_kind");
        expect(decision.isUnattended).toBe(false);
      }
    });
  });

  describe("soft-budget wrap-up nudge at Math.floor(maxSteps * 0.78)", () => {
    it("computes exact threshold steps across common budgets", () => {
      expect(computeSoftWrapUpStep(20)).toBe(15); // floor(15.6) = 15
      expect(computeSoftWrapUpStep(10)).toBe(7); // floor(7.8) = 7
      expect(computeSoftWrapUpStep(5)).toBe(3); // floor(3.9) = 3
      expect(computeSoftWrapUpStep(0)).toBeNull();
    });

    it("allows steps below threshold and emits soft_wrapup_nudge exactly once at threshold", () => {
      const below = evaluateUnattendedWrapUp({
        sessionKind: "ops_watch",
        currentStep: 14,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 4,
        successfulToolCallCount: 4,
        artifactCount: 0,
        candidateFinalReply: null,
        substanceRetryAlreadyUsed: false,
      });
      expect(below.action).toBe("allow");
      expect(below.reason).toBe("within_step_budget");
      expect(below.softBudgetThresholdStep).toBe(15);
      expect(below.remainingSteps).toBe(6);

      const atThreshold = evaluateUnattendedWrapUp({
        sessionKind: "employee_run",
        currentStep: 15,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 5,
        successfulToolCallCount: 5,
        artifactCount: 0,
        candidateFinalReply: undefined,
        substanceRetryAlreadyUsed: false,
      });
      expect(atThreshold.action).toBe("soft_wrapup_nudge");
      expect(atThreshold.reason).toBe("soft_budget_threshold_reached");
      expect(atThreshold.nudgeMessage).toContain("15/20");
      expect(atThreshold.nudgeMessage).toContain("final verification");

      const afterAlreadySent = evaluateUnattendedWrapUp({
        sessionKind: "employee_run",
        currentStep: 16,
        maxSteps: 20,
        softNudgeAlreadySent: true,
        toolCallCount: 6,
        successfulToolCallCount: 6,
        artifactCount: 0,
        candidateFinalReply: null,
        substanceRetryAlreadyUsed: false,
      });
      expect(afterAlreadySent.action).toBe("allow");
      expect(afterAlreadySent.reason).toBe("soft_nudge_already_sent");
      expect(afterAlreadySent.nudgeMessage).toBeNull();
    });

    it("triggers soft_wrapup_nudge for task_trigger and cron kinds as well", () => {
      for (const kind of ["task_trigger", "cron"]) {
        const res = evaluateUnattendedWrapUp({
          sessionKind: kind,
          currentStep: 7,
          maxSteps: 10,
          softNudgeAlreadySent: false,
          toolCallCount: 2,
          successfulToolCallCount: 2,
          artifactCount: 0,
          substanceRetryAlreadyUsed: false,
        });
        expect(res.action).toBe("soft_wrapup_nudge");
      }
    });
  });

  describe("substance verification gate on attempted plain-text completion", () => {
    it("emits substance_gate_retry when 0 successful tools, 0 artifacts, and no NO_ACTION_REQUIRED marker", () => {
      const res = evaluateUnattendedWrapUp({
        sessionKind: "ops_watch",
        currentStep: 2,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 0,
        successfulToolCallCount: 0,
        artifactCount: 0,
        candidateFinalReply: "All services appear healthy, nothing to report.",
        substanceRetryAlreadyUsed: false,
      });
      expect(res.action).toBe("substance_gate_retry");
      expect(res.reason).toBe("hollow_completion_blocked");
      expect(res.nudgeMessage).toContain(UNATTENDED_NO_ACTION_MARKER);
    });

    it("still emits substance_gate_retry when tool calls were attempted but 0 succeeded", () => {
      const res = evaluateUnattendedWrapUp({
        sessionKind: "cron",
        currentStep: 3,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 2,
        successfulToolCallCount: 0,
        artifactCount: 0,
        candidateFinalReply: "Inspection completed cleanly.",
        substanceRetryAlreadyUsed: false,
      });
      expect(res.action).toBe("substance_gate_retry");
      expect(res.nudgeMessage).toContain("2 tool call(s) did not succeed");
    });

    it("fires substance_gate_retry strictly once (allows on second attempt when retry already used)", () => {
      const res = evaluateUnattendedWrapUp({
        sessionKind: "employee_run",
        currentStep: 4,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 0,
        successfulToolCallCount: 0,
        artifactCount: 0,
        candidateFinalReply: "Unable to query upstream, concluding now.",
        substanceRetryAlreadyUsed: true,
      });
      expect(res.action).toBe("allow");
      expect(res.reason).toBe("substance_retry_already_used");
    });

    it("allows completion when >= 1 successful tool call OR >= 1 artifact exists", () => {
      const withTool = evaluateUnattendedWrapUp({
        sessionKind: "ops_watch",
        currentStep: 17,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 2,
        successfulToolCallCount: 1,
        artifactCount: 0,
        candidateFinalReply: "Verified cluster health via metrics check.",
        substanceRetryAlreadyUsed: false,
      });
      expect(withTool.action).toBe("allow");
      expect(withTool.reason).toBe("completion_substantiated");

      const withArtifact = evaluateUnattendedWrapUp({
        sessionKind: "task_trigger",
        currentStep: 3,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 0,
        successfulToolCallCount: 0,
        artifactCount: 1,
        candidateFinalReply: "Generated audit report artifact.",
        substanceRetryAlreadyUsed: false,
      });
      expect(withArtifact.action).toBe("allow");
      expect(withArtifact.reason).toBe("completion_substantiated");
    });

    it("allows completion when explicit NO_ACTION_REQUIRED marker is present, but NOT casual lowercase prose", () => {
      expect(
        hasExplicitNoActionRequiredMarker("NO_ACTION_REQUIRED: backlog is 0"),
      ).toBe(true);
      expect(
        hasExplicitNoActionRequiredMarker(
          "Checked status; no action required.",
        ),
      ).toBe(false);

      const explicit = evaluateUnattendedWrapUp({
        sessionKind: "ops_watch",
        currentStep: 1,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 0,
        successfulToolCallCount: 0,
        artifactCount: 0,
        candidateFinalReply: "NO_ACTION_REQUIRED: maintenance window active.",
        substanceRetryAlreadyUsed: false,
      });
      expect(explicit.action).toBe("allow");
      expect(explicit.reason).toBe("explicit_no_action_required");

      const casualProse = evaluateUnattendedWrapUp({
        sessionKind: "ops_watch",
        currentStep: 1,
        maxSteps: 20,
        softNudgeAlreadySent: false,
        toolCallCount: 0,
        successfulToolCallCount: 0,
        artifactCount: 0,
        candidateFinalReply: "Looks fine, no action required today.",
        substanceRetryAlreadyUsed: false,
      });
      expect(casualProse.action).toBe("substance_gate_retry");
    });
  });
});
