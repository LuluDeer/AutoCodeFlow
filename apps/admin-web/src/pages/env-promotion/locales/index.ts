/**
 * 跨环境配置晋升页面内置中英双语词典（位于页面局部 `locales/` 目录，
 * 不改动全局 `i18n/units.generated.ts`，满足 `i18n-scan` 与 `i18n-source-guard` 守卫）。
 */
import { useTranslation } from 'react-i18next';

import type {
  PromotionAssetType,
  PromotionBundleStatus,
  PromotionDependencyKind,
  PromotionEnvironment,
  PromotionItemAction,
  PromotionRiskLevel,
} from '../types';

export interface EnvPromotionCopy {
  pageTitle: string;
  pageDescription: string;
  env: Record<PromotionEnvironment, string>;
  status: Record<PromotionBundleStatus, string>;
  assetType: Record<PromotionAssetType, string>;
  risk: Record<PromotionRiskLevel, string>;
  itemAction: Record<PromotionItemAction, string>;
  dependencyKind: Record<PromotionDependencyKind, string>;
  actions: {
    createBundle: string;
    importManifest: string;
    refresh: string;
    search: string;
    reset: string;
    inspect: string;
    exportJson: string;
    submitApproval: string;
    runPreflight: string;
    approve: string;
    reject: string;
    apply: string;
    rollback: string;
    copySha256: string;
    copyId: string;
    cancel: string;
    confirm: string;
    close: string;
  };
  kpi: {
    totalLabel: string;
    totalHint: string;
    pendingLabel: string;
    pendingHint: string;
    approvedLabel: string;
    approvedHint: string;
    appliedLabel: string;
    appliedHint: (prodCount: number) => string;
  };
  filters: {
    allRoutes: string;
    sourceEnvPlaceholder: string;
    targetEnvPlaceholder: string;
    statusPlaceholder: string;
    keywordPlaceholder: string;
  };
  badges: {
    dualControl: string;
    dualControlTooltip: string;
    singleControl: string;
    integrityValid: string;
    integrityInvalid: string;
    sha256Signed: string;
    prodGuard: string;
  };
  table: {
    titleCol: string;
    routeCol: string;
    assetsCol: string;
    integrityCol: string;
    statusCol: string;
    actorsCol: string;
    actionsCol: string;
    itemsCount: (count: number) => string;
    createdBy: string;
    approvedBy: string;
    appliedBy: string;
    empty: string;
    emptyFiltered: string;
    totalRecords: (total: number) => string;
  };
  createDrawer: {
    title: string;
    subtitle: string;
    zeroSecretTitle: string;
    zeroSecretDesc: string;
    bundleTitleLabel: string;
    bundleTitlePlaceholder: string;
    bundleTitleRequired: string;
    sourceEnvLabel: string;
    targetEnvLabel: string;
    sameEnvError: string;
    assetsSectionTitle: string;
    assetsSelectedCount: (count: number) => string;
    assetsRequiredError: string;
    pickerLoading: string;
    pickerPlaceholder: (typeLabel: string) => string;
    pickerUnavailable: string;
    manualIdsToggle: string;
    manualIdsPlaceholder: string;
    manualIdsInvalidWarning: (tokens: string[]) => string;
    changeNotesLabel: string;
    changeNotesPlaceholder: string;
    dualControlLabel: string;
    dualControlHint: string;
    dualControlProdHint: string;
    submitDirectlyLabel: string;
    submitDirectlyHint: string;
    submitBtn: string;
    createdSuccess: string;
    createFailed: string;
    noEmployeeVersionsHint: string;
  };
  importModal: {
    title: string;
    subtitle: string;
    uploadTitle: string;
    uploadHint: string;
    pasteLabel: string;
    pastePlaceholder: string;
    clearJson: string;
    targetEnvOverrideLabel: string;
    targetEnvOverrideHint: string;
    envelopeMetaTitle: string;
    parseErrors: {
      empty: string;
      invalid_json: string;
      invalid_shape: string;
      invalid_hash: string;
      invalid_env: string;
    };
    previewBtn: string;
    importBtn: string;
    submitForApprovalLabel: string;
    requireDualControlLabel: string;
    previewFirstHint: string;
    integrityBlockedHint: string;
    importSuccess: string;
    previewFailed: string;
    importFailed: string;
    fileLoaded: (name: string) => string;
  };
  preflight: {
    integrityOkTitle: string;
    integrityFailTitle: string;
    integrityFailDesc: string;
    checkedAtLabel: string;
    riskTierLabel: string;
    riskReasonsTitle: string;
    summaryToCreate: string;
    summaryToUpdate: string;
    summaryUnchanged: string;
    summaryFieldDiffs: string;
    summaryMissingDeps: string;
    summaryBlockingErrors: string;
    missingDepsTitle: string;
    missingDepsEmpty: string;
    blockingTag: string;
    warningTag: string;
    requiredByLabel: string;
    itemsDiffTitle: string;
    noFieldChanges: string;
    matchedTargetLabel: string;
    newAssetLabel: string;
    fieldPathCol: string;
    changeKindCol: string;
    beforeCol: string;
    afterCol: string;
    diffAdded: string;
    diffRemoved: string;
    diffChanged: string;
  };
  detailDrawer: {
    titleFallback: string;
    loadFailed: string;
    integrityAlertValid: string;
    integrityAlertInvalid: string;
    integrityAlertInvalidDesc: string;
    metaCardTitle: string;
    bundleId: string;
    route: string;
    sha256: string;
    schemaAndSize: string;
    dualControl: string;
    changeNotes: string;
    noChangeNotes: string;
    governanceTitle: string;
    createdByAt: string;
    approvedByAt: string;
    rejectedByAt: string;
    appliedByAt: string;
    rolledBackByAt: string;
    tabManifest: string;
    tabPreflight: string;
    tabAudit: string;
    manifestSummaryStrip: (
      total: number,
      strippedSecrets: number,
      credRefs: number,
    ) => string;
    credentialRefsLabel: string;
    dependencyRefsLabel: string;
    strippedSecretsLabel: string;
    definitionPreviewLabel: string;
    preflightEmpty: string;
    preflightOverridePlaceholder: string;
    applyResultTitle: string;
    rollbackSnapshotReady: string;
    rollbackSnapshotMissing: string;
    rollbackResultTitle: string;
    noExecutionAuditYet: string;
    sodNoticeTitle: string;
    sodNoticeSelfBlocked: string;
    sodNoticeEnforced: string;
    approveModalTitle: string;
    approveCommentLabel: string;
    approveCommentPlaceholder: string;
    approveEnforceSodLabel: string;
    rejectModalTitle: string;
    rejectReasonLabel: string;
    rejectReasonPlaceholder: string;
    rejectReasonRequired: string;
    applyModalTitle: string;
    applyModalWarning: (targetEnv: string) => string;
    applyForceLabel: string;
    applyForceHint: string;
    applyCommentLabel: string;
    applyCommentPlaceholder: string;
    rollbackModalTitle: string;
    rollbackModalWarning: string;
    rollbackReasonLabel: string;
    rollbackReasonPlaceholder: string;
    terminalRejectedBanner: string;
    terminalRolledBackBanner: string;
  };
  toast: {
    loadFailed: string;
    copiedSha256: string;
    copiedId: string;
    copyFailed: string;
    exportedFile: (filename: string) => string;
    exportFailed: string;
    submittedSuccess: string;
    submitFailed: string;
    preflightSuccess: string;
    preflightFailed: string;
    approvedSuccess: string;
    approveFailed: string;
    rejectedSuccess: string;
    rejectFailed: string;
    appliedSuccess: (created: number, updated: number) => string;
    applyFailed: string;
    rolledBackSuccess: (restored: number, reverted: number) => string;
    rollbackFailed: string;
  };
}

const ZH_COPY: EnvPromotionCopy = {
  pageTitle: '跨环境配置晋升',
  pageDescription:
    '以零密文快照、SHA-256 完整性签名、结构化 Diff 预检、职责分离审批与原子回滚闭环管理 Dev → Staging → Prod 配置发布。',
  env: {
    dev: 'DEV 开发',
    staging: 'STAGING 预发',
    prod: 'PROD 生产',
  },
  status: {
    draft: '草稿',
    pending_approval: '待审批',
    approved: '已审批',
    applied: '已应用',
    rolled_back: '已回滚',
    rejected: '已拒绝',
  },
  assetType: {
    task: '自动化任务',
    sop: 'SOP 流程',
    employee_version: '数字员工版本',
    orchestration_graph: '多员工编排图',
  },
  risk: {
    low: '低风险',
    medium: '中风险',
    high: '高风险',
  },
  itemAction: {
    create: '新建',
    update: '更新',
    unchanged: '无变更',
  },
  dependencyKind: {
    credential: '凭据引用',
    task_secret: '任务密钥键',
    executor: '执行器',
    executor_group: '执行器分组',
    executor_tag: '执行器标签',
    capability: '能力插件',
    employee: '数字员工',
    sop: 'SOP 依赖',
    task: '上游任务',
  },
  actions: {
    createBundle: '新建晋升包',
    importManifest: '导入与预检清单',
    refresh: '刷新',
    search: '查询',
    reset: '重置',
    inspect: '详情与 Diff',
    exportJson: '导出 JSON',
    submitApproval: '提交审批',
    runPreflight: '执行干跑预检',
    approve: '审批通过',
    reject: '拒绝',
    apply: '应用到目标环境',
    rollback: '安全回滚',
    copySha256: '复制完整 SHA-256',
    copyId: '复制 ID',
    cancel: '取消',
    confirm: '确认',
    close: '关闭',
  },
  kpi: {
    totalLabel: '晋升包总数',
    totalHint: '全链路可审计发布记录',
    pendingLabel: '待审批',
    pendingHint: '等待管理员复核与放行',
    approvedLabel: '已审批待应用',
    approvedHint: '已通过校验，可原子落地',
    appliedLabel: '已成功应用',
    appliedHint: (prodCount) => `其中目标为 PROD 生产环境 ${prodCount} 份`,
  },
  filters: {
    allRoutes: '全部链路',
    sourceEnvPlaceholder: '源环境',
    targetEnvPlaceholder: '目标环境',
    statusPlaceholder: '生命周期状态',
    keywordPlaceholder: '搜索晋升包标题或变更说明',
  },
  badges: {
    dualControl: '双人复核',
    dualControlTooltip: '启用职责分离：禁止晋升包创建者自行审批通过',
    singleControl: '单人可批',
    integrityValid: 'SHA-256 验签通过',
    integrityInvalid: 'SHA-256 完整性异常',
    sha256Signed: 'SHA-256',
    prodGuard: 'PROD 防护',
  },
  table: {
    titleCol: '晋升包 / 变更说明',
    routeCol: '晋升链路',
    assetsCol: '资产与治理',
    integrityCol: 'SHA-256 完整性指纹',
    statusCol: '状态',
    actorsCol: '创建 / 审批 / 应用',
    actionsCol: '操作',
    itemsCount: (count) => `${count} 项资产`,
    createdBy: '创建',
    approvedBy: '审批',
    appliedBy: '应用',
    empty: '暂无跨环境配置晋升包，点击右上角「新建晋升包」或「导入与预检清单」开始。',
    emptyFiltered: '当前筛选条件下没有匹配的晋升包。',
    totalRecords: (total) => `共 ${total} 份晋升包`,
  },
  createDrawer: {
    title: '新建脱敏配置晋升包',
    subtitle: '从当前环境快照选定配置资产，自动剥离全部密钥并生成规范化 SHA-256 签名清单。',
    zeroSecretTitle: '零密钥防泄漏保证（Fail-Closed）',
    zeroSecretDesc:
      '系统在打包与签名前强制剥离 tasks.secrets、webhookSecret、加密凭据载荷等全部敏感字段，仅保留声明式 credential_ref 名称；目标环境需独立预置对应凭据，绝不跨环境搬运明文或密文。',
    bundleTitleLabel: '晋升包标题',
    bundleTitlePlaceholder: '例如：Release 2026.12 — 财务对账 SOP 与定时任务',
    bundleTitleRequired: '请输入晋升包标题（最多 160 字）',
    sourceEnvLabel: '源环境',
    targetEnvLabel: '目标环境',
    sameEnvError: '源环境与目标环境不能相同',
    assetsSectionTitle: '选择要晋升的配置资产',
    assetsSelectedCount: (count) => `已选 ${count} 项`,
    assetsRequiredError: '请至少选择 1 项要晋升的资产（任务 / SOP / 员工版本 / 编排图）',
    pickerLoading: '正在加载当前环境资产列表…',
    pickerPlaceholder: (typeLabel) => `搜索并多选${typeLabel}…`,
    pickerUnavailable: '列表加载受限，可直接在下方手工粘贴 UUID',
    manualIdsToggle: '手工补充资产 UUID（逗号或换行分隔）',
    manualIdsPlaceholder: '粘贴一个或多个 UUID，例如 11111111-1111-4111-8111-111111111111',
    manualIdsInvalidWarning: (tokens) => `已忽略非法 UUID：${tokens.slice(0, 3).join(', ')}`,
    changeNotesLabel: '变更说明 / 发布备忘',
    changeNotesPlaceholder: '说明本次跨环境发布的业务背景、影响面及验证要点（入库前自动脱敏）',
    dualControlLabel: '启用职责分离（双人复核）',
    dualControlHint: '开启后禁止创建者本人审批通过，必须由另一位管理员复核放行。',
    dualControlProdHint: '目标为 PROD 生产环境时默认自动开启职责分离护栏。',
    submitDirectlyLabel: '创建后直接提交待审批',
    submitDirectlyHint: '开启后状态直接进入 pending_approval；关闭则保存为 draft 草稿。',
    submitBtn: '生成脱敏晋升包',
    createdSuccess: '晋升包已生成并通过 SHA-256 签名',
    createFailed: '创建晋升包失败',
    noEmployeeVersionsHint: '仅展示包含已创建版本的数字员工',
  },
  importModal: {
    title: '导入与干跑预检可移植清单',
    subtitle: '上传或粘贴从上游环境导出的 JSON 晋升信封，先执行 SHA-256 验签与结构化 Diff 预检，再一键落库导入。',
    uploadTitle: '点击或拖拽导出的晋升包 JSON 文件到此处',
    uploadHint: '仅在浏览器本地读取解析，支持 GET /bundles/:id/export 导出的标准 `.json` 文件',
    pasteLabel: '或直接粘贴导出的 JSON 清单内容',
    pastePlaceholder: '{ "schemaVersion": "1.0", "contentHash": "...", "manifest": { ... } }',
    clearJson: '清空内容',
    targetEnvOverrideLabel: '目标环境口径覆盖（可选）',
    targetEnvOverrideHint: '默认沿用清单内 targetEnv，也可按当前环境覆盖评估与导入目标',
    envelopeMetaTitle: '已识别便携信封摘要',
    parseErrors: {
      empty: '请先上传或粘贴 JSON 晋升清单',
      invalid_json: 'JSON 语法错误，请检查文件内容是否完整',
      invalid_shape: '缺少有效的 manifest 或 items 数组结构',
      invalid_hash: 'contentHash 必须是 64 位十六进制 SHA-256 摘要',
      invalid_env: 'manifest.sourceEnv 或 targetEnv 必须为 dev / staging / prod',
    },
    previewBtn: 'SHA-256 验签与 Diff 预览',
    importBtn: '一键导入当前环境',
    submitForApprovalLabel: '导入后直接进入待审批（pending_approval）',
    requireDualControlLabel: '强制双人复核（职责分离）',
    previewFirstHint: '建议先点击「SHA-256 验签与 Diff 预览」核对差异与缺失依赖后再导入。',
    integrityBlockedHint: 'SHA-256 完整性验签未通过，清单可能已被篡改，已阻止导入。',
    importSuccess: '晋升清单已通过验签并导入当前环境',
    previewFailed: '导入预检失败',
    importFailed: '导入晋升包失败',
    fileLoaded: (name) => `已载入文件 ${name}`,
  },
  preflight: {
    integrityOkTitle: 'SHA-256 完整性验签通过',
    integrityFailTitle: 'SHA-256 完整性校验失败',
    integrityFailDesc: '清单内容与声明的 contentHash 不一致，请勿审批或应用此晋升包。',
    checkedAtLabel: '预检时间',
    riskTierLabel: '风险评级',
    riskReasonsTitle: '风险评估依据',
    summaryToCreate: '将新建',
    summaryToUpdate: '将更新',
    summaryUnchanged: '无变更',
    summaryFieldDiffs: '变更字段数',
    summaryMissingDeps: '缺失依赖',
    summaryBlockingErrors: '阻断性错误',
    missingDepsTitle: '缺失依赖与环境就绪告警',
    missingDepsEmpty: '未发现缺失凭据、执行器或跨资产依赖。',
    blockingTag: '阻断 Apply',
    warningTag: '告警',
    requiredByLabel: '依赖方',
    itemsDiffTitle: '资产级结构化 Diff 明细',
    noFieldChanges: '目标环境已存在且可移植字段完全一致（无字段差异）。',
    matchedTargetLabel: '匹配目标 ID',
    newAssetLabel: '目标环境无匹配，将按自然键创建',
    fieldPathCol: '字段路径',
    changeKindCol: '变更类型',
    beforeCol: '目标环境当前值',
    afterCol: '晋升包目标值',
    diffAdded: '新增',
    diffRemoved: '移除',
    diffChanged: '修改',
  },
  detailDrawer: {
    titleFallback: '晋升包详情与治理动作',
    loadFailed: '加载晋升包详情失败',
    integrityAlertValid: '实时重算 SHA-256 完整性一致，内容未被篡改',
    integrityAlertInvalid: '警告：实时 SHA-256 完整性校验未通过！',
    integrityAlertInvalidDesc: '当前存储的 bundleJson 与签名 contentHash 不符，系统将拒绝审批、导出与应用操作。',
    metaCardTitle: '包元数据与校验和',
    bundleId: '晋升包 ID',
    route: '晋升链路',
    sha256: '完整 SHA-256',
    schemaAndSize: 'Schema / 体积',
    dualControl: '复核策略',
    changeNotes: '变更说明',
    noChangeNotes: '未填写变更说明',
    governanceTitle: '审批与执行轨迹',
    createdByAt: '创建人 / 时间',
    approvedByAt: '审批人 / 时间',
    rejectedByAt: '拒绝人 / 时间',
    appliedByAt: '应用人 / 时间',
    rolledBackByAt: '回滚人 / 时间',
    tabManifest: '脱敏资产清单',
    tabPreflight: '结构化 Diff 预检',
    tabAudit: '应用与回滚审计',
    manifestSummaryStrip: (total, strippedSecrets, credRefs) =>
      `共 ${total} 项脱敏资产 · 已剥离 ${strippedSecrets} 处敏感字段 · 声明 ${credRefs} 个凭据引用`,
    credentialRefsLabel: '声明凭据引用（仅名称）',
    dependencyRefsLabel: '外部依赖引用',
    strippedSecretsLabel: '已自动剥离的敏感路径',
    definitionPreviewLabel: '查看脱敏配置定义 JSON',
    preflightEmpty: '尚未生成预检报告，点击上方「执行干跑预检」对比当前目标环境并检查缺失依赖。',
    preflightOverridePlaceholder: '目标口径（默认包目标环境）',
    applyResultTitle: '原子应用执行结果',
    rollbackSnapshotReady: '已保存应用前完整回滚快照（支持单一事务安全回滚）',
    rollbackSnapshotMissing: '无可用回滚快照',
    rollbackResultTitle: '事务回滚执行结果',
    noExecutionAuditYet: '该晋升包尚未应用，应用后将在此记录受影响资产、警告信息与回滚快照。',
    sodNoticeTitle: '职责分离护栏（Separation of Duties）',
    sodNoticeSelfBlocked:
      '您是此晋升包的创建者，且已开启双人复核（PROD 目标默认开启）。系统禁止创建者自批，请邀请另一位管理员进行审批。',
    sodNoticeEnforced:
      '此晋升包已启用双人复核策略：审批人不可与创建者相同，所有审批决定均写入不可篡改审计日志。',
    approveModalTitle: '审批通过晋升包',
    approveCommentLabel: '审批意见（可选）',
    approveCommentPlaceholder: '例如：已核对 Diff 与目标环境凭据就绪状态，准予晋升',
    approveEnforceSodLabel: '本次审批强制开启职责分离校验（禁止创建者自批）',
    rejectModalTitle: '拒绝晋升包',
    rejectReasonLabel: '拒绝原因（必填）',
    rejectReasonPlaceholder: '说明拒绝理由或需要修改的配置项',
    rejectReasonRequired: '请填写拒绝原因',
    applyModalTitle: '确认原子应用到目标环境',
    applyModalWarning: (targetEnv) =>
      `即将在单一数据库事务中向 ${targetEnv.toUpperCase()} 环境应用此晋升包并自动采集应用前回滚快照。绝不会覆盖目标环境既有密钥或密文。`,
    applyForceLabel: '忽略非阻断性风险告警继续应用（force）',
    applyForceHint: '注意：阻断性 error 级缺失依赖始终会中止应用，不会因 force 绕过。',
    applyCommentLabel: '应用备注（可选）',
    applyCommentPlaceholder: '记录本次发布窗口或变更单号',
    rollbackModalTitle: '安全回滚确认',
    rollbackModalWarning:
      '将在单一数据库事务内按应用前快照逆序恢复被更新的资产，并清理本次新建的资产，状态将转为「已回滚」。此操作不可撤销。',
    rollbackReasonLabel: '回滚原因（可选）',
    rollbackReasonPlaceholder: '例如：发布后回归验证异常，需回退至变更前基线',
    terminalRejectedBanner: '此晋升包已被拒绝，处于终态。',
    terminalRolledBackBanner: '此晋升包已完成回滚，目标环境资产已恢复至应用前快照。',
  },
  toast: {
    loadFailed: '加载跨环境晋升包列表失败',
    copiedSha256: '已复制完整 SHA-256 指纹',
    copiedId: '已复制晋升包 ID',
    copyFailed: '复制失败，请手动复制',
    exportedFile: (filename) => `已导出并下载 ${filename}`,
    exportFailed: '导出晋升清单失败',
    submittedSuccess: '已提交进入待审批状态',
    submitFailed: '提交审批失败',
    preflightSuccess: '干跑预检与结构化 Diff 已更新',
    preflightFailed: '执行干跑预检失败',
    approvedSuccess: '晋升包已审批通过',
    approveFailed: '审批通过失败',
    rejectedSuccess: '晋升包已拒绝',
    rejectFailed: '拒绝晋升包失败',
    appliedSuccess: (created, updated) =>
      `应用成功：新建 ${created} 项、更新 ${updated} 项，已保存回滚快照`,
    applyFailed: '应用晋升包失败',
    rolledBackSuccess: (restored, reverted) =>
      `回滚完成：恢复 ${restored} 项、清理新建 ${reverted} 项`,
    rollbackFailed: '回滚晋升包失败',
  },
};

const EN_COPY: EnvPromotionCopy = {
  pageTitle: 'Environment Configuration Promotion',
  pageDescription:
    'Auditable Dev → Staging → Prod promotion pipeline with zero-secret snapshots, SHA-256 verification, structural diffs, separation-of-duties approval, and transactional rollback.',
  env: {
    dev: 'DEV',
    staging: 'STAGING',
    prod: 'PROD',
  },
  status: {
    draft: 'Draft',
    pending_approval: 'Pending Approval',
    approved: 'Approved',
    applied: 'Applied',
    rolled_back: 'Rolled Back',
    rejected: 'Rejected',
  },
  assetType: {
    task: 'Tasks',
    sop: 'SOPs',
    employee_version: 'Employee Versions',
    orchestration_graph: 'Orchestration Graphs',
  },
  risk: {
    low: 'Low Risk',
    medium: 'Medium Risk',
    high: 'High Risk',
  },
  itemAction: {
    create: 'Create',
    update: 'Update',
    unchanged: 'Unchanged',
  },
  dependencyKind: {
    credential: 'Credential Ref',
    task_secret: 'Task Secret Key',
    executor: 'Executor',
    executor_group: 'Executor Group',
    executor_tag: 'Executor Tag',
    capability: 'Capability',
    employee: 'Employee',
    sop: 'SOP',
    task: 'Upstream Task',
  },
  actions: {
    createBundle: 'Create Bundle',
    importManifest: 'Import & Preflight',
    refresh: 'Refresh',
    search: 'Search',
    reset: 'Reset',
    inspect: 'Inspect & Diff',
    exportJson: 'Export JSON',
    submitApproval: 'Submit for Approval',
    runPreflight: 'Run Preflight Diff',
    approve: 'Approve',
    reject: 'Reject',
    apply: 'Apply to Target',
    rollback: 'Rollback',
    copySha256: 'Copy full SHA-256',
    copyId: 'Copy ID',
    cancel: 'Cancel',
    confirm: 'Confirm',
    close: 'Close',
  },
  kpi: {
    totalLabel: 'Total Bundles',
    totalHint: 'Auditable promotion packages',
    pendingLabel: 'Pending Approval',
    pendingHint: 'Awaiting administrator review',
    approvedLabel: 'Approved & Ready',
    approvedHint: 'Signed and ready for transactional apply',
    appliedLabel: 'Applied Releases',
    appliedHint: (prodCount) => `${prodCount} targeting PROD environment`,
  },
  filters: {
    allRoutes: 'All Pipelines',
    sourceEnvPlaceholder: 'Source Env',
    targetEnvPlaceholder: 'Target Env',
    statusPlaceholder: 'Status',
    keywordPlaceholder: 'Search bundle title or change notes',
  },
  badges: {
    dualControl: 'Dual Control',
    dualControlTooltip:
      'Separation of duties enforced: bundle creator cannot self-approve',
    singleControl: 'Single Admin',
    integrityValid: 'SHA-256 Verified',
    integrityInvalid: 'SHA-256 Mismatch',
    sha256Signed: 'SHA-256',
    prodGuard: 'PROD Guard',
  },
  table: {
    titleCol: 'Bundle / Change Notes',
    routeCol: 'Promotion Route',
    assetsCol: 'Assets & Governance',
    integrityCol: 'SHA-256 Integrity',
    statusCol: 'Status',
    actorsCol: 'Created / Approved / Applied',
    actionsCol: 'Actions',
    itemsCount: (count) => `${count} asset${count === 1 ? '' : 's'}`,
    createdBy: 'Created',
    approvedBy: 'Approved',
    appliedBy: 'Applied',
    empty:
      'No promotion bundles yet. Create a sanitized bundle or import a signed manifest to begin.',
    emptyFiltered: 'No promotion bundles match the current filters.',
    totalRecords: (total) => `${total} bundle${total === 1 ? '' : 's'} total`,
  },
  createDrawer: {
    title: 'Create Sanitized Promotion Bundle',
    subtitle:
      'Snapshot selected assets from the current environment, strip all secret material, and sign with canonical SHA-256.',
    zeroSecretTitle: 'Zero-Secret Guarantee (Fail-Closed)',
    zeroSecretDesc:
      'All task secrets, webhook secrets, and encrypted credential payloads are stripped before signing. Only declarative credential_ref names are exported — secrets never cross environments.',
    bundleTitleLabel: 'Bundle Title',
    bundleTitlePlaceholder: 'e.g. Release 2026.12 — Billing SOP & Scheduled Tasks',
    bundleTitleRequired: 'Enter a bundle title (max 160 chars)',
    sourceEnvLabel: 'Source Environment',
    targetEnvLabel: 'Target Environment',
    sameEnvError: 'Source and target environments must be different',
    assetsSectionTitle: 'Select Assets to Promote',
    assetsSelectedCount: (count) => `${count} selected`,
    assetsRequiredError:
      'Select at least 1 asset (Task, SOP, Employee Version, or Orchestration Graph)',
    pickerLoading: 'Loading available assets from current environment…',
    pickerPlaceholder: (typeLabel) => `Search and select ${typeLabel}…`,
    pickerUnavailable: 'List unavailable — paste asset UUIDs manually below',
    manualIdsToggle: 'Add Asset UUIDs Manually (comma or newline separated)',
    manualIdsPlaceholder:
      'Paste one or more UUIDs, e.g. 11111111-1111-4111-8111-111111111111',
    manualIdsInvalidWarning: (tokens) =>
      `Ignored invalid UUIDs: ${tokens.slice(0, 3).join(', ')}`,
    changeNotesLabel: 'Change Notes / Release Memo',
    changeNotesPlaceholder:
      'Describe business impact, rollout scope, and verification steps (sanitized before storage)',
    dualControlLabel: 'Require Dual Control (Separation of Duties)',
    dualControlHint:
      'Prevents the bundle creator from self-approving; a second admin must approve.',
    dualControlProdHint:
      'Automatically enabled by default whenever target environment is PROD.',
    submitDirectlyLabel: 'Submit Directly for Approval',
    submitDirectlyHint:
      'Creates bundle in pending_approval immediately instead of draft.',
    submitBtn: 'Create Signed Bundle',
    createdSuccess: 'Promotion bundle created and signed with SHA-256',
    createFailed: 'Failed to create promotion bundle',
    noEmployeeVersionsHint: 'Showing employees with at least one created version',
  },
  importModal: {
    title: 'Import & Preflight Portable Manifest',
    subtitle:
      'Upload or paste an exported JSON promotion envelope to verify SHA-256 integrity, inspect structural diffs, and import in one click.',
    uploadTitle: 'Click or drop an exported promotion bundle JSON file here',
    uploadHint:
      'Parsed locally in browser; accepts standard JSON exported via GET /bundles/:id/export',
    pasteLabel: 'Or paste exported JSON manifest directly',
    pastePlaceholder: '{ "schemaVersion": "1.0", "contentHash": "...", "manifest": { ... } }',
    clearJson: 'Clear',
    targetEnvOverrideLabel: 'Target Environment Override (Optional)',
    targetEnvOverrideHint:
      'Defaults to manifest.targetEnv; override to evaluate against a specific target tier',
    envelopeMetaTitle: 'Parsed Portable Envelope Summary',
    parseErrors: {
      empty: 'Upload or paste a JSON promotion manifest first',
      invalid_json: 'Invalid JSON syntax — check file completeness',
      invalid_shape: 'Missing valid manifest object or items array',
      invalid_hash: 'contentHash must be a 64-character hex SHA-256 digest',
      invalid_env: 'manifest.sourceEnv and targetEnv must be dev / staging / prod',
    },
    previewBtn: 'Verify SHA-256 & Preview Diff',
    importBtn: 'Import into Current Environment',
    submitForApprovalLabel: 'Submit for approval on import (pending_approval)',
    requireDualControlLabel: 'Require Dual Control (Separation of Duties)',
    previewFirstHint:
      'Run "Verify SHA-256 & Preview Diff" first to inspect field-level changes and missing dependencies.',
    integrityBlockedHint:
      'SHA-256 integrity verification failed — manifest may be tampered. Import blocked.',
    importSuccess: 'Signed manifest verified and imported into current environment',
    previewFailed: 'Failed to preview imported manifest',
    importFailed: 'Failed to import promotion bundle',
    fileLoaded: (name) => `Loaded file ${name}`,
  },
  preflight: {
    integrityOkTitle: 'SHA-256 Integrity Verified',
    integrityFailTitle: 'SHA-256 Integrity Check Failed',
    integrityFailDesc:
      'Manifest content does not match declared contentHash. Do not approve or apply this bundle.',
    checkedAtLabel: 'Checked At',
    riskTierLabel: 'Risk Tier',
    riskReasonsTitle: 'Risk Factors',
    summaryToCreate: 'To Create',
    summaryToUpdate: 'To Update',
    summaryUnchanged: 'Unchanged',
    summaryFieldDiffs: 'Field Diffs',
    summaryMissingDeps: 'Missing Deps',
    summaryBlockingErrors: 'Blocking Errors',
    missingDepsTitle: 'Missing Dependencies & Target Readiness',
    missingDepsEmpty: 'No missing credentials, executors, or cross-asset dependencies detected.',
    blockingTag: 'Blocks Apply',
    warningTag: 'Warning',
    requiredByLabel: 'Required by',
    itemsDiffTitle: 'Per-Asset Structural Diffs',
    noFieldChanges: 'Target asset matches portable definition exactly (0 field diffs).',
    matchedTargetLabel: 'Matched Target ID',
    newAssetLabel: 'No target match — will create by natural key',
    fieldPathCol: 'Field Path',
    changeKindCol: 'Change',
    beforeCol: 'Target Current',
    afterCol: 'Bundle Incoming',
    diffAdded: 'Added',
    diffRemoved: 'Removed',
    diffChanged: 'Changed',
  },
  detailDrawer: {
    titleFallback: 'Promotion Bundle Details & Actions',
    loadFailed: 'Failed to load promotion bundle details',
    integrityAlertValid: 'Live SHA-256 recomputation matches stored contentHash',
    integrityAlertInvalid: 'Warning: Live SHA-256 Integrity Verification Failed!',
    integrityAlertInvalidDesc:
      'Stored bundleJson does not match signed contentHash. Export, approval, and apply are blocked.',
    metaCardTitle: 'Bundle Metadata & Checksum',
    bundleId: 'Bundle ID',
    route: 'Promotion Route',
    sha256: 'Full SHA-256 Digest',
    schemaAndSize: 'Schema / Size',
    dualControl: 'Control Policy',
    changeNotes: 'Change Notes',
    noChangeNotes: 'No change notes provided',
    governanceTitle: 'Approval & Execution Trail',
    createdByAt: 'Created By / At',
    approvedByAt: 'Approved By / At',
    rejectedByAt: 'Rejected By / At',
    appliedByAt: 'Applied By / At',
    rolledBackByAt: 'Rolled Back By / At',
    tabManifest: 'Manifest Assets',
    tabPreflight: 'Preflight & Structural Diff',
    tabAudit: 'Apply & Rollback Audit',
    manifestSummaryStrip: (total, strippedSecrets, credRefs) =>
      `${total} sanitized asset${total === 1 ? '' : 's'} · ${strippedSecrets} secret field${strippedSecrets === 1 ? '' : 's'} stripped · ${credRefs} credential ref${credRefs === 1 ? '' : 's'}`,
    credentialRefsLabel: 'Credential Refs (Names Only)',
    dependencyRefsLabel: 'Dependency Refs',
    strippedSecretsLabel: 'Stripped Secret Paths',
    definitionPreviewLabel: 'Inspect Sanitized Definition JSON',
    preflightEmpty:
      'No preflight diff run yet. Click "Run Preflight Diff" above to compare against target assets and check missing dependencies.',
    preflightOverridePlaceholder: 'Target env override (optional)',
    applyResultTitle: 'Transactional Apply Outcome',
    rollbackSnapshotReady: 'Pre-apply rollback snapshot captured (safe transactional rollback ready)',
    rollbackSnapshotMissing: 'No rollback snapshot available',
    rollbackResultTitle: 'Transactional Rollback Outcome',
    noExecutionAuditYet:
      'Bundle has not been applied yet. Once applied, affected assets, warnings, and rollback snapshot metadata appear here.',
    sodNoticeTitle: 'Separation of Duties Policy',
    sodNoticeSelfBlocked:
      'You created this bundle and dual control is enabled (default for PROD). Creators cannot self-approve — ask another administrator to review and approve.',
    sodNoticeEnforced:
      'Dual control is active: approver must be a different administrator than the creator. All decisions are audit-logged.',
    approveModalTitle: 'Approve Promotion Bundle',
    approveCommentLabel: 'Approval Comment (Optional)',
    approveCommentPlaceholder: 'e.g. Verified structural diff and target credentials readiness',
    approveEnforceSodLabel: 'Enforce separation of duties on this approval (block self-approval)',
    rejectModalTitle: 'Reject Promotion Bundle',
    rejectReasonLabel: 'Rejection Reason (Required)',
    rejectReasonPlaceholder: 'Explain why this promotion bundle is rejected',
    rejectReasonRequired: 'Rejection reason is required',
    applyModalTitle: 'Confirm Transactional Apply',
    applyModalWarning: (targetEnv) =>
      `This will atomically apply the bundle to ${targetEnv.toUpperCase()} in a single database transaction and capture a pre-apply rollback snapshot. Existing target secrets are never overwritten.`,
    applyForceLabel: 'Force apply despite non-blocking risk warnings',
    applyForceHint:
      'Blocking error-level missing dependencies always abort apply regardless of force.',
    applyCommentLabel: 'Apply Comment (Optional)',
    applyCommentPlaceholder: 'Optional release ticket or maintenance window reference',
    rollbackModalTitle: 'Confirm Safe Rollback',
    rollbackModalWarning:
      'Restores updated assets from the pre-apply snapshot and reverts newly created assets in a single database transaction, transitioning status to Rolled Back.',
    rollbackReasonLabel: 'Rollback Reason (Optional)',
    rollbackReasonPlaceholder: 'e.g. Post-release smoke check detected regression',
    terminalRejectedBanner: 'This promotion bundle was rejected and is in a terminal state.',
    terminalRolledBackBanner:
      'This promotion bundle has been rolled back to its pre-apply snapshot.',
  },
  toast: {
    loadFailed: 'Failed to load promotion bundles',
    copiedSha256: 'Full SHA-256 digest copied',
    copiedId: 'Bundle ID copied',
    copyFailed: 'Copy failed; please copy manually',
    exportedFile: (filename) => `Exported and downloaded ${filename}`,
    exportFailed: 'Failed to export promotion bundle',
    submittedSuccess: 'Bundle submitted for approval',
    submitFailed: 'Failed to submit bundle for approval',
    preflightSuccess: 'Preflight diff report refreshed',
    preflightFailed: 'Failed to run preflight diff',
    approvedSuccess: 'Promotion bundle approved',
    approveFailed: 'Failed to approve promotion bundle',
    rejectedSuccess: 'Promotion bundle rejected',
    rejectFailed: 'Failed to reject promotion bundle',
    appliedSuccess: (created, updated) =>
      `Applied cleanly: ${created} created, ${updated} updated (rollback snapshot saved)`,
    applyFailed: 'Failed to apply promotion bundle',
    rolledBackSuccess: (restored, reverted) =>
      `Rollback complete: ${restored} restored, ${reverted} reverted`,
    rollbackFailed: 'Failed to rollback promotion bundle',
  },
};

export function useEnvPromotionCopy(): { copy: EnvPromotionCopy; isZh: boolean } {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh');
  return {
    copy: isZh ? ZH_COPY : EN_COPY,
    isZh,
  };
}
