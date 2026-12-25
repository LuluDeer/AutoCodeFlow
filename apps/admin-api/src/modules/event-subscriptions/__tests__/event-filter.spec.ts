/**
 * W16-5：事件订阅过滤 DSL 纯函数冒烟（轻量单测，不启 Nest / DB）。
 * 覆盖操作符、clause AND / values OR、字段白名单、上限与向后兼容签名。
 */
import { BadRequestException } from "@nestjs/common";
import { AppError } from "../../../common/errors/app-error";
import {
  buildEventPayload,
  MAX_EVENT_FILTER_CLAUSES,
  MAX_EVENT_FILTER_VALUES,
  MAX_EVENT_FILTER_VALUE_LENGTH,
  subscriptionMatches,
  subscriptionMatchesWithFilter,
  validateEventFilter,
  type EventSubscriptionFilter,
} from "../event-subscription.util";

const envelope = buildEventPayload("execution.failed", {
  projectId: "p-1",
  severity: "critical",
  status: "failed",
  taskId: 42,
  executorId: "ex-7",
  approvalKey: null,
});

function expectInvalid(input: unknown): void {
  try {
    validateEventFilter(input);
    throw new Error("expected validateEventFilter to throw");
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as AppError).errorCode).toBe("EVENT_FILTER_INVALID");
    expect((err as BadRequestException).getStatus()).toBe(400);
    const body = (err as BadRequestException).getResponse() as Record<
      string,
      unknown
    >;
    expect(body.errorCode).toBe("EVENT_FILTER_INVALID");
  }
}

describe("event subscription filter DSL", () => {
  it("subscriptionMatches 旧两参调用与无过滤向后兼容", () => {
    expect(subscriptionMatches(["execution.failed"], "execution.failed")).toBe(
      true,
    );
    expect(
      subscriptionMatches(["execution.failed"], "execution.completed"),
    ).toBe(false);
    expect(subscriptionMatches([], "execution.failed")).toBe(false);
    expect(
      subscriptionMatches(
        ["execution.failed"],
        "execution.failed",
        null,
        envelope,
      ),
    ).toBe(true);
  });

  it("eq / in 在 values 内取 OR，clause 之间取 AND", () => {
    const filter: EventSubscriptionFilter = {
      all: [
        { field: "data.severity", op: "eq", values: ["warning", "critical"] },
        {
          field: "event",
          op: "in",
          values: ["execution.completed", "execution.failed"],
        },
      ],
    };
    expect(subscriptionMatchesWithFilter(envelope, filter)).toBe(true);
    expect(
      subscriptionMatches(
        ["execution.failed"],
        "execution.failed",
        filter,
        envelope,
      ),
    ).toBe(true);
    expect(
      subscriptionMatchesWithFilter(envelope, {
        all: [
          ...filter.all,
          { field: "data.projectId", op: "eq", values: ["p-2"] },
        ],
      }),
    ).toBe(false);
  });

  it("neq / nin 与 exists 语义（数值转字符串比较；null/对象不算存在）", () => {
    expect(
      subscriptionMatchesWithFilter(envelope, {
        all: [
          { field: "data.projectId", op: "neq", values: ["p-2", "p-3"] },
          { field: "data.status", op: "nin", values: ["cancelled"] },
          { field: "data.taskId", op: "eq", values: ["42"] },
          { field: "data.executorId", op: "exists" },
        ],
      }),
    ).toBe(true);
    // approvalKey 为 null → exists 不命中
    expect(
      subscriptionMatchesWithFilter(envelope, {
        all: [{ field: "data.approvalKey", op: "exists" }],
      }),
    ).toBe(false);
    expect(
      subscriptionMatchesWithFilter(envelope, {
        all: [{ field: "data.projectId", op: "eq", values: ["p-1"] }],
      }),
    ).toBe(true);
    expect(subscriptionMatchesWithFilter(envelope, { all: [] })).toBe(true);
  });

  it("validateEventFilter 拒绝越界、非白名单字段/操作符与坏值", () => {
    expect(validateEventFilter(null)).toBeNull();
    expect(validateEventFilter(undefined)).toBeNull();
    expectInvalid("not-object");
    expectInvalid({ all: "x" });
    expectInvalid({ all: [], extra: true });
    expectInvalid({
      all: [{ field: "data.secret", op: "eq", values: ["x"] }],
    });
    expectInvalid({
      all: [{ field: "data.status", op: "like", values: ["x"] }],
    });
    expectInvalid({
      all: [{ field: "data.status", op: "eq", values: [] }],
    });
    expectInvalid({ all: [{ field: "data.status", op: "eq", values: [123] }] });
    expectInvalid({
      all: Array.from({ length: MAX_EVENT_FILTER_CLAUSES + 1 }, () => ({
        field: "data.status",
        op: "exists",
      })),
    });
    expectInvalid({
      all: [
        {
          field: "data.status",
          op: "in",
          values: Array.from(
            { length: MAX_EVENT_FILTER_VALUES + 1 },
            (_, i) => `v${i}`,
          ),
        },
      ],
    });
    expectInvalid({
      all: [
        {
          field: "data.status",
          op: "eq",
          values: ["x".repeat(MAX_EVENT_FILTER_VALUE_LENGTH + 1)],
        },
      ],
    });
  });

  it("subscriptionMatchesWithFilter 对脏过滤 fail-closed", () => {
    const dirty = {
      all: [{ field: "data.unknown", op: "eq", values: ["x"] }],
    } as unknown as EventSubscriptionFilter;
    expect(subscriptionMatchesWithFilter(envelope, dirty)).toBe(false);
    expect(
      subscriptionMatches(
        ["execution.failed"],
        "execution.failed",
        {
          all: [{ field: "data.projectId", op: "eq", values: ["p-1"] }],
        },
        undefined,
      ),
    ).toBe(false);
  });
});
