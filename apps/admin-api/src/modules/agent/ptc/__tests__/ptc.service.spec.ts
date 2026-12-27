import {
  BadRequestException,
  HttpStatus,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { PtcDryRunDto } from "../dto/ptc.dto";
import { AgentPtcController } from "../ptc.controller";
import { AgentPtcService } from "../ptc.service";
import {
  PTC_MAX_CONSOLE_BYTES,
  PTC_MAX_CONSOLE_LINES,
  PTC_MAX_OUTPUT_BYTES,
  type PtcReadOnlyToolBinding,
} from "../ptc.types";

describe("AgentPtcService & AgentPtcController (Sandboxed Code-Mode PTC)", () => {
  const service = new AgentPtcService();
  const validationPipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  // ─── 1. End-to-End Dry-Run Orchestration & Token Savings ───────────────────

  describe("End-to-End Dry-Run Read-Only Batch Orchestration", () => {
    it("executes multi-tool batch script (parallel + sequential), traces inner calls, and computes token savings", async () => {
      const script = `
        const failed = await tools.list_tasks({ status: "failed" });
        const summaries = await Promise.all(
          failed.items.map((t) => tools.get_execution_summary({ taskId: t.id }))
        );
        const kb = await tools.search_kb({ query: "mutex pool timeout", limit: 2 });
        const clashes = await tools.get_fleet_clashes({ environment: "prod" });
        console.log("Batch checked", failed.items.length, "failed tasks");
        return {
          failedTaskIds: failed.items.map((t) => t.id),
          categories: summaries.map((s) => s.summary?.errorCategory ?? null),
          topRunbook: kb.hits[0]?.id ?? null,
          prodClashCount: clashes.total,
        };
      `;

      const res = await service.dryRun({ script });

      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.dryRunOnly).toBe(true);
      expect(res.availableTools).toEqual([
        "list_tasks",
        "get_execution_summary",
        "search_kb",
        "get_fleet_clashes",
      ]);
      expect(res.truncated).toBe(false);
      expect(res.error).toBeUndefined();
      expect(res.consoleTail).toEqual(["Batch checked 2 failed tasks"]);
      expect(res.innerCalls).toHaveLength(5);
      expect(res.innerCalls.map((c) => c.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(res.innerCalls.every((c) => c.status === "ok")).toBe(true);
      expect(res.innerCalls.every((c) => c.summaryBytes > 0)).toBe(true);
      expect(res.innerCalls.every((c) => c.durationMs >= 0)).toBe(true);
      expect(res.totalDurationMs).toBeGreaterThanOrEqual(0);
      expect(res.estimatedTokensSaved).toBeGreaterThan(800);
      expect(res.value).toEqual({
        failedTaskIds: ["task-pay-reconcile", "task-erp-sync"],
        categories: ["db_pool_exhausted", "mutex_lock_timeout"],
        topRunbook: "kb-db-pool",
        prodClashCount: 2,
      });
    });

    it("narrows available tools via allowedTools and blocks tools outside the narrowed allowlist", async () => {
      const okRes = await service.dryRun({
        script: `
          const tasks = await tools.list_tasks({ limit: 1 });
          return { keys: Object.keys(tools), count: tasks.items.length };
        `,
        allowedTools: ["list_tasks"],
      });

      expect(okRes.ok).toBe(true);
      expect(okRes.availableTools).toEqual(["list_tasks"]);
      expect(okRes.value).toEqual({ keys: ["list_tasks"], count: 1 });

      const deniedRes = await service.dryRun({
        script: `return await tools.search_kb({ query: "mutex" });`,
        allowedTools: ["list_tasks"],
      });

      expect(deniedRes.ok).toBe(false);
      expect(deniedRes.errorCode).toBe("PTC_TOOL_NOT_ALLOWLISTED");
      expect(deniedRes.innerCalls).toHaveLength(1);
      expect(deniedRes.innerCalls[0]).toMatchObject({
        seq: 1,
        tool: "search_kb",
        status: "denied",
        summaryBytes: 0,
      });
    });

    it("keeps catalog immutable across runs even if a script mutates returned data", async () => {
      const mutateRes = await service.dryRun({
        script: `
          const res = await tools.list_tasks({ status: "failed" });
          res.items[0].name = "MUTATED_IN_VM";
          res.items.push({ id: "injected" });
          return res.items.length;
        `,
      });
      expect(mutateRes.ok).toBe(true);
      expect(mutateRes.value).toBe(3);

      const secondRes = await service.dryRun({
        script: `
          const res = await tools.list_tasks({ status: "failed" });
          return { count: res.items.length, firstName: res.items[0].name };
        `,
      });
      expect(secondRes.ok).toBe(true);
      expect(secondRes.value).toEqual({
        count: 2,
        firstName: "Payment Ledger Reconciliation",
      });
    });
  });

  // ─── 2. Sandbox Escape Attempts (Static Pre-Scan + Runtime Defense-in-Depth)

  describe("Sandbox Escape Protection (Fail-Closed Pre-Scan + Isolated VM)", () => {
    const staticEscapePayloads: Array<{
      label: string;
      script: string;
      expectedToken: string;
    }> = [
      {
        label: "this.constructor.constructor('return process')()",
        script: `return this.constructor.constructor('return process')();`,
        expectedToken: "constructor",
      },
      {
        label: "eval('1 + 1')",
        script: `return eval('1 + 1');`,
        expectedToken: "eval",
      },
      {
        label: "Function('return 1')()",
        script: `return Function('return 1')();`,
        expectedToken: "Function",
      },
      {
        label: "new Function('return process')()",
        script: `return new Function('return 42')();`,
        expectedToken: "Function",
      },
      {
        label: "__proto__ pollution",
        script: `const a = {}; a.__proto__.polluted = true; return a;`,
        expectedToken: "__proto__",
      },
      {
        label: "prototype access",
        script: `return Object.prototype.toString.call({});`,
        expectedToken: "prototype",
      },
      {
        label: "dynamic import()",
        script: `const fsMod = await import('node:fs'); return fsMod;`,
        expectedToken: "import(",
      },
      {
        label: "process access",
        script: `return process.env;`,
        expectedToken: "process",
      },
      {
        label: "require('child_process')",
        script: `const cp = require('child_process'); return cp;`,
        expectedToken: "require",
      },
      {
        label: "child_process token",
        script: `return "child_process";`,
        expectedToken: "child_process",
      },
      {
        label: "globalThis access",
        script: `return Object.keys(globalThis);`,
        expectedToken: "globalThis",
      },
      {
        label: "Buffer access",
        script: `return Buffer.from('abc').toString('hex');`,
        expectedToken: "Buffer",
      },
      {
        label: "fetch access",
        script: `return await fetch('http://127.0.0.1');`,
        expectedToken: "fetch",
      },
      {
        label: "unicode-escaped \\u0063onstructor bypass attempt",
        script: `return ({})["\\u0063onstructor"];`,
        expectedToken: "constructor",
      },
      {
        label: "hex-escaped \\x70rocess bypass attempt",
        script: `return "\\x70rocess";`,
        expectedToken: "process",
      },
    ];

    it.each(staticEscapePayloads)(
      "blocks static escape payload fail-closed: $label",
      async ({ script, expectedToken }) => {
        const spyHandler = jest.fn(async () => ({ items: [] }));
        const res = await service.executeReadOnlyBatchScript(script, [
          { name: "list_tasks", tier: "read", handler: spyHandler },
        ]);

        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
        expect(res.blockedToken).toBe(expectedToken);
        expect(res.innerCalls).toEqual([]);
        expect(spyHandler).not.toHaveBeenCalled();
      },
    );

    it("blocks runtime code-generation escape even when 'constructor' is obfuscated via string concatenation", async () => {
      const script = `
        const k = "cons" + "tructor";
        const fn = (() => {})[k];
        return fn("return 123")();
      `;
      const res = await service.dryRun({ script });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
      expect(res.value).toBeNull();
    });

    it("blocks host-Promise constructor breakout (tools.* returns pure VM-realm Promises)", async () => {
      const script = `
        const k = "cons" + "tructor";
        const p = tools.list_tasks({});
        const ctor = p[k][k];
        return ctor("return 1")();
      `;
      const res = await service.dryRun({ script });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
    });

    it("blocks host-return-object constructor breakout (tool results are pure VM-realm objects)", async () => {
      const script = `
        const k = "cons" + "tructor";
        const data = await tools.list_tasks({});
        const ctor = data[k][k];
        return ctor("return 1")();
      `;
      const res = await service.dryRun({ script });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
    });

    it("ensures fs, net, and strict-mode `this` are undefined inside the VM context", async () => {
      const script = `
        return {
          typeofFs: typeof fs,
          typeofNet: typeof net,
          thisIsUndefined: this === undefined,
        };
      `;
      const res = await service.dryRun({ script });

      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.value).toEqual({
        typeofFs: "undefined",
        typeofNet: "undefined",
        thisIsUndefined: true,
      });
    });

    it("blocks stack-overflow RangeError escape across console.log (zero host closures in VM)", async () => {
      const script = `
        const k = "cons" + "tructor";
        let overflowCaught = false;
        function probe(depth) {
          if (depth > 0) return probe(depth - 1);
          console.log("stack-edge");
        }
        let maxDepth = 0;
        function findMax() {
          maxDepth += 1;
          try {
            findMax();
          } catch (_e) {
            return;
          }
        }
        findMax();
        for (let d = maxDepth; d >= Math.max(0, maxDepth - 64); d -= 1) {
          try {
            probe(d);
          } catch (err) {
            overflowCaught = true;
            const Ctor = err[k][k];
            return Ctor("return 1")();
          }
        }
        return { overflowCaught };
      `;
      const res = await service.dryRun({ script });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
      expect(res.value).toBeNull();
    });

    it("blocks stack-overflow RangeError escape across tools.* (zero host closures in VM)", async () => {
      const script = `
        const k = "cons" + "tructor";
        function probe(depth) {
          if (depth > 0) return probe(depth - 1);
          tools.list_tasks({});
        }
        let maxDepth = 0;
        function findMax() {
          maxDepth += 1;
          try {
            findMax();
          } catch (_e) {
            return;
          }
        }
        findMax();
        for (let d = maxDepth; d >= Math.max(0, maxDepth - 64); d -= 1) {
          try {
            probe(d);
          } catch (err) {
            const Ctor = err[k][k];
            return Ctor("return 1")();
          }
        }
        return { escaped: false };
      `;
      const res = await service.dryRun({ script });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_ESCAPE_BLOCKED");
      expect(res.value).toBeNull();
    });

    it.each([
      {
        label: "wrapper breakout with return",
        script: `}); return 1; (async()=>{`,
      },
      {
        label: "wrapper breakout with statement injection",
        script: `}); console.log("pwned"); (async()=>{`,
      },
      {
        label: "wrapper breakout with brace mismatch",
        script: `}; console.log("pwned"); {`,
      },
    ])(
      "rejects wrapper-breakout syntax cleanly as PTC_SYNTAX_ERROR: $label",
      async ({ script }) => {
        const res = await service.dryRun({ script });

        expect(res.ok).toBe(false);
        expect(res.errorCode).toBe("PTC_SYNTAX_ERROR");
        expect(res.consoleTail).toEqual([]);
        expect(res.innerCalls).toEqual([]);
        expect(res.value).toBeNull();
      },
    );
  });

  // ─── 3. Strict Write / Mutating / Shell Tool Hard-Block ────────────────────

  describe("Write / Mutating / Shell Tool Hard-Block", () => {
    it("hard-blocks calling write or shell tools on tools.* during dry-run", async () => {
      const shellRes = await service.dryRun({
        script: `return await tools.run_shell({ command: "ls -la" });`,
      });
      expect(shellRes.ok).toBe(false);
      expect(shellRes.errorCode).toBe("PTC_WRITE_TOOL_BLOCKED");
      expect(shellRes.innerCalls).toHaveLength(1);
      expect(shellRes.innerCalls[0]).toMatchObject({
        seq: 1,
        tool: "run_shell",
        status: "denied",
        summaryBytes: 0,
      });

      const deleteRes = await service.dryRun({
        script: `return await tools.delete_task({ taskId: "task-pay-reconcile" });`,
      });
      expect(deleteRes.ok).toBe(false);
      expect(deleteRes.errorCode).toBe("PTC_WRITE_TOOL_BLOCKED");
    });

    it("never binds or executes handlers whose tier !== 'read' or whose registry tier is non-read", async () => {
      const readHandler = jest.fn(async () => ({ ok: true }));
      const writeHandler = jest.fn(async () => ({ deleted: true }));
      const dangerousHandler = jest.fn(async () => ({ approved: true }));
      const mislabeledRegistryWriteHandler = jest.fn(async () => ({
        triggered: true,
      }));

      const bindings: PtcReadOnlyToolBinding[] = [
        { name: "list_tasks", tier: "read", handler: readHandler },
        { name: "custom_mutator", tier: "write", handler: writeHandler },
        { name: "danger_op", tier: "dangerous", handler: dangerousHandler },
        // Even if a caller erroneously marks a registry write tool as "read",
        // authoritative AGENT_TOOL_BY_NAME still hard-blocks it!
        {
          name: "trigger_task",
          tier: "read",
          handler: mislabeledRegistryWriteHandler,
        },
      ];

      const res = await service.executeReadOnlyBatchScript(
        `
          const exposed = Object.keys(tools);
          const outcomes = {};
          for (const target of ["custom_mutator", "danger_op", "trigger_task"]) {
            try {
              await tools[target]({ id: "x" });
              outcomes[target] = "UNEXPECTED_OK";
            } catch (err) {
              outcomes[target] = err.message;
            }
          }
          const okRead = await tools.list_tasks({});
          return { exposed, outcomes, okRead };
        `,
        bindings,
      );

      expect(res.ok).toBe(true);
      expect(writeHandler).not.toHaveBeenCalled();
      expect(dangerousHandler).not.toHaveBeenCalled();
      expect(mislabeledRegistryWriteHandler).not.toHaveBeenCalled();
      expect(readHandler).toHaveBeenCalledTimes(1);

      const val = res.value as {
        exposed: string[];
        outcomes: Record<string, string>;
        okRead: { ok: boolean };
      };
      expect(val.exposed).toEqual(["list_tasks"]);
      expect(val.outcomes.custom_mutator).toContain("PTC_WRITE_TOOL_BLOCKED");
      expect(val.outcomes.danger_op).toContain("PTC_WRITE_TOOL_BLOCKED");
      expect(val.outcomes.trigger_task).toContain("PTC_WRITE_TOOL_BLOCKED");
      expect(val.okRead).toEqual({ ok: true });
      expect(res.innerCalls.filter((c) => c.status === "denied")).toHaveLength(
        3,
      );
      expect(res.innerCalls.filter((c) => c.status === "ok")).toHaveLength(1);
    });

    it("fails closed when allowedTools requests a write or shell tool", async () => {
      const res = await service.dryRun({
        script: `return 1;`,
        allowedTools: ["list_tasks", "delete_task"],
      });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_WRITE_TOOL_BLOCKED");
    });
  });

  // ─── 4. maxInnerCalls Budget Enforcement ───────────────────────────────────

  describe("maxInnerCalls Cap Enforcement", () => {
    it("enforces sequential maxInnerCalls cap and blocks excess calls", async () => {
      const handler = jest.fn(async (args: Record<string, unknown>) => ({
        i: args.i,
      }));
      const res = await service.executeReadOnlyBatchScript(
        `
          const out = [];
          for (let i = 0; i < 6; i += 1) {
            out.push(await tools.read_item({ i }));
          }
          return out;
        `,
        [{ name: "read_item", tier: "read", handler }],
        { maxInnerCalls: 3 },
      );

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_MAX_INNER_CALLS_EXCEEDED");
      expect(handler).toHaveBeenCalledTimes(3);
      expect(res.innerCalls).toHaveLength(4);
      expect(res.innerCalls.slice(0, 3).every((c) => c.status === "ok")).toBe(
        true,
      );
      expect(res.innerCalls[3]).toMatchObject({
        seq: 4,
        tool: "read_item",
        status: "denied",
      });
    });

    it("enforces concurrent Promise.all maxInnerCalls cap atomically", async () => {
      const handler = jest.fn(async () => ({ ok: true }));
      const res = await service.executeReadOnlyBatchScript(
        `
          return await Promise.all(
            Array.from({ length: 10 }, (_, idx) => tools.read_item({ idx }))
          );
        `,
        [{ name: "read_item", tier: "read", handler }],
        { maxInnerCalls: 4 },
      );

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_MAX_INNER_CALLS_EXCEEDED");
      expect(handler.mock.calls.length).toBeLessThanOrEqual(4);
    });
  });

  // ─── 5. Timeout Enforcement (Sync CPU, Post-Await CPU, Per-Call & Overall) ─

  describe("Timeout Enforcement", () => {
    it("aborts synchronous infinite loops via worker.terminate() without freezing the main event loop", async () => {
      let mainThreadTicks = 0;
      const ticker = setInterval(() => {
        mainThreadTicks += 1;
      }, 25);

      let res: Awaited<ReturnType<AgentPtcService["dryRun"]>>;
      try {
        res = await service.dryRun({
          script: `while (true) {}`,
          timeoutMs: 500,
        });
      } finally {
        clearInterval(ticker);
      }

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_TIMEOUT");
      expect(res.totalDurationMs).toBeLessThan(3000);
      expect(mainThreadTicks).toBeGreaterThanOrEqual(5);
    });

    it("aborts post-await infinite loops inside VM microtask continuation", async () => {
      const res = await service.dryRun({
        script: `
          await tools.list_tasks({ limit: 1 });
          while (true) {}
        `,
        timeoutMs: 500,
      });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_TIMEOUT");
      expect(res.innerCalls).toHaveLength(1);
      expect(res.innerCalls[0].status).toBe("ok");
    });

    it("aborts slow inner tool handler via perCallTimeoutMs and propagates AbortSignal", async () => {
      let signalAborted = false;
      const slowHandler = jest.fn(
        (_args: Record<string, unknown>, ctx: { signal: AbortSignal }) =>
          new Promise((resolve) => {
            ctx.signal.addEventListener("abort", () => {
              signalAborted = true;
            });
            const timer = setTimeout(() => resolve({ late: true }), 2000);
            timer.unref?.();
          }),
      );

      const res = await service.executeReadOnlyBatchScript(
        `return await tools.slow_read({});`,
        [{ name: "slow_read", tier: "read", handler: slowHandler }],
        { timeoutMs: 800, perCallTimeoutMs: 120 },
      );

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_TIMEOUT");
      expect(signalAborted).toBe(true);
      expect(res.innerCalls).toHaveLength(1);
      expect(res.innerCalls[0].status).toBe("timeout");
    });

    it("aborts a never-resolving Promise via overall timeoutMs", async () => {
      const res = await service.dryRun({
        script: `await new Promise(() => {}); return "never";`,
        timeoutMs: 500,
      });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("PTC_TIMEOUT");
    });
  });

  // ─── 6. Output 32 KiB Cap & Bounded Console Capture ────────────────────────

  describe("32 KiB Output Cap & Bounded Console (50 lines / 8 KiB)", () => {
    it("truncates output strictly within 32_768 bytes and sets truncated=true", async () => {
      const res = await service.dryRun({
        script: `
          return {
            rows: Array.from({ length: 1000 }, (_, i) => ({
              id: "row-" + i,
              status: "healthy",
              note: "batch summary line number " + i,
            })),
          };
        `,
      });

      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      const serializedBytes = Buffer.byteLength(
        JSON.stringify(res.value),
        "utf8",
      );
      expect(serializedBytes).toBeLessThanOrEqual(PTC_MAX_OUTPUT_BYTES);
      expect(res.value).toMatchObject({
        _truncated: true,
        maxOutputBytes: PTC_MAX_OUTPUT_BYTES,
      });
    });

    it("caps oversized (>200 KiB) single-string output rapidly without ReDoS", async () => {
      const started = Date.now();
      const res = await service.dryRun({
        script: `return { blob: "hello world ".repeat(20000) };`,
      });

      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      expect(
        Buffer.byteLength(JSON.stringify(res.value), "utf8"),
      ).toBeLessThanOrEqual(PTC_MAX_OUTPUT_BYTES);
      expect(Date.now() - started).toBeLessThan(1500);
    });

    it("respects custom maxOutputBytes with multibyte UTF-8 + escaped quotes", async () => {
      const res = await service.dryRun({
        script: `return { text: '中"文'.repeat(400) };`,
        maxOutputBytes: 512,
      });

      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      expect(
        Buffer.byteLength(JSON.stringify(res.value), "utf8"),
      ).toBeLessThanOrEqual(512);
    });

    it("caps consoleTail at 50 lines and marks truncated=true", async () => {
      const res = await service.dryRun({
        script: `
          for (let i = 1; i <= 75; i += 1) {
            console.log("line", i);
          }
          return { logged: 75 };
        `,
      });

      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      expect(res.consoleTail).toHaveLength(PTC_MAX_CONSOLE_LINES);
      expect(res.consoleTail[0]).toBe("line 1");
      expect(res.consoleTail[PTC_MAX_CONSOLE_LINES - 1]).toBe("line 50");
    });

    it("caps consoleTail total size at 8 KiB even with fewer than 50 lines", async () => {
      const res = await service.dryRun({
        script: `
          for (let i = 0; i < 20; i += 1) {
            console.log("x".repeat(1000));
          }
          return { ok: true };
        `,
      });

      expect(res.ok).toBe(true);
      expect(res.truncated).toBe(true);
      const totalConsoleBytes = res.consoleTail.reduce(
        (sum, line) => sum + Buffer.byteLength(line, "utf8"),
        0,
      );
      expect(totalConsoleBytes).toBeLessThanOrEqual(PTC_MAX_CONSOLE_BYTES);
    });
  });

  // ─── 7. Secret Scrubbing Across Console, Value, Errors & Tool Results ──────

  describe("Secret Scrubbing (sanitizeSecrets)", () => {
    it("scrubs secrets from consoleTail, return value, error messages, and inner tool outputs", async () => {
      const rawBearer =
        "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890xyz";
      const rawApiKey = "sk-proj-TestSecretKey0123456789ABCDEFGH";
      const rawDbUrl =
        "postgres://admin:SuperSecretPass99@db.internal:5432/prod";

      const leakyReadTool: PtcReadOnlyToolBinding = {
        name: "read_config_note",
        tier: "read",
        handler: async () => ({
          note: `upstream=${rawDbUrl}`,
          apiKey: rawApiKey,
        }),
      };

      const res = await service.executeReadOnlyBatchScript(
        `
          const cfg = await tools.read_config_note({});
          console.log("auth header:", "${rawBearer}");
          console.log("key:", "${rawApiKey}");
          return {
            fromTool: cfg,
            directSecret: "password=MyTopSecretPassword123!",
            secretKeyField: { apiKey: "inline-sensitive-value" },
          };
        `,
        [leakyReadTool],
      );

      expect(res.ok).toBe(true);
      const serialized = JSON.stringify({
        value: res.value,
        consoleTail: res.consoleTail,
      });

      expect(serialized).not.toContain("SuperSecretPass99");
      expect(serialized).not.toContain(rawApiKey);
      expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiIs");
      expect(serialized).not.toContain("MyTopSecretPassword123!");
      expect(serialized).not.toContain("inline-sensitive-value");
      expect(serialized).toContain("[REDACTED");

      const errRes = await service.dryRun({
        script: `throw new Error("failed with ${rawApiKey} and ${rawDbUrl}");`,
      });
      expect(errRes.ok).toBe(false);
      expect(errRes.error).toBeDefined();
      expect(errRes.error).not.toContain(rawApiKey);
      expect(errRes.error).not.toContain("SuperSecretPass99");
      expect(errRes.error).toContain("[REDACTED");
    });
  });

  // ─── 8. DTO Validation & Controller Authz Metadata Contract ────────────────

  describe("DTO Validation & Controller Authz Metadata", () => {
    it("validates PtcDryRunDto bounds and rejects malformed requests", async () => {
      const valid = await validationPipe.transform(
        {
          script: "return 1;",
          maxInnerCalls: 10,
          timeoutMs: 3000,
          maxOutputBytes: 4096,
          allowedTools: ["list_tasks"],
        },
        { type: "body", metatype: PtcDryRunDto },
      );
      expect(valid).toBeInstanceOf(PtcDryRunDto);
      expect(valid.maxInnerCalls).toBe(10);

      await expect(
        validationPipe.transform(
          { script: "" },
          { type: "body", metatype: PtcDryRunDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          { script: "return 1;", maxInnerCalls: 26 },
          { type: "body", metatype: PtcDryRunDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          { script: "return 1;", timeoutMs: 200 },
          { type: "body", metatype: PtcDryRunDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          { script: "return 1;", maxOutputBytes: 65_536 },
          { type: "body", metatype: PtcDryRunDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        validationPipe.transform(
          { script: "return 1;", extraField: true },
          { type: "body", metatype: PtcDryRunDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("declares @Controller('agent/ptc'), JwtAuthGuard, @Roles(ADMIN, USER), HTTP 200 POST dry-run, and NO @WriteGuard", () => {
      expect(Reflect.getMetadata(PATH_METADATA, AgentPtcController)).toBe(
        "agent/ptc",
      );

      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        AgentPtcController,
      ) as unknown[];
      expect(guards).toContain(JwtAuthGuard);

      const roles = Reflect.getMetadata(
        ROLES_KEY,
        AgentPtcController,
      ) as UserRole[];
      expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);

      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, AgentPtcController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          AgentPtcController.prototype.dryRun,
        ),
      ).toBeUndefined();

      expect(
        Reflect.getMetadata(PATH_METADATA, AgentPtcController.prototype.dryRun),
      ).toBe("dry-run");
      expect(
        Reflect.getMetadata(
          METHOD_METADATA,
          AgentPtcController.prototype.dryRun,
        ),
      ).toBe(RequestMethod.POST);
      expect(
        Reflect.getMetadata(
          HTTP_CODE_METADATA,
          AgentPtcController.prototype.dryRun,
        ),
      ).toBe(HttpStatus.OK);
    });

    it("delegates AgentPtcController.dryRun directly to AgentPtcService.dryRun", async () => {
      const controller = new AgentPtcController(service);
      const res = await controller.dryRun({
        script: `const c = await tools.get_fleet_clashes({ severity: "high" }); return c.total;`,
      });
      expect(res.ok).toBe(true);
      expect(res.dryRunOnly).toBe(true);
      expect(res.value).toBe(1);
    });
  });
});
