import {
  buildDeliveryNoticeContent,
  readDeliverySource,
} from "../employee-delivery.util";

describe("employee-delivery util (Wave 63)", () => {
  it("reads a valid deliverySource from structuredContext", () => {
    expect(
      readDeliverySource({
        deliverySource: {
          sourceKind: "chat_group",
          sourceRef: "  group-1  ",
          sourceMemberKey: "user:2",
          sourceMessageId: "m-1",
        },
      }),
    ).toEqual({
      sourceKind: "chat_group",
      sourceRef: "group-1",
      sourceMemberKey: "user:2",
      sourceMessageId: "m-1",
    });
  });

  it("returns null for missing, malformed or unknown-kind deliverySource", () => {
    expect(readDeliverySource(null)).toBeNull();
    expect(readDeliverySource({})).toBeNull();
    expect(readDeliverySource({ deliverySource: "x" })).toBeNull();
    expect(
      readDeliverySource({
        deliverySource: { sourceKind: "email", sourceRef: "x" },
      }),
    ).toBeNull();
    expect(
      readDeliverySource({
        deliverySource: { sourceKind: "chat_group", sourceRef: "  " },
      }),
    ).toBeNull();
    expect(
      readDeliverySource({
        deliverySource: {
          sourceKind: "chat_group",
          sourceRef: "x".repeat(121),
        },
      }),
    ).toBeNull();
  });

  it("builds the delivery notice content with title, summary and deliverable count", () => {
    expect(
      buildDeliveryNoticeContent({
        title: "发布检查",
        summary: "已全部完成",
        deliverableCount: 3,
      }),
    ).toBe("交付回推：《发布检查》\n已全部完成\n产物 3 件");
    expect(
      buildDeliveryNoticeContent({
        title: "T",
        summary: null,
        deliverableCount: 0,
      }),
    ).toBe("交付回推：《T》\n产物 0 件");
  });
});
