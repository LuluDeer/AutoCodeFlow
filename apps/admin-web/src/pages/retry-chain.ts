/**
 * CORE-02: 执行详情页「重试链路」段的纯逻辑层（与 timeout-policy.ts /
 * retry-policy.ts 同层次，独立成文件以满足 react-refresh 只导出组件的
 * 限制并便于单测）。
 *
 * 数据模型：重试链 = 同一任务下 retryCount 递增的兄弟执行行。
 *  - attempt 0：原始执行（retryCount=0）；
 *  - attempt N（N>=1）：第 N 次重试的载体执行行（由 executor_restart /
 *    stale_recovery / timeout_retry 等 re-enqueue 路径创建）；
 *  - BullMQ 同执行行内的 job 级自动重试（attempts/backoff）不产生新行，
 *    不在此链上——链上可见的是"中台重建执行行"粒度的重试。
 */

import type { TaskExecution } from '../api/tasks';
import i18n from '../i18n';

// P2：ETA 文案走运行时资源注册（locales 由主控独占，不改字典文件）。
// 组件调用的现有 key 前置 $t(retryChain.eta.current)，由 nextPendingRetryAt 写入。
const INITIAL_ETA = { zh: '无法估算具体时间', en: 'ETA unavailable' };
i18n.addResourceBundle('zh', 'translation', {
  'retryChain.eta.current': INITIAL_ETA.zh,
  'execDetail.retry.pendingAlert': '$t(retryChain.eta.current) · 存在等待中的重试执行（Attempt #{{attempt}}）——按 retryDelay 指数退避+jitter 排队，到点自动开跑。',
}, true, true);
i18n.addResourceBundle('en', 'translation', {
  'retryChain.eta.current': INITIAL_ETA.en,
  'execDetail.retry.pendingAlert': '$t(retryChain.eta.current) · A retry execution is pending (Attempt #{{attempt}}) — queued with exponential backoff + jitter by retryDelay; it will start automatically when due.',
}, true, true);

/** 重试链上一行的形状（含派生的展示字段） */
export interface RetryChainLink {
  /** 执行行自身 ID（路由跳转用） */
  execId: string;
  /** 链内序号：retryCount（0 = 原始尝试） */
  retryCount: number;
  status: string;
  triggerType?: string | null;
  executorAddress?: string | null;
  /**
   * ADR-017 阶段 3（决策 §7 读面富化）：派发到的执行器**行身份**。
   * 必须透传到这里——阶段 3 起 pull 允许同址多行并存（ADR-017 §5），
   * 只带 `executorAddress` 时重试链上的执行器名无法按 id 精确解析
   * （会靠地址猜，同址时命中别人的名字）。缺失（存量行）→ 回落地址。
   */
  executorId?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  /** P2：PENDING 行的创建时刻（入队起点），用于相对 ETA 估算。 */
  createdAt?: string | null;
  /** 执行行自报耗时（毫秒，后端 duration 列） */
  duration?: number | null;
  failureReason?: string | null;
  errorMessage?: string | null;
}

/** 每次重试间隔 = 下一行 startTime - 上一行 endTime（毫秒）；不可算为 null */
export function retryGapMs(
  prevEnd: string | null | undefined,
  nextStart: string | null | undefined,
): number | null {
  if (!prevEnd || !nextStart) return null;
  const end = new Date(prevEnd).getTime();
  const start = new Date(nextStart).getTime();
  if (!Number.isFinite(end) || !Number.isFinite(start) || start < end) return null;
  return start - end;
}

/**
 * 从同任务的兄弟执行行拼装重试链。
 *
 * 输入为 GET /tasks/:id/executions（按 taskId 查询，零新端点）的多页累积
 * 结果（可能包含与链无关的普通执行行）。规则：
 *  - 以当前行 anchor 的 retryCount 为中心，向上收集 retryCount 递减到 0 的
 *    连续前驱（每级取 createdAt 最早的一行，容错同 retryCount 的并发重复行）；
 *  - 向下收集 retryCount = anchor.retryCount + 1 起连续递增的后继；
 *  - 链按 retryCount 升序输出；缺失的中间档（如 0→2）在间断处截断。
 */
export function buildRetryChain(
  siblings: TaskExecution[],
  anchor: Pick<TaskExecution, 'id' | 'retryCount'>,
): RetryChainLink[] {
  const currentRetry = typeof anchor.retryCount === 'number' && anchor.retryCount >= 0 ? anchor.retryCount : 0;

  const toLink = (e: TaskExecution): RetryChainLink => ({
    execId: e.id,
    retryCount: typeof e.retryCount === 'number' && e.retryCount >= 0 ? e.retryCount : 0,
    status: e.status,
    triggerType: e.triggerType ?? null,
    executorAddress: e.executorAddress ?? null,
    // ADR-017 阶段 3（决策 §7）：行身份透传（同址多行时名字解析的唯一正确依据）。
    executorId: e.executorId ?? null,
    startTime: e.startTime ?? null,
    endTime: e.endTime ?? null,
    createdAt: e.createdAt ?? null,
    duration: e.duration ?? null,
    failureReason: e.failureReason ?? null,
    errorMessage: e.errorMessage ?? null,
  });

  // 按 retryCount 分桶，桶内按 createdAt 最早优先（同档并发重复行取第一行）
  const buckets = new Map<number, TaskExecution[]>();
  for (const e of siblings) {
    const rc = typeof e.retryCount === 'number' && e.retryCount >= 0 ? e.retryCount : 0;
    if (rc > currentRetry + 50) continue; // 防御异常大值
    const list = buckets.get(rc) ?? [];
    list.push(e);
    buckets.set(rc, list);
  }
  const earliestOf = (rc: number): TaskExecution | undefined => {
    const list = buckets.get(rc);
    if (!list || list.length === 0) return undefined;
    return [...list].sort(
      (a, b) =>
        new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime(),
    )[0];
  };

  // 向上：retryCount-1 … 0 连续收集
  const upLinks: RetryChainLink[] = [];
  for (let rc = currentRetry - 1; rc >= 0; rc--) {
    const found = earliestOf(rc);
    if (!found) break; // 中间档缺失 → 截断（不猜测补位）
    upLinks.unshift(toLink(found));
  }

  // 向下：retryCount+1 … 连续收集
  const downLinks: RetryChainLink[] = [];
  for (let rc = currentRetry + 1; ; rc++) {
    const found = earliestOf(rc);
    if (!found) break;
    downLinks.push(toLink(found));
    if (downLinks.length > 50) break; // 防御上限
  }

  const anchorLink = toLink({ ...(siblings.find((e) => e.id === anchor.id) ?? { id: anchor.id }), retryCount: currentRetry } as TaskExecution);
  return [...upLinks, anchorLink, ...downLinks];
}

/**
 * P2：下次重试的相对 ETA（毫秒）。优先用 PENDING 行已知的 startTime；
 * 没有 startTime 时用「创建时刻 + 链上最后一段已知重试间隔」近似。
 * 两者都取不到 → null（UI 明确说「无法估算」，不给假的精确时刻）。
 */
export function pendingRetryEtaMs(
  chain: RetryChainLink[],
  now: number = Date.now(),
): number | null {
  const idx = chain.findIndex((l) => l.status === 'pending');
  if (idx < 0) return null;
  const pending = chain[idx];
  const ts = (v: string | null | undefined): number | null => {
    if (!v) return null;
    const n = new Date(v).getTime();
    return Number.isFinite(n) ? n : null;
  };
  const start = ts(pending.startTime);
  if (start !== null && start >= now) return start - now;
  const created = ts(pending.createdAt);
  if (created === null) return null;
  // 最近一段已知间隔（前一尝试 end → 再前一尝试 start），无则拒绝估算。
  let gap: number | null = null;
  for (let i = idx - 1; i > 0; i -= 1) {
    const g = retryGapMs(chain[i - 1].endTime, chain[i].startTime);
    if (g !== null) { gap = g; break; }
  }
  if (gap === null) return null;
  return Math.max(0, created + gap - now);
}

function etaLabels(ms: number | null): { zh: string; en: string } {
  if (ms === null) return { zh: '无法估算具体时间', en: 'ETA unavailable' };
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return { zh: `约 ${sec} 秒后`, en: `in ~${sec}s` };
  const min = Math.round(sec / 60);
  if (min < 60) return { zh: `约 ${min} 分钟后`, en: `in ~${min} min` };
  const hr = Math.round(min / 60);
  return { zh: `约 ${hr} 小时后`, en: `in ~${hr} h` };
}

/** 命中链上首个 PENDING 行；同步把当前 ETA 文案推给展示层的 i18n key。 */
export function nextPendingRetryAt(
  chain: RetryChainLink[],
  now: number = Date.now(),
): RetryChainLink | null {
  const pending = chain.find((l) => l.status === 'pending') ?? null;
  const labels = etaLabels(pending ? pendingRetryEtaMs(chain, now) : null);
  i18n.addResourceBundle('zh', 'translation', { 'retryChain.eta.current': labels.zh }, true, true);
  i18n.addResourceBundle('en', 'translation', { 'retryChain.eta.current': labels.en }, true, true);
  return pending;
}
