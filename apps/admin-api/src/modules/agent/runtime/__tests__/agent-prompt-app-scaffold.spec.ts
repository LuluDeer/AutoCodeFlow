import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inferWorkbenchSessionKind } from "../../../workbench/workbench-session.controller";
import { systemPromptForKind } from "../agent-prompt-registry";

describe("app_scaffold 系统提示词：分阶段工作流与权限/审批边界", () => {
  const prompt = systemPromptForKind("app_scaffold");

  it("包含紧凑的分阶段工作流（澄清→开发→验证→上传/部署→迭代）且长度受控", () => {
    expect(prompt).toContain("分阶段");
    for (const stage of ["澄清", "开发", "验证", "上传/部署", "迭代"]) {
      expect(prompt).toContain(stage);
    }
    expect(prompt).toContain("运行环境");
    expect(prompt).toContain("python/node/shell");
    expect(prompt).toContain("参数");
    expect(prompt).toContain("验收标准");
    // 工作流引导需紧凑，不塞整份文档（含角色/纪律/输出共 ≤25 行）
    expect(prompt.split("\n").length).toBeLessThanOrEqual(25);
  });

  it("开发阶段指向官方模板并声明 glueSource 审批闸门与 create_application 边界", () => {
    expect(prompt).toContain("create_task_from_template");
    expect(prompt).toContain("overrides.glueSource");
    expect(prompt).toContain("审批");
    expect(prompt).toContain("不得绕过");
    expect(prompt).toContain("create_application");
    expect(prompt).toContain("元数据");
    expect(prompt).toContain("不含");
  });

  it("验证阶段要求先试跑并读执行日志/统计确认结果再部署", () => {
    expect(prompt).toContain("trigger_task");
    expect(prompt).toContain("执行日志");
    expect(prompt).toContain("统计");
    expect(prompt.indexOf("验证")).toBeLessThan(
      prompt.indexOf("deploy_application"),
    );
  });

  it("明确本 agent 无上传 zip 工具及管理员上传路径与部署审批边界", () => {
    expect(prompt).toContain("无上传 zip 工具");
    expect(prompt).toContain("/applications");
    expect(prompt).toContain("POST /api/applications/upload");
    expect(prompt).toContain("multipart");
    expect(prompt).toContain("file/name/runtime");
    expect(prompt).toContain("ADMIN-only");
    expect(prompt).toContain("deploy_application");
    expect(prompt).toContain("deploy_app");
    expect(prompt).toContain("packageUrl");
    expect(prompt).toContain("gitRepo");
    expect(prompt).toContain("等待人工批准");
    expect(prompt).toContain("不得");
    expect(prompt).toContain("已部署");
  });

  it("迭代阶段说明 version 不传不递增、按 statusMessage/执行日志定位", () => {
    expect(prompt).toContain("version");
    expect(prompt).toContain("不传不递增");
    expect(prompt).toContain("statusMessage");
    expect(prompt).toContain("下一步");
  });

  it("输出要求按阶段汇报已完成 / 待审批 / 需人工在管理台完成", () => {
    expect(prompt).toContain("已完成");
    expect(prompt).toContain("待审批");
    expect(prompt).toContain("需人工在管理台完成");
  });

  it("保持 BASE_DISCIPLINE 与其它 kind 提示词不变，回落语义不变", () => {
    expect(prompt).toContain("工作纪律：");
    expect(prompt).toContain("1. 先观察再行动");
    expect(systemPromptForKind("app_scaffold")).not.toBe(
      systemPromptForKind("chat"),
    );
    expect(systemPromptForKind("unknown_kind")).toBe(
      systemPromptForKind("chat"),
    );
    expect(systemPromptForKind(null)).toBe(systemPromptForKind("chat"));
    expect(systemPromptForKind("plan")).toContain("只使用只读工具");
    expect(systemPromptForKind("sop_authoring")).toContain("SOP 编写 Agent");
  });

  it("工作台「制作自动化应用」示例 prompt 不命中只读 plan 推断，落到 chat", () => {
    const zhLocale = readFileSync(
      resolve(
        __dirname,
        "../../../../../../../apps/admin-web/src/locales/groups/workbench.zh.ts",
      ),
      "utf-8",
    );
    const matched = zhLocale.match(
      /'workbench\.starter\.appBuild\.prompt':\s*'([^']+)'/,
    );
    expect(matched?.[1]).toBeTruthy();
    expect(matched?.[1]).not.toMatch(/计划|方案|规划|拆解步骤/);
    expect(inferWorkbenchSessionKind(matched![1])).toBe("chat");
  });
});
