/**
 * Empty-state interactive starter prompt gallery for the enterprise workbench.
 *
 * Organized by five engineering & operations domain pills (`Incident Triage`,
 * `SOP Authoring`, `Release & Rollout`, `Log & SQL Forensics`,
 * `Governance Audit`) with WAI-ARIA `role="tablist"` / `role="tab"` keyboard
 * arrow navigation and curated actionable prompt cards.
 */
import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AlertOutlined,
  ArrowRightOutlined,
  AuditOutlined,
  ClockCircleOutlined,
  ConsoleSqlOutlined,
  FileProtectOutlined,
  RocketOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import './workbench-delight-wave55.css';

export type StarterDomainId =
  | 'incident_triage'
  | 'sop_authoring'
  | 'release_rollout'
  | 'log_sql_forensics'
  | 'governance_audit';

export type StarterSessionKind = 'chat' | 'sop_authoring' | 'plan';
export type StarterCadence = 'once' | 'daily' | 'weekly' | 'monthly';

export interface WorkbenchStarterMetadata {
  id: string;
  domain: StarterDomainId;
  title: string;
  summary: string;
  estimatedRuntime: string;
  capabilityBadge: string;
  sessionKind: StarterSessionKind;
  cadence: StarterCadence;
}

export interface WorkbenchStarterItem extends WorkbenchStarterMetadata {
  prompt: string;
}

export interface WorkbenchStarterGalleryProps {
  /** Invoked when an operator selects a starter card. */
  onSelectStarter: (promptText: string, metadata: WorkbenchStarterMetadata) => void;
  /** Initial active domain when uncontrolled. Defaults to `'incident_triage'`. */
  defaultDomain?: StarterDomainId;
  /** Controlled active domain pill. */
  activeDomain?: StarterDomainId;
  /** Fired when active domain pill changes. */
  onDomainChange?: (domain: StarterDomainId) => void;
  /** Optional custom starter catalog overriding the built-in curated library. */
  items?: readonly WorkbenchStarterItem[];
  /** Disables card selection (e.g., while a session is starting). */
  disabled?: boolean;
  /** Compact vertical spacing for narrower workbench panels. */
  compact?: boolean;
  /** Optional custom section heading. */
  heading?: string;
  /** Optional custom section subheading. */
  subheading?: string;
  className?: string;
}

// eslint-disable-next-line react-refresh/only-export-components -- canonical domain order exported for integrators & tests
export const WORKBENCH_STARTER_DOMAINS: readonly StarterDomainId[] = [
  'incident_triage',
  'sop_authoring',
  'release_rollout',
  'log_sql_forensics',
  'governance_audit',
] as const;

interface StarterGalleryCopy {
  heading: string;
  subheading: string;
  tablistAria: string;
  useStarterCta: string;
  domainLabels: Record<StarterDomainId, string>;
  items: readonly WorkbenchStarterItem[];
}

const EN_ITEMS: readonly WorkbenchStarterItem[] = [
  {
    id: 'incident-p1-latency',
    domain: 'incident_triage',
    title: 'P1 Latency Spike Root-Cause Triage',
    summary:
      'Correlate gateway 5xx/P99 spikes across upstream traces, recent rollouts, and error budgets to produce a containment plan.',
    estimatedRuntime: '~45s',
    capabilityBadge: 'Read-only Diagnostics',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      'Investigate the recent P99 latency and 5xx error spike on our edge API gateway. Correlate traces, upstream saturation metrics, and deployments from the last 2 hours, then output a prioritized root-cause timeline and immediate containment steps.',
  },
  {
    id: 'incident-k8s-crashloop',
    domain: 'incident_triage',
    title: 'Kubernetes CrashLoopBackOff Investigation',
    summary:
      'Inspect container exit codes, OOMKill events, recent ConfigMap diffs, and restart traces to isolate pod failures safely.',
    estimatedRuntime: '~60s',
    capabilityBadge: 'Cluster Read',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      'Diagnose why production workloads entered CrashLoopBackOff. Check pod exit codes, OOMKill events, recent ConfigMap/Secret revisions, and startup probe failures; recommend a verified rollback or resource limit patch.',
  },
  {
    id: 'incident-oncall-handoff',
    domain: 'incident_triage',
    title: 'On-Call Shift Handoff & Alert Digest',
    summary:
      'Group noisy alerts from the last 12 hours by service fingerprint, separate customer impact from flapping checks, and draft a shift brief.',
    estimatedRuntime: '~30s',
    capabilityBadge: 'Alert Correlation',
    sessionKind: 'chat',
    cadence: 'daily',
    prompt:
      'Summarize all firing and resolved alerts from the past 12 hours into a structured on-call shift handoff brief. Cluster recurring fingerprints, highlight active mitigations, and list open follow-up actions with owners.',
  },
  {
    id: 'sop-prod-hotfix',
    domain: 'sop_authoring',
    title: 'Production Hotfix Runbook SOP',
    summary:
      'Author an approval-gated hotfix SOP with pre-flight health checks, canary verification gates, and automated rollback triggers.',
    estimatedRuntime: '~90s',
    capabilityBadge: 'SOP Builder',
    sessionKind: 'sop_authoring',
    cadence: 'once',
    prompt:
      'Draft a production hotfix SOP for backend microservices. Include parameterized service/tag inputs, pre-flight SLO health verification, human approval checkpoints before prod apply, post-deploy smoke tests, and deterministic rollback steps.',
  },
  {
    id: 'sop-postmortem-guardrail',
    domain: 'sop_authoring',
    title: 'Convert Postmortem into Automated Guardrail SOP',
    summary:
      'Turn recurring incident findings into a reusable verification SOP with dry-run checks and human escalation gates.',
    estimatedRuntime: '~75s',
    capabilityBadge: 'SOP Builder',
    sessionKind: 'sop_authoring',
    cadence: 'once',
    prompt:
      'Convert our recent incident postmortem into an executable verification SOP. Define dry-run validation commands, drift detection assertions, approval boundaries for mutating steps, and structured audit outputs.',
  },
  {
    id: 'sop-cert-secret-rotation',
    domain: 'sop_authoring',
    title: 'Zero-Downtime Certificate & Credential Rotation SOP',
    summary:
      'Design a scheduled rotation SOP covering expiry monitoring, dual-key overlap verification, and automated smoke checks.',
    estimatedRuntime: '~60s',
    capabilityBadge: 'Scheduled SOP',
    sessionKind: 'sop_authoring',
    cadence: 'monthly',
    prompt:
      'Author a recurring SOP for zero-downtime TLS certificate and service API credential rotation. Include pre-expiry discovery, staged secret issuance, overlap verification across active executors, and safe revocation of superseded credentials.',
  },
  {
    id: 'release-canary-gate',
    domain: 'release_rollout',
    title: 'Canary Rollout Go/No-Go Readiness Gate',
    summary:
      'Evaluate canary error deltas, latency regressions, saturation, and open release blockers to produce a Go/Hold/Rollback verdict.',
    estimatedRuntime: '~50s',
    capabilityBadge: 'Release Gate',
    sessionKind: 'plan',
    cadence: 'once',
    prompt:
      'Run a canary readiness assessment comparing the 10% canary cohort against baseline traffic. Check 5xx rate delta, P95/P99 latency shifts, memory growth, and open P1/P2 blockers, then issue a structured Go, Hold, or Rollback decision report.',
  },
  {
    id: 'release-db-migration-plan',
    domain: 'release_rollout',
    title: 'PostgreSQL Schema Migration Safety Plan',
    summary:
      'Review DDL statements for lock contention, backfill impact, and expand/contract compatibility before rollout approval.',
    estimatedRuntime: '~80s',
    capabilityBadge: 'Plan & Approval',
    sessionKind: 'plan',
    cadence: 'once',
    prompt:
      'Review the upcoming PostgreSQL schema migration for lock risk and zero-downtime compatibility. Identify blocking DDL operations, estimate backfill duration, and output a phased expand-and-contract rollout plan with rollback SQL.',
  },
  {
    id: 'release-multi-region-diff',
    domain: 'release_rollout',
    title: 'Multi-Region Release Manifest & Config Diff',
    summary:
      'Summarize merged PRs, feature flag transitions, and API schema changes between release tags for stakeholder sign-off.',
    estimatedRuntime: '~40s',
    capabilityBadge: 'Change Audit',
    sessionKind: 'chat',
    cadence: 'weekly',
    prompt:
      'Generate a multi-region release readiness manifest between the current production tag and release candidate. Highlight breaking API changes, environment flag updates, migration dependencies, and region wave order.',
  },
  {
    id: 'forensics-slow-sql',
    domain: 'log_sql_forensics',
    title: 'Slow SQL Digest & Index Regression Audit',
    summary:
      'Inspect top slow query plans, sequential scan spikes, and index bloat to recommend safe concurrent index improvements.',
    estimatedRuntime: '~55s',
    capabilityBadge: 'Read-only SQL',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      'Analyze the top 10 slowest SQL queries by total execution time over the past 24 hours. Inspect EXPLAIN plans for sequential scans, stale statistics, or lock waits, and recommend safe CREATE INDEX CONCURRENTLY or query rewrites.',
  },
  {
    id: 'forensics-log-clustering',
    domain: 'log_sql_forensics',
    title: 'Structured Error Log Fingerprint Clustering',
    summary:
      'Cluster high-volume JSON error logs by stack signature and trace ID to pinpoint first-seen regressions.',
    estimatedRuntime: '~45s',
    capabilityBadge: 'Log Forensics',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      'Cluster structured application error logs from the last 6 hours by stack trace fingerprint and error code. Report top 5 emerging signatures, first-seen timestamps, affected tenants/services, and representative trace IDs.',
  },
  {
    id: 'forensics-rate-limit-trace',
    domain: 'log_sql_forensics',
    title: 'API Rate-Limit & Retry Storm Forensics',
    summary:
      'Trace HTTP 429/503 surges across gateway quotas to separate organic traffic spikes from client retry storms.',
    estimatedRuntime: '~50s',
    capabilityBadge: 'Traffic Trace',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      'Trace recent HTTP 429 and 503 bursts in edge access logs. Distinguish legitimate traffic surges from misconfigured client retry storms, identify affected API key prefixes, and propose safe backoff and quota adjustments.',
  },
  {
    id: 'governance-approval-drift',
    domain: 'governance_audit',
    title: 'Approval Policy & High-Risk Tool Drift Review',
    summary:
      'Audit digital employee tool grants, stale exemptions, and high-risk action policies against least-privilege baselines.',
    estimatedRuntime: '~65s',
    capabilityBadge: 'Policy Audit',
    sessionKind: 'plan',
    cadence: 'weekly',
    prompt:
      'Audit all digital employee tool policies and session auto-grant exemptions from the past 30 days. Flag overly broad write/exec scopes, missing dual-approval rules, and drift from least-privilege baselines with remediation steps.',
  },
  {
    id: 'governance-finops-tokens',
    domain: 'governance_audit',
    title: 'Automation Token & Execution Cost Anomaly Report',
    summary:
      'Break down session token usage and retry overhead by workflow and model route to recommend budget guardrails.',
    estimatedRuntime: '~45s',
    capabilityBadge: 'FinOps Audit',
    sessionKind: 'chat',
    cadence: 'weekly',
    prompt:
      'Analyze automation execution costs and LLM token consumption over the past 14 days by digital employee, SOP, and model route. Flag runaway retry loops or high-cost outliers and propose per-session budget caps.',
  },
  {
    id: 'governance-compliance-pack',
    domain: 'governance_audit',
    title: 'Quarterly Execution & Access Evidence Pack',
    summary:
      'Compile an auditable summary of production approvals, credential rotations, and guardrail blocks for compliance review.',
    estimatedRuntime: '~70s',
    capabilityBadge: 'Compliance Export',
    sessionKind: 'plan',
    cadence: 'monthly',
    prompt:
      'Compile a structured quarterly governance evidence pack covering production approval records, secret rotation completion rates, guardrail intervention logs, and executor node health attestations.',
  },
];

const ZH_ITEMS: readonly WorkbenchStarterItem[] = [
  {
    id: 'incident-p1-latency',
    domain: 'incident_triage',
    title: 'P1 延迟抖动根因排查',
    summary: '关联网关 5xx/P99 峰值、链路追踪与近期发布变更，快速输出根因时间线与止血方案。',
    estimatedRuntime: '~45s',
    capabilityBadge: '只读诊断',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      '排查边缘 API 网关近期 P99 延迟飙升与 5xx 异常。关联最近 2 小时的链路追踪、上游饱和度指标与发布记录，输出按优先级排序的根因时间线及立即可执行的止血建议。',
  },
  {
    id: 'incident-k8s-crashloop',
    domain: 'incident_triage',
    title: 'Kubernetes CrashLoopBackOff 故障定位',
    summary: '检查容器退出码、OOMKill 事件与 ConfigMap 差异，定位异常工作负载并给出安全回滚建议。',
    estimatedRuntime: '~60s',
    capabilityBadge: '集群只读',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      '定位生产工作负载出现 CrashLoopBackOff 的根因。核查 Pod 退出码、OOMKill 事件、近期 ConfigMap/Secret 修订与探针失败日志，并提出已验证的回滚或资源配额调整方案。',
  },
  {
    id: 'incident-oncall-handoff',
    domain: 'incident_triage',
    title: '值班交接与告警降噪摘要',
    summary: '按服务指纹聚合近 12 小时告警风暴，区分真实业务影响与抖动监测并生成交接简报。',
    estimatedRuntime: '~30s',
    capabilityBadge: '告警聚合',
    sessionKind: 'chat',
    cadence: 'daily',
    prompt:
      '汇总过去 12 小时内触发及已恢复的所有告警，生成结构化值班交接简报。按故障指纹聚类高频告警、标注仍在生效的缓解措施，并列出待跟进事项与责任人。',
  },
  {
    id: 'sop-prod-hotfix',
    domain: 'sop_authoring',
    title: '生产热修复 SOP 编排',
    summary: '编排带审批闸门的生产热修复 SOP，内置前置健康检查、灰度验收指标与确定性回滚触发条件。',
    estimatedRuntime: '~90s',
    capabilityBadge: 'SOP 编排',
    sessionKind: 'sop_authoring',
    cadence: 'once',
    prompt:
      '为后端微服务编写一套生产环境热修复 SOP。包含服务与镜像标签参数化输入、发布前 SLO 健康核验、生产变更前人工审批闸门、冒烟验证及一键回滚步骤。',
  },
  {
    id: 'sop-postmortem-guardrail',
    domain: 'sop_authoring',
    title: '故障复盘沉淀为自动化护栏 SOP',
    summary: '将复盘改进项转化为可复用核验 SOP，支持 Dry-Run 演练与高危操作人工升级闸门。',
    estimatedRuntime: '~75s',
    capabilityBadge: 'SOP 编排',
    sessionKind: 'sop_authoring',
    cadence: 'once',
    prompt:
      '将近期故障复盘报告转化为可执行的自动化核验 SOP。明确预演检查命令、配置漂移断言、变更操作审批边界与结构化审计产物输出。',
  },
  {
    id: 'sop-cert-secret-rotation',
    domain: 'sop_authoring',
    title: '零中断证书与凭据轮换 SOP',
    summary: '设计周期性轮换 SOP，覆盖到期预警、双凭据并行期校验、冒烟回归与旧密钥安全吊销。',
    estimatedRuntime: '~60s',
    capabilityBadge: '周期 SOP',
    sessionKind: 'sop_authoring',
    cadence: 'monthly',
    prompt:
      '设计零中断 TLS 证书与服务 API 凭据定期轮换 SOP。覆盖到期前巡检、新凭据分批签发、执行器双活期连通性校验及旧凭据安全吊销闭环。',
  },
  {
    id: 'release-canary-gate',
    domain: 'release_rollout',
    title: '灰度发布 Go/No-Go 就绪评估',
    summary: '对比灰度与基线的错误率、P95/P99 延迟及阻塞单，输出放量、暂停或回滚决策报告。',
    estimatedRuntime: '~50s',
    capabilityBadge: '发布门禁',
    sessionKind: 'plan',
    cadence: 'once',
    prompt:
      '对当前 10% 灰度流量与基线版本进行发布就绪评估。核查 5xx 增幅、P95/P99 延迟变化、内存增长趋势及未关闭的 P1/P2 阻塞项，给出明确的 Go / Hold / Rollback 建议。',
  },
  {
    id: 'release-db-migration-plan',
    domain: 'release_rollout',
    title: 'PostgreSQL 表结构变更安全方案',
    summary: '审查 DDL 锁风险、历史数据回填耗时与扩展/收缩兼容性，生成分阶段审批执行计划。',
    estimatedRuntime: '~80s',
    capabilityBadge: '计划与审批',
    sessionKind: 'plan',
    cadence: 'once',
    prompt:
      '审查即将上线的 PostgreSQL Schema 变更脚本。识别可能引发表锁阻塞的 DDL、评估大表回填耗时，并输出零停机扩展/收缩分步发布计划与回滚 SQL。',
  },
  {
    id: 'release-multi-region-diff',
    domain: 'release_rollout',
    title: '多区域发布清单与配置差异汇总',
    summary: '汇总发布版本间的代码变更、特性开关切换与 API 契约差异，便于多方签核确认。',
    estimatedRuntime: '~40s',
    capabilityBadge: '变更审计',
    sessionKind: 'chat',
    cadence: 'weekly',
    prompt:
      '生成当前生产标签与候选发布版本之间的多区域发布清单。重点标出破坏性 API 变更、配置开关调整、迁移依赖与分区域灰度批次顺序。',
  },
  {
    id: 'forensics-slow-sql',
    domain: 'log_sql_forensics',
    title: '慢 SQL 摘要与索引退化取证',
    summary: '分析慢查询执行计划、全表扫描突增与索引膨胀，输出安全的并发建索引优化建议。',
    estimatedRuntime: '~55s',
    capabilityBadge: '只读 SQL',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      '分析过去 24 小时总耗时排名前 10 的慢 SQL。结合 EXPLAIN 执行计划识别全表扫描、统计信息过期或锁等待问题，给出安全的 CONCURRENTLY 索引或语句改写建议。',
  },
  {
    id: 'forensics-log-clustering',
    domain: 'log_sql_forensics',
    title: '结构化错误日志指纹聚类',
    summary: '按堆栈签名与 Trace ID 聚类高频 JSON 错误日志，快速锁定首次出现时间与回归变更。',
    estimatedRuntime: '~45s',
    capabilityBadge: '日志取证',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      '对过去 6 小时的结构化应用错误日志按堆栈指纹与错误码聚类。列出新增前 5 类异常签名、首次出现时间、受影响服务范围及代表性 Trace ID。',
  },
  {
    id: 'forensics-rate-limit-trace',
    domain: 'log_sql_forensics',
    title: 'API 限流与重试风暴追踪',
    summary: '追踪网关 429/503 突增来源，区分正常业务峰值与客户端重试风暴并建议退避策略。',
    estimatedRuntime: '~50s',
    capabilityBadge: '流量取证',
    sessionKind: 'chat',
    cadence: 'once',
    prompt:
      '追踪边缘访问日志中近期 HTTP 429 与 503 突增。区分真实业务增长与异常客户端重试风暴，定位相关 API Key 前缀并提出退避与配额调整方案。',
  },
  {
    id: 'governance-approval-drift',
    domain: 'governance_audit',
    title: '审批策略与高危工具权限漂移巡检',
    summary: '审计数字员工工具授权、会话免审范围与高危动作护栏，对照最小权限基线输出整改清单。',
    estimatedRuntime: '~65s',
    capabilityBadge: '策略审计',
    sessionKind: 'plan',
    cadence: 'weekly',
    prompt:
      '审计过去 30 天所有数字员工的工具权限配置与会话级免审记录。标记过宽的写/执行权限、缺失双人复核的高危动作与最小权限基线漂移项，并给出整改建议。',
  },
  {
    id: 'governance-finops-tokens',
    domain: 'governance_audit',
    title: '自动化 Token 与执行成本异常分析',
    summary: '按数字员工、SOP 与模型路由拆解 Token 消耗与重试开销，识别失控循环并建议预算上限。',
    estimatedRuntime: '~45s',
    capabilityBadge: 'FinOps 审计',
    sessionKind: 'chat',
    cadence: 'weekly',
    prompt:
      '分析过去 14 天各数字员工、SOP 与模型路由的自动化执行成本和 Token 消耗分布。识别异常重试循环与高耗能任务，提出单会话预算护栏配置建议。',
  },
  {
    id: 'governance-compliance-pack',
    domain: 'governance_audit',
    title: '季度执行审批与合规证据包整理',
    summary: '汇集生产审批留痕、凭据轮换达标率与护栏拦截记录，生成可审计的合规交付摘要。',
    estimatedRuntime: '~70s',
    capabilityBadge: '合规导出',
    sessionKind: 'plan',
    cadence: 'monthly',
    prompt:
      '整理季度自动化治理合规证据包，覆盖生产变更审批记录、凭据轮换完成率、安全护栏拦截统计与执行器节点健康证明摘要。',
  },
];

const EN_COPY: StarterGalleryCopy = {
  heading: 'Start an engineering or operations workflow',
  subheading: 'Pick a domain to browse curated automation templates ready to run or adapt.',
  tablistAria: 'Workflow starter domains',
  useStarterCta: 'Load into composer',
  domainLabels: {
    incident_triage: 'Incident Triage',
    sop_authoring: 'SOP Authoring',
    release_rollout: 'Release & Rollout',
    log_sql_forensics: 'Log & SQL Forensics',
    governance_audit: 'Governance Audit',
  },
  items: EN_ITEMS,
};

const ZH_COPY: StarterGalleryCopy = {
  heading: '选择工程或运维自动化场景快速开始',
  subheading: '按领域浏览精选工作台模板，点击卡片即可填充到输入框并按需调整。',
  tablistAria: '工作台启动模板领域',
  useStarterCta: '填入输入框',
  domainLabels: {
    incident_triage: '故障排查',
    sop_authoring: 'SOP 编排',
    release_rollout: '发布与灰度',
    log_sql_forensics: '日志与 SQL 取证',
    governance_audit: '治理与审计',
  },
  items: ZH_ITEMS,
};

function renderDomainIcon(domain: StarterDomainId): ReactNode {
  switch (domain) {
    case 'incident_triage':
      return <AlertOutlined aria-hidden="true" />;
    case 'sop_authoring':
      return <FileProtectOutlined aria-hidden="true" />;
    case 'release_rollout':
      return <RocketOutlined aria-hidden="true" />;
    case 'log_sql_forensics':
      return <ConsoleSqlOutlined aria-hidden="true" />;
    case 'governance_audit':
      return <AuditOutlined aria-hidden="true" />;
  }
}

export const WorkbenchStarterGallery = memo(function WorkbenchStarterGallery({
  onSelectStarter,
  defaultDomain = 'incident_triage',
  activeDomain,
  onDomainChange,
  items,
  disabled = false,
  compact = false,
  heading,
  subheading,
  className,
}: WorkbenchStarterGalleryProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.language?.toLowerCase().startsWith('zh') ?? false;
  const copy = isZh ? ZH_COPY : EN_COPY;

  const baseId = useId();
  const [uncontrolledDomain, setUncontrolledDomain] = useState<StarterDomainId>(defaultDomain);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedDomain = activeDomain ?? uncontrolledDomain;
  const catalog = items ?? copy.items;

  const domainCounts = useMemo(() => {
    const counts: Record<StarterDomainId, number> = {
      incident_triage: 0,
      sop_authoring: 0,
      release_rollout: 0,
      log_sql_forensics: 0,
      governance_audit: 0,
    };
    for (const item of catalog) {
      if (item.domain in counts) {
        counts[item.domain] += 1;
      }
    }
    return counts;
  }, [catalog]);

  const visibleItems = useMemo(
    () => catalog.filter((item) => item.domain === selectedDomain),
    [catalog, selectedDomain],
  );

  const selectDomain = useCallback(
    (next: StarterDomainId) => {
      if (activeDomain === undefined) {
        setUncontrolledDomain(next);
      }
      onDomainChange?.(next);
    },
    [activeDomain, onDomainChange],
  );

  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      const total = WORKBENCH_STARTER_DOMAINS.length;
      let nextIndex: number | null = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        nextIndex = (currentIndex + 1) % total;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        nextIndex = (currentIndex - 1 + total) % total;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = total - 1;
      }

      if (nextIndex === null) return;
      event.preventDefault();
      const nextDomain = WORKBENCH_STARTER_DOMAINS[nextIndex];
      selectDomain(nextDomain);
      tabRefs.current[nextIndex]?.focus();
    },
    [selectDomain],
  );

  const handleCardClick = useCallback(
    (item: WorkbenchStarterItem) => {
      if (disabled) return;
      setSelectedCardId(item.id);
      const metadata: WorkbenchStarterMetadata = {
        id: item.id,
        domain: item.domain,
        title: item.title,
        summary: item.summary,
        estimatedRuntime: item.estimatedRuntime,
        capabilityBadge: item.capabilityBadge,
        sessionKind: item.sessionKind,
        cadence: item.cadence,
      };
      onSelectStarter(item.prompt, metadata);
    },
    [disabled, onSelectStarter],
  );

  const activeTabId = `${baseId}-tab-${selectedDomain}`;
  const activePanelId = `${baseId}-panel-${selectedDomain}`;

  return (
    <section
      className={`acf-w55-starter-gallery${compact ? ' acf-w55-starter-gallery--compact' : ''}${
        className ? ` ${className}` : ''
      }`}
      data-testid="workbench-starter-gallery"
      aria-label={heading ?? copy.heading}
    >
      <header className="acf-w55-starter-header">
        <h2 className="acf-w55-starter-heading">{heading ?? copy.heading}</h2>
        <p className="acf-w55-starter-subheading">{subheading ?? copy.subheading}</p>
      </header>

      <div
        className="acf-w55-starter-tablist"
        role="tablist"
        aria-label={copy.tablistAria}
        data-testid="starter-domain-tablist"
      >
        {WORKBENCH_STARTER_DOMAINS.map((domain, index) => {
          const isSelected = domain === selectedDomain;
          const tabId = `${baseId}-tab-${domain}`;
          const panelId = `${baseId}-panel-${domain}`;
          return (
            <button
              key={domain}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              id={tabId}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={panelId}
              tabIndex={isSelected ? 0 : -1}
              data-testid={`starter-domain-pill-${domain}`}
              className={`acf-w55-starter-pill${isSelected ? ' acf-w55-starter-pill--active' : ''}`}
              onClick={() => selectDomain(domain)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {renderDomainIcon(domain)}
              <span>{copy.domainLabels[domain]}</span>
              <span className="acf-w55-starter-pill-count">{domainCounts[domain]}</span>
            </button>
          );
        })}
      </div>

      <div
        key={selectedDomain}
        id={activePanelId}
        role="tabpanel"
        aria-labelledby={activeTabId}
        className="acf-w55-starter-grid"
        data-testid="starter-cards-panel"
        data-domain={selectedDomain}
      >
        {visibleItems.map((item, idx) => {
          const isSelectedCard = selectedCardId === item.id;
          const staggerStyle = { '--acf-w55-i': idx } as CSSProperties;
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              style={staggerStyle}
              data-testid={`starter-card-${item.id}`}
              className={`acf-w55-starter-card${
                isSelectedCard ? ' acf-w55-starter-card--selected' : ''
              }`}
              onClick={() => handleCardClick(item)}
            >
              <div className="acf-w55-starter-card-top">
                <span className="acf-w55-starter-capability">
                  <ThunderboltOutlined aria-hidden="true" />
                  <span>{item.capabilityBadge}</span>
                </span>
                <span className="acf-w55-starter-runtime">
                  <ClockCircleOutlined aria-hidden="true" />
                  <span>{item.estimatedRuntime}</span>
                </span>
              </div>

              <div className="acf-w55-starter-card-body">
                <span className="acf-w55-starter-card-title">{item.title}</span>
                <span className="acf-w55-starter-card-summary">{item.summary}</span>
              </div>

              <div className="acf-w55-starter-card-footer">
                <span>{copy.useStarterCta}</span>
                <ArrowRightOutlined
                  className="acf-w55-starter-card-arrow"
                  aria-hidden="true"
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
});

export default WorkbenchStarterGallery;
