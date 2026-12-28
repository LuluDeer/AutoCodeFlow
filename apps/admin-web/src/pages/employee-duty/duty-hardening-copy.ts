/**
 * 值守职责加固、重叠预警与效能总览的双语文案字典。
 *
 * 自包含随 `useTranslation().i18n` 切换中英文，不改动全局 `locales/*` 或
 * `i18n/units.generated.ts`，确保 `i18n-source-guard` 零未登记键。
 */
import { useTranslation } from 'react-i18next';
import type { DutyEffectivenessKpiStatus, DutyPrecheckKind } from './types';

export type DutyLang = 'zh' | 'en';

export interface DutyHardeningCopy {
  scorecardTitle: string;
  scorecardSubtitle: string;
  windowLabel: (days: number) => string;
  metricPatrolRounds: string;
  metricPatrolSub: (actionable: number, noop: number) => string;
  metricActionableRate: string;
  metricActionableHint: string;
  metricStepdownAlerts: string;
  metricStepdownSub: (maxNoop: number) => string;
  metricDuplicateRisk: string;
  metricDuplicateZero: string;
  metricDuplicateWarn: (count: number) => string;
  stepdownBannerTitle: (count: number) => string;
  stepdownBannerDesc: string;
  stepdownResetBtn: string;
  stepdownEditBtn: string;
  stepdownResetSuccess: string;
  colHardening: string;
  badgeWorkItemsCap: (limit: number) => string;
  badgeReadonlyCap: string;
  badgeQuietReply: string;
  badgePrecheckHttp: string;
  badgePrecheckBacklog: string;
  badgeDupRisk: (count: number) => string;
  badgeNoopCount: (count: number, threshold: number) => string;
  kpiStatusLabels: Record<DutyEffectivenessKpiStatus, string>;
  formSectionTitle: string;
  formMaxWorkItems: string;
  formMaxWorkItemsTip: string;
  formQuietReply: string;
  formQuietReplyTip: string;
  formNoopThreshold: string;
  formNoopThresholdTip: string;
  formResetNoop: string;
  formResetNoopTip: (current: number) => string;
  formPrecheckKind: string;
  formPrecheckKindTip: string;
  formPrecheckNone: string;
  formPrecheckKinds: Record<DutyPrecheckKind, string>;
  formPrecheckUrl: string;
  formPrecheckUrlPlaceholder: string;
  formPrecheckUrlInvalid: string;
  formPrecheckTimeout: string;
  formPrecheckMaxBacklog: string;
  formPrecheckMaxBacklogTip: string;
  checkOverlapBtn: string;
  overlapChecking: string;
  overlapClearTitle: string;
  overlapClearDesc: (thresholdPct: number) => string;
  overlapWarnTitle: (count: number) => string;
  overlapWarnAdvisory: string;
  overlapScoreLabel: (pct: number) => string;
  overlapScopeMatch: string;
  overlapDisabledTag: string;
  overlapKeywordsLabel: string;
  overlapJaccardMeta: (tokenPct: number, bigramPct: number) => string;
  overlapFailed: string;
}

const DUTY_HARDENING_COPY: Record<DutyLang, DutyHardeningCopy> = {
  zh: {
    scorecardTitle: '值守效能总览',
    scorecardSubtitle: '实时追踪巡检有效产出、连续无发现降级预警与职责重叠风险',
    windowLabel: (days) => `近 ${days} 天`,
    metricPatrolRounds: '巡检轮次',
    metricPatrolSub: (actionable, noop) => `有效 ${actionable} · 无发现 ${noop}`,
    metricActionableRate: '有效产出率',
    metricActionableHint: '有效命中并产出动作的巡检占比',
    metricStepdownAlerts: '连续无发现降级预警',
    metricStepdownSub: (maxNoop) => `最长连续无发现 ${maxNoop} 轮`,
    metricDuplicateRisk: '职责重复风险',
    metricDuplicateZero: '无重叠风险',
    metricDuplicateWarn: (count) => `${count} 组重叠风险`,
    stepdownBannerTitle: (count) => `有 ${count} 项值守职责达到连续无发现降级阈值`,
    stepdownBannerDesc: '建议适当拉长巡检周期、补充零 Token 预检门控，或确认范围仍需监控后清零计数。',
    stepdownResetBtn: '清零无发现计数',
    stepdownEditBtn: '调整策略',
    stepdownResetSuccess: '已清零连续无发现计数',
    colHardening: '加固与效能',
    badgeWorkItemsCap: (limit) => `单轮≤${limit}项`,
    badgeReadonlyCap: '只读巡检(0)',
    badgeQuietReply: '静默 NO_REPLY',
    badgePrecheckHttp: '预检:HTTP健康',
    badgePrecheckBacklog: '预检:积压阈值',
    badgeDupRisk: (count) => `重叠风险×${count}`,
    badgeNoopCount: (count, threshold) => `连续无发现 ${count}/${threshold}`,
    kpiStatusLabels: {
      healthy: '健康',
      noisy: '低效噪声',
      stepdown_recommended: '建议降频',
      idle: '尚未运行',
    },
    formSectionTitle: '巡检加固与零 Token 预检',
    formMaxWorkItems: '单轮最多建工作项数',
    formMaxWorkItemsTip: '每轮巡检允许创建的工作项上限（0 = 只读巡检，不建新项，默认 3）',
    formQuietReply: '无发现静默收口（NO_REPLY）',
    formQuietReplyTip: '巡检未发现异常时仅写入静默标记，不向频道发送空扰动消息',
    formNoopThreshold: '连续无发现降级阈值',
    formNoopThresholdTip: '连续 N 轮无发现后触发降频提醒（0 = 关闭该检测，默认 10）',
    formResetNoop: '保存时清零连续无发现计数',
    formResetNoopTip: (current) => `当前已连续 ${current} 轮无发现；勾选后将在本次保存时重置为 0`,
    formPrecheckKind: '零 Token 预检门控（可选）',
    formPrecheckKindTip: '唤起执行器前先跑零成本确定性预检；命中静默条件则直接放行，不消耗模型 Token',
    formPrecheckNone: '不启用预检',
    formPrecheckKinds: {
      http_health: 'HTTP 健康探测（http_health）',
      backlog_threshold: '积压数量阈值（backlog_threshold）',
    },
    formPrecheckUrl: '健康探测 URL（HTTP/HTTPS）',
    formPrecheckUrlPlaceholder: 'https://status.example.com/healthz',
    formPrecheckUrlInvalid: '请输入合法的 http:// 或 https:// 地址',
    formPrecheckTimeout: '探测超时（毫秒）',
    formPrecheckMaxBacklog: '允许最大积压数',
    formPrecheckMaxBacklogTip: '当前未关闭工作项数 <= 该阈值时零 Token 放行（默认 0）',
    checkOverlapBtn: '检测职责重叠',
    overlapChecking: '正在检测职责重叠...',
    overlapClearTitle: '未检测到职责重叠风险',
    overlapClearDesc: (thresholdPct) => `与现有启用的值守职责相似度均低于 ${thresholdPct}% 阈值。`,
    overlapWarnTitle: (count) => `检测到 ${count} 项潜在职责重叠预警`,
    overlapWarnAdvisory: '仅预警提示，不拦截有意设置的冗余双活值守。',
    overlapScoreLabel: (pct) => `相似度 ${pct}%`,
    overlapScopeMatch: '范围重叠',
    overlapDisabledTag: '已停用',
    overlapKeywordsLabel: '重合关键词',
    overlapJaccardMeta: (tokenPct, bigramPct) => `词集 ${tokenPct}% · 二元组 ${bigramPct}%`,
    overlapFailed: '职责重叠检测失败',
  },
  en: {
    scorecardTitle: 'Duty Effectiveness Scorecard',
    scorecardSubtitle: 'Track patrol signal-to-noise ratio, consecutive no-op stepdown alerts & overlap risks',
    windowLabel: (days) => `Last ${days}d`,
    metricPatrolRounds: 'Patrol Rounds',
    metricPatrolSub: (actionable, noop) => `${actionable} actionable · ${noop} no-op`,
    metricActionableRate: 'Actionable Rate',
    metricActionableHint: 'Share of succeeded rounds producing real findings',
    metricStepdownAlerts: 'Stepdown Alerts',
    metricStepdownSub: (maxNoop) => `Peak consecutive no-ops: ${maxNoop}`,
    metricDuplicateRisk: 'Duplicate Risk',
    metricDuplicateZero: 'No overlap risk',
    metricDuplicateWarn: (count) => `${count} overlap pair(s)`,
    stepdownBannerTitle: (count) =>
      `${count} duty charter(s) reached the consecutive no-op stepdown threshold`,
    stepdownBannerDesc:
      'Consider increasing the patrol interval, adding a zero-token precheck gate, or resetting the counter if monitoring is still needed.',
    stepdownResetBtn: 'Reset No-op Counter',
    stepdownEditBtn: 'Tune Charter',
    stepdownResetSuccess: 'Consecutive no-op counter reset',
    colHardening: 'Hardening & KPI',
    badgeWorkItemsCap: (limit) => `Cap≤${limit}/round`,
    badgeReadonlyCap: 'Read-only (0)',
    badgeQuietReply: 'Quiet NO_REPLY',
    badgePrecheckHttp: 'Precheck: HTTP',
    badgePrecheckBacklog: 'Precheck: Backlog',
    badgeDupRisk: (count) => `Overlap×${count}`,
    badgeNoopCount: (count, threshold) => `No-op ${count}/${threshold}`,
    kpiStatusLabels: {
      healthy: 'Healthy',
      noisy: 'Noisy',
      stepdown_recommended: 'Stepdown',
      idle: 'Idle',
    },
    formSectionTitle: 'Hardening & Zero-Token Precheck',
    formMaxWorkItems: 'Max Work Items / Round',
    formMaxWorkItemsTip: 'Per-round work-item ceiling (0 = read-only patrol, default 3)',
    formQuietReply: 'Quiet Reply on No Findings (NO_REPLY)',
    formQuietReplyTip: 'Record silent NO_REPLY marker instead of sending empty channel noise when nothing matches',
    formNoopThreshold: 'Consecutive No-op Stepdown Threshold',
    formNoopThresholdTip: 'Recommend cadence stepdown after N consecutive no-op rounds (0 = disabled, default 10)',
    formResetNoop: 'Reset consecutive no-op counter on save',
    formResetNoopTip: (current) =>
      `Currently at ${current} consecutive no-op round(s); check to reset back to 0 on save`,
    formPrecheckKind: 'Zero-Token Precheck Gate (Optional)',
    formPrecheckKindTip:
      'Deterministic check before invoking LLM/actions; skips silently at zero token cost when healthy',
    formPrecheckNone: 'Disabled',
    formPrecheckKinds: {
      http_health: 'HTTP Health Probe (http_health)',
      backlog_threshold: 'Backlog Threshold (backlog_threshold)',
    },
    formPrecheckUrl: 'Health Probe URL (HTTP/HTTPS)',
    formPrecheckUrlPlaceholder: 'https://status.example.com/healthz',
    formPrecheckUrlInvalid: 'Enter a valid http:// or https:// URL',
    formPrecheckTimeout: 'Probe Timeout (ms)',
    formPrecheckMaxBacklog: 'Max Allowed Backlog',
    formPrecheckMaxBacklogTip: 'Skip at zero token cost while open backlog <= threshold (default 0)',
    checkOverlapBtn: 'Check Overlap',
    overlapChecking: 'Checking charter overlap...',
    overlapClearTitle: 'No Charter Overlap Detected',
    overlapClearDesc: (thresholdPct) =>
      `All active charters scored below the ${thresholdPct}% similarity threshold.`,
    overlapWarnTitle: (count) => `${count} Potential Charter Overlap Warning(s)`,
    overlapWarnAdvisory: 'Advisory warning only — intentional redundancy is not blocked.',
    overlapScoreLabel: (pct) => `Score ${pct}%`,
    overlapScopeMatch: 'Scope overlap',
    overlapDisabledTag: 'Disabled',
    overlapKeywordsLabel: 'Matched keywords',
    overlapJaccardMeta: (tokenPct, bigramPct) => `Token ${tokenPct}% · Bigram ${bigramPct}%`,
    overlapFailed: 'Failed to check duty overlap',
  },
};

export function resolveDutyLang(language?: string): DutyLang {
  return language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

export function useDutyHardeningCopy(): DutyHardeningCopy {
  const { i18n } = useTranslation();
  return DUTY_HARDENING_COPY[resolveDutyLang(i18n.resolvedLanguage ?? i18n.language)];
}
