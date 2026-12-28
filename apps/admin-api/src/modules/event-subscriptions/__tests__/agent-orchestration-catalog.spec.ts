/**
 * A2A P0-2：agent / orchestration 事件进入出站订阅目录。
 *
 * 钉住四件不变量（不做覆盖率）：
 * 1. 四条新事件名既在目录里，也在 DOMAIN_EVENTS 常量里（emit 侧与订阅侧同一份字符串，
 *    漂移会让「emit 了但订阅方永远收不到」，这是本条最贵的回归）；
 * 2. 订阅 DTO 真的接受它们（@IsIn 值域来自目录，不是另抄一份）；
 * 3. 未知事件名仍被拒（扩值域不能把校验变成放行）；
 * 4. 既有六条只增不减，且信封 schemaVersion 仍为 1（向后兼容红线）。
 */
import { ValidationPipe, BadRequestException } from "@nestjs/common";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import { CreateEventSubscriptionDto } from "../dto/event-subscription.dto";
import {
  buildEventPayload,
  isSubscribableEvent,
  SUBSCRIBABLE_EVENTS,
} from "../event-subscription.util";

/** 本切片新增的四条（顺序固定，报错信息里好定位）。 */
const NEW_EVENTS = [
  "agent.session.finished",
  "agent.session.escalated",
  "orchestration.node.run.completed",
  "orchestration.run.finished",
] as const;

/** W3-7 补齐 R39 残余三条：gate / merge / script-sop 发布点。 */
const W3_EVENTS = [
  "orchestration.gate.decided",
  "orchestration.merge.decided",
  "orchestration.task.completed",
] as const;

/** 扩目录之前的六条（向后兼容的基线，只增不减）。 */
const EXISTING_EVENTS = [
  "execution.completed",
  "execution.failed",
  "execution.killed",
  "executor.offline",
  "executor.online",
  "deployment.completed",
] as const;

function makePipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
}

/** 复用真实 DTO + 真实 ValidationPipe（不 mock class-validator，避免自证）。 */
function validate(value: Record<string, unknown>) {
  return makePipe().transform(value, {
    type: "body",
    metatype: CreateEventSubscriptionDto,
  }) as Promise<CreateEventSubscriptionDto>;
}

describe("A2A P0-2 出站订阅目录（agent / orchestration）", () => {
  it("A2A 新事件（含 W3-7 三条）都在 SUBSCRIBABLE_EVENTS 里", () => {
    for (const name of [...NEW_EVENTS, ...W3_EVENTS]) {
      expect(SUBSCRIBABLE_EVENTS as readonly string[]).toContain(name);
      expect(isSubscribableEvent(name)).toBe(true);
    }
  });

  it("emit 侧常量与订阅目录逐字一致（漂移即订阅方永远收不到）", () => {
    expect(DOMAIN_EVENTS.AGENT_SESSION_FINISHED).toBe("agent.session.finished");
    expect(DOMAIN_EVENTS.AGENT_SESSION_ESCALATED).toBe(
      "agent.session.escalated",
    );
    expect(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED).toBe(
      "orchestration.node.run.completed",
    );
    expect(DOMAIN_EVENTS.ORCH_RUN_FINISHED).toBe("orchestration.run.finished");
    expect(DOMAIN_EVENTS.ORCH_GATE_DECIDED).toBe("orchestration.gate.decided");
    expect(DOMAIN_EVENTS.ORCH_MERGE_DECIDED).toBe(
      "orchestration.merge.decided",
    );
    expect(DOMAIN_EVENTS.ORCH_TASK_COMPLETED).toBe(
      "orchestration.task.completed",
    );
    for (const name of [...NEW_EVENTS, ...W3_EVENTS]) {
      expect(SUBSCRIBABLE_EVENTS as readonly string[]).toContain(name);
    }
  });

  it("既有六条只增不减（向后兼容）", () => {
    for (const name of EXISTING_EVENTS) {
      expect(SUBSCRIBABLE_EVENTS as readonly string[]).toContain(name);
    }
    // 目录条数 = 6 既有 + 4 R39 + 3 W3-7：多出来的值必须是本切片显式登记过的，
    // 防止顺手塞进一个没人 emit、也没人认领的死事件。
    expect(new Set(SUBSCRIBABLE_EVENTS).size).toBe(
      EXISTING_EVENTS.length + NEW_EVENTS.length + W3_EVENTS.length,
    );
  });

  it("订阅 DTO 接受全部 A2A 新事件（@IsIn 值域与目录同源）", async () => {
    const dto = await validate({
      url: "https://ci.example.com/hooks/autoflow",
      eventTypes: [...NEW_EVENTS, ...W3_EVENTS],
    });
    expect(dto.eventTypes).toEqual([...NEW_EVENTS, ...W3_EVENTS]);
  });

  it.each([
    "agent.session.started",
    "orchestration.node.started",
    "execution.started",
  ])("未知事件名 %s 仍被拒（扩值域没有把校验变成放行）", async (unknown) => {
    await expect(
      validate({
        url: "https://ci.example.com/hooks/autoflow",
        eventTypes: [unknown],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("信封仍是 v1：新事件沿用既有 {event, occurredAt, schemaVersion, deliveryId, data}", () => {
    const envelope = buildEventPayload(
      "agent.session.finished",
      { sessionId: "s-1", kind: "employee", state: "succeeded" },
      "2026-12-23T00:00:00.000Z",
      "agent.session.finished:abc",
    );
    expect(envelope).toEqual({
      event: "agent.session.finished",
      occurredAt: "2026-12-23T00:00:00.000Z",
      schemaVersion: 1,
      deliveryId: "agent.session.finished:abc",
      data: { sessionId: "s-1", kind: "employee", state: "succeeded" },
    });
    // 无稳定 id 的降级路径（outbox 不可用）不得写出 deliveryId —— 写一个每次都新
    // 生成的值比不写更糟（订阅方会以为它是幂等键而永远无法去重）。
    expect(
      buildEventPayload(
        "agent.session.escalated",
        {},
        "2026-12-23T00:00:00.000Z",
      ),
    ).not.toHaveProperty("deliveryId");
  });
});
