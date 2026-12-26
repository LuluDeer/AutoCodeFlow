/**
 * UI-8 内置中英双语词典（位于页面局部 `locales/` 目录，不改动全局 locales 文件，
 * 且天然满足 `i18n-scan.mjs` 与 `i18n-source-guard.test.ts` 双守卫）。
 */
import { useTranslation } from 'react-i18next';

import type {
  EvidencePackScopeType,
  EvidencePackStatus,
  EvidenceSectionHealth,
} from '../types';

export interface EvidencePacksCopy {
  pageTitle: string;
  pageDescription: string;
  actions: {
    create: string;
    refresh: string;
    search: string;
    reset: string;
    viewSummary: string;
    verify: string;
    seal: string;
    download: string;
    downloadJson: string;
    downloadMarkdown: string;
    copySha256: string;
    copyMarkdown: string;
    copyId: string;
    close: string;
    cancel: string;
    reverify: string;
  };
  kpi: {
    totalLabel: string;
    totalHint: string;
    sealedLabel: string;
    sealedHint: string;
    retentionLabel: string;
    retentionHint: string;
    retentionCappedHint: string;
  };
  filters: {
    scopeTypePlaceholder: string;
    scopeIdPlaceholder: string;
    statusPlaceholder: string;
    keywordPlaceholder: string;
  };
  scope: Record<EvidencePackScopeType, string>;
  status: Record<EvidencePackStatus, string>;
  sectionName: Record<keyof EvidenceSectionHealth, string>;
  columns: {
    title: string;
    scope: string;
    period: string;
    summaryCounts: string;
    sha256: string;
    status: string;
    retentionUntil: string;
    actions: string;
  };
  chips: {
    sessions: string;
    deliverables: string;
    approvals: string;
    auditEvents: string;
    truncated: string;
  };
  table: {
    empty: string;
    emptyFiltered: string;
    totalRecords: (total: number) => string;
    retentionActiveTag: string;
    retentionExpiredTag: string;
    retentionUnset: string;
    createdAtPrefix: string;
    sealedCannotResealTip: string;
    expiredCannotSealTip: string;
  };
  createModal: {
    title: string;
    submit: string;
    titleLabel: string;
    titlePlaceholder: string;
    titleRequired: string;
    scopeTypeLabel: string;
    scopeIdLabel: string;
    scopeIdPlaceholderUuid: string;
    scopeIdPlaceholderUser: string;
    scopeIdRequired: string;
    scopeIdInvalidUuid: string;
    scopeIdInvalidUser: string;
    periodLabel: string;
    periodRequired: string;
    periodTooLong: string;
    retentionDaysLabel: string;
    retentionDaysPlaceholder: string;
    retentionDaysExtra: string;
    retentionDaysRangeError: string;
    retentionNoLimit: string;
    daysUnit: (days: number) => string;
    presets: {
      last7d: string;
      last30d: string;
      last90d: string;
      last365d: string;
    };
    createdSuccess: string;
    createFailed: string;
  };
  sealModal: {
    title: string;
    confirm: string;
    warningTitle: string;
    warningDesc: string;
    packTitleLabel: string;
    scopeLabel: string;
    fingerprintLabel: string;
    currentRetentionLabel: string;
    retentionDaysLabel: string;
    retentionDaysPlaceholder: string;
    retentionDaysHint: string;
    retentionKeepExistingHint: (dateText: string, minDays: number) => string;
    retentionShortenError: (minDays: number) => string;
    previewDeadlineLabel: string;
    sealSuccess: string;
    sealFailed: string;
  };
  verifyModal: {
    title: string;
    loading: string;
    verifyFailed: string;
    passTitle: string;
    passDesc: string;
    failTitle: string;
    failDesc: string;
    expectedSha256: string;
    actualSha256: string;
    sha256Match: string;
    sizeMatch: string;
    matched: string;
    mismatched: string;
    sizeDetail: (expected: number, actual: number) => string;
    status: string;
    retentionProtection: string;
    retentionActive: string;
    retentionInactive: string;
    sealedInfo: string;
    notSealed: string;
    checkedAt: string;
  };
  drawer: {
    title: string;
    loadFailed: string;
    metadataTitle: string;
    degradedAlertTitle: (count: number) => string;
    degradedAlertDesc: string;
    healthTitle: string;
    healthOk: string;
    healthDegraded: string;
    healthAllOk: string;
    scopeSubject: string;
    unresolvedSubject: string;
    period: string;
    fingerprint: string;
    size: string;
    status: string;
    retentionUntil: string;
    createdInfo: string;
    sealedInfo: string;
    costSummary: string;
    costDetail: (usd: string, steps: number, tokensIn: number, tokensOut: number) => string;
    summaryTitle: string;
    viewRendered: string;
    viewRaw: string;
    emptySummary: string;
  };
  toast: {
    copiedSha256: string;
    copiedId: string;
    copiedMarkdown: string;
    copyFailed: string;
    downloaded: (filename: string) => string;
    downloadFailed: string;
    loadFailed: string;
  };
}

const ZH_COPY: EvidencePacksCopy = {
  pageTitle: '合规与交接证据包归档中心',
  pageDescription:
    '按数字员工、项目或平台用户及时间周期一键聚合会话、交付物、审批与审计证据，生成脱敏自包含归档包并支持 SHA-256 完整性验签与不可篡改封存。',
  actions: {
    create: '新建证据包',
    refresh: '刷新',
    search: '查询',
    reset: '重置',
    viewSummary: '查看摘要',
    verify: '验签',
    seal: '封存',
    download: '下载',
    downloadJson: '下载 JSON 证据包',
    downloadMarkdown: '下载 Markdown 摘要',
    copySha256: '复制完整 SHA-256',
    copyMarkdown: '复制 Markdown',
    copyId: '复制标识',
    close: '关闭',
    cancel: '取消',
    reverify: '重新验签',
  },
  kpi: {
    totalLabel: '总证据包',
    totalHint: '已归档的全部合规与交接证据包',
    sealedLabel: '已封存（不可篡改）',
    sealedHint: '通过 SHA-256 校验并已锁定不可修改',
    retentionLabel: '保留期内包数',
    retentionHint: '当前处于有效保留期内的受保护档案',
    retentionCappedHint: '基于最近 100 份档案统计的有效保留期数量',
  },
  filters: {
    scopeTypePlaceholder: '全部范围类型',
    scopeIdPlaceholder: '目标范围 ID（精确匹配）',
    statusPlaceholder: '全部状态',
    keywordPlaceholder: '搜索证据包标题关键词',
  },
  scope: {
    employee: '数字员工',
    project: '项目',
    user: '平台用户',
  },
  status: {
    ready: '就绪',
    sealed: '已封存',
    expired: '已过期',
  },
  sectionName: {
    scopeMetadata: '主体元数据',
    sessions: '会话记录',
    deliverables: '交付物清单',
    approvals: '审批与裁决',
    auditEvents: '审计事件',
    costSummary: '成本汇总',
  },
  columns: {
    title: '证据包标题',
    scope: '归档范围',
    period: '覆盖时间窗',
    summaryCounts: '聚合统计',
    sha256: 'SHA-256 指纹',
    status: '状态',
    retentionUntil: '保留截止日期',
    actions: '操作',
  },
  chips: {
    sessions: '会话',
    deliverables: '交付物',
    approvals: '审批',
    auditEvents: '审计',
    truncated: '已截断',
  },
  table: {
    empty: '暂无合规证据包，点击右上角「新建证据包」开始归档。',
    emptyFiltered: '当前筛选条件下未匹配到证据包。',
    totalRecords: (total) => `共 ${total} 份证据包`,
    retentionActiveTag: '保留中',
    retentionExpiredTag: '已到期',
    retentionUnset: '未设定',
    createdAtPrefix: '创建于',
    sealedCannotResealTip: '该证据包已封存锁定，不可重复封存',
    expiredCannotSealTip: '已过期的证据包不可封存',
  },
  createModal: {
    title: '新建合规与交接证据包',
    submit: '立即生成证据包',
    titleLabel: '证据包标题',
    titlePlaceholder: '例如：2026 Q1 核心研发数字员工离职交接证据包',
    titleRequired: '请输入证据包标题',
    scopeTypeLabel: '归档范围类型',
    scopeIdLabel: '目标范围 ID',
    scopeIdPlaceholderUuid: '请输入 UUID（如 00000000-0000-0000-0000-000000000001）',
    scopeIdPlaceholderUser: '请输入用户 ID（数字 / UUID）或用户名',
    scopeIdRequired: '请输入目标范围 ID',
    scopeIdInvalidUuid: '数字员工与项目范围必须为合法 UUID 格式',
    scopeIdInvalidUser: '用户标识仅支持正整数 ID、UUID 或字母数字及 . _ : @ -',
    periodLabel: '覆盖时间周期',
    periodRequired: '请选择起止时间周期',
    periodTooLong: '覆盖周期跨度不可超过 3650 天',
    retentionDaysLabel: '保留天数（可选）',
    retentionDaysPlaceholder: '如 180 或 365（留空则建包时不设保留期）',
    retentionDaysExtra: '支持 1 ~ 3650 天；也可在后续封存时统一设定或延长保留期。',
    retentionDaysRangeError: '保留天数须为 1 ~ 3650 之间的整数',
    retentionNoLimit: '暂不设定',
    daysUnit: (days) => `${days} 天`,
    presets: {
      last7d: '近 7 天',
      last30d: '近 30 天',
      last90d: '近 90 天',
      last365d: '近 1 年',
    },
    createdSuccess: '证据包已生成并完成脱敏与 SHA-256 指纹归档',
    createFailed: '生成证据包失败',
  },
  sealModal: {
    title: '封存证据包（不可篡改锁定）',
    confirm: '确认封存并锁定',
    warningTitle: '封存后不可修改，且保留期内禁止删除',
    warningDesc:
      '系统将在封存前自动重新校验 SHA-256 指纹完整性。一旦进入「已封存」状态，该证据包将被永久锁定且不可回退，也不可缩短既有保留截止日期。',
    packTitleLabel: '证据包标题',
    scopeLabel: '归档范围',
    fingerprintLabel: 'SHA-256 指纹',
    currentRetentionLabel: '当前保留截止',
    retentionDaysLabel: '封存保留天数（可选）',
    retentionDaysPlaceholder: '留空则沿用既有保留期（若未设则默认 180 天）',
    retentionDaysHint: '范围 1 ~ 3650 天；封存后在保留期满前禁止删除。',
    retentionKeepExistingHint: (dateText, minDays) =>
      `当前已有保留截止时间 ${dateText}；如需调整，天数至少需 ${minDays} 天（或留空直接沿用）。`,
    retentionShortenError: (minDays) =>
      `不可缩短既有保留期，请输入不少于 ${minDays} 天或留空沿用既有期限`,
    previewDeadlineLabel: '预计封存后保留至',
    sealSuccess: '证据包已通过完整性校验并成功封存',
    sealFailed: '封存证据包失败',
  },
  verifyModal: {
    title: 'SHA-256 完整性验签结果',
    loading: '正在重算规范化 JSON 的 SHA-256 完整性指纹…',
    verifyFailed: '完整性验签请求失败',
    passTitle: '完整性验签通过（内容未被篡改）',
    passDesc:
      '对持久化 bundle_json 重新执行规范化序列化并计算 SHA-256 与字节长度，均与入库指纹完全一致。',
    failTitle: '完整性验签失败（检测到异常或篡改）',
    failDesc:
      '当前重算的 SHA-256 指纹或规范化字节数与入库记录不一致，请立即核查数据库与存储审计链路！',
    expectedSha256: '入库指纹（Expected SHA-256）',
    actualSha256: '重算指纹（Actual SHA-256）',
    sha256Match: 'SHA-256 比对',
    sizeMatch: '规范化字节数比对',
    matched: '一致',
    mismatched: '不一致',
    sizeDetail: (expected, actual) => `入库 ${expected} bytes / 重算 ${actual} bytes`,
    status: '生命周期状态',
    retentionProtection: '保留期保护',
    retentionActive: '保留期有效',
    retentionInactive: '无有效保留期',
    sealedInfo: '封存信息',
    notSealed: '尚未封存',
    checkedAt: '本次验签时刻',
  },
  drawer: {
    title: '证据包执行摘要与详情',
    loadFailed: '加载证据包详情失败',
    metadataTitle: '档案元数据与指纹',
    degradedAlertTitle: (count) => `发现 ${count} 项子数据源采集降级（已容错归档）`,
    degradedAlertDesc:
      '打包过程中下列子表查询出现异常，系统已自动降级以保证其余证据完整落盘，审阅时请注意核实对应维度。',
    healthTitle: '子源采集健康度',
    healthOk: '正常',
    healthDegraded: '降级',
    healthAllOk: '全部 6 项子数据源采集正常，无降级记录',
    scopeSubject: '主体范围 / 名称',
    unresolvedSubject: '（未解析到主体名称）',
    period: '覆盖时间窗',
    fingerprint: 'SHA-256 完整指纹',
    size: '规范化包体大小',
    status: '状态',
    retentionUntil: '保留截止时间',
    createdInfo: '创建人 / 创建时间',
    sealedInfo: '封存人 / 封存时间',
    costSummary: '周期模型成本',
    costDetail: (usd, steps, tokensIn, tokensOut) =>
      `$${usd} USD · ${steps} 步 · Tokens ${new Intl.NumberFormat('en-US').format(tokensIn)} / ${new Intl.NumberFormat('en-US').format(tokensOut)}`,
    summaryTitle: '执行摘要（Markdown）',
    viewRendered: '排版视图',
    viewRaw: '原始 Markdown',
    emptySummary: '暂无可执行摘要内容。',
  },
  toast: {
    copiedSha256: '已复制完整 SHA-256 指纹',
    copiedId: '已复制范围标识',
    copiedMarkdown: '已复制 Markdown 摘要',
    copyFailed: '复制失败，请手动选中复制',
    downloaded: (filename) => `已开始下载 ${filename}`,
    downloadFailed: '下载证据包失败',
    loadFailed: '加载证据包列表失败',
  },
};

const EN_COPY: EvidencePacksCopy = {
  pageTitle: 'Compliance & Offboarding Evidence Packs',
  pageDescription:
    'Aggregate sessions, deliverables, approvals, and audit events by digital employee, project, or user into redacted, SHA-256 fingerprinted archive bundles with tamper-evident sealing.',
  actions: {
    create: 'New Evidence Pack',
    refresh: 'Refresh',
    search: 'Search',
    reset: 'Reset',
    viewSummary: 'Summary',
    verify: 'Verify',
    seal: 'Seal',
    download: 'Download',
    downloadJson: 'Download JSON Bundle',
    downloadMarkdown: 'Download Markdown Summary',
    copySha256: 'Copy full SHA-256',
    copyMarkdown: 'Copy Markdown',
    copyId: 'Copy Scope ID',
    close: 'Close',
    cancel: 'Cancel',
    reverify: 'Verify Again',
  },
  kpi: {
    totalLabel: 'Total Evidence Packs',
    totalHint: 'All archived compliance and handover bundles',
    sealedLabel: 'Sealed (Immutable)',
    sealedHint: 'SHA-256 verified and permanently locked against tampering',
    retentionLabel: 'Active Retention',
    retentionHint: 'Packs currently protected under an active retention window',
    retentionCappedHint: 'Active retention count sampled across the latest 100 packs',
  },
  filters: {
    scopeTypePlaceholder: 'All Scope Types',
    scopeIdPlaceholder: 'Scope ID (exact match)',
    statusPlaceholder: 'All Statuses',
    keywordPlaceholder: 'Search by pack title keyword',
  },
  scope: {
    employee: 'Digital Employee',
    project: 'Project',
    user: 'Platform User',
  },
  status: {
    ready: 'Ready',
    sealed: 'Sealed',
    expired: 'Expired',
  },
  sectionName: {
    scopeMetadata: 'Scope Metadata',
    sessions: 'Sessions',
    deliverables: 'Deliverables',
    approvals: 'Approvals',
    auditEvents: 'Audit Events',
    costSummary: 'Cost Summary',
  },
  columns: {
    title: 'Pack Title',
    scope: 'Scope',
    period: 'Coverage Window',
    summaryCounts: 'Aggregated Counts',
    sha256: 'SHA-256 Fingerprint',
    status: 'Status',
    retentionUntil: 'Retention Until',
    actions: 'Actions',
  },
  chips: {
    sessions: 'Sessions',
    deliverables: 'Deliverables',
    approvals: 'Approvals',
    auditEvents: 'Audits',
    truncated: 'Truncated',
  },
  table: {
    empty: 'No evidence packs yet. Click "New Evidence Pack" to archive your first bundle.',
    emptyFiltered: 'No evidence packs match the current filters.',
    totalRecords: (total) => `${total} evidence pack${total === 1 ? '' : 's'}`,
    retentionActiveTag: 'Active',
    retentionExpiredTag: 'Elapsed',
    retentionUnset: 'Unset',
    createdAtPrefix: 'Created',
    sealedCannotResealTip: 'Already sealed and immutable',
    expiredCannotSealTip: 'Expired packs cannot be sealed',
  },
  createModal: {
    title: 'Create Compliance Evidence Pack',
    submit: 'Generate Evidence Pack',
    titleLabel: 'Pack Title',
    titlePlaceholder: 'e.g. 2026 Q1 Employee Offboarding & Compliance Pack',
    titleRequired: 'Please enter a title for the evidence pack',
    scopeTypeLabel: 'Scope Type',
    scopeIdLabel: 'Target Scope ID',
    scopeIdPlaceholderUuid: 'Enter UUID (e.g. 00000000-0000-0000-0000-000000000001)',
    scopeIdPlaceholderUser: 'Enter user ID (integer / UUID) or username',
    scopeIdRequired: 'Please enter the target scope ID',
    scopeIdInvalidUuid: 'Employee and project scopes require a valid UUID',
    scopeIdInvalidUser:
      'User scope ID supports positive integer ID, UUID, or safe username characters (. _ : @ -)',
    periodLabel: 'Coverage Period',
    periodRequired: 'Please select a start and end date range',
    periodTooLong: 'Coverage period cannot exceed 3650 days',
    retentionDaysLabel: 'Retention Days (Optional)',
    retentionDaysPlaceholder: 'e.g. 180 or 365 (leave blank for no initial retention)',
    retentionDaysExtra: 'Allowed range: 1–3650 days. Retention can also be set or extended when sealing.',
    retentionDaysRangeError: 'Retention days must be an integer between 1 and 3650',
    retentionNoLimit: 'Unset',
    daysUnit: (days) => `${days}d`,
    presets: {
      last7d: 'Last 7d',
      last30d: 'Last 30d',
      last90d: 'Last 90d',
      last365d: 'Last 1y',
    },
    createdSuccess: 'Evidence pack generated, redacted, and fingerprinted with SHA-256',
    createFailed: 'Failed to create evidence pack',
  },
  sealModal: {
    title: 'Seal Evidence Pack (Immutable Lock)',
    confirm: 'Confirm & Seal',
    warningTitle: 'Irreversible lock — immutable & delete-protected during retention',
    warningDesc:
      'Integrity will be re-verified via SHA-256 before sealing. Once sealed, the bundle cannot be edited or reverted, and an existing retention deadline cannot be shortened.',
    packTitleLabel: 'Pack Title',
    scopeLabel: 'Scope',
    fingerprintLabel: 'SHA-256 Fingerprint',
    currentRetentionLabel: 'Current Retention',
    retentionDaysLabel: 'Retention Days (Optional)',
    retentionDaysPlaceholder: 'Leave blank to keep existing retention (or default 180d)',
    retentionDaysHint: 'Range 1–3650 days. Sealed packs cannot be deleted before retention elapses.',
    retentionKeepExistingHint: (dateText, minDays) =>
      `Existing retention deadline is ${dateText}. Enter at least ${minDays} days to extend, or leave blank to keep it.`,
    retentionShortenError: (minDays) =>
      `Cannot shorten existing retention. Enter at least ${minDays} days or leave blank.`,
    previewDeadlineLabel: 'Projected Retention Until',
    sealSuccess: 'Integrity verified and evidence pack sealed successfully',
    sealFailed: 'Failed to seal evidence pack',
  },
  verifyModal: {
    title: 'SHA-256 Integrity Verification',
    loading: 'Recomputing canonical JSON SHA-256 fingerprint…',
    verifyFailed: 'Integrity verification request failed',
    passTitle: 'Integrity Verified (No Tampering Detected)',
    passDesc:
      'Canonical JSON re-serialization matches both the stored SHA-256 digest and exact byte length.',
    failTitle: 'Integrity Check Failed (Tampering or Corruption Detected)',
    failDesc:
      'The recomputed SHA-256 digest or canonical byte size does not match the archived record. Investigate immediately.',
    expectedSha256: 'Expected SHA-256 (Archived)',
    actualSha256: 'Actual SHA-256 (Recomputed)',
    sha256Match: 'SHA-256 Comparison',
    sizeMatch: 'Canonical Size Check',
    matched: 'Match',
    mismatched: 'Mismatch',
    sizeDetail: (expected, actual) => `Expected ${expected} bytes / Actual ${actual} bytes`,
    status: 'Lifecycle Status',
    retentionProtection: 'Retention Lock',
    retentionActive: 'Retention Active',
    retentionInactive: 'Not Retained',
    sealedInfo: 'Sealed Info',
    notSealed: 'Not sealed yet',
    checkedAt: 'Verified At',
  },
  drawer: {
    title: 'Evidence Pack Executive Summary',
    loadFailed: 'Failed to load evidence pack details',
    metadataTitle: 'Archive Metadata & Fingerprint',
    degradedAlertTitle: (count) =>
      `${count} sub-source${count === 1 ? '' : 's'} degraded during collection (archived with fallback)`,
    degradedAlertDesc:
      'The following source queries failed during archiving and fell back gracefully so remaining evidence could be preserved. Review affected sections carefully.',
    healthTitle: 'Sub-source Collection Health',
    healthOk: 'OK',
    healthDegraded: 'Degraded',
    healthAllOk: 'All 6 sub-sources collected cleanly with zero degradations',
    scopeSubject: 'Scope / Subject',
    unresolvedSubject: '(Subject label unavailable)',
    period: 'Coverage Window',
    fingerprint: 'Full SHA-256 Fingerprint',
    size: 'Canonical Payload Size',
    status: 'Status',
    retentionUntil: 'Retention Until',
    createdInfo: 'Created By / At',
    sealedInfo: 'Sealed By / At',
    costSummary: 'Period Model Spend',
    costDetail: (usd, steps, tokensIn, tokensOut) =>
      `$${usd} USD · ${steps} steps · Tokens ${new Intl.NumberFormat('en-US').format(tokensIn)} / ${new Intl.NumberFormat('en-US').format(tokensOut)}`,
    summaryTitle: 'Executive Summary (Markdown)',
    viewRendered: 'Formatted',
    viewRaw: 'Raw Markdown',
    emptySummary: 'No executive summary available.',
  },
  toast: {
    copiedSha256: 'Full SHA-256 fingerprint copied',
    copiedId: 'Scope ID copied',
    copiedMarkdown: 'Markdown summary copied',
    copyFailed: 'Copy failed; please copy manually',
    downloaded: (filename) => `Downloading ${filename}`,
    downloadFailed: 'Failed to download evidence pack',
    loadFailed: 'Failed to load evidence packs',
  },
};

export function useEvidencePacksCopy(): { copy: EvidencePacksCopy; isZh: boolean } {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh');
  return {
    copy: isZh ? ZH_COPY : EN_COPY,
    isZh,
  };
}
