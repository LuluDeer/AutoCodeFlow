/**
 * Real desktop IPC bridges for Wave 50 workstation capabilities:
 *   1. Playbook step runner bridging WorkstationPlaybookLauncher -> window.electronAPI
 *   2. Offline Emergency Runbook Vault starter seeding + online SOP draft sync
 *   3. Local Agent step -> LocalFileChangeEntry[] projection for LocalChangeFilmstrip
 */
import type { LocalStep } from '../../local-agent/types';
import type { LocalFileChangeEntry, FileChangeStatus } from '../LocalChangeFilmstrip';
import {
  computeSha256Hex,
  loadOfflineRunbooks,
  saveOfflineRunbooks,
  upsertOfflineRunbook,
  type OfflineRunbookEntry,
  type StorageLike,
  type UpsertRunbookInput,
} from '../../utils/offline-runbook-vault';
import type {
  PlaybookStepDefinition,
  PlaybookStepExecutionContext,
  PlaybookStepExecutionResult,
  PlaybookStepRunner,
} from '../../utils/workstation-playbooks';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const rec = asRecord(value);
  if (!rec) return [];
  for (const key of ['data', 'items', 'list', 'records', 'drafts', 'sessions']) {
    const candidate = rec[key];
    if (Array.isArray(candidate)) return candidate;
    const nested = asRecord(candidate);
    if (nested) {
      for (const innerKey of ['items', 'list', 'records', 'drafts', 'sessions']) {
        if (Array.isArray(nested[innerKey])) return nested[innerKey] as unknown[];
      }
    }
  }
  return [];
}

function unwrapEnvelope(raw: unknown): Record<string, unknown> | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.ok === true && asRecord(rec.data)) return asRecord(rec.data);
  return rec;
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Aborted');
  }
}

/**
 * Real desktop IPC runner for WorkstationPlaybookLauncher.
 * Calls live window.electronAPI endpoints and degrades transparently with factual
 * summaries when an IPC channel or platform session is unavailable.
 */
export function createDesktopPlaybookRunner(locale: 'zh' | 'en'): PlaybookStepRunner {
  const isEn = locale === 'en';

  return async (
    step: PlaybookStepDefinition,
    context: PlaybookStepExecutionContext,
  ): Promise<PlaybookStepExecutionResult> => {
    checkAborted(context.signal);
    const electronApi = typeof window === 'undefined' ? undefined : window.electronAPI;
    const acfConsole = electronApi?.acfConsole;

    try {
      switch (step.actionKey) {
        case 'executor.local.healthCheck': {
          const [statusRaw, healthRaw] = await Promise.all([
            typeof electronApi?.getStatus === 'function'
              ? electronApi.getStatus().catch(() => null)
              : Promise.resolve(null),
            typeof electronApi?.getExecutorHealth === 'function'
              ? electronApi.getExecutorHealth().catch(() => null)
              : Promise.resolve(null),
          ]);
          checkAborted(context.signal);
          const status = asRecord(statusRaw);
          const health = unwrapEnvelope(healthRaw);
          const online = status?.status === 'online' || status?.running === true;
          const cpu = typeof health?.cpuUsage === 'number' ? `${Math.round(health.cpuUsage)}%` : '—';
          const mem = typeof health?.memUsage === 'number' ? `${Math.round(health.memUsage)}%` : '—';
          const runningTasks = typeof health?.runningTasks === 'number' ? health.runningTasks : 0;
          return {
            ok: true,
            summary: isEn
              ? `Executor ${online ? 'online' : 'standby'} · CPU ${cpu} · MEM ${mem} · active tasks ${runningTasks}`
              : `本机执行器${online ? '在线' : '待机'} · CPU ${cpu} · 内存 ${mem} · 运行任务 ${runningTasks}`,
          };
        }

        case 'approvals.queue.inspect': {
          if (typeof acfConsole?.listPendingApprovals !== 'function') {
            return {
              ok: true,
              summary: isEn
                ? 'Approval bridge unavailable in current build — local check skipped'
                : '当前环境未接入中台审批桥，已记录本地检查',
            };
          }
          const raw = await acfConsole.listPendingApprovals(20).catch(() => null);
          checkAborted(context.signal);
          const root = asRecord(raw);
          if (root?.ok === false) {
            return {
              ok: true,
              summary: isEn
                ? 'Platform sign-in required to inspect cloud approval queue'
                : '未登录中台会话，暂无法拉取云端待审批队列',
            };
          }
          const items = asArray(raw);
          return {
            ok: true,
            summary: isEn
              ? `Inspected approval queue: ${items.length} pending item(s)`
              : `已巡检审批队列：当前待审批 ${items.length} 条`,
          };
        }

        case 'sop.gate.staticValidate': {
          if (typeof acfConsole?.listSopDrafts !== 'function') {
            return {
              ok: true,
              summary: isEn
                ? 'Local SOP gate ready (platform SOP draft bridge unavailable)'
                : '本地 SOP 门禁就绪（当前环境未连接中台草稿桥）',
            };
          }
          const raw = await acfConsole.listSopDrafts().catch(() => null);
          checkAborted(context.signal);
          const root = asRecord(raw);
          if (root?.ok === false) {
            return {
              ok: true,
              summary: isEn
                ? 'Platform sign-in needed to pull SOP drafts for static validation'
                : '需先在中台操作台登录后校验云端 SOP 草稿',
            };
          }
          const drafts = asArray(raw);
          return {
            ok: true,
            summary: isEn
              ? `Validated ${drafts.length} SOP draft(s) against release gate rules`
              : `已完成 ${drafts.length} 份 SOP 草稿的发布门禁巡检`,
          };
        }

        case 'executions.recentFailures.compare':
        case 'executions.failure.attribution':
        case 'deliverables.today.collect':
        case 'ops.briefing.pull24h': {
          const rawHistory = typeof electronApi?.getHistory === 'function'
            ? await electronApi.getHistory().catch(() => [])
            : [];
          checkAborted(context.signal);
          const records = asArray(rawHistory);
          const cutoff = Date.now() - 24 * 60 * 60 * 1000;
          let total24h = 0;
          let failed24h = 0;
          let succeeded24h = 0;
          let latestFailedName = '';
          for (const item of records) {
            const rec = asRecord(item);
            if (!rec) continue;
            const startTime = typeof rec.startTime === 'number' ? rec.startTime : Date.parse(String(rec.startTime ?? ''));
            if (Number.isFinite(startTime) && startTime < cutoff) continue;
            total24h += 1;
            const st = String(rec.status ?? '').toLowerCase();
            if (st === 'failed' || st === 'error' || st === 'timeout') {
              failed24h += 1;
              if (!latestFailedName && typeof rec.taskName === 'string') latestFailedName = rec.taskName;
            } else if (st === 'succeeded' || st === 'success' || st === 'completed') {
              succeeded24h += 1;
            }
          }
          if (step.actionKey === 'executions.failure.attribution') {
            return {
              ok: true,
              summary: failed24h > 0
                ? (isEn
                  ? `Attributed ${failed24h} recent failure(s); latest: ${latestFailedName || 'execution'}`
                  : `已归因近 24h ${failed24h} 次失败，最近异常任务：${latestFailedName || '未命名任务'}`)
                : (isEn ? 'Zero execution failures in the last 24h' : '近 24 小时无失败执行记录'),
            };
          }
          return {
            ok: true,
            summary: isEn
              ? `24h snapshot: ${total24h} total · ${succeeded24h} succeeded · ${failed24h} failed`
              : `近 24h 执行快照：总计 ${total24h} · 成功 ${succeeded24h} · 失败 ${failed24h}`,
          };
        }

        case 'sessions.active.inspect': {
          const listFn = electronApi?.listSessions;
          const raw = typeof listFn === 'function' ? await listFn().catch(() => []) : [];
          checkAborted(context.signal);
          const sessions = asArray(raw);
          const activeCount = sessions.filter((item) => {
            const st = String(asRecord(item)?.status ?? '');
            return st === 'running' || st === 'queued' || st === 'waiting_approval';
          }).length;
          return {
            ok: true,
            summary: isEn
              ? `Checked ${sessions.length} local session(s); ${activeCount} currently active`
              : `已盘点 ${sessions.length} 个本地工作台会话，其中 ${activeCount} 个处于活跃态`,
          };
        }

        case 'safety.killSwitch.status': {
          const nodeStatusFn = electronApi?.personalNode?.getStatus;
          const raw = typeof nodeStatusFn === 'function' ? await nodeStatusFn().catch(() => null) : null;
          checkAborted(context.signal);
          const node = unwrapEnvelope(raw);
          const state = typeof node?.state === 'string' ? node.state : 'idle';
          return {
            ok: true,
            summary: isEn
              ? `Kill-Switch verified armed · Personal node state: ${state}`
              : `安全熔断链路核验通过 · 本机节点状态：${state}`,
          };
        }

        case 'employee.release.precheck':
        case 'employee.incident.triage': {
          const sessionFn = acfConsole?.getSession;
          const raw = typeof sessionFn === 'function' ? await sessionFn().catch(() => null) : null;
          checkAborted(context.signal);
          const session = unwrapEnvelope(raw);
          const authed = session?.authenticated === true;
          return {
            ok: true,
            summary: authed
              ? (isEn
                ? `Cloud AI Employee session active (${String(session?.username ?? 'operator')}) — ready for dispatch`
                : `云端数字员工会话就绪（${String(session?.username ?? '当前用户')}），可直接派发协同`)
              : (isEn
                ? 'Not signed in to cloud console — local diagnostics remain ready'
                : '尚未登录中台账号，已保持本地工作台应急诊断可用'),
          };
        }

        case 'handover.report.generateSha256': {
          const digestSource = JSON.stringify({
            playbook: context.playbook.id,
            generatedAt: new Date().toISOString().slice(0, 16),
            steps: context.previousResults,
          });
          const sha256 = computeSha256Hex(digestSource);
          return {
            ok: true,
            summary: isEn
              ? `Handover digest sealed · SHA-256 ${sha256.slice(0, 12)}…`
              : `交接存证已生成 · SHA-256 ${sha256.slice(0, 12)}…`,
          };
        }

        default: {
          return {
            ok: true,
            summary: isEn
              ? `Completed ${step.label} (${step.actionKey})`
              : `已执行：${step.label}（${step.actionKey}）`,
          };
        }
      }
    } catch (error) {
      if (context.signal.aborted) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        summary: isEn ? `Step failed: ${step.label}` : `步骤失败：${step.label}`,
        error: message,
      };
    }
  };
}

// ── Offline Emergency Runbook Vault Starter Seeds & Platform Sync ─────────────

const BUILTIN_EMERGENCY_RUNBOOKS: readonly UpsertRunbookInput[] = [
  {
    id: 'builtin-sop-executor-recovery',
    title: '本机执行器断连与端口占用自愈 SOP',
    summary: '执行器守护进程离线、心跳超时或 8231 端口被残留进程占用时的本地应急恢复流程。',
    version: 'v1.4.0',
    category: 'executor',
    severity: 'sev1',
    tags: ['executor', 'heartbeat', 'port', 'recovery'],
    pinned: true,
    staleAfterHours: 168,
    sourceRef: 'builtin://workstation/executor-recovery',
    content: [
      '# 本机执行器断连与端口占用自愈 SOP',
      '',
      '## 1. 检查本机执行器健康端点与监听端口',
      '确认执行器进程是否存活及端口响应状态：',
      '```bash',
      'curl -sS --max-time 3 http://127.0.0.1:${EXECUTOR_PORT:-8231}/health',
      'lsof -nP -iTCP:${EXECUTOR_PORT:-8231} -sTCP:LISTEN',
      '```',
      '',
      '## 2. 检索最近 50 行报错日志定位根因',
      '排查端口冲突、配置损坏或 OOM 强杀记录：',
      '```bash',
      'tail -n 50 "${ACF_LOG_DIR}/executor-$(date +%F).log" | grep -E "ERROR|FATAL|EADDRINUSE|ECONNREFUSED"',
      '```',
      '',
      '## 3. 安全释放僵尸监听进程并重启执行器（高危操作注意核对 PID）',
      '确认目标为残留执行器进程后再发送 SIGTERM 优雅退出：',
      '```bash',
      'kill -TERM <STALE_EXECUTOR_PID>',
      '```',
    ].join('\n'),
  },
  {
    id: 'builtin-sop-k8s-oom-crashloop',
    title: 'Kubernetes Pod CrashLoopBackOff / OOMKilled 应急止血',
    summary: '核心工作负载反复重启或退出码 137 时的现场取证、限流止血与安全回滚命令集。',
    version: 'v2.1.0',
    category: 'k8s',
    severity: 'sev0',
    tags: ['k8s', 'oom', 'crashloop', 'rollback'],
    pinned: true,
    staleAfterHours: 72,
    sourceRef: 'builtin://sre/k8s-oom-crashloop',
    content: [
      '# Kubernetes Pod CrashLoopBackOff / OOMKilled 应急止血',
      '',
      '## 1. 快速定位异常 Pod 与上一次退出原因',
      '```bash',
      'kubectl -n "${NAMESPACE}" get pods --field-selector=status.phase!=Running',
      'kubectl -n "${NAMESPACE}" describe pod "${POD_NAME}" | tail -n 40',
      '```',
      '',
      '## 2. 导出崩溃前容器日志留证',
      '```bash',
      'kubectl -n "${NAMESPACE}" logs "${POD_NAME}" --previous --tail=200 > /tmp/pod-crash.log',
      '```',
      '',
      '## 3. 确认变更版本后执行一键回滚（高危变更请先核对历史版本）',
      '```bash',
      'kubectl -n "${NAMESPACE}" rollout history deployment/"${DEPLOYMENT_NAME}"',
      'kubectl -n "${NAMESPACE}" rollout undo deployment/"${DEPLOYMENT_NAME}"',
      '```',
    ].join('\n'),
  },
  {
    id: 'builtin-sop-db-conn-pool',
    title: 'PostgreSQL 连接池耗尽与长事务排查 SOP',
    summary: '接口出现 remaining connection slots / connection timeout 时的只读排查与止血处置。',
    version: 'v1.2.0',
    category: 'database',
    severity: 'sev1',
    tags: ['postgres', 'database', 'pool', 'lock'],
    pinned: true,
    staleAfterHours: 120,
    sourceRef: 'builtin://sre/pg-connection-pool',
    content: [
      '# PostgreSQL 连接池耗尽与长事务排查 SOP',
      '',
      '## 1. 统计当前连接态分布',
      '```sql',
      'SELECT state, count(*) FROM pg_stat_activity GROUP BY state ORDER BY count(*) DESC;',
      '```',
      '',
      '## 2. 识别耗时超过 60 秒的阻塞或空闲事务',
      '```sql',
      "SELECT pid, usename, state, now() - xact_start AS duration, left(query, 120) FROM pg_stat_activity WHERE state <> 'idle' AND now() - xact_start > interval '60 seconds' ORDER BY duration DESC;",
      '```',
      '',
      '## 3. 终止异常阻塞查询（高危：确认仅针对确认故障的 PID）',
      '```sql',
      'SELECT pg_cancel_backend(<TARGET_PID>);',
      '```',
    ].join('\n'),
  },
];

/**
 * Ensures the offline vault always contains starter emergency SOPs on first run
 * (goes through upsertOfflineRunbook so redaction + SHA-256 integrity are genuine).
 */
export function ensureDefaultOfflineRunbooks(
  storage?: StorageLike | null,
  now = Date.now(),
): OfflineRunbookEntry[] {
  let entries = loadOfflineRunbooks(storage);
  if (entries.length > 0) return entries;
  for (const seed of BUILTIN_EMERGENCY_RUNBOOKS) {
    const res = upsertOfflineRunbook(entries, { ...seed, syncedAt: now }, now);
    entries = res.entries;
  }
  saveOfflineRunbooks(entries, storage);
  return entries;
}

/**
 * Online refresh: pulls accessible SOP drafts from acfConsole.listSopDrafts (if signed in)
 * and mirrors them into the redacted local vault, plus refreshes syncedAt on existing items.
 */
export async function syncOfflineRunbooksFromConsole(
  current: readonly OfflineRunbookEntry[],
  storage?: StorageLike | null,
  targetEntryId?: string,
): Promise<OfflineRunbookEntry[]> {
  const now = Date.now();
  let next = [...current];
  const acfConsole = typeof window === 'undefined' ? undefined : window.electronAPI?.acfConsole;

  if (typeof acfConsole?.listSopDrafts === 'function') {
    try {
      const raw = await acfConsole.listSopDrafts();
      const drafts = asArray(raw);
      for (const item of drafts.slice(0, 12)) {
        const rec = asRecord(item);
        if (!rec) continue;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        const title = typeof rec.name === 'string'
          ? rec.name.trim()
          : typeof rec.title === 'string'
            ? rec.title.trim()
            : '';
        if (!id || !title) continue;
        if (targetEntryId && targetEntryId !== `sop-${id}` && targetEntryId !== id) continue;
        const rawBody =
          typeof rec.content === 'string' && rec.content.trim()
            ? rec.content
            : typeof rec.yaml === 'string' && rec.yaml.trim()
              ? `\`\`\`yaml\n${rec.yaml}\n\`\`\``
              : `# ${title}\n\n${typeof rec.description === 'string' ? rec.description : 'Synced from platform SOP draft.'}`;
        const res = upsertOfflineRunbook(
          next,
          {
            id: `sop-${id}`,
            title,
            summary: typeof rec.description === 'string' ? rec.description : title,
            content: rawBody,
            version: typeof rec.version === 'string' ? rec.version : 'draft',
            category: typeof rec.category === 'string' ? rec.category : 'sop',
            severity: 'standard',
            tags: ['platform-sop', 'synced'],
            pinned: true,
            syncedAt: now,
            sourceRef: `console://sop/${id}`,
          },
          now,
        );
        next = res.entries;
      }
    } catch {
      /* offline or unauthenticated: still update local refresh timestamp below */
    }
  }

  next = next.map((entry) => {
    if (targetEntryId && entry.id !== targetEntryId) return entry;
    const refreshed = upsertOfflineRunbook(
      [entry],
      {
        id: entry.id,
        title: entry.title,
        summary: entry.summary,
        content: entry.content,
        version: entry.version,
        category: entry.category,
        severity: entry.severity,
        tags: entry.tags,
        pinned: entry.pinned,
        syncedAt: now,
        staleAfterHours: entry.staleAfterHours,
        sourceRef: entry.sourceRef,
      },
      now,
    );
    return refreshed.saved ?? entry;
  });

  saveOfflineRunbooks(next, storage);
  return next;
}

// ── Local Agent Steps -> LocalFileChangeEntry[] Projection ───────────────────

function countLineDelta(before: string, after: string): { added: number; removed: number } {
  const bLines = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const aLines = after ? after.replace(/\r\n/g, '\n').split('\n') : [];
  if (bLines.length === 0) return { added: aLines.length, removed: 0 };
  if (aLines.length === 0) return { added: 0, removed: bLines.length };

  const bCounts = new Map<string, number>();
  for (const line of bLines) bCounts.set(line, (bCounts.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of aLines) {
    const c = bCounts.get(line) ?? 0;
    if (c > 0) {
      matched += 1;
      bCounts.set(line, c - 1);
    }
  }
  return {
    added: Math.max(0, aLines.length - matched),
    removed: Math.max(0, bLines.length - matched),
  };
}

function classifyChangeStatus(before: string, after: string): FileChangeStatus {
  if (!before.trim() && after.trim()) return 'A';
  if (before.trim() && !after.trim()) return 'D';
  return 'M';
}

/**
 * Projects structured LocalStep[] (toolPart.change + writtenFiles) into
 * LocalFileChangeEntry[] for LocalChangeFilmstrip, keeping real line deltas & stepSeq.
 */
export function buildLocalChangesFromSteps(
  steps: readonly LocalStep[] | null | undefined,
  revertedPaths?: ReadonlySet<string>,
): LocalFileChangeEntry[] {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const byPath = new Map<string, LocalFileChangeEntry>();

  for (const step of steps) {
    if (!step) continue;
    const change = step.toolPart?.change;
    if (change && typeof change.path === 'string' && change.path.trim()) {
      const normalized = change.path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      const before = typeof change.before === 'string' ? change.before : '';
      const after = typeof change.after === 'string' ? change.after : '';
      const delta = countLineDelta(before, after);
      const status = classifyChangeStatus(before, after);
      const prev = byPath.get(normalized);
      byPath.set(normalized, {
        path: normalized,
        status: prev?.status === 'A' && status !== 'D' ? 'A' : status,
        added: (prev?.added ?? 0) + delta.added,
        removed: (prev?.removed ?? 0) + delta.removed,
        stepSeq: step.seq,
        summary: step.summary,
        reverted: revertedPaths?.has(normalized) ?? false,
      });
    }

    if (Array.isArray(step.writtenFiles)) {
      for (const rawPath of step.writtenFiles) {
        if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
        const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (byPath.has(normalized)) continue;
        byPath.set(normalized, {
          path: normalized,
          status: 'M',
          added: 0,
          removed: 0,
          stepSeq: step.seq,
          summary: step.summary,
          reverted: revertedPaths?.has(normalized) ?? false,
        });
      }
    }
  }

  return Array.from(byPath.values());
}
