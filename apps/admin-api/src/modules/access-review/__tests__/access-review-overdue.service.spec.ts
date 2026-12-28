import {
  ACCESS_REVIEW_OVERDUE_NOTIFICATION_KIND,
  AccessReviewOverdueService,
  isAccessReviewCampaignOverdue,
} from "../access-review-overdue.service";
import type { AccessReviewCampaign } from "../entities/access-review-campaign.entity";

const NOW = new Date("2026-12-26T09:00:00.000Z");

function makeCampaign(
  overrides: Partial<AccessReviewCampaign> = {},
): AccessReviewCampaign {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "2026 Q4 授权复核",
    description: null,
    status: "active",
    dueAt: new Date("2026-12-24T09:00:00.000Z"),
    createdByUserId: 7,
    createdByUsername: "admin",
    startedAt: new Date("2026-12-20T09:00:00.000Z"),
    completedAt: null,
    createdAt: new Date("2026-12-20T09:00:00.000Z"),
    updatedAt: new Date("2026-12-20T09:00:00.000Z"),
    ...overrides,
  };
}

describe("W41-E (E-3): AccessReviewOverdueService", () => {
  describe("isAccessReviewCampaignOverdue", () => {
    it("returns true only for active campaigns with dueAt < now", () => {
      expect(
        isAccessReviewCampaignOverdue(
          { status: "active", dueAt: new Date("2026-12-25T23:59:59.000Z") },
          NOW,
        ),
      ).toBe(true);
      expect(
        isAccessReviewCampaignOverdue(
          { status: "active", dueAt: new Date("2026-12-26T09:00:01.000Z") },
          NOW,
        ),
      ).toBe(false);
      expect(
        isAccessReviewCampaignOverdue({ status: "active", dueAt: null }, NOW),
      ).toBe(false);
      expect(
        isAccessReviewCampaignOverdue(
          { status: "draft", dueAt: new Date("2026-12-01T00:00:00.000Z") },
          NOW,
        ),
      ).toBe(false);
      expect(
        isAccessReviewCampaignOverdue(
          { status: "completed", dueAt: new Date("2026-12-01T00:00:00.000Z") },
          NOW,
        ),
      ).toBe(false);
      expect(
        isAccessReviewCampaignOverdue(
          { status: "cancelled", dueAt: new Date("2026-12-01T00:00:00.000Z") },
          NOW,
        ),
      ).toBe(false);
    });
  });

  it("skips dailyOverdueEscalationTick when not the cron leader", async () => {
    const repo = { find: jest.fn() };
    const dataSource = { query: jest.fn() };
    const userNotification = { create: jest.fn() };
    const leaderGate = { isLeader: false };

    const service = new AccessReviewOverdueService(
      repo as any,
      dataSource as any,
      userNotification as any,
      leaderGate as any,
    );

    await service.dailyOverdueEscalationTick();
    expect(repo.find).not.toHaveBeenCalled();
    expect(userNotification.create).not.toHaveBeenCalled();
  });

  it("sends warning notification with pendingCount and deduplicates within the same UTC day", async () => {
    const c1 = makeCampaign();
    const repo = { find: jest.fn().mockResolvedValue([c1]) };
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("access_review_items")) {
          return [{ campaignId: c1.id, pendingCount: 4 }];
        }
        return [];
      }),
    };
    const userNotification = { create: jest.fn().mockResolvedValue({}) };
    const service = new AccessReviewOverdueService(
      repo as any,
      dataSource as any,
      userNotification as any,
      { isLeader: true } as any,
    );

    // First sweep on 2026-12-26 -> sends once
    const first = await service.escalateOverdueCampaigns(NOW);
    expect(first).toBe(1);
    expect(userNotification.create).toHaveBeenCalledTimes(1);
    expect(userNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        kind: ACCESS_REVIEW_OVERDUE_NOTIFICATION_KIND,
        severity: "warning",
        payload: expect.objectContaining({
          campaignId: c1.id,
          campaignName: c1.name,
          pendingCount: 4,
          overdueDays: 2,
          dayBucket: "2026-12-26",
        }),
      }),
    );

    // Second sweep same UTC day -> deduped (0 sent)
    const second = await service.escalateOverdueCampaigns(
      new Date("2026-12-26T15:00:00.000Z"),
    );
    expect(second).toBe(0);
    expect(userNotification.create).toHaveBeenCalledTimes(1);

    // Next UTC day -> allowed again
    const nextDay = await service.escalateOverdueCampaigns(
      new Date("2026-12-27T09:00:00.000Z"),
    );
    expect(nextDay).toBe(1);
    expect(userNotification.create).toHaveBeenCalledTimes(2);
  });

  it("respects DB-level daily dedupe across process restarts", async () => {
    const c1 = makeCampaign();
    const repo = { find: jest.fn().mockResolvedValue([c1]) };
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("user_notification")) {
          return [{ campaignId: c1.id }];
        }
        return [{ campaignId: c1.id, pendingCount: 2 }];
      }),
    };
    const userNotification = { create: jest.fn() };
    const service = new AccessReviewOverdueService(
      repo as any,
      dataSource as any,
      userNotification as any,
    );

    const sent = await service.escalateOverdueCampaigns(NOW);
    expect(sent).toBe(0);
    expect(userNotification.create).not.toHaveBeenCalled();
  });
});
