import {
  evaluateToolPermission,
  filterEffectiveRules,
  matchRuleContent,
  matchToolPattern,
  ruleContentFromArgs,
  scopeMatchesRule,
  type ToolPermissionRuleLike,
} from "../tool-permission.util";

function rule(
  overrides: Partial<ToolPermissionRuleLike> = {},
): ToolPermissionRuleLike {
  return {
    id: "rule-1",
    scopeType: "global",
    scopeId: null,
    toolPattern: "*",
    ruleContent: null,
    behavior: "allow",
    priority: 0,
    enabled: true,
    ...overrides,
  };
}

describe("tool-permission.util（w21-tool-permission）", () => {
  describe("matchToolPattern：* 通配", () => {
    it("无通配符时逐字相等", () => {
      expect(matchToolPattern("deploy_app", "deploy_app")).toBe(true);
      expect(matchToolPattern("deploy_app", "deploy_apps")).toBe(false);
    });

    it("deploy_* 命中同前缀工具，不命中其他工具", () => {
      expect(matchToolPattern("deploy_*", "deploy_app")).toBe(true);
      expect(matchToolPattern("deploy_*", "deploy_application")).toBe(true);
      expect(matchToolPattern("deploy_*", "create_task")).toBe(false);
    });

    it("支持前后与多处通配，* 单独匹配全部", () => {
      expect(matchToolPattern("*_tool", "my_tool")).toBe(true);
      expect(matchToolPattern("a*b*c", "axxbyyc")).toBe(true);
      expect(matchToolPattern("*", "anything")).toBe(true);
      expect(matchToolPattern("deploy_*", "deploy_")).toBe(true);
    });

    it("非通配正则字符按字面量处理（不能当正则用）", () => {
      expect(matchToolPattern("deploy.app", "deploy.app")).toBe(true);
      expect(matchToolPattern("deploy.app", "deployXapp")).toBe(false);
    });

    it("空模式 / 空工具名不匹配", () => {
      expect(matchToolPattern("", "deploy_app")).toBe(false);
      expect(matchToolPattern("*", "")).toBe(false);
    });
  });

  describe("matchRuleContent：ruleContent 与传入匹配才算", () => {
    it("规则无内容约束 → 恒匹配", () => {
      expect(matchRuleContent(null, "任意内容")).toBe(true);
      expect(matchRuleContent(undefined, undefined)).toBe(true);
      expect(matchRuleContent("", "")).toBe(true);
    });

    it("有内容约束但调用未传内容 → 不匹配", () => {
      expect(matchRuleContent("deploy_prod", null)).toBe(false);
    });

    it("包含片段即匹配；含 * 走整串通配", () => {
      expect(matchRuleContent("deploy_prod", "run deploy_prod now")).toBe(true);
      expect(matchRuleContent("deploy_prod", "deploy_staging")).toBe(false);
      expect(matchRuleContent("deploy_*", "deploy_prod")).toBe(true);
      expect(matchRuleContent("deploy_*", "prefix deploy_prod")).toBe(false);
    });
  });

  describe("scope：具体 scope 优先 + 越权不匹配", () => {
    it("global 规则全体匹配；project / employee 要同 scopeId", () => {
      const globalRule = rule({ scopeType: "global" });
      const projectRule = rule({ scopeType: "project", scopeId: "proj-1" });
      const employeeRule = rule({ scopeType: "employee", scopeId: "emp-1" });
      expect(scopeMatchesRule(globalRule, {})).toBe(true);
      expect(
        scopeMatchesRule(projectRule, {
          scopeType: "project",
          scopeId: "proj-1",
        }),
      ).toBe(true);
      expect(
        scopeMatchesRule(projectRule, {
          scopeType: "project",
          scopeId: "proj-2",
        }),
      ).toBe(false);
      expect(
        scopeMatchesRule(employeeRule, {
          scopeType: "employee",
          scopeId: "emp-1",
        }),
      ).toBe(true);
      expect(
        scopeMatchesRule(employeeRule, {
          scopeType: "project",
          scopeId: "emp-1",
        }),
      ).toBe(false);
    });

    it("scope 越权：别的项目规则不生效，落到默认", () => {
      const rules = [
        rule({ scopeType: "project", scopeId: "proj-1", behavior: "deny" }),
      ];
      expect(
        evaluateToolPermission(
          rules,
          { toolName: "deploy_app" },
          {
            scopeType: "project",
            scopeId: "proj-2",
          },
        ).behavior,
      ).toBe("default");
      expect(
        evaluateToolPermission(
          rules,
          { toolName: "deploy_app" },
          {
            scopeType: "project",
            scopeId: "proj-1",
          },
        ).behavior,
      ).toBe("deny");
    });

    it("具体作用域优先于 global（project allow 压过 global deny）", () => {
      const rules = [
        rule({
          id: "g-deny",
          scopeType: "global",
          behavior: "deny",
          priority: 999,
        }),
        rule({
          id: "p-allow",
          scopeType: "project",
          scopeId: "proj-1",
          behavior: "allow",
          priority: -1,
        }),
      ];
      const result = evaluateToolPermission(
        rules,
        { toolName: "deploy_app" },
        { scopeType: "project", scopeId: "proj-1" },
      );
      expect(result.behavior).toBe("allow");
      expect(result.matchedRuleId).toBe("p-allow");
    });

    it("employee 级最具体，且可用 employeeId 参与多层级求值", () => {
      const rules = [
        rule({ scopeType: "global", behavior: "deny" }),
        rule({ scopeType: "project", scopeId: "proj-1", behavior: "ask" }),
        rule({ scopeType: "employee", scopeId: "emp-1", behavior: "allow" }),
      ];
      const result = evaluateToolPermission(
        rules,
        { toolName: "deploy_app" },
        { projectId: "proj-1", employeeId: "emp-1" },
      );
      expect(result.behavior).toBe("allow");
    });
  });

  describe("priority 与冲突聚合", () => {
    it("同 scope 下 priority 高者先", () => {
      const rules = [
        rule({ id: "low-deny", behavior: "deny", priority: 5 }),
        rule({ id: "high-allow", behavior: "allow", priority: 10 }),
      ];
      expect(evaluateToolPermission(rules, { toolName: "x" })).toMatchObject({
        behavior: "allow",
        matchedRuleId: "high-allow",
      });
    });

    it("同 scope 同 priority 冲突聚合 deny > ask > allow", () => {
      const all = [
        rule({ id: "a", behavior: "allow", priority: 1 }),
        rule({ id: "q", behavior: "ask", priority: 1 }),
        rule({ id: "d", behavior: "deny", priority: 1 }),
      ];
      const result = evaluateToolPermission(all, { toolName: "x" });
      expect(result.behavior).toBe("deny");
      expect(result.matchedRuleId).toBe("d");
      expect(result.reason).toContain("冲突");
    });

    it("allow + ask 同优先级 → ask；仅 allow → allow", () => {
      expect(
        evaluateToolPermission(
          [
            rule({ behavior: "allow", priority: 3 }),
            rule({ behavior: "ask", priority: 3 }),
          ],
          { toolName: "x" },
        ).behavior,
      ).toBe("ask");
      expect(
        evaluateToolPermission([rule({ behavior: "allow" })], {
          toolName: "x",
        }).behavior,
      ).toBe("allow");
    });

    it("低优先级不参与同级冲突聚合", () => {
      const result = evaluateToolPermission(
        [
          rule({ id: "top-allow", behavior: "allow", priority: 10 }),
          rule({ id: "low-deny", behavior: "deny", priority: 1 }),
        ],
        { toolName: "x" },
      );
      expect(result.behavior).toBe("allow");
      expect(result.matchedRuleId).toBe("top-allow");
    });
  });

  describe("disabled / 未命中 / effectiveRules", () => {
    it("disabled 的规则不生效", () => {
      const rules = [
        rule({ scopeType: "global", behavior: "deny", enabled: false }),
      ];
      expect(evaluateToolPermission(rules, { toolName: "x" }).behavior).toBe(
        "default",
      );
    });

    it("未命中任何规则 → default，不带 matchedRuleId", () => {
      const result = evaluateToolPermission([], { toolName: "x" });
      expect(result.behavior).toBe("default");
      expect(result.matchedRuleId).toBeUndefined();
      expect(result.reason).toContain("默认");
    });

    it("filterEffectiveRules 按 scope 具体度 → priority → 强度 排序", () => {
      const rules = [
        rule({ id: "g", scopeType: "global", priority: 10, behavior: "allow" }),
        rule({ id: "p-low", scopeType: "project", scopeId: "p1", priority: 1 }),
        rule({
          id: "p-deny",
          scopeType: "project",
          scopeId: "p1",
          priority: 1,
          behavior: "deny",
        }),
        rule({
          id: "p-high",
          scopeType: "project",
          scopeId: "p1",
          priority: 9,
        }),
      ];
      const effective = filterEffectiveRules(
        rules,
        { toolName: "x" },
        { scopeType: "project", scopeId: "p1" },
      );
      expect(effective.map((r) => r.id)).toEqual([
        "p-high",
        "p-deny",
        "p-low",
        "g",
      ]);
    });

    it("ruleContent 与传入不匹配时该规则不算命中", () => {
      const rules = [rule({ behavior: "deny", ruleContent: "deploy_prod" })];
      expect(
        evaluateToolPermission(rules, {
          toolName: "deploy_app",
          ruleContent: "deploy_dev",
        }).behavior,
      ).toBe("default");
      expect(
        evaluateToolPermission(rules, {
          toolName: "deploy_app",
          ruleContent: "deploy_prod",
        }).behavior,
      ).toBe("deny");
    });
  });

  describe("ruleContentFromArgs", () => {
    it("字符串直接用；对象优先 ruleContent 字段，否则序列化", () => {
      expect(ruleContentFromArgs("deploy_app")).toBe("deploy_app");
      expect(ruleContentFromArgs({ ruleContent: "deploy_prod" })).toBe(
        "deploy_prod",
      );
      expect(ruleContentFromArgs({ target: "prod" })).toContain("prod");
      expect(ruleContentFromArgs(null)).toBeNull();
    });
  });

  describe("W44-1 扩展：session 作用域、参数条件匹配与明确返回结构", () => {
    it("session 级作用域优先于 employee / project / global", () => {
      const rules = [
        rule({ id: "g", scopeType: "global", behavior: "allow" }),
        rule({
          id: "p",
          scopeType: "project",
          scopeId: "p1",
          behavior: "allow",
        }),
        rule({
          id: "e",
          scopeType: "employee",
          scopeId: "e1",
          behavior: "ask",
        }),
        rule({
          id: "s",
          scopeType: "session",
          scopeId: "sess-1",
          name: "会话临时禁令",
          behavior: "deny",
        }),
      ];
      const res = evaluateToolPermission(
        rules,
        { toolName: "trigger_task" },
        { projectId: "p1", employeeId: "e1", sessionId: "sess-1" },
      );
      expect(res).toMatchObject({
        matched: true,
        effect: "deny",
        behavior: "deny",
        ruleId: "s",
        matchedRuleId: "s",
        ruleName: "会话临时禁令",
        matchedScopeType: "session",
        matchedPriority: 0,
      });
      expect(res.reason).toContain("会话临时禁令");
    });

    it("支持 JSON 对象与 key=pattern（含嵌套路径）参数条件匹配", () => {
      expect(
        matchRuleContent('{"env":"prod","region":"cn-*"}', null, {
          region: "cn-east",
          env: "prod",
        }),
      ).toBe(true);
      expect(
        matchRuleContent('{"env":"prod","region":"cn-*"}', null, {
          region: "us-east",
          env: "prod",
        }),
      ).toBe(false);
      expect(
        matchRuleContent("params.env=prod*", null, {
          params: { env: "prod-bj" },
        }),
      ).toBe(true);
      expect(
        matchRuleContent("params.env=prod*", null, {
          params: { env: "staging" },
        }),
      ).toBe(false);
    });

    it("未命中时返回 matched=false, effect=null, ruleId=null, ruleName=null", () => {
      const res = evaluateToolPermission([], { toolName: "get_task" });
      expect(res).toMatchObject({
        matched: false,
        effect: null,
        behavior: "default",
        ruleId: null,
        ruleName: null,
        matchedScopeType: null,
        matchedPriority: null,
      });
      expect(res.matchedRuleId).toBeUndefined();
    });
  });
});
