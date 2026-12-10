/**
 * P1-4 收件箱聚合层回归：
 * - 计数汇总的诚实口径：任一源读不到（null）⇒ 总数 null，不用局部和谎报；
 *   最近失败是只读参考项，不计入总数；
 * - 等待时长排序：有时间的在前（越久越靠前），无时间信息的排末尾；
 * - 第二人规则：提交者本人不能审批自己的部署请求。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { client } from '../api/client';
import {
  isInboxAllClear,
  loadInbox,
  loadInboxCounts,
  summarizeInboxCounts,
  sortInboxItemsByWaitingSince,
  isSelfDeployment,
  type InboxCountMap,
  type InboxItem,
} from '../api/inbox';

const emptyCounts = (): InboxCountMap => ({
  deployments: 0,
  agentApprovals: null,
  agentWaiting: 0,
  agentFailures: 0,
  sopClarifications: 0,
  sopBlocked: 0,
  stalled: 0,
  backlogged: 0,
  queueStall: 0,
  recentFailures: 0,
});

afterEach(() => vi.restoreAllMocks());

describe('summarizeInboxCounts 总数口径', () => {
  it('R278/U1：一次 inbox/counts 拿全；审批单数与会话数各自成值，但只有会话进入求和', async () => {
    const get = vi.spyOn(client, 'get').mockImplementation(async (url) => {
      if (url === '/agent/inbox/counts') {
        return {
          pendingApprovals: 4, // 审批单数：独立显示，**不参与**会话求和
          waitingSessions: 3,
          stalled: 1,
          backlogged: 0,
          backlogTruncated: false,
          deployments: 2,
          queueStall: 0,
          degraded: false,
        };
      }
      // R280：待答复澄清的计数来自**它自己的**读面（后端没有把它塞进 inbox/counts）。
      if (url === '/sop/clarifications/pending') {
        return { items: [], total: 0, returned: 0, truncated: false, degraded: false };
      }
      // R286：阻塞工单同理，额度是独立的 `getCount()`。
      if (url === '/sop/assignments/lagging') {
        return { items: [], total: 0, returned: 0, truncated: false, degraded: false };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const counts = await loadInboxCounts();
    expect(counts.agentApprovals).toBe(4);
    expect(counts.agentWaiting).toBe(3);
    // 2（部署）+ 3（等待会话）+ 1（卡住）+ 0（积压）+ 0（停摆）= 6；审批单 4 不重复计入；
    // R280 的待答复澄清（0）同样是独立显示项，不进求和。
    expect(summarizeInboxCounts(counts)).toBe(6);
    // R286：三路独立读面（主聚合 + 澄清 + 阻塞工单），各一次，没有 N+1。
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('全部读到：汇总可处置待办（不含最近失败）', () => {
    const counts = emptyCounts();
    counts.deployments = 2;
    counts.agentWaiting = 1;
    counts.stalled = 3;
    counts.recentFailures = 99; // 只读参考，不计入
    expect(summarizeInboxCounts(counts)).toBe(6);
  });

  it('任一源读不到（null）⇒ 总数 null，不用局部和谎报', () => {
    const counts = emptyCounts();
    counts.deployments = 2;
    counts.backlogged = null;
    expect(summarizeInboxCounts(counts)).toBeNull();
  });

  it('仅最近失败为 null 不影响总数（只读参考项不参与汇总）', () => {
    const counts = emptyCounts();
    counts.deployments = 1;
    counts.recentFailures = null;
    expect(summarizeInboxCounts(counts)).toBe(1);
  });

  it('全 0 ⇒ 总数 0（可安全隐藏入口）', () => {
    expect(summarizeInboxCounts(emptyCounts())).toBe(0);
  });
});

describe('loadInbox → isInboxAllClear', () => {
  const queueUrl = '/agent/sessions/queue-stall';
  const healthy = { stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true };
  const emptyCollection = { items: [], total: 0, returned: 0, truncated: false, degraded: false };

  function load(overrides: Record<string, unknown> = {}) {
    const responses: Record<string, unknown> = {
      '/app-deployments/approvals/pending': { data: [], total: 0 },
      '/agent/approvals/pending': { ...emptyCollection, sessionTotal: 0, stalled: [], stalledTotal: 0 },
      '/agent/sessions': { items: [], total: 0 },
      '/agent/inbox/counts': {
        pendingApprovals: 0, waitingSessions: 0, failedSessions: 0, failedWindowHours: 24,
        deployments: 0, stalled: 0, backlogged: 0, backlogTruncated: false, queueStall: 0, degraded: false,
      },
      '/agent/sessions/backlogged': { sessionIds: [], count: 0, probed: 0, truncated: false },
      [queueUrl]: healthy,
      '/sop/clarifications/pending': emptyCollection,
      '/sop/assignments/lagging': emptyCollection,
      '/metrics/failures': [],
      ...overrides,
    };
    vi.spyOn(client, 'get').mockImplementation(async (url) => {
      if (!(url in responses)) throw new Error(`Unexpected request: ${url}`);
      return responses[url];
    });
    return loadInbox();
  }

  it.each([0, 3])('各节全空且队列健康（%i 个 job 正常排队）时全清，保留原横幅', async (pendingJobs) => {
    const snapshot = { ...healthy, pendingJobs };
    const sections = await load({ [queueUrl]: snapshot });
    expect(sections.queueStall.snapshot).toEqual(snapshot);
    expect(sections.queueStall.items.map((item) => item.id)).toEqual(['queue-stall-banner']);
    expect(isInboxAllClear(sections)).toBe(true);
  });

  it.each([
    ['队列已暂停', { ...healthy, stalled: true, reason: 'paused', pendingJobs: 2 }],
    ['结构观测不完整', { ...healthy, degraded: true }],
    ['计数是下界', { ...healthy, degradedCounts: true }],
    ['worker 观测未知', { ...healthy, workersKnown: false }],
    ['缺少判定字段', { stalled: false }],
  ])('%s 时保留队列信息', async (_label, snapshot) => {
    const sections = await load({ [queueUrl]: snapshot });
    expect(sections.queueStall.snapshot).toEqual(snapshot);
    expect(isInboxAllClear(sections)).toBe(false);
  });

  it.each([null, undefined])('队列接口未提供快照（%s）时不能确认全清', async (snapshot) => {
    const sections = await load({ [queueUrl]: snapshot });
    expect(sections.queueStall.items).toHaveLength(0);
    expect(isInboxAllClear(sections)).toBe(false);
  });

  it('队列健康时仍保留实际待审批的部署', async () => {
    const sections = await load({
      '/app-deployments/approvals/pending': { data: [{ id: 'dep-1', applicationId: 'app-1' }], total: 1 },
    });
    expect(sections.deployments.items[0]?.detailUrl).toBe('/applications/app-1');
    expect(isInboxAllClear(sections)).toBe(false);
  });

  it('积压探针触顶且只确认了 0 条时不能确认全清', async () => {
    const sections = await load({
      '/agent/sessions/backlogged': { sessionIds: [], count: 0, probed: 200, truncated: true },
    });
    expect(sections.backlogged).toMatchObject({ items: [], total: 0, truncated: true });
    expect(isInboxAllClear(sections)).toBe(false);
  });

  it('独立计数已报积压，即使条目 ID 缺失也不能确认全清', async () => {
    const sections = await load({
      '/agent/sessions/backlogged': { count: 2, probed: 2, truncated: false },
    });
    expect(sections.backlogged).toMatchObject({ items: [], total: 2, truncated: false });
    expect(isInboxAllClear(sections)).toBe(false);
  });
});

describe('sortInboxItemsByWaitingSince 等待时长排序', () => {
  const item = (id: string, waitingSince: string | null): InboxItem => ({
    id,
    section: 'stalled',
    title: id,
    waitingSince,
  });

  it('时间越早排越前', () => {
    const sorted = sortInboxItemsByWaitingSince([
      item('a', '2026-01-02T00:00:00Z'),
      item('b', '2026-01-01T00:00:00Z'),
      item('c', '2026-01-03T00:00:00Z'),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });

  it('无时间信息的排末尾，且不互相挤掉有时间的项', () => {
    const sorted = sortInboxItemsByWaitingSince([
      item('a', null),
      item('b', '2026-01-01T00:00:00Z'),
      item('c', null),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });

  it('不修改入参数组', () => {
    const arr = [item('a', null), item('b', '2026-01-01T00:00:00Z')];
    sortInboxItemsByWaitingSince(arr);
    expect(arr.map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('isSelfDeployment 第二人规则', () => {
  it('提交者本人 ⇒ true（前端禁用审批按钮）', () => {
    expect(
      isSelfDeployment(
        { id: 'dep-1', approvalMeta: { requestedBy: 7, requestedByName: 'alice' } } as never,
        7,
      ),
    ).toBe(true);
  });

  it('他人提交 ⇒ false', () => {
    expect(
      isSelfDeployment(
        { id: 'dep-1', approvalMeta: { requestedBy: 7, requestedByName: 'alice' } } as never,
        3,
      ),
    ).toBe(false);
  });

  it('缺审批元数据 / 缺用户 id ⇒ false（不误禁用）', () => {
    expect(isSelfDeployment({ id: 'dep-1' } as never, 7)).toBe(false);
    expect(isSelfDeployment(undefined, 7)).toBe(false);
  });
});
