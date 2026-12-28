import {
  computeSemanticTitleSimilarity,
  findSemanticDuplicateWorkItem,
  tokenizeDutyWorkItemTitle,
  type OpenDutyWorkItem,
} from "../duty-work-item-dedup.util";

describe("duty-work-item-dedup.util (BE-10 unattended duty semantic dedup)", () => {
  const NOW = new Date("2026-12-27T12:00:00.000Z");

  it("catches recurring Latin incident across time buckets with reordered tokens and minor wording change", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-redis-eu-1",
        title: "Redis cluster latency > 500ms on prod-eu",
        createdAt: "2026-12-27T06:00:00.000Z",
        state: "assigned",
      },
      {
        id: "wi-pg-us-2",
        title: "Postgres replication lag > 30s on prod-us",
        createdAt: "2026-12-27T08:00:00.000Z",
        state: "running",
      },
    ];

    const res = findSemanticDuplicateWorkItem(
      "prod-eu Redis cluster latency spike > 500ms",
      openItems,
      { now: NOW },
    );

    expect(res.isDuplicate).toBe(true);
    expect(res.matchedItemId).toBe("wi-redis-eu-1");
    expect(res.similarity).toBeGreaterThanOrEqual(0.78);
    expect(res.suggestedRecurrenceNote).toContain("wi-redis-eu-1");
    expect(res.suggestedRecurrenceNote).toContain(
      "prod-eu Redis cluster latency spike > 500ms",
    );
  });

  it("does NOT merge distinct regions or distinct services", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-redis-eu-1",
        title: "Redis cluster latency > 500ms on prod-eu",
        createdAt: "2026-12-27T10:00:00.000Z",
      },
    ];

    const otherRegion = findSemanticDuplicateWorkItem(
      "Redis cluster latency > 500ms on prod-us",
      openItems,
      { now: NOW },
    );
    expect(otherRegion.isDuplicate).toBe(false);
    expect(otherRegion.matchedItemId).toBeUndefined();
    expect(otherRegion.similarity).toBeLessThan(0.78);
    expect(otherRegion.suggestedRecurrenceNote).toBe("");

    const otherService = findSemanticDuplicateWorkItem(
      "Postgres cluster latency > 500ms on prod-eu",
      openItems,
      { now: NOW },
    );
    expect(otherService.isDuplicate).toBe(false);
    expect(otherService.similarity).toBeLessThan(0.78);
  });

  it("catches CJK recurring incidents via overlapping bigrams while distinguishing different regions", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-cjk-1",
        title: "华东生产库主从复制延迟超过500ms告警",
        updatedAt: "2026-12-27T09:30:00.000Z",
      },
    ];

    const recurring = findSemanticDuplicateWorkItem(
      "华东生产库主从复制延迟超过500ms持续告警",
      openItems,
      { now: NOW },
    );
    expect(recurring.isDuplicate).toBe(true);
    expect(recurring.matchedItemId).toBe("wi-cjk-1");
    expect(recurring.similarity).toBeGreaterThanOrEqual(0.78);

    const distinctRegion = findSemanticDuplicateWorkItem(
      "华北生产库主从复制延迟超过500ms告警",
      openItems,
      { now: NOW },
    );
    expect(distinctRegion.isDuplicate).toBe(false);
    expect(distinctRegion.similarity).toBeLessThan(0.78);
  });

  it("handles mixed CJK + Latin and NFKC full-width characters cleanly", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-mix-1",
        title: "生产环境 Redis 集群延迟超过 500ms",
        createdAt: "2026-12-27T11:00:00.000Z",
      },
    ];

    const res = findSemanticDuplicateWorkItem(
      "生产环境　Ｒｅｄｉｓ　集群延迟超过　５００ｍｓ　告警",
      openItems,
      { now: NOW },
    );
    expect(res.isDuplicate).toBe(true);
    expect(res.matchedItemId).toBe("wi-mix-1");
  });

  it("respects lookbackHours window and ignores stale items outside the window", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-stale",
        title: "Redis cluster latency > 500ms on prod-eu",
        // 25 hours before NOW (outside default 24h lookback)
        updatedAt: "2026-12-26T11:00:00.000Z",
      },
    ];

    const default24h = findSemanticDuplicateWorkItem(
      "Redis cluster latency > 500ms on prod-eu",
      openItems,
      { now: NOW },
    );
    expect(default24h.isDuplicate).toBe(false);

    const wider48h = findSemanticDuplicateWorkItem(
      "Redis cluster latency > 500ms on prod-eu",
      openItems,
      { lookbackHours: 48, now: NOW },
    );
    expect(wider48h.isDuplicate).toBe(true);
    expect(wider48h.matchedItemId).toBe("wi-stale");
  });

  it("excludes terminal work-item states and breaks equal-similarity ties deterministically", () => {
    const openItems: OpenDutyWorkItem[] = [
      {
        id: "wi-closed",
        title: "Redis cluster latency > 500ms on prod-eu",
        updatedAt: "2026-12-27T11:59:00.000Z",
        state: "closed",
      },
      {
        id: "wi-older",
        title: "Redis cluster latency > 500ms on prod-eu",
        updatedAt: "2026-12-27T08:00:00.000Z",
        state: "assigned",
      },
      {
        id: "wi-newer",
        title: "Redis cluster latency > 500ms on prod-eu",
        updatedAt: "2026-12-27T11:30:00.000Z",
        state: "running",
      },
    ];

    const res = findSemanticDuplicateWorkItem(
      "Redis cluster latency > 500ms on prod-eu",
      openItems,
      { now: NOW },
    );
    expect(res.isDuplicate).toBe(true);
    expect(res.matchedItemId).toBe("wi-newer");
    expect(res.similarity).toBe(1);
  });

  it("handles empty inputs and exposes pure tokenization/similarity helpers", () => {
    expect(findSemanticDuplicateWorkItem("", [], { now: NOW })).toEqual({
      isDuplicate: false,
      similarity: 0,
      suggestedRecurrenceNote: "",
    });
    expect(tokenizeDutyWorkItemTitle("A-B 故障")).toEqual(
      new Set(["b", "故障"]),
    );
    expect(
      computeSemanticTitleSimilarity(
        "Redis cluster latency > 500ms on prod-eu",
        "prod-eu Redis cluster latency spike > 500ms",
      ),
    ).toBeGreaterThanOrEqual(0.78);
  });
});
