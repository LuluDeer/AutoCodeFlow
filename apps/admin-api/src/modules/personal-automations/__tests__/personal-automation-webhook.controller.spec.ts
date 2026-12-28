import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { PersonalAutomationWebhookController } from "../personal-automation-webhook.controller";
import type { PersonalAutomationsService } from "../personal-automations.service";
import {
  extractPersonalAutomationWebhookToken,
  generatePersonalAutomationWebhookToken,
  isPersonalAutomationWebhookPayloadTooLarge,
  verifyPersonalAutomationWebhookToken,
} from "../personal-automation-webhook.util";
import { PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES } from "../personal-automations.constants";
import { renderPersonalAutomationTemplate } from "../personal-automation-template.util";
import { listPersonalAutomationRecipes } from "../personal-automation-recipes.catalog";

/**
 * Wave 42 Slice AUTO-1：入站 Webhook 控制器（公开面 + 令牌 + 载荷上限）、
 * 令牌工具（timingSafeEqual / sha256）、模板渲染与精选模板目录单测。
 */
const AUTO_ID = "11111111-1111-4111-8111-111111111111";

function makeController() {
  const automations = {
    triggerWebhook: jest.fn(async () => ({ matched: 1, runs: [] })),
  } as unknown as PersonalAutomationsService;
  const controller = new PersonalAutomationWebhookController(automations);
  return { controller, automations };
}

describe("PersonalAutomationWebhookController（Wave 42 AUTO-1）", () => {
  it("公开面元数据：@Public + @WriteGuard(scope: public)，路由前缀 personal-automations/webhooks", () => {
    const receive = PersonalAutomationWebhookController.prototype.receive;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, receive)).toBe(true);
    const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, receive) as {
      resource: string;
      scope: string;
      reason: string;
    };
    expect(writeGuard.resource).toBe("personal-automation-webhook");
    expect(writeGuard.scope).toBe("public");
    expect(writeGuard.reason.length).toBeGreaterThan(0);
    expect(
      Reflect.getMetadata("path", PersonalAutomationWebhookController),
    ).toBe("personal-automations/webhooks");
  });

  it("优先解析 Authorization: Bearer，其次 X-Webhook-Token，并原样传给 triggerWebhook", async () => {
    const { controller, automations } = makeController();

    await controller.receive(
      AUTO_ID,
      "Bearer paw_bearer_token",
      "paw_header_token",
      "42",
      { title: "Alert" },
      undefined,
    );
    expect(automations.triggerWebhook).toHaveBeenCalledWith(
      AUTO_ID,
      "paw_bearer_token",
      { title: "Alert" },
    );

    await controller.receive(
      AUTO_ID,
      undefined,
      "paw_header_token",
      undefined,
      { title: "Alert 2" },
      undefined,
    );
    expect(automations.triggerWebhook).toHaveBeenLastCalledWith(
      AUTO_ID,
      "paw_header_token",
      { title: "Alert 2" },
    );

    await controller.receive(
      AUTO_ID,
      undefined,
      undefined,
      undefined,
      {},
      undefined,
    );
    expect(automations.triggerWebhook).toHaveBeenLastCalledWith(
      AUTO_ID,
      "",
      {},
    );
  });

  it("载荷超过 64KB：Content-Length 声明或实际 JSON 字节数超限均抛 413", async () => {
    const { controller, automations } = makeController();
    const tooBig = {
      blob: "x".repeat(PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES + 16),
    };

    await expect(
      controller.receive(
        AUTO_ID,
        "Bearer t",
        undefined,
        String(PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES + 1),
        {},
        undefined,
      ),
    ).rejects.toMatchObject({
      errorCode: "PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE",
      status: 413,
    });
    await expect(
      controller.receive(
        AUTO_ID,
        "Bearer t",
        undefined,
        undefined,
        tooBig,
        undefined,
      ),
    ).rejects.toMatchObject({
      errorCode: "PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE",
      status: 413,
    });
    expect(automations.triggerWebhook).not.toHaveBeenCalled();
  });
});

describe("personal-automation-webhook.util", () => {
  it("生成 32 字节随机令牌：sha256 哈希 64 hex + 12 字符前缀，明文不落哈希", () => {
    const a = generatePersonalAutomationWebhookToken();
    const b = generatePersonalAutomationWebhookToken();
    expect(a.token).toMatch(/^paw_[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.prefix).toBe(a.token.slice(0, 12));
    expect(a.token).not.toBe(b.token);
    expect(a.hash).not.toBe(b.hash);
    expect(verifyPersonalAutomationWebhookToken(a.token, a.hash)).toBe(true);
    expect(verifyPersonalAutomationWebhookToken(b.token, a.hash)).toBe(false);
  });

  it("verify fail-closed：空令牌 / 畸形哈希 / 篡改哈希 一律 false", () => {
    const { token, hash } = generatePersonalAutomationWebhookToken();
    expect(verifyPersonalAutomationWebhookToken("", hash)).toBe(false);
    expect(verifyPersonalAutomationWebhookToken(token, "not-a-hash")).toBe(
      false,
    );
    expect(verifyPersonalAutomationWebhookToken(token, hash.slice(0, 63))).toBe(
      false,
    );
    // 首字符可能与随机哈希本身相同（1/16 概率），翻转成必然不同的字符，
    // 避免把随机性引入「篡改哈希必须 false」的确定性断言。
    const flippedFirst = hash[0] === "0" ? "1" : "0";
    expect(
      verifyPersonalAutomationWebhookToken(
        token,
        `${flippedFirst}${hash.slice(1)}`,
      ),
    ).toBe(false);
  });

  it("extract：Bearer 大小写不敏感、头回退、空/超长返回 null", () => {
    expect(extractPersonalAutomationWebhookToken("bearer paw_abc", null)).toBe(
      "paw_abc",
    );
    expect(
      extractPersonalAutomationWebhookToken("Basic abc", " paw_hdr "),
    ).toBe("paw_hdr");
    expect(extractPersonalAutomationWebhookToken(null, null)).toBeNull();
    expect(extractPersonalAutomationWebhookToken("Bearer ", "  ")).toBeNull();
    expect(
      extractPersonalAutomationWebhookToken(`Bearer ${"x".repeat(600)}`, null),
    ).toBeNull();
  });

  it("载荷字节数判定：≤64KB 放行，超限 / 不可序列化 fail-closed", () => {
    expect(isPersonalAutomationWebhookPayloadTooLarge({ a: 1 })).toBe(false);
    expect(
      isPersonalAutomationWebhookPayloadTooLarge({
        blob: "x".repeat(PERSONAL_AUTOMATION_WEBHOOK_MAX_PAYLOAD_BYTES),
      }),
    ).toBe(true);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(isPersonalAutomationWebhookPayloadTooLarge(cyclic)).toBe(true);
  });
});

describe("personal-automation-template.util", () => {
  it("只读事件自有属性：{{event.*}} 插值、缺失/原型链变量渲染为空串", () => {
    expect(
      renderPersonalAutomationTemplate(
        "标题：{{event.title}}\n摘要：{{ event.summary }}\n嵌套：{{event.body.issue.id}}\n缺失：{{event.nope}}\n原型：{{event.constructor}}",
        {
          title: "Alert",
          summary: null,
          body: { issue: { id: 42 } },
        },
      ),
    ).toBe("标题：Alert\n摘要：\n嵌套：42\n缺失：\n原型：");
  });

  it("渲染结果截断到 4000 字符上限", () => {
    const rendered = renderPersonalAutomationTemplate(
      "{{event.a}}{{event.b}}{{event.c}}",
      {
        a: "x".repeat(3000),
        b: "y".repeat(3000),
        c: "z".repeat(3000),
      },
    );
    expect(rendered.length).toBe(4000);
  });
});

describe("personal-automation-recipes.catalog（精选模板）", () => {
  it("返回 6 条去重模板，覆盖 webhook / run_employee / run_task，且无 OA 模板", () => {
    const recipes = listPersonalAutomationRecipes();
    expect(recipes).toHaveLength(6);
    expect(new Set(recipes.map((r) => r.id)).size).toBe(6);
    expect(recipes.some((r) => r.triggerType === "webhook")).toBe(true);
    expect(recipes.some((r) => r.actionType === "run_employee")).toBe(true);
    expect(recipes.some((r) => r.actionType === "run_task")).toBe(true);
    expect(recipes.some((r) => r.requiresWebhookToken)).toBe(true);
    for (const recipe of recipes) {
      expect(recipe.name.length).toBeGreaterThan(0);
      expect(recipe.nameEn.length).toBeGreaterThan(0);
      expect(recipe.description.length).toBeGreaterThan(0);
      expect(recipe.descriptionEn.length).toBeGreaterThan(0);
      const text = `${recipe.name} ${recipe.nameEn} ${recipe.description} ${recipe.descriptionEn}`;
      // 严格禁止 OA（请假 / 报销 / 用印等）模板进入数字员工 / 企业自动化目录。
      expect(text).not.toMatch(/请假|报销|用印|审批单|OA\s*审批/i);
    }
    // 返回副本：改写调用方拿到的对象不影响目录常量。
    const firstBefore = recipes[0];
    const second = listPersonalAutomationRecipes();
    expect(second[0]).not.toBe(firstBefore);
  });
});
