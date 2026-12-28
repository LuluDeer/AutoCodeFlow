import {
  DEFAULT_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS,
  DEFAULT_DOOM_LOOP_EXCLUDE,
  DEFAULT_DOOM_LOOP_RESTART_COUNT_AFTER,
  ENV_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS,
  ENV_DOOM_LOOP_EXCLUDE,
  ENV_DOOM_LOOP_RESTART_AFTER,
  readContextGuardConfig,
} from "../../context-guard/config";
import {
  AgentDoomLoopGuard,
  formatDoomLoopArgumentsPreview,
} from "../agent-doom-loop.guard";

describe("Tool-Class Aware Doom-Loop Precision", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    ENV_DOOM_LOOP_EXCLUDE,
    ENV_DOOM_LOOP_RESTART_AFTER,
    ENV_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS,
  ];

  beforeEach(() => {
    for (const k of envKeys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  describe("context-guard config defaults & env overrides", () => {
    it("暴露默认 exclude / restartCountAfter / argumentsPreviewChars", () => {
      const cfg = readContextGuardConfig().doomLoop;
      expect(cfg.exclude).toEqual(DEFAULT_DOOM_LOOP_EXCLUDE);
      expect(cfg.restartCountAfter).toEqual([
        "ask_user",
        "wait_subagent",
        "read_spill",
      ]);
      expect(cfg.restartCountAfter).toEqual(
        DEFAULT_DOOM_LOOP_RESTART_COUNT_AFTER,
      );
      expect(cfg.argumentsPreviewChars).toBe(
        DEFAULT_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS,
      );
      expect(cfg.argumentsPreviewChars).toBe(500);
    });

    it("支持通过环境变量覆盖 exclude / restartCountAfter / argumentsPreviewChars（含 0 关闭预览）", () => {
      process.env[ENV_DOOM_LOOP_EXCLUDE] =
        "heartbeat, introspect_env , heartbeat";
      process.env[ENV_DOOM_LOOP_RESTART_AFTER] = "ask_user, custom_wait";
      process.env[ENV_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS] = "0";

      const cfg = readContextGuardConfig().doomLoop;
      expect(cfg.exclude).toEqual(["heartbeat", "introspect_env"]);
      expect(cfg.restartCountAfter).toEqual(["ask_user", "custom_wait"]);
      expect(cfg.argumentsPreviewChars).toBe(0);
    });
  });

  describe("exclude: 永不追踪且不重置既有连续计数", () => {
    it("excluded 工具既不触发重复告警，也不打断其他工具的连续计数", () => {
      const guard = new AgentDoomLoopGuard({
        exclude: ["heartbeat", "introspect_state"],
      });
      const target = { toolName: "query_db", args: { table: "orders" } };

      expect(guard.observe("s1", target).count).toBe(1);
      expect(guard.observe("s1", target).count).toBe(2);

      // 插入多次 excluded 调用（含 failed/denied）不应重置或污染计数
      for (let i = 0; i < 5; i += 1) {
        const excludedVerdict = guard.observe("s1", {
          toolName: "heartbeat",
          args: { ping: true },
          failed: i % 2 === 1,
        });
        expect(excludedVerdict.count).toBe(0);
        expect(excludedVerdict.level).toBe(0);
        expect(excludedVerdict.reminder).toBeNull();
      }
      expect(guard.peek("s1")?.count).toBe(2);

      // 下一次 target 立即命中第 3 次告警
      const third = guard.observe("s1", target);
      expect(third.count).toBe(3);
      expect(third.level).toBe(3);
      expect(third.reasonCode).toBe("TOOL_LOOP_REPEAT");
      expect(third.reminder).toContain("query_db");
    });

    it("仅调用 excluded 工具时不会在新会话上残留状态", () => {
      const guard = new AgentDoomLoopGuard({ exclude: ["heartbeat"] });
      guard.observe("s-empty", { toolName: "heartbeat", args: {} });
      expect(guard.size).toBe(0);
      expect(guard.peek("s-empty")).toBeNull();
    });
  });

  describe("restartCountAfter: 成功重置计数，失败/被拒照常计入死循环", () => {
    it.each(["ask_user", "wait_subagent", "read_spill"])(
      "默认工具 %s 成功调用会重启连续重复计数且不产生告警",
      (toolName) => {
        const guard = new AgentDoomLoopGuard();
        const workCall = { toolName: "get_task", args: { id: "t-1" } };

        expect(guard.observe("s", workCall).count).toBe(1);
        expect(guard.observe("s", workCall).count).toBe(2);

        // 连续多次成功调用 restartCountAfter 工具本身也不触发告警，并清空前序 streak
        for (let i = 0; i < 4; i += 1) {
          const v = guard.observe("s", {
            toolName,
            args: { cursor: "same" },
          });
          expect(v.count).toBe(0);
          expect(v.level).toBe(0);
          expect(v.reminder).toBeNull();
          expect(v.reasonCode).toBeNull();
        }
        expect(guard.peek("s")).toBeNull();

        // 再次调用 workCall 从 1 重新计数
        const restarted = guard.observe("s", workCall);
        expect(restarted.count).toBe(1);
        expect(restarted.level).toBe(0);
      },
    );

    it("restartCountAfter 工具失败（failed:true）或被拒（denied:true）仍照常计入死循环", () => {
      const guard = new AgentDoomLoopGuard();
      const failingSpill = {
        toolName: "read_spill",
        args: { ref: "spill-missing", offset: 0 },
        failed: true,
      };
      expect(guard.observe("s-fail", failingSpill).level).toBe(0);
      expect(guard.observe("s-fail", failingSpill).level).toBe(0);
      const hit3 = guard.observe("s-fail", failingSpill);
      expect(hit3.count).toBe(3);
      expect(hit3.level).toBe(3);
      expect(hit3.reasonCode).toBe("TOOL_LOOP_REPEAT");
      expect(hit3.reminder).toContain("read_spill");
      expect(hit3.reminder).toContain("spill-missing");

      const deniedAsk = {
        toolName: "ask_user",
        args: { q: "confirm?" },
        denied: true,
      };
      guard.observe("s-deny", deniedAsk);
      guard.observe("s-deny", deniedAsk);
      const denyHit = guard.observe("s-deny", deniedAsk);
      expect(denyHit.count).toBe(3);
      expect(denyHit.level).toBe(3);
    });
  });

  describe("argumentsPreviewChars: 脱敏紧凑参数预览注入提醒", () => {
    it("重复告警提醒包含脱敏后的重复参数预览（支持 JSON 字符串与对象参数）", () => {
      const guard = new AgentDoomLoopGuard();
      const secret = "sk-live-1a2b3c4d5e6f7890";
      const jsonArgs = JSON.stringify({
        env: "prod",
        password: "super-secret-password",
        dsn: "postgres://app:hunter2@db:5432/main",
        apiKey: secret,
        note: `use token=${secret}`,
      });

      guard.observe("s-preview", { toolName: "run_sql", args: jsonArgs });
      guard.observe("s-preview", { toolName: "run_sql", args: jsonArgs });
      const v3 = guard.observe("s-preview", {
        toolName: "run_sql",
        args: jsonArgs,
      });

      expect(v3.reminder).not.toBeNull();
      expect(v3.reminder).toContain("run_sql");
      expect(v3.reminder).toContain('"env":"prod"');
      expect(v3.reminder).toContain('"password":"[REDACTED]"');
      expect(v3.reminder).toContain("postgres://app:[REDACTED]@db:5432/main");
      expect(v3.reminder).not.toContain("super-secret-password");
      expect(v3.reminder).not.toContain("hunter2");
      expect(v3.reminder).not.toContain(secret);
    });

    it("超长参数按 argumentsPreviewChars 截断；设为 0 时不附带参数预览", () => {
      const longQuery =
        "SELECT id, status FROM orders WHERE region = 'us-east'; ".repeat(20);
      const longPreview = formatDoomLoopArgumentsPreview(
        { query: longQuery },
        60,
      );
      expect(longPreview).not.toBeNull();
      expect(longPreview!.length).toBe(60);
      expect(longPreview!.endsWith("…")).toBe(true);

      const defaultPreview = formatDoomLoopArgumentsPreview({
        query: longQuery,
      });
      expect(defaultPreview!.length).toBe(500);
      expect(defaultPreview!.endsWith("…")).toBe(true);

      const guardNoPreview = new AgentDoomLoopGuard({
        argumentsPreviewChars: 0,
      });
      const call = { toolName: "get_task", args: { id: "abc-123" } };
      guardNoPreview.observe("s0", call);
      guardNoPreview.observe("s0", call);
      const v3 = guardNoPreview.observe("s0", call);
      expect(v3.reminder).toBe(
        "检测到连续 3 次相同工具调用，请先改用只读工具确认现状，或给出结论。",
      );
      expect(v3.reminder).not.toContain("abc-123");
    });

    it("循环引用与 BigInt 参数安全降级不抛错", () => {
      const cyclic: Record<string, unknown> = { id: BigInt(42) };
      cyclic.self = cyclic;
      cyclic.branch = cyclic;

      const preview = formatDoomLoopArgumentsPreview(cyclic, 200);
      expect(preview).toContain("42");
      expect(preview).toContain("[CIRCULAR]");
    });
  });
});
