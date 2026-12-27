import {
  createStreamDegenerateLoopDetector,
  DEFAULT_BORDER_RUNAWAY_CHARS,
  DEFAULT_CYCLIC_MAX_PERIOD,
  DEFAULT_CYCLIC_MIN_PERIOD,
  DEFAULT_MAX_CONSECUTIVE_WHITESPACE,
  DEFAULT_MIN_CYCLIC_SPAN_CHARS,
  DEFAULT_MIN_REPEATED_LINES,
  isLlmStreamDegenerateLoopError,
  LLM_STREAM_DEGENERATE_LOOP_CODE,
  LlmStreamDegenerateLoopError,
  StreamDegenerateLoopDetector,
} from "../stream-degenerate-loop.util";

function feedInChunks(
  fn: (chunk: string) => void,
  text: string,
  chunkSize: number,
): void {
  for (let i = 0; i < text.length; i += chunkSize) {
    fn(text.slice(i, i + chunkSize));
  }
}

describe("StreamDegenerateLoopDetector", () => {
  describe("cyclic repetition detection (period 4..120, >= 6 repeats & >= 192 span chars)", () => {
    it("detects exact period-4 repetition once total span reaches DEFAULT_MIN_CYCLIC_SPAN_CHARS across tiny chunks", () => {
      const detector = createStreamDegenerateLoopDetector();
      const repeatsNeeded = Math.ceil(
        DEFAULT_MIN_CYCLIC_SPAN_CHARS / DEFAULT_CYCLIC_MIN_PERIOD,
      );
      // One repeat short of minCyclicSpanChars should not throw
      expect(() =>
        feedInChunks(
          (c) => detector.pushText(c),
          "abcd".repeat(repeatsNeeded - 1),
          2,
        ),
      ).not.toThrow();
      expect(detector.detected).toBe(false);

      // Final repeat crosses 192 chars and triggers LlmStreamDegenerateLoopError
      let caught: unknown;
      try {
        feedInChunks((c) => detector.pushText(c), "abcd", 1);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(LlmStreamDegenerateLoopError);
      expect(isLlmStreamDegenerateLoopError(caught)).toBe(true);
      const loopErr = caught as LlmStreamDegenerateLoopError;
      expect(loopErr.code).toBe(LLM_STREAM_DEGENERATE_LOOP_CODE);
      expect(loopErr.reason).toBe("cyclic_repetition");
      expect(loopErr.channel).toBe("text");
      expect(loopErr.period).toBe(DEFAULT_CYCLIC_MIN_PERIOD);
      expect(loopErr.repeatCount).toBeGreaterThanOrEqual(repeatsNeeded);
      expect(detector.detected).toBe(true);
      expect(detector.error).toBe(loopErr);
    });

    it("detects phrase cyclic repetition even when delivered in a single burst with trailing text", () => {
      const detector = new StreamDegenerateLoopDetector();
      const phrase = "Let me check that again. ";
      // 8 * 25 = 200 chars >= 192
      const burst = `Initial answer.\n${phrase.repeat(8)}and then something`;

      let caught: unknown;
      try {
        detector.pushText(burst);
      } catch (err) {
        caught = err;
      }
      expect(isLlmStreamDegenerateLoopError(caught)).toBe(true);
      const loopErr = caught as LlmStreamDegenerateLoopError;
      expect(loopErr.reason).toBe("cyclic_repetition");
      expect(loopErr.period).toBe(phrase.length);
    });

    it("detects period-120 (upper boundary) repetition and ignores period-121", () => {
      const unit120 =
        "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ" +
        "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV";
      expect(unit120.length).toBe(DEFAULT_CYCLIC_MAX_PERIOD);

      const d120 = createStreamDegenerateLoopDetector();
      expect(() =>
        feedInChunks((c) => d120.pushText(c), unit120.repeat(6), 37),
      ).toThrow(LlmStreamDegenerateLoopError);

      // 121-char single-line unit (no newlines) repeated 6 times exceeds maxCyclicPeriod
      const unit121 = `${unit120}Z`;
      expect(unit121.length).toBe(121);
      const d121 = createStreamDegenerateLoopDetector();
      expect(() =>
        feedInChunks((c) => d121.pushText(c), unit121.repeat(6), 37),
      ).not.toThrow();
    });

    it("monitors reasoning and tool_args channels independently (and isolates toolCallIndex)", () => {
      const detector = createStreamDegenerateLoopDetector();

      // Interleaving tool call 0 and tool call 1 with 19 repeats each (190 chars < 192) stays safe
      const argChunk = '{"x":123},';
      for (let i = 0; i < 19; i += 1) {
        detector.pushToolCallArgs(argChunk, 0);
        detector.pushToolCallArgs(argChunk, 1);
      }
      expect(detector.detected).toBe(false);

      // 20th repeat on tool call 1 (200 chars >= 192) triggers tool_args loop
      let caught: unknown;
      try {
        detector.pushToolCallArgs(argChunk, 1);
      } catch (err) {
        caught = err;
      }
      expect(isLlmStreamDegenerateLoopError(caught)).toBe(true);
      expect((caught as LlmStreamDegenerateLoopError).channel).toBe(
        "tool_args",
      );

      // Reasoning channel detection (8 * 25 = 200 chars >= 192)
      const reasoningDetector = createStreamDegenerateLoopDetector();
      let reasoningErr: unknown;
      try {
        feedInChunks(
          (c) => reasoningDetector.pushReasoning(c),
          "Wait, let me reconsider. ".repeat(8),
          7,
        );
      } catch (err) {
        reasoningErr = err;
      }
      expect(isLlmStreamDegenerateLoopError(reasoningErr)).toBe(true);
      expect((reasoningErr as LlmStreamDegenerateLoopError).channel).toBe(
        "reasoning",
      );
    });
  });

  describe("whitespace / blank-token runaway detection (>= 512 consecutive whitespace chars)", () => {
    it("allows 511 consecutive whitespace chars and throws on the 512th", () => {
      const detector = createStreamDegenerateLoopDetector();
      const mixedWs =
        " ".repeat(200) + "\t".repeat(100) + "\n".repeat(200) + "\r".repeat(11);
      expect(mixedWs.length).toBe(DEFAULT_MAX_CONSECUTIVE_WHITESPACE - 1);

      expect(() =>
        feedInChunks((c) => detector.pushText(c), mixedWs, 17),
      ).not.toThrow();

      let caught: unknown;
      try {
        detector.pushText(" ");
      } catch (err) {
        caught = err;
      }
      expect(isLlmStreamDegenerateLoopError(caught)).toBe(true);
      const loopErr = caught as LlmStreamDegenerateLoopError;
      expect(loopErr.code).toBe(LLM_STREAM_DEGENERATE_LOOP_CODE);
      expect(loopErr.reason).toBe("whitespace_runaway");
      expect(loopErr.repeatCount).toBe(DEFAULT_MAX_CONSECUTIVE_WHITESPACE);
    });

    it("resets whitespace counter when a non-whitespace character appears", () => {
      const detector = createStreamDegenerateLoopDetector();
      expect(() => {
        detector.pushText(" ".repeat(300));
        detector.pushText("a");
        detector.pushText("\n\t ".repeat(100)); // 300 more whitespace chars
        detector.pushText("b");
      }).not.toThrow();
    });
  });

  describe("repeated identical non-empty lines detection (>= 8 consecutive lines)", () => {
    it("detects 8 consecutive identical non-empty lines even when line length > 120 chars", () => {
      const detector = createStreamDegenerateLoopDetector();
      const longLine =
        "This is a deliberately long repeated diagnostic sentence that exceeds the 120-character cyclic period window so only the line detector triggers on it.";
      expect(longLine.length).toBeGreaterThan(DEFAULT_CYCLIC_MAX_PERIOD);

      // 7 identical lines stay below threshold
      expect(() =>
        feedInChunks(
          (c) => detector.pushText(c),
          `${longLine}\n`.repeat(DEFAULT_MIN_REPEATED_LINES - 1),
          19,
        ),
      ).not.toThrow();

      // 8th identical line (with CRLF) triggers repeated_lines
      let caught: unknown;
      try {
        detector.pushText(`${longLine}\r\n`);
      } catch (err) {
        caught = err;
      }
      expect(isLlmStreamDegenerateLoopError(caught)).toBe(true);
      const loopErr = caught as LlmStreamDegenerateLoopError;
      expect(loopErr.code).toBe(LLM_STREAM_DEGENERATE_LOOP_CODE);
      expect(loopErr.reason).toBe("repeated_lines");
      expect(loopErr.repeatCount).toBe(DEFAULT_MIN_REPEATED_LINES);
    });

    it("catches an 8th identical trailing line without newline on flush()", () => {
      const detector = createStreamDegenerateLoopDetector();
      const longLine =
        "Repeated line with length strictly greater than 120 chars to exercise the repeated_lines rule without tripping cyclic detection earlier.";
      detector.pushText(`${longLine}\n`.repeat(7));
      detector.pushText(longLine); // no trailing newline yet
      expect(detector.detected).toBe(false);

      expect(() => detector.flush()).toThrow(LlmStreamDegenerateLoopError);
      expect(detector.error?.reason).toBe("repeated_lines");
    });

    it("ignores blank lines and resets streak when a blank or differing line appears", () => {
      const detector = createStreamDegenerateLoopDetector();
      // 20 blank lines should never trigger repeated_lines (and < 512 whitespace)
      expect(() => detector.pushText("\n".repeat(20))).not.toThrow();

      const longLine =
        "Long distinct diagnostic line exceeding 120 characters so it does not trip the cyclic repetition rule during interleaved checks.";
      expect(() => {
        detector.pushText(`${longLine}\n`.repeat(5));
        detector.pushText("\n");
        detector.pushText(`${longLine}\n`.repeat(5));
        detector.pushText("different line\n");
        detector.pushText(`${longLine}\n`.repeat(5));
      }).not.toThrow();
    });
  });

  describe("non-false-positive protection on normal code, Markdown tables, and JSON", () => {
    it("does not trigger on realistic TypeScript code with banners, deep nesting, and imports", () => {
      const tsCode = [
        "// ============================================================================",
        "// AutoCodeFlow Gateway Service",
        "// ============================================================================",
        'import { Injectable, Logger } from "@nestjs/common";',
        'import { ConfigService } from "@nestjs/config";',
        "",
        "@Injectable()",
        "export class SampleService {",
        "  private readonly logger = new Logger(SampleService.name);",
        "",
        "  buildNestedConfig() {",
        "    return {",
        "      level1: {",
        "        level2: {",
        "          level3: {",
        "            level4: {",
        "              level5: {",
        "                level6: {",
        "                  level7: {",
        "                    level8: {",
        "                      level9: {",
        "                        enabled: true,",
        "                      },",
        "                    },",
        "                  },",
        "                },",
        "              },",
        "            },",
        "          },",
        "        },",
        "      },",
        "    };",
        "  }",
        "}",
        "--------------------------------------------------------------------------------",
      ].join("\n");

      const detector = createStreamDegenerateLoopDetector();
      expect(() =>
        feedInChunks((c) => detector.pushText(c), tsCode, 11),
      ).not.toThrow();
      expect(() => detector.flush()).not.toThrow();
      expect(detector.detected).toBe(false);
    });

    it("does not trigger on wide Markdown tables and ASCII box borders", () => {
      const markdownTable = [
        "# Benchmark Summary",
        "",
        "| Model | Provider | Input | Output | Latency | Cache | Tools | Vision | Status |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| gpt-4o | openai | 1200 | 450 | 820ms | hit | yes | yes | ok |",
        "| claude-sonnet | anthropic | 1400 | 510 | 910ms | hit | yes | yes | ok |",
        "| qwen-max | qwen | 1150 | 430 | 760ms | miss | yes | no | ok |",
        "| deepseek-r1 | deepseek | 1600 | 980 | 1450ms | hit | yes | no | ok |",
        "| gemini-pro | google | 1300 | 490 | 880ms | miss | yes | yes | ok |",
        "",
        "+----------+----------+----------+----------+----------+----------+",
        "| col1     | col2     | col3     | col4     | col5     | col6     |",
        "+----------+----------+----------+----------+----------+----------+",
      ].join("\n");

      const detector = createStreamDegenerateLoopDetector();
      expect(() =>
        feedInChunks((c) => detector.pushText(c), markdownTable, 9),
      ).not.toThrow();
      expect(() => detector.flush()).not.toThrow();
    });

    it("still catches extreme border punctuation floods (>= 240 chars)", () => {
      const detector = createStreamDegenerateLoopDetector();
      expect(() => detector.pushText("-".repeat(260))).toThrow(
        LlmStreamDegenerateLoopError,
      );
    });

    it("does not false-positive on legitimate JSON arrays, SQL placeholders, Markdown N/A tables, Hex zeros, Base64, or JSON-escaped newlines", () => {
      const cases: Array<[string, string]> = [
        ["JSON zero array (12 zeros)", `[${Array(12).fill("0").join(", ")}]`],
        ["JSON null array (8 nulls)", `[${Array(8).fill("null").join(", ")}]`],
        ["JSON empty string array", `[${Array(20).fill('""').join(", ")}]`],
        [
          "SQL IN placeholders (12 ?)",
          `SELECT * FROM tasks WHERE id IN (${Array(12).fill("?").join(", ")})`,
        ],
        [
          "Markdown N/A row",
          `| row-1 | ${Array(12).fill("N/A").join(" | ")} |`,
        ],
        ["Hex 64 zeros", `const zeroHash = "0x${"0".repeat(64)}";`],
        ["Base64 48 A chars", `const zeroBlock = "${"A".repeat(48)}==";`],
        [
          "12 JSON-escaped newlines",
          `{"content":"header${"\\n".repeat(12)}footer"}`,
        ],
        [
          "Extended JSON-escaped newlines below maxConsecutiveWhitespace (200 chars)",
          `{"body":"${"\\n".repeat(100)}"}`,
        ],
        [
          "Repetitive literal run between 192 and borderRunawayChars (210 chars)",
          `[${Array(35).fill("null").join(", ")}]`,
        ],
      ];

      for (const [, payload] of cases) {
        const detector = createStreamDegenerateLoopDetector();
        expect(() =>
          feedInChunks((c) => detector.pushText(c), payload, 5),
        ).not.toThrow();
        expect(() => detector.flush()).not.toThrow();
        expect(detector.detected).toBe(false);
      }

      // Real runaway loops (>= 200+ repeated chars) still trigger promptly
      const realLoop = createStreamDegenerateLoopDetector();
      expect(() =>
        feedInChunks(
          (c) => realLoop.pushText(c),
          "retrying request now; ".repeat(10), // 220 chars
          7,
        ),
      ).toThrow(LlmStreamDegenerateLoopError);

      // Runaway repetitive literal flood >= DEFAULT_BORDER_RUNAWAY_CHARS (240) still triggers
      const zeroFlood = createStreamDegenerateLoopDetector();
      expect(() =>
        zeroFlood.pushText(
          "0, ".repeat(Math.ceil(DEFAULT_BORDER_RUNAWAY_CHARS / 3) + 5),
        ),
      ).toThrow(LlmStreamDegenerateLoopError);

      // Runaway JSON-escaped whitespace >= DEFAULT_MAX_CONSECUTIVE_WHITESPACE (512) still triggers
      const escapedWsFlood = createStreamDegenerateLoopDetector();
      expect(() =>
        escapedWsFlood.pushText(
          "\\n".repeat(DEFAULT_MAX_CONSECUTIVE_WHITESPACE / 2 + 4),
        ),
      ).toThrow(LlmStreamDegenerateLoopError);
    });

    it("guards against exponential ReDoS on adversarial zero/quote cycles (< 50ms) while still catching 0000, empty-string, and null floods", () => {
      const adversarialPayloads = [
        ("0".repeat(119) + "x").repeat(6),
        ('"'.repeat(119) + "x").repeat(6),
        ("'".repeat(119) + "x").repeat(6),
        ("0".repeat(38) + "x").repeat(6),
      ];

      for (const payload of adversarialPayloads) {
        const detector = createStreamDegenerateLoopDetector({
          borderRunawayChars: 1_000,
        });
        const start = performance.now();
        expect(() => detector.pushText(payload)).toThrow(
          LlmStreamDegenerateLoopError,
        );
        const elapsedMs = performance.now() - start;
        expect(elapsedMs).toBeLessThan(50);
      }

      // Still catches runaway "0000", '""', and "null" cycles once >= borderRunawayChars
      const zeroCycle = createStreamDegenerateLoopDetector();
      expect(() =>
        zeroCycle.pushText(
          "0000".repeat(Math.ceil(DEFAULT_BORDER_RUNAWAY_CHARS / 4) + 2),
        ),
      ).toThrow(LlmStreamDegenerateLoopError);

      const emptyStringCycle = createStreamDegenerateLoopDetector();
      expect(() =>
        emptyStringCycle.pushText(
          '""'.repeat(Math.ceil(DEFAULT_BORDER_RUNAWAY_CHARS / 2) + 2),
        ),
      ).toThrow(LlmStreamDegenerateLoopError);

      const nullCycle = createStreamDegenerateLoopDetector();
      expect(() =>
        nullCycle.pushText(
          "null, ".repeat(Math.ceil(DEFAULT_BORDER_RUNAWAY_CHARS / 6) + 2),
        ),
      ).toThrow(LlmStreamDegenerateLoopError);
    });
  });

  describe("lifecycle helpers (enabled, reset, onDetected)", () => {
    it("respects enabled=false, reset(), and onDetected callback", () => {
      const disabled = createStreamDegenerateLoopDetector({ enabled: false });
      expect(() => disabled.pushText("abcd".repeat(60))).not.toThrow();
      expect(disabled.detected).toBe(false);

      const seen: LlmStreamDegenerateLoopError[] = [];
      const detector = createStreamDegenerateLoopDetector({
        onDetected: (err) => seen.push(err),
      });
      expect(() => detector.pushText("loop-unit-".repeat(20))).toThrow(
        LlmStreamDegenerateLoopError,
      );
      expect(seen).toHaveLength(1);
      expect(seen[0].code).toBe(LLM_STREAM_DEGENERATE_LOOP_CODE);

      detector.reset();
      expect(detector.detected).toBe(false);
      expect(detector.error).toBeNull();
      expect(() => detector.pushText("normal output")).not.toThrow();
    });
  });
});
