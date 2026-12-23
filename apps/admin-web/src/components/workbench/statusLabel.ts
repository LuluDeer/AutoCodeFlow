/**
 * 工作台/路由错误的统一面向用户文案。
 *
 * 后端状态与 HTTP statusText 是英文 jargon；这里把它们收敛成静态 i18n 键，
 * 原始 message/status/stack 由调用方放进可折叠「技术详情」，既不丢诊断信息，
 * 也不让普通用户先看一屏英文异常。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
// 兼容 i18next TFunction 与测试替身：两者都能安全调用下面这些静态键。
type Translate = (...args: any[]) => any;

/** 会话/步骤状态（别名归一到同一组 i18n 文案）。 */
export function sessionStatusLabel(t: Translate, status: string): string {
  switch (status) {
    case 'pending':
    case 'queued':
      return t('workbench.session.status.pending');
    case 'running':
      return t('workbench.session.status.running');
    case 'succeeded':
    case 'completed':
      return t('workbench.session.status.succeeded');
    case 'failed':
    case 'error':
      return t('workbench.session.status.failed');
    case 'waiting_input':
      return t('workbench.session.status.waiting_input');
    // ENUM-LABEL-PARITY：后端 AgentSession.status 还有两个非 happy-path 终态
    // （agent-session.entity.ts 的 AGENT_SESSION_STATUSES 共 7 值），此前本表缺席 ⇒
    // rail / 面板 / 时间线渲染成「状态：aborted」这类裸 token。复用 agents.status.*
    // ——agent-label.ts 是该枚举的读面唯一事实源，shared 单元在已登录壳层已装载，
    // zh/en 齐备；AgentSessionsPage 同状态同文案，不再两处词表各说各话。
    case 'aborted':
      return t('agents.status.aborted');
    case 'budget_exceeded':
      return t('agents.status.budgetExceeded');
    // 会话停在「等你处置审批单」：复用审批单的待审批文案。C-12 D1 —— 该分支原先只
    // 存在于 WorkbenchSessionRail 的私有副本里，导致同一状态在 rail 与面板/时间线
    // 出现两种文案（面板侧会走下面 default 的「状态：waiting_approval」兜底）。
    case 'waiting_approval':
      return t('workbench.approval.status.pending');
    case 'cancelled':
    case 'canceled':
      return t('workbench.session.status.cancelled');
    default:
      return t('statusLabel.status.unknown', { status });
  }
}

/** 工具调用状态。 */
export function toolStatusLabel(t: Translate, status: string): string {
  switch (status) {
    case 'ok':
    case 'success':
    case 'succeeded':
    case 'completed':
      return t('workbench.tool.status.ok');
    case 'running':
    case 'pending':
      return t('workbench.tool.status.running');
    // 跨页措辞一致性（owner-status-wording）：awaiting_approval 是「工具调用已
    // 挂起、等人工审批」，不是「进行中」。此前被并进 running 分组 ⇒ 工作台把
    // 一个被闸门挡住、根本没有执行的工具显示成「进行中/Running」，与
    // AgentSessionsPage 的 agents.toolStatus.awaitingApproval（待审批/Awaiting
    // approval）互相矛盾。键必须落在 shell 单元——Workbench 属 entry 静态图，
    // 首屏只能用 shell 词条（shared 的 agents.toolStatus.awaitingApproval 会
    // 在首帧闪 raw key）。
    case 'awaiting_approval':
      return t('workbench.tool.status.awaitingApproval');
    case 'error':
    case 'failed':
      return t('workbench.tool.status.error');
    // ENUM-LABEL-PARITY：AgentToolCall.status 真实后端取值还有 denied / circuit_open /
    // timeout / in_flight（agent-tool-call.entity.ts），此前一律落 default ⇒
    // 「状态：denied」裸 token，而 statusTone 早已把这些值染成 error / warning 色，
    // 颜色说"失败"、文案却是裸英文，用户无从判断。复用 agents.toolStatus.*
    // （同 agent-label.ts 事实源、shared 单元、zh/en 齐备），与 AgentSessionsPage 同文案。
    case 'denied':
      return t('agents.toolStatus.denied');
    case 'circuit_open':
      return t('agents.toolStatus.circuitOpen');
    case 'timeout':
      return t('agents.toolStatus.timeout');
    case 'in_flight':
      return t('agents.toolStatus.inFlight');
    default:
      return t('statusLabel.status.unknown', { status });
  }
}

/**
 * 审批单终态语义（纯本地派生，只用现有 DTO 的 status / decidedBy）。
 *
 * · 创建者撤回也落库为 denied，只能靠 decidedBy=withdraw:user:<id> 区分；
 * · TTL 清扫把超时单写成 expired + decidedBy=system:approval-ttl（系统收口，
 *   不是人的处置）；后端没有独立的 unavailable 状态，这里不伪造该值。
 */
export type ApprovalOutcome =
  | 'pending'
  | 'granted'
  | 'denied'
  | 'withdrawn'
  | 'expired'
  | 'revoked'
  | 'consumed'
  | 'unknown';

export function approvalOutcome(item: { status: string; decidedBy?: string | null }): ApprovalOutcome {
  if (item.status === 'denied' && /^withdraw:user:\d+$/.test(item.decidedBy ?? '')) return 'withdrawn';
  switch (item.status) {
    case 'pending':
      return 'pending';
    case 'granted':
    case 'approved':
      return 'granted';
    case 'denied':
      return 'denied';
    case 'expired':
      return 'expired';
    case 'revoked':
      return 'revoked';
    case 'consumed':
      return 'consumed';
    default:
      return 'unknown';
  }
}

/** 回执 pill 的语义语气：拒绝=危险、过期=警示（系统收口，不是人否决）、撤回=中性。 */
export function approvalTone(outcome: ApprovalOutcome): 'success' | 'warning' | 'error' | 'default' {
  switch (outcome) {
    case 'pending':
      return 'warning';
    case 'granted':
      return 'success';
    case 'denied':
      return 'error';
    case 'expired':
      return 'warning';
    default:
      return 'default';
  }
}

/** 创建者撤回也会落库为 denied，仅后端的明确身份标记可区分这两种处置。 */
export function approvalDisplay(t: Translate, item: { status: string; decidedBy?: string | null }) {
  const outcome = approvalOutcome(item);
  const withdrawal = outcome === 'withdrawn' ? item.decidedBy?.match(/^withdraw:user:(\d+)$/) : null;
  if (withdrawal) {
    return {
      status: t('workbench.approval.status.withdrawn'),
      actor: t('workbench.approval.withdrawnBy', { id: withdrawal[1] }),
      withdrawn: true,
      outcome,
    };
  }
  // TTL 清扫写 system:approval-ttl 作为 decidedBy：系统收口不是「处置人」，不原样展示内部署名。
  const systemClosed = outcome === 'expired' && (item.decidedBy ?? '').startsWith('system:');
  return {
    status: approvalStatusLabel(t, item.status),
    actor: item.decidedBy && !systemClosed ? t('workbench.approval.decidedBy', { user: item.decidedBy }) : null,
    withdrawn: false,
    outcome,
  };
}

/** 审批单状态。 */
export function approvalStatusLabel(t: Translate, status: string): string {
  switch (status) {
    case 'pending':
      return t('workbench.approval.status.pending');
    case 'granted':
    case 'approved':
      return t('workbench.approval.status.granted');
    case 'denied':
      return t('workbench.approval.status.denied');
    case 'consumed':
      return t('workbench.approval.status.consumed');
    case 'expired':
      return t('workbench.approval.status.expired');
    case 'revoked':
      return t('workbench.approval.status.revoked');
    default:
      return t('statusLabel.status.unknown', { status });
  }
}

/** 路由错误：403/404/500/503 的 statusText 换成可读文案，其余走统一兜底。 */
export function routeErrorLabel(t: Translate, status: number | string): string {
  switch (Number(status)) {
    case 403:
      return t('statusLabel.route.403');
    case 404:
      return t('statusLabel.route.404');
    case 500:
      return t('statusLabel.route.500');
    case 503:
      return t('statusLabel.route.503');
    default:
      return t('statusLabel.route.unknown');
  }
}

/** 产物预览失败：只按已知形态归类；原始 error 由调用方收进技术详情。 */
export function artifactPreviewErrorLabel(t: Translate, error: string | null | undefined): string {
  const raw = (error ?? '').toLowerCase();
  if (raw.includes('invalid artifact url') || raw.includes('invalid url')) {
    return t('statusLabel.artifact.invalidUrl');
  }
  if (raw.includes('403') || raw.includes('forbidden')) {
    return t('statusLabel.artifact.forbidden');
  }
  if (raw.includes('404') || raw.includes('not found')) {
    return t('statusLabel.artifact.notFound');
  }
  if (raw.includes('503') || raw.includes('network') || raw.includes('fetch')) {
    return t('statusLabel.artifact.unavailable');
  }
  return t('statusLabel.artifact.failed');
}
