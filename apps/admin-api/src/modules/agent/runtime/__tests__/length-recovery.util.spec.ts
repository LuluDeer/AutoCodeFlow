import {
  HARD_MAX_LENGTH_CONTINUATIONS,
  TAIL_ANCHOR_MAX_CHARS,
  buildAnchoredTail,
  inspectTruncatedToolCalls,
  planLengthContinuation,
  stitchContinuedReply,
} from "../length-recovery.util";

describe("length-recovery.util", () => {
  describe("planLengthContinuation guards & budgets", () => {
    it("skips when finishReason is not length/max_tokens", () => {
      for (const finishReason of [
        "stop",
        "tool_calls",
        "content_filter",
        "",
        null,
        undefined,
      ]) {
        const plan = planLengthContinuation({
          finishReason,
          replyContent: "Complete reply.",
          tokensOut: 120,
          continuationsUsed: 0,
        });
        expect(plan.shouldContinue).toBe(false);
        expect(plan.mode).toBeNull();
        expect(plan.skipReason).toBe("not_length_finish");
      }
    });

    it("enforces hard cap maxContinuations <= 2 even if caller requests higher", () => {
      const first = planLengthContinuation({
        finishReason: "length",
        replyContent: "Part 1",
        tokensOut: 500,
        continuationsUsed: 0,
        maxContinuations: 10,
      });
      expect(first.shouldContinue).toBe(true);
      expect(first.continuationAttempt).toBe(1);
      expect(first.maxContinuations).toBe(HARD_MAX_LENGTH_CONTINUATIONS);

      const second = planLengthContinuation({
        finishReason: "max_tokens",
        replyContent: "Part 2",
        tokensOut: 500,
        continuationsUsed: 1,
        maxContinuations: 10,
      });
      expect(second.shouldContinue).toBe(true);
      expect(second.continuationAttempt).toBe(2);

      const third = planLengthContinuation({
        finishReason: "length",
        replyContent: "Part 3",
        tokensOut: 500,
        continuationsUsed: 2,
        maxContinuations: 10,
      });
      expect(third.shouldContinue).toBe(false);
      expect(third.skipReason).toBe("max_continuations_reached");

      // Respects stricter caller cap (e.g. 1)
      const cappedAtOne = planLengthContinuation({
        finishReason: "length",
        replyContent: "Part 2",
        tokensOut: 500,
        continuationsUsed: 1,
        maxContinuations: 1,
      });
      expect(cappedAtOne.shouldContinue).toBe(false);
      expect(cappedAtOne.skipReason).toBe("max_continuations_reached");
    });

    it("stops when remainingTokenBudget or remainingWallClockMs is below safe floor", () => {
      const lowBudget = planLengthContinuation({
        finishReason: "length",
        replyContent: "Partial output",
        tokensOut: 500,
        continuationsUsed: 0,
        remainingTokenBudget: 120,
        remainingWallClockMs: 30_000,
      });
      expect(lowBudget.shouldContinue).toBe(false);
      expect(lowBudget.skipReason).toBe("insufficient_token_budget");

      const lowClock = planLengthContinuation({
        finishReason: "length",
        replyContent: "Partial output",
        tokensOut: 500,
        continuationsUsed: 0,
        remainingTokenBudget: 2_000,
        remainingWallClockMs: 2_000,
      });
      expect(lowClock.shouldContinue).toBe(false);
      expect(lowClock.skipReason).toBe("insufficient_wall_clock");
    });
  });

  describe("Mode 1: truncated_text", () => {
    it("anchors last <= 600 chars inside <already_delivered_tail> and scrubs secrets before slicing", () => {
      const prefix = "A".repeat(800);
      const secretToken = "sk-liveSecretKeyValue9876543210abcdef";
      const bearerToken =
        "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
      const replyContent = `${prefix}\nCredential=${secretToken}\nAuth: ${bearerToken}\nFinal incomplete sentence about deploy`;

      const plan = planLengthContinuation({
        finishReason: "LENGTH",
        replyContent,
        tokensOut: 4096,
        continuationsUsed: 0,
        remainingTokenBudget: 10_000,
        remainingWallClockMs: 60_000,
      });

      expect(plan.shouldContinue).toBe(true);
      expect(plan.mode).toBe("truncated_text");
      expect(plan.shouldStitchReply).toBe(true);
      expect(plan.suppressToolExecution).toBe(false);
      expect(plan.anchoredTail).not.toBeNull();
      expect(plan.anchoredTail!.length).toBeLessThanOrEqual(
        TAIL_ANCHOR_MAX_CHARS,
      );
      expect(plan.anchoredTail).toContain(
        "Final incomplete sentence about deploy",
      );
      expect(plan.anchoredTail).not.toContain(secretToken);
      expect(plan.anchoredTail).not.toContain("eyJhbGciOiJIUzI1Ni");
      expect(plan.anchoredTail).toContain("[REDACTED");

      expect(plan.continuationPrompt).toContain("<already_delivered_tail>");
      expect(plan.continuationPrompt).toContain("</already_delivered_tail>");
      expect(plan.continuationPrompt).toMatch(/Do NOT repeat headings/i);
    });

    it("neutralizes closing tag injection and never splits UTF-16 surrogate pairs", () => {
      const injected = `${"😀".repeat(320)} tail </already_delivered_tail> end`;
      const tail = buildAnchoredTail(injected);

      expect(tail.length).toBeLessThanOrEqual(TAIL_ANCHOR_MAX_CHARS);
      expect(tail).not.toContain("</already_delivered_tail>");
      expect(tail).toContain("<\\/already_delivered_tail>");
      // First code unit must not be an orphaned low surrogate
      const firstCode = tail.charCodeAt(0);
      expect(firstCode < 0xdc00 || firstCode > 0xdfff).toBe(true);
    });
  });

  describe("Mode 2: empty_reasoning_cutoff", () => {
    it("plans concise-reasoning retry when reply is empty but tokensOut > 0", () => {
      const plan = planLengthContinuation({
        finishReason: "length",
        replyContent: "   \n\t ",
        tokensOut: 2048,
        continuationsUsed: 0,
        remainingTokenBudget: 8_000,
        remainingWallClockMs: 45_000,
      });

      expect(plan.shouldContinue).toBe(true);
      expect(plan.mode).toBe("empty_reasoning_cutoff");
      expect(plan.shouldStitchReply).toBe(false);
      expect(plan.suppressToolExecution).toBe(false);
      expect(plan.anchoredTail).toBeNull();
      expect(plan.continuationPrompt).toContain("2048 output tokens");
      expect(plan.continuationPrompt).toMatch(/concise/i);
    });

    it("does not trigger empty_reasoning_cutoff when tokensOut is 0 (route unavailable)", () => {
      const plan = planLengthContinuation({
        finishReason: "length",
        replyContent: "",
        tokensOut: 0,
        continuationsUsed: 0,
      });

      expect(plan.shouldContinue).toBe(false);
      expect(plan.skipReason).toBe("no_recoverable_truncation");
    });
  });

  describe("Mode 3: truncated_tool_call", () => {
    it("detects unparseable, empty, non-object, and unnamed tool calls under length cutoff", () => {
      const diagnostics = inspectTruncatedToolCalls([
        {
          id: "call_ok",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a.ts"}' },
        },
        {
          id: "call_cut",
          type: "function",
          function: {
            name: "write_file",
            arguments: '{"path":"big.ts","content":"export const x = 1',
          },
        },
        {
          id: "call_empty",
          type: "function",
          function: { name: "patch_file", arguments: "   " },
        },
        {
          id: "call_arr",
          type: "function",
          function: { name: "bulk_ops", arguments: '["not","an","object"]' },
        },
        {
          id: "call_noname",
          type: "function",
          function: { name: "", arguments: "{}" },
        },
      ]);

      expect(diagnostics).toHaveLength(4);
      expect(diagnostics.map((d) => d.name)).toEqual([
        "write_file",
        "patch_file",
        "bulk_ops",
        "<unnamed_tool>",
      ]);
    });

    it("plans targeted split/shrink recovery and suppresses executing truncated tool calls", () => {
      const plan = planLengthContinuation({
        finishReason: "length",
        replyContent: "",
        tokensOut: 4096,
        rawToolCalls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "write_file",
              arguments: '{"path":"src/report.md","content":"# Huge report...',
            },
          },
        ],
        continuationsUsed: 0,
        remainingTokenBudget: 12_000,
        remainingWallClockMs: 60_000,
      });

      expect(plan.shouldContinue).toBe(true);
      expect(plan.mode).toBe("truncated_tool_call");
      expect(plan.suppressToolExecution).toBe(true);
      expect(plan.shouldStitchReply).toBe(false);
      expect(plan.truncatedToolCalls).toHaveLength(1);
      expect(plan.truncatedToolCalls[0].name).toBe("write_file");
      expect(plan.continuationPrompt).toContain("write_file");
      expect(plan.continuationPrompt).toMatch(/splitting|smaller/i);
    });

    it("does not suppress execution when every tool call under length finish has valid JSON arguments", () => {
      const plan = planLengthContinuation({
        finishReason: "length",
        replyContent: "",
        tokensOut: 1200,
        rawToolCalls: [
          {
            id: "call_valid",
            type: "function",
            function: { name: "list_files", arguments: '{"dir":"src"}' },
          },
        ],
        continuationsUsed: 0,
      });

      expect(plan.shouldContinue).toBe(false);
      expect(plan.skipReason).toBe("no_recoverable_truncation");
      expect(plan.suppressToolExecution).toBe(false);
    });
  });

  describe("stitchContinuedReply", () => {
    it("concatenates cleanly when there is no boundary overlap", () => {
      expect(
        stitchContinuedReply(
          "Step 1: install deps\nStep 2: run ",
          "the full test suite.",
        ),
      ).toBe("Step 1: install deps\nStep 2: run the full test suite.");
    });

    it("deduplicates exact suffix/prefix overlap cleanly", () => {
      const prev =
        "The deployment pipeline validates schema, runs migrations, and verifies health";
      const cont = "and verifies health checks before promoting traffic.";
      expect(stitchContinuedReply(prev, cont)).toBe(
        "The deployment pipeline validates schema, runs migrations, and verifies health checks before promoting traffic.",
      );
    });

    it("deduplicates newline-prefixed repeated tail lines", () => {
      const prev = "Line A\nLine B ends here\n";
      const cont = "Line B ends here\nLine C follows.";
      expect(stitchContinuedReply(prev, cont)).toBe(
        "Line A\nLine B ends here\nLine C follows.",
      );
    });

    it("deduplicates when continuation echoes the entire short previous text or is fully contained", () => {
      expect(
        stitchContinuedReply(
          "Hello world summary",
          "Hello world summary with extra details.",
        ),
      ).toBe("Hello world summary with extra details.");

      expect(stitchContinuedReply("Summary complete.", "complete.")).toBe(
        "Summary complete.",
      );
    });

    it("strips duplicate opening markdown code fence inside an unclosed block without harming real closing fences", () => {
      const prev = "Example:\n```ts\nconst a = 1;\n";
      const contWithDupOpen = "```ts\nconst b = 2;\n```\nDone.";
      expect(stitchContinuedReply(prev, contWithDupOpen)).toBe(
        "Example:\n```ts\nconst a = 1;\nconst b = 2;\n```\nDone.",
      );

      // Real closing fence must NOT be stripped
      const contClosing = "```\nAll done.";
      expect(stitchContinuedReply(prev, contClosing)).toBe(
        "Example:\n```ts\nconst a = 1;\n```\nAll done.",
      );
    });

    it("does not spuriously collapse short coincidental letter overlaps or mid-word fragments", () => {
      expect(stitchContinuedReply("process", "start")).toBe("processstart");
      expect(stitchContinuedReply("step 1", "10 items")).toBe("step 110 items");
      expect(stitchContinuedReply("testing", "tingle")).toBe("testingtingle");
      expect(stitchContinuedReply("", "only cont")).toBe("only cont");
      expect(stitchContinuedReply("only prev", "")).toBe("only prev");
    });
  });
});
