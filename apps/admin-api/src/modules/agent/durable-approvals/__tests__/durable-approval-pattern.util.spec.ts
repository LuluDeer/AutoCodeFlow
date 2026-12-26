import {
  buildDurableApprovalPattern,
  intersectPolicyCeilings,
  isDurableApprovalPatternError,
  resolvePolicyCeilingEffect,
  strictestPolicyEffect,
} from "../durable-approval-pattern.util";

describe("durable-approval-pattern.util", () => {
  describe("buildDurableApprovalPattern", () => {
    it("produces identical SHA-256 digest for semantically equivalent normalized args", () => {
      const a = buildDurableApprovalPattern(" trigger_task ", {
        z: 1,
        a: "staging",
        nested: { b: true, a: "ok", omitted: undefined },
      });
      const b = buildDurableApprovalPattern("trigger_task", {
        a: "  staging ",
        nested: { a: "ok", b: true },
        z: 1,
      });

      expect(a.ok).toBe(true);
      expect(b.ok).toBe(true);
      if (!a.ok || !b.ok) return;

      expect(a.patternDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(a.patternDigest).toBe(b.patternDigest);
      expect(a.canonicalPattern).toBe(b.canonicalPattern);
      expect(a.patternPreview).toContain("trigger_task(");
      expect(a.patternPreview.length).toBeLessThanOrEqual(300);
    });

    it("redacts secret fields in patternPreview without leaking raw values", () => {
      const res = buildDurableApprovalPattern("notify_webhook", {
        target: "ops",
        apiKey: "sk-super-secret-value-123456",
        nested: { password: "my-secret-password" },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.patternPreview).not.toContain("sk-super-secret");
      expect(res.patternPreview).not.toContain("my-secret-password");
      expect(res.patternPreview).toContain("[REDACTED]");
    });

    it.each([
      ["pipe", { cmd: "ls | grep foo" }, "SHELL_METACHARACTER"],
      ["semicolon chain", { cmd: "echo ok; rm -rf /" }, "SHELL_METACHARACTER"],
      ["logical and", { cmd: "true && whoami" }, "SHELL_METACHARACTER"],
      ["logical or", { cmd: "false || id" }, "SHELL_METACHARACTER"],
      ["background ampersand", { cmd: "sleep 1 &" }, "SHELL_METACHARACTER"],
      ["output redirect", { cmd: "echo x > /tmp/out" }, "SHELL_REDIRECT"],
      ["input redirect", { cmd: "cat < /tmp/in" }, "SHELL_REDIRECT"],
      ["dollar subshell", { arg: "$(whoami)" }, "COMMAND_SUBSTITUTION"],
      ["backtick subshell", { arg: "`id`" }, "COMMAND_SUBSTITUTION"],
      ["brace variable", { arg: "${IFS}" }, "COMMAND_SUBSTITUTION"],
      ["env var expansion", { arg: "$PATH" }, "SHELL_VARIABLE_EXPANSION"],
      ["newline injection", { arg: "safe\nrm -rf /" }, "CONTROL_CHARACTER"],
      ["sh -c wrapper", { cmd: "sh -c whoami" }, "SHELL_WRAPPER"],
      ["bash -lc wrapper", { cmd: "/bin/bash -lc id" }, "SHELL_WRAPPER"],
      ["python -c wrapper", { cmd: "python3 -c print(1)" }, "SHELL_WRAPPER"],
      ["node -e wrapper", { cmd: "node -e process.exit()" }, "SHELL_WRAPPER"],
      ["sudo wrapper", { cmd: "sudo reboot" }, "SHELL_WRAPPER"],
      [
        "argv shell wrapper",
        { argv: ["/bin/bash", "-c", "id"] },
        "SHELL_WRAPPER",
      ],
      [
        "argv env wrapper",
        { argv: ["env", "sh", "script.sh"] },
        "SHELL_WRAPPER",
      ],
      ["path traversal", { path: "../../etc/passwd" }, "PATH_TRAVERSAL"],
      ["sensitive path", { path: "/etc/shadow" }, "SENSITIVE_PATH"],
      [
        "executable source key",
        { glueSource: "console.log(1)" },
        "EXECUTABLE_SOURCE_KEY",
      ],
    ])(
      "rejects dangerous %s payload to block allow-always escape",
      (_label, args, code) => {
        const res = buildDurableApprovalPattern("trigger_task", args);
        expect(isDurableApprovalPatternError(res)).toBe(true);
        if (!isDurableApprovalPatternError(res)) return;
        expect(res.code).toBe(code);
      },
    );
  });

  describe("intersectPolicyCeilings", () => {
    it("enforces deny > ask > allow and never amplifies parent permissions", () => {
      expect(strictestPolicyEffect("allow", "ask")).toBe("ask");
      expect(strictestPolicyEffect("ask", "deny")).toBe("deny");
      expect(strictestPolicyEffect("deny", "allow")).toBe("deny");

      const ceiling = intersectPolicyCeilings(
        {
          defaultEffect: "ask",
          toolEffects: {
            list_tasks: "allow",
            delete_application: "deny",
          },
          writeRequiresApproval: true,
          allowDangerous: false,
          allowCrossSessionDurableApprovals: false,
          allowedTools: ["list_tasks", "trigger_task", "update_task"],
          deniedTools: ["delete_application"],
          maxSteps: 12,
          maxToolCalls: 25,
          maxTokens: 60_000,
          wallClockMs: 180_000,
        },
        {
          // 子代理试图放大所有权限
          defaultEffect: "allow",
          toolEffects: {
            delete_application: "allow",
            trigger_task: "allow",
            update_task: "deny",
          },
          writeRequiresApproval: false,
          allowDangerous: true,
          allowCrossSessionDurableApprovals: true,
          allowedTools: ["list_tasks", "trigger_task", "delete_application"],
          deniedTools: ["rollback_task_version"],
          maxSteps: 50,
          maxToolCalls: 10,
          maxTokens: 200_000,
          wallClockMs: 60_000,
        },
      );

      expect(ceiling.defaultEffect).toBe("ask");
      expect(ceiling.allowDangerous).toBe(false);
      expect(ceiling.writeRequiresApproval).toBe(true);
      expect(ceiling.dangerousRequiresApproval).toBe(true);
      expect(ceiling.executableSourceGate).toBe(true);
      expect(ceiling.allowCrossSessionDurableApprovals).toBe(false);

      // 工具级裁决：子代理无法把 parent deny/ask 放大成 allow，但可继续收紧为 deny
      expect(resolvePolicyCeilingEffect(ceiling, "list_tasks")).toBe("allow");
      expect(resolvePolicyCeilingEffect(ceiling, "trigger_task")).toBe("ask");
      expect(resolvePolicyCeilingEffect(ceiling, "update_task")).toBe("deny");
      expect(resolvePolicyCeilingEffect(ceiling, "delete_application")).toBe(
        "deny",
      );
      expect(resolvePolicyCeilingEffect(ceiling, "rollback_task_version")).toBe(
        "deny",
      );

      // 白名单交集且剔除黑名单
      expect(ceiling.allowedTools).toEqual(["list_tasks", "trigger_task"]);
      expect(ceiling.deniedTools).toEqual([
        "delete_application",
        "rollback_task_version",
      ]);

      // 配额/步数严格取更小值
      expect(ceiling.maxSteps).toBe(12);
      expect(ceiling.maxToolCalls).toBe(10);
      expect(ceiling.maxTokens).toBe(60_000);
      expect(ceiling.wallClockMs).toBe(60_000);
    });

    it("requires BOTH parent and child allowDangerous=true to permit dangerous tools", () => {
      expect(
        intersectPolicyCeilings(
          { allowDangerous: true },
          { allowDangerous: false },
        ).allowDangerous,
      ).toBe(false);
      expect(
        intersectPolicyCeilings({ allowDangerous: true }, {}).allowDangerous,
      ).toBe(false);
      expect(
        intersectPolicyCeilings(
          { allowDangerous: true },
          { allowDangerous: true },
        ).allowDangerous,
      ).toBe(true);
    });
  });
});
