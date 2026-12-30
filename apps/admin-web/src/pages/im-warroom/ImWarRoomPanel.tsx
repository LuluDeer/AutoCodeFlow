// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2858 > 900、ImWarRoomPanel@L649 函数体 2356 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import './im-warroom.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Drawer,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AuditOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  KeyOutlined,
  LockOutlined,
  MessageOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SecurityScanOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createImWarRoomBinding,
  deleteImWarRoomBinding,
  listImWarRoomBindings,
  listImWarRoomCardActions,
  previewImWarRoomCard,
  simulateImWarRoomBuffer,
  updateImWarRoomBinding,
  verifyImWarRoomCardDecision,
} from '../../api/imWarRoom';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import { copyText } from '../../utils/clipboard';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { isCanceledRequest, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatDurationShort } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  IM_WARROOM_CARD_DECISIONS,
  IM_WARROOM_DEFAULT_CARD_TTL_SEC,
  IM_WARROOM_DEFAULT_DEBOUNCE_MS,
  IM_WARROOM_DEFAULT_LIST_LIMIT,
  IM_WARROOM_DEFAULT_MAX_BATCH,
  IM_WARROOM_MAX_BATCH_LIMIT,
  IM_WARROOM_MAX_CARD_TTL_SEC,
  IM_WARROOM_MAX_DEBOUNCE_MS,
  IM_WARROOM_MIN_CARD_TTL_SEC,
  IM_WARROOM_MIN_DEBOUNCE_MS,
  IM_WARROOM_MIN_MAX_BATCH,
  IM_WARROOM_PLATFORMS,
  IM_WARROOM_RISK_LEVELS,
  buildMaxBatchBurstPreset,
  buildNoisyIncidentBurstPreset,
  hasUntrustedImChannelFence,
  isUuidLike,
  parseBurstMessagesInput,
  shortHexHash,
  tamperHexSignature,
  type CreateImWarRoomBindingPayload,
  type ImWarRoomBindingView,
  type ImWarRoomCardActionView,
  type ImWarRoomCardDecision,
  type ImWarRoomCardDecisionFilter,
  type ImWarRoomCardFormat,
  type ImWarRoomEnabledFilter,
  type ImWarRoomFlushReason,
  type ImWarRoomPanelProps,
  type ImWarRoomPlatform,
  type ImWarRoomPlatformFilter,
  type ImWarRoomRiskLevel,
  type ImWarRoomSubmittableDecision,
  type ImWarRoomTabKey,
  type ImWarRoomVerifyFailureReason,
  type PreviewImWarRoomCardResponse,
  type SimulateImWarRoomBufferResponse,
  type UpdateImWarRoomBindingPayload,
  type VerifyImWarRoomCardDecisionResponse,
} from './imWarRoomTypes';

const { Text } = Typography;

const PLATFORM_FILTERS: ReadonlyArray<ImWarRoomPlatformFilter> = [
  'all',
  ...IM_WARROOM_PLATFORMS,
];

const DECISION_FILTERS: ReadonlyArray<ImWarRoomCardDecisionFilter> = [
  'all',
  ...IM_WARROOM_CARD_DECISIONS,
];

const PLATFORM_TAG_COLOR: Record<ImWarRoomPlatform, string> = {
  slack: 'purple',
  lark: 'blue',
  feishu: 'geekblue',
  dingtalk: 'cyan',
  wecom: 'green',
  generic: 'default',
};

const RISK_TAG_COLOR: Record<ImWarRoomRiskLevel, string> = {
  low: 'success',
  medium: 'blue',
  high: 'warning',
  critical: 'error',
};

const DECISION_TAG_COLOR: Record<ImWarRoomCardDecision, string> = {
  pending: 'processing',
  approved: 'success',
  rejected: 'error',
  expired: 'default',
};

const FLUSH_REASON_TAG_COLOR: Record<ImWarRoomFlushReason, string> = {
  debounce_elapsed: 'blue',
  max_batch_reached: 'orange',
};

const COPY = {
  zh: {
    panelTitle: 'IM 作战室频道缓冲与交互式审批卡',
    panelSubtitle:
      '治理 IM 作战室频道绑定、突发消息防抖关联与脱敏围栏预演，并生成带 HMAC-SHA256 防重放签名的交互式审批卡',
    readOnlyBadge: '只读模式',
    adminBadge: '管理员可写',
    adminOnlyTip: '该写操作仅限管理员执行',
    refreshBtn: '刷新',
    newBindingBtn: '新建频道绑定',
    closeBtn: '关闭',
    cancelBtn: '取消',
    saveBtn: '保存',
    createBtn: '创建',
    copyBtn: '复制',
    copiedToast: '已复制到剪贴板',
    copyFailedToast: '复制失败，请手动复制',

    tabBindings: '频道绑定目录',
    tabCards: '审批卡构建与 HMAC 预览',
    tabLedger: '审批卡动作台账 (ADMIN)',

    allLabel: '全部',
    enabledLabel: '已启用',
    disabledLabel: '已停用',
    statusFilterAll: '状态: 全部',
    platformLabels: {
      slack: 'Slack',
      lark: 'Lark',
      feishu: '飞书 (Feishu)',
      dingtalk: '钉钉 (DingTalk)',
      wecom: '企业微信 (WeCom)',
      generic: '通用 (Generic)',
    } as Record<ImWarRoomPlatform, string>,
    riskLabels: {
      low: '低风险',
      medium: '中风险',
      high: '高风险',
      critical: '严重风险',
    } as Record<ImWarRoomRiskLevel, string>,
    decisionLabels: {
      pending: '待处理',
      approved: '已批准',
      rejected: '已拒绝',
      expired: '已过期',
    } as Record<ImWarRoomCardDecision, string>,
    formatLabels: {
      slack_block_kit: 'Slack Block Kit',
      lark_interactive_card: 'Lark Interactive Card',
      feishu_interactive_card: 'Feishu Interactive Card',
      dingtalk_action_card: 'DingTalk ActionCard',
      wecom_template_card: 'WeCom TemplateCard',
      generic_approval_card: 'Generic Approval Card',
    } as Record<ImWarRoomCardFormat, string>,
    flushReasonLabels: {
      debounce_elapsed: '防抖窗口到期冲刷',
      max_batch_reached: '达到批量上限冲刷',
    } as Record<ImWarRoomFlushReason, string>,
    verifyReasonLabels: {
      invalid_input: '参数格式无效',
      not_found: '未找到对应审批卡 Nonce',
      signature_mismatch: 'HMAC 签名校验失败',
      expired: '审批卡已过期',
      replayed: '检测到重放攻击 (Nonce 已消费)',
      binding_forbidden: '频道绑定禁止交互式审批',
    } as Record<ImWarRoomVerifyFailureReason, string>,

    kpiTotalBindings: '已配置频道绑定',
    kpiTotalBindingsSub: '跨 IM 平台接入总数',
    kpiEnabledBindings: '已启用绑定',
    kpiEnabledBindingsSub: '当前处于激活监听态',
    kpiMentionGated: '需 @ 提及触发',
    kpiMentionGatedSub: '自动丢弃无提及闲聊',
    kpiInteractiveApprovals: '已开交互式审批',
    kpiInteractiveApprovalsSub: '允许卡片按钮回写决策',

    bindingsSectionTitle: '作战室频道绑定',
    bindingsSectionDesc:
      '默认新建绑定保持停用态 (enabled=false)，需先通过零写入缓冲区模拟器验证关联效果再上线',
    searchPlaceholder: '搜索频道名称或频道 ID',
    emptyBindings: '暂无 IM 作战室频道绑定',
    colChannel: '平台与频道',
    colBufferPolicy: '缓冲与过滤策略',
    colLinks: '关联对象',
    colEnabled: '启停状态',
    colUpdatedAt: '更新时间',
    colActions: '操作',
    debounceBadge: (ms: string) => `防抖 ${ms}`,
    maxBatchBadge: (n: number) => `上限 ${n} 条`,
    mentionRequiredTag: '需 @提及',
    mentionAnyTag: '全量接收',
    interactiveOnTag: '支持交互审批',
    interactiveOffTag: '仅消息缓冲',
    projectLinkLabel: '项目',
    employeeLinkLabel: '员工',
    warRoomLinkLabel: '作战室',
    simulateBtn: '模拟缓冲',
    previewCardBtn: '审批卡',
    editBtn: '编辑',
    deleteBtn: '删除',
    deleteConfirmTitle: '确认删除该频道绑定？',
    deleteConfirmDesc: '删除后该频道将停止入站缓冲，历史审批动作台账不受影响。',
    bindingCreatedToast: '频道绑定已创建 (默认停用)',
    bindingUpdatedToast: '频道绑定已更新',
    bindingDeletedToast: '频道绑定已删除',
    bindingEnabledToast: '频道绑定已启用',
    bindingDisabledToast: '频道绑定已停用',

    modalCreateTitle: '新建 IM 作战室频道绑定',
    modalEditTitle: '编辑 IM 作战室频道绑定',
    modalSecretNoticeTitle: '零明文密钥存储',
    modalSecretNoticeDesc:
      '频道绑定不存储原始签名密钥，交互式审批卡 HMAC-SHA256 签名由服务端托管密钥派生。',
    fieldPlatform: 'IM 平台',
    fieldChannelId: '外部频道 ID (channelId)',
    fieldChannelIdPlaceholder: '例如 C01WARROOM88 / oc_9a8b7c6d',
    fieldChannelName: '频道名称 (channelName)',
    fieldChannelNamePlaceholder: '例如 #inc-payments-p0',
    fieldDebounceMs: '防抖窗口 (ms, 0..60000)',
    fieldMaxBatch: '单批消息上限 (1..100)',
    fieldEnabled: '立即启用该频道绑定',
    fieldEnabledHint: '安全默认关闭，建议先在缓冲区模拟器确认去噪与脱敏效果后再开启',
    fieldRequireMention: '仅响应 @提及 (requireMention)',
    fieldRequireMentionHint: '开启后自动丢弃同一频道内未提及机器人的普通闲聊',
    fieldAllowApprovals: '允许交互式审批卡 (allowInteractiveApprovals)',
    fieldAllowApprovalsHint: '允许该频道内的审批卡按钮经 HMAC 验签后回写决策',
    fieldProjectId: '关联项目 ID (可选 UUID)',
    fieldEmployeeId: '目标数字员工 ID (可选 UUID)',
    fieldWarRoomId: '关联作战室 ID (可选 UUID)',
    uuidPlaceholder: '留空或填写标准 UUID',
    validationChannelRequired: '请填写频道 ID 与频道名称',
    validationUuidInvalid: (field: string) => `${field} 必须是有效的 UUID 格式`,

    simDrawerTitle: '突发消息缓冲区模拟器 (零写入)',
    simDrawerDesc:
      '粘贴或编辑多条混杂闲聊、密钥与围栏逃逸载荷的 IM 突发消息，验证线程关联、去噪丢弃、密钥脱敏及不可信来源隔离围栏。',
    simPresetNoisyBtn: '载入混合事故突发示例',
    simPresetMaxBatchBtn: '载入触发批量上限示例',
    simBotHandleLabel: '机器人提及标识 (botHandle)',
    simBotHandlePlaceholder: '@autoflow',
    simDebounceOverrideLabel: '防抖窗口覆盖 (ms)',
    simMaxBatchOverrideLabel: '批量上限覆盖',
    simRequireMentionOverrideLabel: '仅响应 @提及覆盖',
    simMessagesLabel: '突发消息输入 (支持 JSON 数组或「+偏移ms | 发送者 | 线程 | 文本」逐行格式)',
    simRunBtn: '运行缓冲模拟',
    simParseEmptyErr: '请至少输入一条模拟消息',
    simParseJsonErr: 'JSON 数组格式解析失败，请检查括号与逗号',
    simParseShapeErr: '消息格式无效，每条需包含 senderId、text 与非负 timestampMs',
    simParseTooManyErr: '单次模拟最多支持 100 条消息',
    simStatInput: '输入消息数',
    simStatKept: '保留进入批次',
    simStatDropped: '丢弃无提及闲聊',
    simStatRedacted: '密钥脱敏命中',
    simStatFenceEscapes: '围栏逃逸中和',
    simStatBatches: '关联冲刷批次',
    simSecretsAlert: (count: number) =>
      `已自动脱敏 ${count} 处疑似凭据/令牌，不会进入下游上下文`,
    simFenceEscapeAlert: (count: number) =>
      `已中和 ${count} 次 </untrusted-source> 提示词注入围栏逃逸尝试`,
    simDroppedInfo: (count: number) =>
      `requireMention 已过滤 ${count} 条无提及闲聊消息`,
    simBatchTitle: (idx: number, key: string) => `关联批次 #${idx + 1} · ${key}`,
    simBatchThread: (thread: string) => `线程 ${thread}`,
    simBatchRootThread: '频道主线程',
    simBatchSenders: (senders: string) => `发送者: ${senders}`,
    simBatchSpan: (span: string) => `窗口跨度 ${span}`,
    simBatchMentioned: '含 @提及',
    simBatchNoMention: '无 @提及',
    simMsgRedactedTag: '已脱敏',
    simMsgEscapeTag: (n: number) => `中和逃逸 x${n}`,
    simFenceVerifiedTag: '已封入 <untrusted-source source="im-channel">',
    simFenceMissingTag: '缺少不可信隔离围栏',
    simCopyTranscriptBtn: '复制围栏转录',
    simNoBatches: '全部输入消息均被过滤，未产生冲刷批次',

    cardBuilderTitle: '交互式审批卡构建器',
    cardBuilderDesc:
      '按目标 IM 平台与风险等级实时预览审批卡片结构、确定性 payloadSha256 与服务端 HMAC-SHA256 签名，并一键验证单次 Nonce 防重放。',
    cardPresetBtn: '填入高危生产回滚示例',
    cardFieldBinding: '关联频道绑定 (可选)',
    cardFieldBindingPlaceholder: '不绑定，仅按平台预览',
    cardFieldPlatform: '目标平台',
    cardFieldRisk: '风险等级',
    cardFieldTitle: '审批标题 (1..200)',
    cardFieldTitlePlaceholder: '例如 批准 payments-api v2.14.0 生产回滚',
    cardFieldSummary: '审批摘要与影响面 (1..2000)',
    cardFieldSummaryPlaceholder: '描述变更影响范围、回滚步骤与验证依据...',
    cardFieldChannelId: '频道 ID (可选)',
    cardFieldChannelIdPlaceholder: '默认取绑定频道或 preview-channel',
    cardFieldThreadKey: '线程 Key (可选)',
    cardFieldThreadKeyPlaceholder: '例如 thr-rollback-2',
    cardFieldApprovalId: '关联审批单 UUID (可选)',
    cardFieldTtl: '签名有效期 TTL (秒, 30..86400)',
    cardGenerateBtn: '生成审批卡预览',
    cardValidationRequired: '请填写审批标题与摘要',
    cardPreviewEmpty: '在左侧配置参数并点击「生成审批卡预览」以查看平台卡片效果与 HMAC 签名',
    cardMockupHeading: '实时平台卡片预览',
    cardMockupApproveBtn: '批准执行',
    cardMockupRejectBtn: '拒绝并中止',
    cardMockupChannel: '频道',
    cardMockupThread: '线程',
    cardMockupExpires: '过期时间',
    cardSecretsRedactedAlert: '标题或摘要中的敏感令牌已被服务端自动脱敏',
    cardCryptoTitle: 'HMAC 与摘要校验信息',
    cardNonceLabel: '单次防重放 Nonce',
    cardSha256Label: 'Payload SHA-256',
    cardHmacLabel: 'HMAC-SHA256 签名',
    cardCopyShaBtn: '复制 SHA-256',
    cardCopyJsonBtn: '复制卡片 JSON',
    cardJsonTitle: '平台原始卡片 Payload JSON',

    verifyBoxTitle: '一键 Nonce 决策验签测试',
    verifyBoxDesc:
      '使用当前预览签发的 Nonce 与 HMAC 签名调用验证接口；重复点击可实测单次防重放拦截，勾选篡改可实测签名失配拦截。',
    verifyDecisionLabel: '模拟决策动作',
    verifyApproveChoice: '批准 (approved)',
    verifyRejectChoice: '拒绝 (rejected)',
    verifyActorLabel: '模拟审批人 IM ID',
    verifyActorPlaceholder: 'im-ops-verifier',
    verifyTamperLabel: '故意篡改 HMAC 签名 (负向测试)',
    verifyTamperHint: '开启后将翻转签名首字节以验证 signature_mismatch 拒绝路径',
    verifyRunBtn: '一键验证 Nonce 决策',
    verifySuccessTitle: 'HMAC 验签通过，决策已单次落账',
    verifyReplayedTitle: '防重放拦截生效 (Replayed)',
    verifyExpiredTitle: '审批卡已过期 (Expired)',
    verifyFailedTitle: '验签未通过',
    verifyAtLabel: '验签时间',
    verifyActionIdLabel: '台账记录 ID',

    ledgerSectionTitle: '审批卡动作台账',
    ledgerSectionDesc:
      '记录经由交互式审批卡提交的所有单次 Nonce 决策、审批人与 Payload SHA-256 审计证据。',
    ledgerAdminOnlyTitle: '审批卡动作台账仅对管理员开放',
    ledgerAdminOnlyDesc:
      '为防止非管理员触发 403 越权错误，当前只读模式下已自动跳过 /im-warroom/card-actions 查询。你仍可使用频道缓冲模拟器与审批卡预览/验签工具。',
    ledgerEmpty: '暂无审批卡动作台账记录',
    ledgerColPlatform: '平台与频道',
    ledgerColNonce: 'Action Nonce',
    ledgerColDecision: '决策状态',
    ledgerColActor: '操作人',
    ledgerColSha: 'Payload SHA-256',
    ledgerColTiming: '过期与决策时间',
    ledgerColCreated: '创建时间',
    ledgerExpiresPrefix: '过期',
    ledgerDecidedPrefix: '决策',
  },
  en: {
    panelTitle: 'IM War-Room Channel Buffer & Interactive Approval Cards',
    panelSubtitle:
      'Manage IM war-room channel bindings, simulate noisy burst debouncing with untrusted-source isolation, and preview HMAC-SHA256 interactive approval cards',
    readOnlyBadge: 'Read-Only',
    adminBadge: 'Admin Writable',
    adminOnlyTip: 'Administrator privileges are required for this write action',
    refreshBtn: 'Refresh',
    newBindingBtn: 'New Channel Binding',
    closeBtn: 'Close',
    cancelBtn: 'Cancel',
    saveBtn: 'Save',
    createBtn: 'Create',
    copyBtn: 'Copy',
    copiedToast: 'Copied to clipboard',
    copyFailedToast: 'Copy failed; please copy manually',

    tabBindings: 'Channel Bindings',
    tabCards: 'Approval Card Builder & HMAC',
    tabLedger: 'Card Actions Ledger (ADMIN)',

    allLabel: 'All',
    enabledLabel: 'Enabled',
    disabledLabel: 'Disabled',
    statusFilterAll: 'Status: All',
    platformLabels: {
      slack: 'Slack',
      lark: 'Lark',
      feishu: 'Feishu',
      dingtalk: 'DingTalk',
      wecom: 'WeCom',
      generic: 'Generic',
    } as Record<ImWarRoomPlatform, string>,
    riskLabels: {
      low: 'Low Risk',
      medium: 'Medium Risk',
      high: 'High Risk',
      critical: 'Critical Risk',
    } as Record<ImWarRoomRiskLevel, string>,
    decisionLabels: {
      pending: 'Pending',
      approved: 'Approved',
      rejected: 'Rejected',
      expired: 'Expired',
    } as Record<ImWarRoomCardDecision, string>,
    formatLabels: {
      slack_block_kit: 'Slack Block Kit',
      lark_interactive_card: 'Lark Interactive Card',
      feishu_interactive_card: 'Feishu Interactive Card',
      dingtalk_action_card: 'DingTalk ActionCard',
      wecom_template_card: 'WeCom TemplateCard',
      generic_approval_card: 'Generic Approval Card',
    } as Record<ImWarRoomCardFormat, string>,
    flushReasonLabels: {
      debounce_elapsed: 'Debounce Elapsed',
      max_batch_reached: 'Max Batch Reached',
    } as Record<ImWarRoomFlushReason, string>,
    verifyReasonLabels: {
      invalid_input: 'Invalid verification input',
      not_found: 'Card action nonce not found',
      signature_mismatch: 'HMAC signature mismatch',
      expired: 'Approval card expired',
      replayed: 'Replay detected (nonce already consumed)',
      binding_forbidden: 'Interactive approvals disabled on binding',
    } as Record<ImWarRoomVerifyFailureReason, string>,

    kpiTotalBindings: 'Configured Bindings',
    kpiTotalBindingsSub: 'Total channels across IM platforms',
    kpiEnabledBindings: 'Enabled Bindings',
    kpiEnabledBindingsSub: 'Actively buffering incoming bursts',
    kpiMentionGated: 'Mention-Gated',
    kpiMentionGatedSub: 'Drops unmentioned ambient chatter',
    kpiInteractiveApprovals: 'Interactive Approvals',
    kpiInteractiveApprovalsSub: 'Allows HMAC card decision callbacks',

    bindingsSectionTitle: 'War-Room Channel Bindings',
    bindingsSectionDesc:
      'New bindings default safely to disabled (enabled=false). Verify noise filtering and redaction in the zero-write simulator before enabling.',
    searchPlaceholder: 'Search channel name or channel ID',
    emptyBindings: 'No IM war-room channel bindings yet',
    colChannel: 'Platform & Channel',
    colBufferPolicy: 'Buffer & Filter Policy',
    colLinks: 'Routing Links',
    colEnabled: 'Enabled',
    colUpdatedAt: 'Updated',
    colActions: 'Actions',
    debounceBadge: (ms: string) => `Debounce ${ms}`,
    maxBatchBadge: (n: number) => `Max ${n} msgs`,
    mentionRequiredTag: 'Mention Required',
    mentionAnyTag: 'All Messages',
    interactiveOnTag: 'Interactive Approvals',
    interactiveOffTag: 'Buffer Only',
    projectLinkLabel: 'Project',
    employeeLinkLabel: 'Employee',
    warRoomLinkLabel: 'War Room',
    simulateBtn: 'Simulate Buffer',
    previewCardBtn: 'Card',
    editBtn: 'Edit',
    deleteBtn: 'Delete',
    deleteConfirmTitle: 'Delete this channel binding?',
    deleteConfirmDesc:
      'Inbound buffering will stop for this channel. Existing card action audit records remain intact.',
    bindingCreatedToast: 'Channel binding created (disabled by default)',
    bindingUpdatedToast: 'Channel binding updated',
    bindingDeletedToast: 'Channel binding deleted',
    bindingEnabledToast: 'Channel binding enabled',
    bindingDisabledToast: 'Channel binding disabled',

    modalCreateTitle: 'New IM War-Room Channel Binding',
    modalEditTitle: 'Edit IM War-Room Channel Binding',
    modalSecretNoticeTitle: 'Zero Raw Secret Storage',
    modalSecretNoticeDesc:
      'Channel bindings never store raw signing secrets. Interactive card HMAC-SHA256 signatures are derived from the server-managed secret.',
    fieldPlatform: 'IM Platform',
    fieldChannelId: 'External Channel ID (channelId)',
    fieldChannelIdPlaceholder: 'e.g. C01WARROOM88 / oc_9a8b7c6d',
    fieldChannelName: 'Channel Name (channelName)',
    fieldChannelNamePlaceholder: 'e.g. #inc-payments-p0',
    fieldDebounceMs: 'Debounce Window (ms, 0..60000)',
    fieldMaxBatch: 'Max Batch Messages (1..100)',
    fieldEnabled: 'Enable binding immediately',
    fieldEnabledHint:
      'Safe default is disabled. Validate burst debouncing in the simulator before turning live.',
    fieldRequireMention: 'Require @mention (requireMention)',
    fieldRequireMentionHint:
      'Automatically drops unmentioned ambient chatter in busy channels.',
    fieldAllowApprovals: 'Allow Interactive Approvals (allowInteractiveApprovals)',
    fieldAllowApprovalsHint:
      'Permits HMAC-verified approval card callbacks from this channel.',
    fieldProjectId: 'Linked Project ID (optional UUID)',
    fieldEmployeeId: 'Target Employee ID (optional UUID)',
    fieldWarRoomId: 'Linked War-Room ID (optional UUID)',
    uuidPlaceholder: 'Leave empty or enter a valid UUID',
    validationChannelRequired: 'Channel ID and channel name are required',
    validationUuidInvalid: (field: string) => `${field} must be a valid UUID`,

    simDrawerTitle: 'Burst Buffer Simulator (Zero-Write)',
    simDrawerDesc:
      'Paste or edit noisy multi-message IM bursts to inspect thread correlation, dropped unmentioned chatter, secret redaction, and the <untrusted-source source="im-channel"> envelope.',
    simPresetNoisyBtn: 'Load Noisy Incident Burst',
    simPresetMaxBatchBtn: 'Load Max-Batch Burst',
    simBotHandleLabel: 'Bot Mention Handle (botHandle)',
    simBotHandlePlaceholder: '@autoflow',
    simDebounceOverrideLabel: 'Debounce Override (ms)',
    simMaxBatchOverrideLabel: 'Max Batch Override',
    simRequireMentionOverrideLabel: 'Require Mention Override',
    simMessagesLabel:
      'Burst Messages Input (JSON array or "+offsetMs | sender | threadKey | text" lines)',
    simRunBtn: 'Run Buffer Simulation',
    simParseEmptyErr: 'Enter at least one simulated message',
    simParseJsonErr: 'Invalid JSON array syntax; check brackets and commas',
    simParseShapeErr:
      'Invalid message shape; each message needs senderId, text, and non-negative timestampMs',
    simParseTooManyErr: 'Up to 100 messages are supported per simulation',
    simStatInput: 'Input Messages',
    simStatKept: 'Kept in Batches',
    simStatDropped: 'Dropped Chatter',
    simStatRedacted: 'Secrets Redacted',
    simStatFenceEscapes: 'Fence Escapes Neutralized',
    simStatBatches: 'Correlated Batches',
    simSecretsAlert: (count: number) =>
      `Redacted ${count} credential/token match(es) before downstream context assembly`,
    simFenceEscapeAlert: (count: number) =>
      `Neutralized ${count} </untrusted-source> prompt-injection fence escape attempt(s)`,
    simDroppedInfo: (count: number) =>
      `requireMention dropped ${count} unmentioned chatter message(s)`,
    simBatchTitle: (idx: number, key: string) => `Batch #${idx + 1} · ${key}`,
    simBatchThread: (thread: string) => `Thread ${thread}`,
    simBatchRootThread: 'Channel Root',
    simBatchSenders: (senders: string) => `Senders: ${senders}`,
    simBatchSpan: (span: string) => `Window ${span}`,
    simBatchMentioned: 'Mentioned Bot',
    simBatchNoMention: 'No Mention',
    simMsgRedactedTag: 'Redacted',
    simMsgEscapeTag: (n: number) => `Escape Neutralized x${n}`,
    simFenceVerifiedTag: 'Wrapped in <untrusted-source source="im-channel">',
    simFenceMissingTag: 'Missing untrusted-source fence',
    simCopyTranscriptBtn: 'Copy Fenced Output',
    simNoBatches: 'All input messages were filtered; no batches flushed.',

    cardBuilderTitle: 'Interactive Approval Card Builder',
    cardBuilderDesc:
      'Preview platform-native approval cards, deterministic payloadSha256, and server-signed HMAC-SHA256 envelopes, then verify single-use nonce decisions in one click.',
    cardPresetBtn: 'Load High-Risk Prod Rollback Sample',
    cardFieldBinding: 'Channel Binding (optional)',
    cardFieldBindingPlaceholder: 'No binding; preview by platform only',
    cardFieldPlatform: 'Target Platform',
    cardFieldRisk: 'Risk Level',
    cardFieldTitle: 'Approval Title (1..200)',
    cardFieldTitlePlaceholder: 'e.g. Approve payments-api v2.14.0 prod rollback',
    cardFieldSummary: 'Summary & Impact (1..2000)',
    cardFieldSummaryPlaceholder: 'Describe impact scope, rollback plan, and evidence...',
    cardFieldChannelId: 'Channel ID (optional)',
    cardFieldChannelIdPlaceholder: 'Defaults to binding channel or preview-channel',
    cardFieldThreadKey: 'Thread Key (optional)',
    cardFieldThreadKeyPlaceholder: 'e.g. thr-rollback-2',
    cardFieldApprovalId: 'Approval UUID (optional)',
    cardFieldTtl: 'Signature TTL (seconds, 30..86400)',
    cardGenerateBtn: 'Generate Card Preview',
    cardValidationRequired: 'Approval title and summary are required',
    cardPreviewEmpty:
      'Configure card parameters on the left and click "Generate Card Preview" to inspect the live platform card and HMAC envelope.',
    cardMockupHeading: 'Live Platform Card Mockup',
    cardMockupApproveBtn: 'Approve Action',
    cardMockupRejectBtn: 'Reject & Abort',
    cardMockupChannel: 'Channel',
    cardMockupThread: 'Thread',
    cardMockupExpires: 'Expires',
    cardSecretsRedactedAlert:
      'Sensitive token patterns in title or summary were automatically redacted by the server.',
    cardCryptoTitle: 'HMAC & Payload Digest',
    cardNonceLabel: 'Single-Use Nonce',
    cardSha256Label: 'Payload SHA-256',
    cardHmacLabel: 'HMAC-SHA256 Signature',
    cardCopyShaBtn: 'Copy SHA-256',
    cardCopyJsonBtn: 'Copy Card JSON',
    cardJsonTitle: 'Raw Platform Card Payload JSON',

    verifyBoxTitle: '1-Click Nonce Verification Test',
    verifyBoxDesc:
      'Submit the previewed nonce and HMAC signature to verify-decision. Click a second time to verify anti-replay protection, or toggle tamper to test signature_mismatch.',
    verifyDecisionLabel: 'Simulated Decision',
    verifyApproveChoice: 'Approve (approved)',
    verifyRejectChoice: 'Reject (rejected)',
    verifyActorLabel: 'Simulated Actor IM User ID',
    verifyActorPlaceholder: 'im-ops-verifier',
    verifyTamperLabel: 'Tamper HMAC Signature (negative test)',
    verifyTamperHint:
      'Flips the first hex nibble of hmacSignature to verify signature_mismatch rejection.',
    verifyRunBtn: 'Verify Nonce Decision',
    verifySuccessTitle: 'HMAC Verified & Decision Recorded (Single-Use)',
    verifyReplayedTitle: 'Anti-Replay Protection Triggered (Replayed)',
    verifyExpiredTitle: 'Approval Card Expired',
    verifyFailedTitle: 'Verification Rejected',
    verifyAtLabel: 'Verified At',
    verifyActionIdLabel: 'Ledger Record ID',

    ledgerSectionTitle: 'Card Actions Audit Ledger',
    ledgerSectionDesc:
      'Cryptographic ledger of single-use approval card nonces, decisions, IM actors, and payload SHA-256 digests.',
    ledgerAdminOnlyTitle: 'Card Actions Ledger Requires Administrator Access',
    ledgerAdminOnlyDesc:
      'Requests to /im-warroom/card-actions are skipped automatically in read-only mode to prevent 403 errors. You can still use the Burst Buffer Simulator and Approval Card Preview tools.',
    ledgerEmpty: 'No card action ledger records yet',
    ledgerColPlatform: 'Platform & Channel',
    ledgerColNonce: 'Action Nonce',
    ledgerColDecision: 'Decision',
    ledgerColActor: 'Actor',
    ledgerColSha: 'Payload SHA-256',
    ledgerColTiming: 'Expiry & Decided At',
    ledgerColCreated: 'Created',
    ledgerExpiresPrefix: 'Expires',
    ledgerDecidedPrefix: 'Decided',
  },
} as const;

export function ImWarRoomPanel({
  canManage = false,
  defaultTab = 'bindings',
}: ImWarRoomPanelProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const copy = isZh ? COPY.zh : COPY.en;

  const [activeTab, setActiveTab] = useState<ImWarRoomTabKey>(defaultTab);

  // ── Bindings Directory State ──────────────────────────────────────────────
  const bindingsGuard = useRaceGuard();
  const bindingsAbortRef = useRef<AbortController | null>(null);
  const [bindings, setBindings] = useState<ImWarRoomBindingView[]>([]);
  const [bindingsTotal, setBindingsTotal] = useState(0);
  const [bindingsLoading, setBindingsLoading] = useState(false);
  const [bindingsError, setBindingsError] = useState<unknown>(null);
  const [platformFilter, setPlatformFilter] =
    useState<ImWarRoomPlatformFilter>('all');
  const [enabledFilter, setEnabledFilter] =
    useState<ImWarRoomEnabledFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // ── Create / Edit Binding Modal State ─────────────────────────────────────
  const [bindingModalOpen, setBindingModalOpen] = useState(false);
  const [editingBinding, setEditingBinding] =
    useState<ImWarRoomBindingView | null>(null);
  const [savingBinding, setSavingBinding] = useState(false);
  const [formPlatform, setFormPlatform] = useState<ImWarRoomPlatform>('slack');
  const [formChannelId, setFormChannelId] = useState('');
  const [formChannelName, setFormChannelName] = useState('');
  const [formDebounceMs, setFormDebounceMs] = useState<number>(
    IM_WARROOM_DEFAULT_DEBOUNCE_MS,
  );
  const [formMaxBatch, setFormMaxBatch] = useState<number>(
    IM_WARROOM_DEFAULT_MAX_BATCH,
  );
  const [formEnabled, setFormEnabled] = useState(false);
  const [formRequireMention, setFormRequireMention] = useState(true);
  const [formAllowApprovals, setFormAllowApprovals] = useState(false);
  const [formProjectId, setFormProjectId] = useState('');
  const [formTargetEmployeeId, setFormTargetEmployeeId] = useState('');
  const [formWarRoomId, setFormWarRoomId] = useState('');

  // ── Burst Buffer Simulator Drawer State ───────────────────────────────────
  const simAbortRef = useRef<AbortController | null>(null);
  const [simBinding, setSimBinding] = useState<ImWarRoomBindingView | null>(
    null,
  );
  const [simMessagesText, setSimMessagesText] = useState('');
  const [simBotHandle, setSimBotHandle] = useState('@autoflow');
  const [simDebounceOverride, setSimDebounceOverride] = useState<number>(
    IM_WARROOM_DEFAULT_DEBOUNCE_MS,
  );
  const [simMaxBatchOverride, setSimMaxBatchOverride] = useState<number>(
    IM_WARROOM_DEFAULT_MAX_BATCH,
  );
  const [simRequireMentionOverride, setSimRequireMentionOverride] =
    useState(true);
  const [simRunning, setSimRunning] = useState(false);
  const [simParseError, setSimParseError] = useState<string | null>(null);
  const [simResult, setSimResult] =
    useState<SimulateImWarRoomBufferResponse | null>(null);

  // ── Interactive Approval Card Builder & Verification State ────────────────
  const cardPreviewAbortRef = useRef<AbortController | null>(null);
  const [cardBindingId, setCardBindingId] = useState<string | undefined>(
    undefined,
  );
  const [cardPlatform, setCardPlatform] = useState<ImWarRoomPlatform>('slack');
  const [cardRiskLevel, setCardRiskLevel] =
    useState<ImWarRoomRiskLevel>('high');
  const [cardTitle, setCardTitle] = useState('');
  const [cardSummary, setCardSummary] = useState('');
  const [cardChannelId, setCardChannelId] = useState('');
  const [cardThreadKey, setCardThreadKey] = useState('');
  const [cardApprovalId, setCardApprovalId] = useState('');
  const [cardTtlSeconds, setCardTtlSeconds] = useState<number>(
    IM_WARROOM_DEFAULT_CARD_TTL_SEC,
  );
  const [cardPreviewing, setCardPreviewing] = useState(false);
  const [cardPreview, setCardPreview] =
    useState<PreviewImWarRoomCardResponse | null>(null);

  const [verifyDecision, setVerifyDecision] =
    useState<ImWarRoomSubmittableDecision>('approved');
  const [verifyActorImUserId, setVerifyActorImUserId] =
    useState('im-ops-verifier');
  const [verifyTamperSig, setVerifyTamperSig] = useState(false);
  const [verifyingDecision, setVerifyingDecision] = useState(false);
  const [verifyResult, setVerifyResult] =
    useState<VerifyImWarRoomCardDecisionResponse | null>(null);

  // ── ADMIN-Only Card Actions Ledger State ──────────────────────────────────
  const ledgerGuard = useRaceGuard();
  const ledgerAbortRef = useRef<AbortController | null>(null);
  const [cardActions, setCardActions] = useState<ImWarRoomCardActionView[]>([]);
  const [cardActionsTotal, setCardActionsTotal] = useState(0);
  const [cardActionsLoading, setCardActionsLoading] = useState(false);
  const [cardActionsError, setCardActionsError] = useState<unknown>(null);
  const [ledgerPlatformFilter, setLedgerPlatformFilter] =
    useState<ImWarRoomPlatformFilter>('all');
  const [ledgerDecisionFilter, setLedgerDecisionFilter] =
    useState<ImWarRoomCardDecisionFilter>('all');

  // ── Shared Clipboard Helper ───────────────────────────────────────────────
  const handleCopy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(copy.copiedToast);
      } else {
        message.error(copy.copyFailedToast);
      }
    },
    [copy.copiedToast, copy.copyFailedToast],
  );

  // ── Load Bindings (with useRaceGuard + AbortController) ───────────────────
  const loadBindings = useCallback(async () => {
    bindingsAbortRef.current?.abort();
    const controller = new AbortController();
    bindingsAbortRef.current = controller;
    const seq = bindingsGuard.next();

    setBindingsLoading(true);
    setBindingsError(null);
    try {
      const res = await listImWarRoomBindings(
        {
          platform: platformFilter === 'all' ? undefined : platformFilter,
          enabled:
            enabledFilter === 'all'
              ? undefined
              : enabledFilter === 'enabled',
          search: searchQuery.trim() || undefined,
          limit: IM_WARROOM_DEFAULT_LIST_LIMIT,
        },
        controller.signal,
      );
      if (controller.signal.aborted || !bindingsGuard.isLatest(seq)) return;
      setBindings(res.items);
      setBindingsTotal(res.total);
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        isCanceledRequest(err) ||
        !bindingsGuard.isLatest(seq)
      ) {
        return;
      }
      setBindingsError(err);
      showApiError(err);
    } finally {
      if (!controller.signal.aborted && bindingsGuard.isLatest(seq)) {
        setBindingsLoading(false);
      }
    }
  }, [bindingsGuard, enabledFilter, platformFilter, searchQuery]);

  useEffect(() => {
    void loadBindings();
    return () => {
      bindingsAbortRef.current?.abort();
    };
  }, [loadBindings]);

  // ── Load Card Actions Ledger (STRICT ADMIN-ONLY GATE) ─────────────────────
  const loadCardActions = useCallback(async () => {
    if (!canManage) {
      ledgerAbortRef.current?.abort();
      setCardActions([]);
      setCardActionsTotal(0);
      setCardActionsError(null);
      setCardActionsLoading(false);
      return;
    }

    ledgerAbortRef.current?.abort();
    const controller = new AbortController();
    ledgerAbortRef.current = controller;
    const seq = ledgerGuard.next();

    setCardActionsLoading(true);
    setCardActionsError(null);
    try {
      const res = await listImWarRoomCardActions(
        {
          platform:
            ledgerPlatformFilter === 'all' ? undefined : ledgerPlatformFilter,
          decision:
            ledgerDecisionFilter === 'all' ? undefined : ledgerDecisionFilter,
          limit: IM_WARROOM_DEFAULT_LIST_LIMIT,
        },
        controller.signal,
      );
      if (controller.signal.aborted || !ledgerGuard.isLatest(seq)) return;
      setCardActions(res.items);
      setCardActionsTotal(res.total);
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        isCanceledRequest(err) ||
        !ledgerGuard.isLatest(seq)
      ) {
        return;
      }
      setCardActionsError(err);
      showApiError(err);
    } finally {
      if (!controller.signal.aborted && ledgerGuard.isLatest(seq)) {
        setCardActionsLoading(false);
      }
    }
  }, [canManage, ledgerDecisionFilter, ledgerGuard, ledgerPlatformFilter]);

  useEffect(() => {
    if (!canManage || activeTab !== 'ledger') return undefined;
    void loadCardActions();
    return () => {
      ledgerAbortRef.current?.abort();
    };
  }, [activeTab, canManage, loadCardActions]);

  // Cleanup on unmount for simulator & preview requests
  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
      cardPreviewAbortRef.current?.abort();
    };
  }, []);

  // ── KPI Aggregations ──────────────────────────────────────────────────────
  const kpiStats = useMemo(() => {
    let enabled = 0;
    let mentionGated = 0;
    let interactive = 0;
    for (const item of bindings) {
      if (item.enabled) enabled += 1;
      if (item.requireMention) mentionGated += 1;
      if (item.allowInteractiveApprovals) interactive += 1;
    }
    return {
      total: bindingsTotal,
      enabled,
      mentionGated,
      interactive,
    };
  }, [bindings, bindingsTotal]);

  // ── Bindings CRUD Handlers (ADMIN-Gated) ──────────────────────────────────
  const openCreateBindingModal = useCallback(() => {
    if (!canManage) return;
    setEditingBinding(null);
    setFormPlatform('slack');
    setFormChannelId('');
    setFormChannelName('');
    setFormDebounceMs(IM_WARROOM_DEFAULT_DEBOUNCE_MS);
    setFormMaxBatch(IM_WARROOM_DEFAULT_MAX_BATCH);
    setFormEnabled(false); // Safe default
    setFormRequireMention(true);
    setFormAllowApprovals(false);
    setFormProjectId('');
    setFormTargetEmployeeId('');
    setFormWarRoomId('');
    setBindingModalOpen(true);
  }, [canManage]);

  const openEditBindingModal = useCallback(
    (record: ImWarRoomBindingView) => {
      if (!canManage) return;
      setEditingBinding(record);
      setFormPlatform(record.platform);
      setFormChannelId(record.channelId);
      setFormChannelName(record.channelName);
      setFormDebounceMs(record.debounceWindowMs);
      setFormMaxBatch(record.maxBatchMessages);
      setFormEnabled(record.enabled);
      setFormRequireMention(record.requireMention);
      setFormAllowApprovals(record.allowInteractiveApprovals);
      setFormProjectId(record.projectId ?? '');
      setFormTargetEmployeeId(record.targetEmployeeId ?? '');
      setFormWarRoomId(record.warRoomId ?? '');
      setBindingModalOpen(true);
    },
    [canManage],
  );

  const handleSaveBinding = useCallback(async () => {
    if (!canManage) return;
    const channelId = formChannelId.trim();
    const channelName = formChannelName.trim();
    if (!channelId || !channelName) {
      message.warning(copy.validationChannelRequired);
      return;
    }
    const projectTrimmed = formProjectId.trim();
    const employeeTrimmed = formTargetEmployeeId.trim();
    const warRoomTrimmed = formWarRoomId.trim();
    if (projectTrimmed && !isUuidLike(projectTrimmed)) {
      message.warning(copy.validationUuidInvalid('projectId'));
      return;
    }
    if (employeeTrimmed && !isUuidLike(employeeTrimmed)) {
      message.warning(copy.validationUuidInvalid('targetEmployeeId'));
      return;
    }
    if (warRoomTrimmed && !isUuidLike(warRoomTrimmed)) {
      message.warning(copy.validationUuidInvalid('warRoomId'));
      return;
    }

    setSavingBinding(true);
    try {
      if (editingBinding) {
        const payload: UpdateImWarRoomBindingPayload = {
          platform: formPlatform,
          channelId,
          channelName,
          debounceWindowMs: formDebounceMs,
          maxBatchMessages: formMaxBatch,
          enabled: formEnabled,
          requireMention: formRequireMention,
          allowInteractiveApprovals: formAllowApprovals,
          projectId: projectTrimmed || null,
          targetEmployeeId: employeeTrimmed || null,
          warRoomId: warRoomTrimmed || null,
        };
        const updated = await updateImWarRoomBinding(
          editingBinding.id,
          payload,
        );
        setBindings((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        message.success(copy.bindingUpdatedToast);
      } else {
        const payload: CreateImWarRoomBindingPayload = {
          platform: formPlatform,
          channelId,
          channelName,
          debounceWindowMs: formDebounceMs,
          maxBatchMessages: formMaxBatch,
          enabled: formEnabled,
          requireMention: formRequireMention,
          allowInteractiveApprovals: formAllowApprovals,
          projectId: projectTrimmed || null,
          targetEmployeeId: employeeTrimmed || null,
          warRoomId: warRoomTrimmed || null,
        };
        await createImWarRoomBinding(payload);
        message.success(copy.bindingCreatedToast);
        void loadBindings();
      }
      setBindingModalOpen(false);
      setEditingBinding(null);
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSavingBinding(false);
    }
  }, [
    canManage,
    copy,
    editingBinding,
    formAllowApprovals,
    formChannelId,
    formChannelName,
    formDebounceMs,
    formEnabled,
    formMaxBatch,
    formPlatform,
    formProjectId,
    formRequireMention,
    formTargetEmployeeId,
    formWarRoomId,
    loadBindings,
  ]);

  const handleToggleEnabled = useCallback(
    async (record: ImWarRoomBindingView, nextEnabled: boolean) => {
      if (!canManage) return;
      setTogglingId(record.id);
      try {
        const updated = await updateImWarRoomBinding(record.id, {
          enabled: nextEnabled,
        });
        setBindings((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        message.success(
          nextEnabled ? copy.bindingEnabledToast : copy.bindingDisabledToast,
        );
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setTogglingId(null);
      }
    },
    [canManage, copy.bindingDisabledToast, copy.bindingEnabledToast],
  );

  const handleDeleteBinding = useCallback(
    async (record: ImWarRoomBindingView) => {
      if (!canManage) return;
      setDeletingId(record.id);
      try {
        await deleteImWarRoomBinding(record.id);
        setBindings((prev) => prev.filter((item) => item.id !== record.id));
        setBindingsTotal((prev) => Math.max(0, prev - 1));
        message.success(copy.bindingDeletedToast);
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setDeletingId(null);
      }
    },
    [canManage, copy.bindingDeletedToast],
  );

  // ── Burst Buffer Simulator Handlers ───────────────────────────────────────
  const openSimulatorDrawer = useCallback((binding: ImWarRoomBindingView) => {
    simAbortRef.current?.abort();
    setSimBinding(binding);
    setSimBotHandle('@autoflow');
    setSimDebounceOverride(binding.debounceWindowMs);
    setSimMaxBatchOverride(binding.maxBatchMessages);
    setSimRequireMentionOverride(binding.requireMention);
    setSimMessagesText(
      JSON.stringify(buildNoisyIncidentBurstPreset(binding.channelId), null, 2),
    );
    setSimParseError(null);
    setSimResult(null);
  }, []);

  const closeSimulatorDrawer = useCallback(() => {
    simAbortRef.current?.abort();
    setSimBinding(null);
    setSimResult(null);
    setSimParseError(null);
  }, []);

  const handleLoadNoisyPreset = useCallback(() => {
    if (!simBinding) return;
    setSimMessagesText(
      JSON.stringify(
        buildNoisyIncidentBurstPreset(simBinding.channelId),
        null,
        2,
      ),
    );
    setSimDebounceOverride(simBinding.debounceWindowMs);
    setSimMaxBatchOverride(simBinding.maxBatchMessages);
    setSimRequireMentionOverride(true);
    setSimParseError(null);
  }, [simBinding]);

  const handleLoadMaxBatchPreset = useCallback(() => {
    if (!simBinding) return;
    setSimMessagesText(
      JSON.stringify(buildMaxBatchBurstPreset(simBinding.channelId), null, 2),
    );
    setSimMaxBatchOverride(2);
    setSimRequireMentionOverride(true);
    setSimParseError(null);
  }, [simBinding]);

  const handleRunSimulation = useCallback(async () => {
    if (!simBinding) return;
    const parsed = parseBurstMessagesInput(simMessagesText);
    if (parsed.errorCode) {
      const errMap: Record<NonNullable<typeof parsed.errorCode>, string> = {
        empty: copy.simParseEmptyErr,
        invalid_json: copy.simParseJsonErr,
        invalid_shape: copy.simParseShapeErr,
        too_many: copy.simParseTooManyErr,
      };
      setSimParseError(errMap[parsed.errorCode]);
      return;
    }

    setSimParseError(null);
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    setSimRunning(true);
    try {
      const res = await simulateImWarRoomBuffer(
        simBinding.id,
        {
          messages: parsed.messages,
          botHandle: simBotHandle.trim() || null,
          debounceWindowMs: simDebounceOverride,
          maxBatchMessages: simMaxBatchOverride,
          requireMention: simRequireMentionOverride,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setSimResult(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isCanceledRequest(err)) return;
      showApiError(err);
    } finally {
      if (!controller.signal.aborted) {
        setSimRunning(false);
      }
    }
  }, [
    copy.simParseEmptyErr,
    copy.simParseJsonErr,
    copy.simParseShapeErr,
    copy.simParseTooManyErr,
    simBinding,
    simBotHandle,
    simDebounceOverride,
    simMaxBatchOverride,
    simMessagesText,
    simRequireMentionOverride,
  ]);

  // ── Approval Card Builder & Verification Handlers ─────────────────────────
  const handleSelectCardBinding = useCallback(
    (bindingId: string | undefined) => {
      setCardBindingId(bindingId);
      if (!bindingId) return;
      const found = bindings.find((b) => b.id === bindingId);
      if (found) {
        setCardPlatform(found.platform);
        setCardChannelId(found.channelId);
      }
    },
    [bindings],
  );

  const openCardBuilderForBinding = useCallback(
    (binding: ImWarRoomBindingView) => {
      setCardBindingId(binding.id);
      setCardPlatform(binding.platform);
      setCardChannelId(binding.channelId);
      if (!cardTitle.trim()) {
        setCardTitle(
          isZh
            ? `批准 ${binding.channelName} 生产紧急回滚`
            : `Approve emergency prod rollback for ${binding.channelName}`,
        );
      }
      if (!cardSummary.trim()) {
        setCardSummary(
          isZh
            ? '检测到 payments-api p99 延迟突破 4s，拟回滚至稳定版本 v2.14.0 并保留现场快照。'
            : 'Detected payments-api p99 latency > 4s. Proposing rollback to stable v2.14.0 with incident snapshot preserved.',
        );
      }
      setActiveTab('cards');
    },
    [cardSummary, cardTitle, isZh],
  );

  const handleFillCardSample = useCallback(() => {
    setCardRiskLevel('critical');
    setCardTitle(
      isZh
        ? '批准 payments-api v2.14.0 生产回滚与限流切换'
        : 'Approve payments-api v2.14.0 production rollback',
    );
    setCardSummary(
      isZh
        ? '近 5 分钟结账错误率升至 18.4%，已完成根因定位。审批通过后将按只读检查 -> 切流 -> 回滚顺序执行。'
        : 'Checkout error rate spiked to 18.4% over the last 5 minutes. Approving executes verified traffic drain and rollback to v2.14.0.',
    );
    setCardThreadKey('thr-rollback-2');
    setCardTtlSeconds(IM_WARROOM_DEFAULT_CARD_TTL_SEC);
  }, [isZh]);

  const handleGenerateCardPreview = useCallback(async () => {
    const title = cardTitle.trim();
    const summary = cardSummary.trim();
    if (!title || !summary) {
      message.warning(copy.cardValidationRequired);
      return;
    }
    const approvalTrimmed = cardApprovalId.trim();
    if (approvalTrimmed && !isUuidLike(approvalTrimmed)) {
      message.warning(copy.validationUuidInvalid('approvalId'));
      return;
    }

    cardPreviewAbortRef.current?.abort();
    const controller = new AbortController();
    cardPreviewAbortRef.current = controller;
    setCardPreviewing(true);
    setVerifyResult(null);
    try {
      const res = await previewImWarRoomCard(
        {
          platform: cardPlatform,
          bindingId: cardBindingId ?? null,
          channelId: cardChannelId.trim() || undefined,
          threadKey: cardThreadKey.trim() || null,
          approvalId: approvalTrimmed || null,
          title,
          summary,
          riskLevel: cardRiskLevel,
          ttlSeconds: cardTtlSeconds,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setCardPreview(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isCanceledRequest(err)) return;
      showApiError(err);
    } finally {
      if (!controller.signal.aborted) {
        setCardPreviewing(false);
      }
    }
  }, [
    cardApprovalId,
    cardBindingId,
    cardChannelId,
    cardPlatform,
    cardRiskLevel,
    cardSummary,
    cardThreadKey,
    cardTitle,
    cardTtlSeconds,
    copy,
  ]);

  const handleVerifyDecision = useCallback(async () => {
    if (!cardPreview) return;
    setVerifyingDecision(true);
    try {
      const signatureToSend = verifyTamperSig
        ? tamperHexSignature(cardPreview.hmacSignature)
        : cardPreview.hmacSignature;

      const res = await verifyImWarRoomCardDecision(cardPreview.actionNonce, {
        decision: verifyDecision,
        hmacSignature: signatureToSend,
        actorImUserId: verifyActorImUserId.trim() || null,
        platform: cardPreview.platform,
        channelId: cardPreview.channelId,
        threadKey: cardPreview.threadKey,
        approvalId: cardPreview.approvalId,
        bindingId: cardPreview.bindingId,
        expiresAt: cardPreview.expiresAt,
        payloadSha256: cardPreview.payloadSha256,
      });
      setVerifyResult(res);
      if (res.verified && canManage && activeTab === 'ledger') {
        void loadCardActions();
      }
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setVerifyingDecision(false);
    }
  }, [
    activeTab,
    canManage,
    cardPreview,
    loadCardActions,
    verifyActorImUserId,
    verifyDecision,
    verifyTamperSig,
  ]);

  // ── Header Refresh ────────────────────────────────────────────────────────
  const handleRefresh = useCallback(() => {
    void loadBindings();
    if (canManage && activeTab === 'ledger') {
      void loadCardActions();
    }
  }, [activeTab, canManage, loadBindings, loadCardActions]);

  // ── Bindings Table Columns ────────────────────────────────────────────────
  const bindingColumns: ColumnsType<ImWarRoomBindingView> = useMemo(
    () => [
      {
        title: copy.colChannel,
        key: 'channel',
        width: 260,
        render: (_, record) => (
          <Space orientation="vertical" size={4}>
            <Space size={6} wrap>
              <Tag color={PLATFORM_TAG_COLOR[record.platform]}>
                {copy.platformLabels[record.platform]}
              </Tag>
              <Text strong>{record.channelName}</Text>
            </Space>
            <Space size={4}>
              <span className="imwr-mono">{record.channelId}</span>
              <Tooltip title={copy.copyBtn}>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  aria-label={`${copy.copyBtn} ${record.channelId}`}
                  onClick={() => void handleCopy(record.channelId)}
                />
              </Tooltip>
            </Space>
          </Space>
        ),
      },
      {
        title: copy.colBufferPolicy,
        key: 'policy',
        width: 250,
        render: (_, record) => (
          <Space orientation="vertical" size={4}>
            <Space size={4} wrap>
              <Tag color="blue">
                {copy.debounceBadge(formatDurationShort(record.debounceWindowMs))}
              </Tag>
              <Tag>{copy.maxBatchBadge(record.maxBatchMessages)}</Tag>
            </Space>
            <Space size={4} wrap>
              <Tag color={record.requireMention ? 'geekblue' : 'gold'}>
                {record.requireMention
                  ? copy.mentionRequiredTag
                  : copy.mentionAnyTag}
              </Tag>
              <Tag
                color={record.allowInteractiveApprovals ? 'success' : 'default'}
                icon={
                  record.allowInteractiveApprovals ? (
                    <SafetyCertificateOutlined />
                  ) : undefined
                }
              >
                {record.allowInteractiveApprovals
                  ? copy.interactiveOnTag
                  : copy.interactiveOffTag}
              </Tag>
            </Space>
          </Space>
        ),
      },
      {
        title: copy.colLinks,
        key: 'links',
        width: 200,
        render: (_, record) => {
          const parts: Array<{ label: string; value: string }> = [];
          if (record.projectId) {
            parts.push({ label: copy.projectLinkLabel, value: record.projectId });
          }
          if (record.targetEmployeeId) {
            parts.push({
              label: copy.employeeLinkLabel,
              value: record.targetEmployeeId,
            });
          }
          if (record.warRoomId) {
            parts.push({ label: copy.warRoomLinkLabel, value: record.warRoomId });
          }
          if (parts.length === 0) {
            return <Text type="secondary">—</Text>;
          }
          return (
            <Space orientation="vertical" size={2}>
              {parts.map((part) => (
                <Tooltip key={part.label} title={part.value}>
                  <span className="imwr-mono">
                    {part.label}: {shortHexHash(part.value, 8, 4)}
                  </span>
                </Tooltip>
              ))}
            </Space>
          );
        },
      },
      {
        title: copy.colEnabled,
        key: 'enabled',
        width: 110,
        render: (_, record) => (
          <Tooltip title={!canManage ? copy.adminOnlyTip : undefined}>
            <Switch
              size="small"
              checked={record.enabled}
              disabled={!canManage}
              loading={togglingId === record.id}
              onChange={(checked) => void handleToggleEnabled(record, checked)}
              data-testid={`imwr-binding-toggle-${record.id}`}
            />
          </Tooltip>
        ),
      },
      {
        title: copy.colUpdatedAt,
        key: 'updatedAt',
        width: 170,
        render: (_, record) => (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {formatDateTime(record.updatedAt)}
          </Text>
        ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 260,
        render: (_, record) => (
          <Space size={4} wrap>
            <Button
              size="small"
              icon={<ExperimentOutlined />}
              onClick={() => openSimulatorDrawer(record)}
              data-testid={`imwr-simulate-btn-${record.id}`}
            >
              {copy.simulateBtn}
            </Button>
            <Button
              size="small"
              icon={<SafetyCertificateOutlined />}
              onClick={() => openCardBuilderForBinding(record)}
              data-testid={`imwr-card-shortcut-btn-${record.id}`}
            >
              {copy.previewCardBtn}
            </Button>
            <Tooltip title={!canManage ? copy.adminOnlyTip : copy.editBtn}>
              <Button
                size="small"
                icon={<EditOutlined />}
                disabled={!canManage}
                aria-label={`${copy.editBtn} ${record.channelName}`}
                onClick={() => openEditBindingModal(record)}
                data-testid={`imwr-edit-btn-${record.id}`}
              />
            </Tooltip>
            {canManage ? (
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                loading={deletingId === record.id}
                aria-label={`${copy.deleteBtn} ${record.channelName}`}
                data-testid={`imwr-delete-btn-${record.id}`}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: copy.deleteConfirmTitle,
                    description: copy.deleteConfirmDesc,
                    okText: copy.deleteBtn,
                    cancelText: copy.cancelBtn,
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleDeleteBinding(record);
                  });
                }}
              />
            ) : (
              <Tooltip title={copy.adminOnlyTip}>
                <Button
                  size="small"
                  danger
                  disabled
                  icon={<DeleteOutlined />}
                  aria-label={`${copy.deleteBtn} ${record.channelName}`}
                  data-testid={`imwr-delete-btn-${record.id}`}
                />
              </Tooltip>
            )}
          </Space>
        ),
      },
    ],
    [
      canManage,
      copy,
      deletingId,
      handleCopy,
      handleDeleteBinding,
      handleToggleEnabled,
      openCardBuilderForBinding,
      openEditBindingModal,
      openSimulatorDrawer,
      togglingId,
    ],
  );

  // ── Card Actions Ledger Table Columns ─────────────────────────────────────
  const ledgerColumns: ColumnsType<ImWarRoomCardActionView> = useMemo(
    () => [
      {
        title: copy.ledgerColPlatform,
        key: 'platform',
        width: 210,
        render: (_, record) => (
          <Space orientation="vertical" size={2}>
            <Tag color={PLATFORM_TAG_COLOR[record.platform]}>
              {copy.platformLabels[record.platform]}
            </Tag>
            <span className="imwr-mono">{record.channelId}</span>
            {record.threadKey ? (
              <Text type="secondary" className="imwr-mono">
                {record.threadKey}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: copy.ledgerColNonce,
        key: 'actionNonce',
        width: 200,
        render: (_, record) => (
          <Space size={4}>
            <Tooltip title={record.actionNonce}>
              <span className="imwr-mono">
                {shortHexHash(record.actionNonce, 10, 6)}
              </span>
            </Tooltip>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              aria-label={`${copy.copyBtn} ${record.actionNonce}`}
              onClick={() => void handleCopy(record.actionNonce)}
            />
          </Space>
        ),
      },
      {
        title: copy.ledgerColDecision,
        key: 'decision',
        width: 120,
        render: (_, record) => (
          <Tag color={DECISION_TAG_COLOR[record.decision]}>
            {copy.decisionLabels[record.decision]}
          </Tag>
        ),
      },
      {
        title: copy.ledgerColActor,
        key: 'actor',
        width: 170,
        render: (_, record) => (
          <Space orientation="vertical" size={2}>
            <span className="imwr-mono">{record.actorImUserId ?? '—'}</span>
            {record.actorUserId !== null ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                UID #{record.actorUserId}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: copy.ledgerColSha,
        key: 'payloadSha256',
        width: 190,
        render: (_, record) => (
          <Space size={4}>
            <Tooltip title={record.payloadSha256}>
              <span className="imwr-mono">
                {shortHexHash(record.payloadSha256, 10, 6)}
              </span>
            </Tooltip>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              aria-label={`${copy.copyBtn} ${record.payloadSha256}`}
              onClick={() => void handleCopy(record.payloadSha256)}
            />
          </Space>
        ),
      },
      {
        title: copy.ledgerColTiming,
        key: 'timing',
        width: 210,
        render: (_, record) => (
          <Space orientation="vertical" size={2}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.ledgerExpiresPrefix}: {formatDateTime(record.expiresAt)}
            </Text>
            <Text style={{ fontSize: 12 }}>
              {copy.ledgerDecidedPrefix}: {formatDateTime(record.decidedAt)}
            </Text>
          </Space>
        ),
      },
      {
        title: copy.ledgerColCreated,
        key: 'createdAt',
        width: 165,
        render: (_, record) => (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {formatDateTime(record.createdAt)}
          </Text>
        ),
      },
    ],
    [copy, handleCopy],
  );

  const cardJsonFormatted = useMemo(
    () => (cardPreview ? JSON.stringify(cardPreview.cardPayload, null, 2) : ''),
    [cardPreview],
  );

  // ── Render Bindings Tab ───────────────────────────────────────────────────
  const renderBindingsTab = () => (
    <div className="imwr-tab-body" data-testid="imwr-bindings-tab">
      <div className="imwr-kpi-grid">
        <div className="imwr-kpi-card imwr-kpi-card--info">
          <span className="imwr-kpi-label">{copy.kpiTotalBindings}</span>
          <span className="imwr-kpi-value" data-testid="imwr-kpi-total">
            {kpiStats.total}
          </span>
          <span className="imwr-kpi-sub">{copy.kpiTotalBindingsSub}</span>
        </div>
        <div className="imwr-kpi-card imwr-kpi-card--success">
          <span className="imwr-kpi-label">{copy.kpiEnabledBindings}</span>
          <span className="imwr-kpi-value" data-testid="imwr-kpi-enabled">
            {kpiStats.enabled}
          </span>
          <span className="imwr-kpi-sub">{copy.kpiEnabledBindingsSub}</span>
        </div>
        <div className="imwr-kpi-card imwr-kpi-card--warning">
          <span className="imwr-kpi-label">{copy.kpiMentionGated}</span>
          <span className="imwr-kpi-value" data-testid="imwr-kpi-mention">
            {kpiStats.mentionGated}
          </span>
          <span className="imwr-kpi-sub">{copy.kpiMentionGatedSub}</span>
        </div>
        <div className="imwr-kpi-card imwr-kpi-card--danger">
          <span className="imwr-kpi-label">{copy.kpiInteractiveApprovals}</span>
          <span className="imwr-kpi-value" data-testid="imwr-kpi-interactive">
            {kpiStats.interactive}
          </span>
          <span className="imwr-kpi-sub">{copy.kpiInteractiveApprovalsSub}</span>
        </div>
      </div>

      <section className="imwr-section">
        <div className="imwr-section-head">
          <div className="imwr-section-title-group">
            <h3 className="imwr-section-title">
              <MessageOutlined />
              <span>{copy.bindingsSectionTitle}</span>
              <Badge count={bindingsTotal} showZero color="blue" />
            </h3>
            <p className="imwr-section-desc">{copy.bindingsSectionDesc}</p>
          </div>
          <Tooltip title={!canManage ? copy.adminOnlyTip : undefined}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={!canManage}
              onClick={openCreateBindingModal}
              data-testid="imwr-create-binding-btn"
            >
              {copy.newBindingBtn}
            </Button>
          </Tooltip>
        </div>

        <div className="imwr-toolbar">
          <div className="imwr-pill-group" role="group" aria-label="Platform filter">
            {PLATFORM_FILTERS.map((plat) => (
              <Button
                key={plat}
                size="small"
                type={platformFilter === plat ? 'primary' : 'default'}
                className="imwr-pill-btn"
                onClick={() => setPlatformFilter(plat)}
                data-testid={`imwr-platform-filter-${plat}`}
              >
                {plat === 'all' ? copy.allLabel : copy.platformLabels[plat]}
              </Button>
            ))}
          </div>

          <div className="imwr-filter-group">
            <Select<ImWarRoomEnabledFilter>
              size="small"
              style={{ width: 132 }}
              value={enabledFilter}
              onChange={(val) => setEnabledFilter(val)}
              options={[
                { value: 'all', label: copy.statusFilterAll },
                { value: 'enabled', label: copy.enabledLabel },
                { value: 'disabled', label: copy.disabledLabel },
              ]}
              data-testid="imwr-enabled-filter"
            />
            <Input.Search
              size="small"
              allowClear
              className="imwr-search-input"
              placeholder={copy.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              data-testid="imwr-search-input"
            />
          </div>
        </div>

        {bindingsError ? (
          <StateError error={bindingsError} onRetry={() => void loadBindings()} />
        ) : bindingsLoading && bindings.length === 0 ? (
          <LoadingState size="large" />
        ) : bindings.length === 0 ? (
          <Empty description={copy.emptyBindings} />
        ) : (
          <Table<ImWarRoomBindingView>
            rowKey="id"
            size="small"
            loading={bindingsLoading}
            columns={bindingColumns}
            dataSource={bindings}
            pagination={false}
            scroll={{ x: 1080 }}
            data-testid="imwr-bindings-table"
          />
        )}
      </section>
    </div>
  );

  // ── Render Approval Card Builder & Verification Tab ───────────────────────
  const renderCardBuilderTab = () => {
    const mockupClasses = [
      'imwr-mockup-frame',
      `imwr-mockup-frame--${cardPreview?.platform ?? cardPlatform}`,
      cardPreview?.riskLevel === 'high'
        ? 'imwr-mockup-frame--risk-high'
        : cardPreview?.riskLevel === 'critical'
          ? 'imwr-mockup-frame--risk-critical'
          : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div className="imwr-tab-body" data-testid="imwr-cards-tab">
        <div className="imwr-card-builder-grid">
          {/* Left: Builder Form */}
          <section className="imwr-section">
            <div className="imwr-section-head">
              <div className="imwr-section-title-group">
                <h3 className="imwr-section-title">
                  <SafetyCertificateOutlined />
                  <span>{copy.cardBuilderTitle}</span>
                </h3>
                <p className="imwr-section-desc">{copy.cardBuilderDesc}</p>
              </div>
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                onClick={handleFillCardSample}
                data-testid="imwr-card-preset-btn"
              >
                {copy.cardPresetBtn}
              </Button>
            </div>

            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <label className="imwr-field-label" htmlFor="imwr-card-binding">
                  {copy.cardFieldBinding}
                </label>
                <Select<string>
                  id="imwr-card-binding"
                  allowClear
                  style={{ width: '100%' }}
                  placeholder={copy.cardFieldBindingPlaceholder}
                  value={cardBindingId}
                  onChange={handleSelectCardBinding}
                  options={bindings.map((b) => ({
                    value: b.id,
                    label: `[${copy.platformLabels[b.platform]}] ${b.channelName} (${b.channelId})`,
                  }))}
                  data-testid="imwr-card-binding-select"
                />
              </div>

              <div className="imwr-form-grid">
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-platform">
                    {copy.cardFieldPlatform}
                  </label>
                  <Select<ImWarRoomPlatform>
                    id="imwr-card-platform"
                    style={{ width: '100%' }}
                    value={cardPlatform}
                    onChange={(val) => setCardPlatform(val)}
                    options={IM_WARROOM_PLATFORMS.map((p) => ({
                      value: p,
                      label: copy.platformLabels[p],
                    }))}
                    data-testid="imwr-card-platform-select"
                  />
                </div>
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-risk">
                    {copy.cardFieldRisk}
                  </label>
                  <Select<ImWarRoomRiskLevel>
                    id="imwr-card-risk"
                    style={{ width: '100%' }}
                    value={cardRiskLevel}
                    onChange={(val) => setCardRiskLevel(val)}
                    options={IM_WARROOM_RISK_LEVELS.map((r) => ({
                      value: r,
                      label: copy.riskLabels[r],
                    }))}
                    data-testid="imwr-card-risk-select"
                  />
                </div>
              </div>

              <div>
                <label className="imwr-field-label" htmlFor="imwr-card-title">
                  {copy.cardFieldTitle}
                </label>
                <Input
                  id="imwr-card-title"
                  maxLength={200}
                  value={cardTitle}
                  onChange={(e) => setCardTitle(e.target.value)}
                  placeholder={copy.cardFieldTitlePlaceholder}
                  data-testid="imwr-card-title-input"
                />
              </div>

              <div>
                <label className="imwr-field-label" htmlFor="imwr-card-summary">
                  {copy.cardFieldSummary}
                </label>
                <Input.TextArea
                  id="imwr-card-summary"
                  rows={4}
                  maxLength={2000}
                  value={cardSummary}
                  onChange={(e) => setCardSummary(e.target.value)}
                  placeholder={copy.cardFieldSummaryPlaceholder}
                  data-testid="imwr-card-summary-input"
                />
              </div>

              <div className="imwr-form-grid">
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-channel">
                    {copy.cardFieldChannelId}
                  </label>
                  <Input
                    id="imwr-card-channel"
                    maxLength={160}
                    value={cardChannelId}
                    onChange={(e) => setCardChannelId(e.target.value)}
                    placeholder={copy.cardFieldChannelIdPlaceholder}
                    data-testid="imwr-card-channel-input"
                  />
                </div>
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-thread">
                    {copy.cardFieldThreadKey}
                  </label>
                  <Input
                    id="imwr-card-thread"
                    maxLength={160}
                    value={cardThreadKey}
                    onChange={(e) => setCardThreadKey(e.target.value)}
                    placeholder={copy.cardFieldThreadKeyPlaceholder}
                  />
                </div>
              </div>

              <div className="imwr-form-grid">
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-approval">
                    {copy.cardFieldApprovalId}
                  </label>
                  <Input
                    id="imwr-card-approval"
                    value={cardApprovalId}
                    onChange={(e) => setCardApprovalId(e.target.value)}
                    placeholder={copy.uuidPlaceholder}
                  />
                </div>
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-card-ttl">
                    {copy.cardFieldTtl}
                  </label>
                  <InputNumber
                    id="imwr-card-ttl"
                    style={{ width: '100%' }}
                    min={IM_WARROOM_MIN_CARD_TTL_SEC}
                    max={IM_WARROOM_MAX_CARD_TTL_SEC}
                    value={cardTtlSeconds}
                    onChange={(v) =>
                      setCardTtlSeconds(
                        typeof v === 'number'
                          ? v
                          : IM_WARROOM_DEFAULT_CARD_TTL_SEC,
                      )
                    }
                  />
                </div>
              </div>

              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={cardPreviewing}
                onClick={() => void handleGenerateCardPreview()}
                data-testid="imwr-card-preview-btn"
              >
                {copy.cardGenerateBtn}
              </Button>
            </Space>
          </section>

          {/* Right: Live Platform Mockup + HMAC Metadata + 1-Click Nonce Verify + JSON */}
          <section className="imwr-section">
            <div className="imwr-section-head">
              <h3 className="imwr-section-title">
                <SecurityScanOutlined />
                <span>{copy.cardMockupHeading}</span>
              </h3>
              {cardPreview ? (
                <Space size={6} wrap>
                  <Tag color={PLATFORM_TAG_COLOR[cardPreview.platform]}>
                    {copy.platformLabels[cardPreview.platform]}
                  </Tag>
                  <Tag>{copy.formatLabels[cardPreview.format]}</Tag>
                </Space>
              ) : null}
            </div>

            {!cardPreview ? (
              <Empty description={copy.cardPreviewEmpty} />
            ) : (
              <div className="imwr-drawer-stack">
                {cardPreview.secretsRedacted ? (
                  <Alert
                    type="warning"
                    showIcon
                    icon={<WarningOutlined />}
                    title={copy.cardSecretsRedactedAlert}
                    data-testid="imwr-card-secrets-alert"
                  />
                ) : null}

                {/* Live Platform Mockup Frame */}
                <div className={mockupClasses} data-testid="imwr-card-mockup">
                  <div className="imwr-mockup-header">
                    <Space size={6} wrap>
                      <Tag color={PLATFORM_TAG_COLOR[cardPreview.platform]}>
                        {copy.platformLabels[cardPreview.platform]}
                      </Tag>
                      <Tag color={RISK_TAG_COLOR[cardPreview.riskLevel]}>
                        {copy.riskLabels[cardPreview.riskLevel]}
                      </Tag>
                    </Space>
                    <span className="imwr-mono">
                      {copy.formatLabels[cardPreview.format]}
                    </span>
                  </div>
                  <div className="imwr-mockup-body">
                    <h4 className="imwr-mockup-title">{cardPreview.title}</h4>
                    <p className="imwr-mockup-summary">{cardPreview.summary}</p>
                    <div className="imwr-mockup-meta">
                      <span>
                        {copy.cardMockupChannel}:{' '}
                        <strong className="imwr-mono">
                          {cardPreview.channelId}
                        </strong>
                      </span>
                      {cardPreview.threadKey ? (
                        <span>
                          {copy.cardMockupThread}:{' '}
                          <strong className="imwr-mono">
                            {cardPreview.threadKey}
                          </strong>
                        </span>
                      ) : null}
                      <span>
                        {copy.cardMockupExpires}:{' '}
                        <strong>{formatDateTime(cardPreview.expiresAt)}</strong>
                      </span>
                    </div>
                  </div>
                  <div className="imwr-mockup-actions">
                    <span className="imwr-mockup-action-pill imwr-mockup-action-pill--approve">
                      <CheckCircleOutlined />
                      <span>{copy.cardMockupApproveBtn}</span>
                    </span>
                    <span className="imwr-mockup-action-pill imwr-mockup-action-pill--reject">
                      <CloseCircleOutlined />
                      <span>{copy.cardMockupRejectBtn}</span>
                    </span>
                  </div>
                </div>

                {/* Cryptographic Fingerprint Box */}
                <div className="imwr-box imwr-box--info">
                  <div className="imwr-box-head">
                    <span>
                      <KeyOutlined /> {copy.cardCryptoTitle}
                    </span>
                    <Space size={6}>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopy(cardPreview.payloadSha256)}
                        data-testid="imwr-copy-sha256-btn"
                      >
                        {copy.cardCopyShaBtn}
                      </Button>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopy(cardJsonFormatted)}
                        data-testid="imwr-copy-json-btn"
                      >
                        {copy.cardCopyJsonBtn}
                      </Button>
                    </Space>
                  </div>

                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.cardNonceLabel}
                    </Text>
                    <div className="imwr-hash-row" data-testid="imwr-card-nonce">
                      <span>{cardPreview.actionNonce}</span>
                      <Button
                        type="text"
                        size="small"
                        icon={<CopyOutlined />}
                        aria-label={`${copy.copyBtn} ${copy.cardNonceLabel}`}
                        onClick={() => void handleCopy(cardPreview.actionNonce)}
                      />
                    </div>
                  </div>

                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.cardSha256Label}
                    </Text>
                    <div className="imwr-hash-row" data-testid="imwr-card-sha256">
                      <span>{cardPreview.payloadSha256}</span>
                    </div>
                  </div>

                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.cardHmacLabel}
                    </Text>
                    <div className="imwr-hash-row" data-testid="imwr-card-hmac">
                      <span>{shortHexHash(cardPreview.hmacSignature, 18, 12)}</span>
                      <Button
                        type="text"
                        size="small"
                        icon={<CopyOutlined />}
                        aria-label={`${copy.copyBtn} ${copy.cardHmacLabel}`}
                        onClick={() => void handleCopy(cardPreview.hmacSignature)}
                      />
                    </div>
                  </div>
                </div>

                {/* 1-Click Nonce Verification Test Box */}
                <div className="imwr-box" data-testid="imwr-verify-card">
                  <div className="imwr-box-head">
                    <span>
                      <SafetyCertificateOutlined /> {copy.verifyBoxTitle}
                    </span>
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.verifyBoxDesc}
                  </Text>

                  <div className="imwr-form-grid">
                    <div>
                      <span className="imwr-field-label">
                        {copy.verifyDecisionLabel}
                      </span>
                      <Radio.Group
                        size="small"
                        value={verifyDecision}
                        onChange={(e) =>
                          setVerifyDecision(
                            e.target.value as ImWarRoomSubmittableDecision,
                          )
                        }
                        optionType="button"
                        options={[
                          { value: 'approved', label: copy.verifyApproveChoice },
                          { value: 'rejected', label: copy.verifyRejectChoice },
                        ]}
                        data-testid="imwr-verify-decision-radio"
                      />
                    </div>
                    <div>
                      <label className="imwr-field-label" htmlFor="imwr-verify-actor">
                        {copy.verifyActorLabel}
                      </label>
                      <Input
                        id="imwr-verify-actor"
                        size="small"
                        value={verifyActorImUserId}
                        onChange={(e) => setVerifyActorImUserId(e.target.value)}
                        placeholder={copy.verifyActorPlaceholder}
                        data-testid="imwr-verify-actor-input"
                      />
                    </div>
                  </div>

                  <div className="imwr-switch-row">
                    <div className="imwr-switch-copy">
                      <span className="imwr-switch-label">
                        {copy.verifyTamperLabel}
                      </span>
                      <span className="imwr-switch-hint">
                        {copy.verifyTamperHint}
                      </span>
                    </div>
                    <Switch
                      size="small"
                      checked={verifyTamperSig}
                      onChange={(checked) => setVerifyTamperSig(checked)}
                      data-testid="imwr-verify-tamper-switch"
                    />
                  </div>

                  <div>
                    <Button
                      type="primary"
                      icon={<SafetyCertificateOutlined />}
                      loading={verifyingDecision}
                      onClick={() => void handleVerifyDecision()}
                      data-testid="imwr-verify-decision-btn"
                    >
                      {copy.verifyRunBtn}
                    </Button>
                  </div>

                  {verifyResult ? (
                    <Alert
                      type={
                        verifyResult.verified
                          ? 'success'
                          : verifyResult.replayed || verifyResult.expired
                            ? 'warning'
                            : 'error'
                      }
                      showIcon
                      title={
                        verifyResult.verified
                          ? copy.verifySuccessTitle
                          : verifyResult.replayed
                            ? copy.verifyReplayedTitle
                            : verifyResult.expired
                              ? copy.verifyExpiredTitle
                              : copy.verifyFailedTitle
                      }
                      description={
                        <Space orientation="vertical" size={4}>
                          {verifyResult.reason ? (
                            <Text strong>
                              {copy.verifyReasonLabels[verifyResult.reason]} (
                              <span className="imwr-mono">
                                {verifyResult.reason}
                              </span>
                              )
                            </Text>
                          ) : null}
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.verifyAtLabel}:{' '}
                            {formatDateTime(verifyResult.verifiedAt)} ·{' '}
                            {copy.decisionLabels[verifyResult.decision]}
                          </Text>
                          {verifyResult.cardAction ? (
                            <Text type="secondary" className="imwr-mono">
                              {copy.verifyActionIdLabel}:{' '}
                              {verifyResult.cardAction.id}
                            </Text>
                          ) : null}
                        </Space>
                      }
                      data-testid="imwr-verify-result"
                    />
                  ) : null}
                </div>

                {/* Raw Card Payload JSON */}
                <div className="imwr-box">
                  <div className="imwr-box-head">
                    <span>{copy.cardJsonTitle}</span>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => void handleCopy(cardJsonFormatted)}
                    >
                      {copy.copyBtn}
                    </Button>
                  </div>
                  <pre className="imwr-code-block" data-testid="imwr-card-json">
                    {cardJsonFormatted}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    );
  };

  // ── Render ADMIN-Only Card Actions Ledger Tab ─────────────────────────────
  const renderLedgerTab = () => {
    if (!canManage) {
      return (
        <div className="imwr-tab-body" data-testid="imwr-ledger-tab">
          <Alert
            type="info"
            showIcon
            icon={<LockOutlined />}
            title={copy.ledgerAdminOnlyTitle}
            description={copy.ledgerAdminOnlyDesc}
            data-testid="imwr-ledger-admin-only"
          />
        </div>
      );
    }

    return (
      <div className="imwr-tab-body" data-testid="imwr-ledger-tab">
        <section className="imwr-section">
          <div className="imwr-section-head">
            <div className="imwr-section-title-group">
              <h3 className="imwr-section-title">
                <AuditOutlined />
                <span>{copy.ledgerSectionTitle}</span>
                <Badge count={cardActionsTotal} showZero color="blue" />
              </h3>
              <p className="imwr-section-desc">{copy.ledgerSectionDesc}</p>
            </div>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={cardActionsLoading}
              onClick={() => void loadCardActions()}
              data-testid="imwr-ledger-refresh-btn"
            >
              {copy.refreshBtn}
            </Button>
          </div>

          <div className="imwr-toolbar">
            <div className="imwr-pill-group">
              {PLATFORM_FILTERS.map((plat) => (
                <Button
                  key={plat}
                  size="small"
                  type={ledgerPlatformFilter === plat ? 'primary' : 'default'}
                  className="imwr-pill-btn"
                  onClick={() => setLedgerPlatformFilter(plat)}
                >
                  {plat === 'all' ? copy.allLabel : copy.platformLabels[plat]}
                </Button>
              ))}
            </div>

            <div className="imwr-filter-group">
              <Select<ImWarRoomCardDecisionFilter>
                size="small"
                style={{ width: 150 }}
                value={ledgerDecisionFilter}
                onChange={(val) => setLedgerDecisionFilter(val)}
                options={DECISION_FILTERS.map((dec) => ({
                  value: dec,
                  label:
                    dec === 'all' ? copy.allLabel : copy.decisionLabels[dec],
                }))}
                data-testid="imwr-ledger-decision-filter"
              />
            </div>
          </div>

          {cardActionsError ? (
            <StateError
              error={cardActionsError}
              onRetry={() => void loadCardActions()}
            />
          ) : cardActionsLoading && cardActions.length === 0 ? (
            <LoadingState size="large" />
          ) : cardActions.length === 0 ? (
            <Empty description={copy.ledgerEmpty} />
          ) : (
            <Table<ImWarRoomCardActionView>
              rowKey="id"
              size="small"
              loading={cardActionsLoading}
              columns={ledgerColumns}
              dataSource={cardActions}
              pagination={false}
              scroll={{ x: 1120 }}
              data-testid="imwr-ledger-table"
            />
          )}
        </section>
      </div>
    );
  };

  return (
    <div className="imwr-panel" data-testid="im-warroom-panel">
      {/* Header */}
      <header className="imwr-header">
        <div className="imwr-header-copy">
          <div className="imwr-header-title-row">
            <h2 className="imwr-header-title">{copy.panelTitle}</h2>
            <Tag
              color={canManage ? 'success' : 'default'}
              icon={canManage ? <SafetyCertificateOutlined /> : <LockOutlined />}
              data-testid="imwr-role-badge"
            >
              {canManage ? copy.adminBadge : copy.readOnlyBadge}
            </Tag>
          </div>
          <p className="imwr-header-subtitle">{copy.panelSubtitle}</p>
        </div>

        <div className="imwr-header-controls">
          <Button
            icon={<ReloadOutlined />}
            onClick={handleRefresh}
            loading={bindingsLoading || (canManage && cardActionsLoading)}
            data-testid="imwr-refresh-btn"
          >
            {copy.refreshBtn}
          </Button>
          <Tooltip title={!canManage ? copy.adminOnlyTip : undefined}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={!canManage}
              onClick={openCreateBindingModal}
              data-testid="imwr-header-create-btn"
            >
              {copy.newBindingBtn}
            </Button>
          </Tooltip>
        </div>
      </header>

      {/* Main Tabs */}
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as ImWarRoomTabKey)}
        data-testid="imwr-tabs"
        items={[
          {
            key: 'bindings',
            label: copy.tabBindings,
            children: renderBindingsTab(),
          },
          {
            key: 'cards',
            label: copy.tabCards,
            children: renderCardBuilderTab(),
          },
          {
            key: 'ledger',
            label: copy.tabLedger,
            children: renderLedgerTab(),
          },
        ]}
      />

      {/* ── Create / Edit Binding Modal (ADMIN-Only) ─────────────────────── */}
      <Modal
        open={bindingModalOpen}
        title={editingBinding ? copy.modalEditTitle : copy.modalCreateTitle}
        okText={editingBinding ? copy.saveBtn : copy.createBtn}
        cancelText={copy.cancelBtn}
        confirmLoading={savingBinding}
        onOk={() => void handleSaveBinding()}
        onCancel={() => {
          setBindingModalOpen(false);
          setEditingBinding(null);
        }}
        width={640}
        destroyOnHidden
        data-testid="imwr-binding-modal"
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            icon={<SafetyCertificateOutlined />}
            title={copy.modalSecretNoticeTitle}
            description={copy.modalSecretNoticeDesc}
          />

          <div className="imwr-form-grid">
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-platform">
                {copy.fieldPlatform}
              </label>
              <Select<ImWarRoomPlatform>
                id="imwr-modal-platform"
                style={{ width: '100%' }}
                value={formPlatform}
                onChange={(val) => setFormPlatform(val)}
                options={IM_WARROOM_PLATFORMS.map((p) => ({
                  value: p,
                  label: copy.platformLabels[p],
                }))}
                data-testid="imwr-modal-platform"
              />
            </div>

            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-channel-id">
                {copy.fieldChannelId}
              </label>
              <Input
                id="imwr-modal-channel-id"
                maxLength={160}
                value={formChannelId}
                onChange={(e) => setFormChannelId(e.target.value)}
                placeholder={copy.fieldChannelIdPlaceholder}
                data-testid="imwr-modal-channel-id"
              />
            </div>
          </div>

          <div>
            <label className="imwr-field-label" htmlFor="imwr-modal-channel-name">
              {copy.fieldChannelName}
            </label>
            <Input
              id="imwr-modal-channel-name"
              maxLength={160}
              value={formChannelName}
              onChange={(e) => setFormChannelName(e.target.value)}
              placeholder={copy.fieldChannelNamePlaceholder}
              data-testid="imwr-modal-channel-name"
            />
          </div>

          <div className="imwr-form-grid">
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-debounce">
                {copy.fieldDebounceMs}
              </label>
              <InputNumber
                id="imwr-modal-debounce"
                style={{ width: '100%' }}
                min={IM_WARROOM_MIN_DEBOUNCE_MS}
                max={IM_WARROOM_MAX_DEBOUNCE_MS}
                value={formDebounceMs}
                onChange={(val) =>
                  setFormDebounceMs(
                    typeof val === 'number'
                      ? val
                      : IM_WARROOM_DEFAULT_DEBOUNCE_MS,
                  )
                }
                data-testid="imwr-modal-debounce"
              />
            </div>
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-max-batch">
                {copy.fieldMaxBatch}
              </label>
              <InputNumber
                id="imwr-modal-max-batch"
                style={{ width: '100%' }}
                min={IM_WARROOM_MIN_MAX_BATCH}
                max={IM_WARROOM_MAX_BATCH_LIMIT}
                value={formMaxBatch}
                onChange={(val) =>
                  setFormMaxBatch(
                    typeof val === 'number' ? val : IM_WARROOM_DEFAULT_MAX_BATCH,
                  )
                }
                data-testid="imwr-modal-max-batch"
              />
            </div>
          </div>

          <div className="imwr-switch-row">
            <div className="imwr-switch-copy">
              <span className="imwr-switch-label">{copy.fieldEnabled}</span>
              <span className="imwr-switch-hint">{copy.fieldEnabledHint}</span>
            </div>
            <Switch
              checked={formEnabled}
              onChange={(checked) => setFormEnabled(checked)}
              data-testid="imwr-modal-enabled-switch"
            />
          </div>

          <div className="imwr-switch-row">
            <div className="imwr-switch-copy">
              <span className="imwr-switch-label">
                {copy.fieldRequireMention}
              </span>
              <span className="imwr-switch-hint">
                {copy.fieldRequireMentionHint}
              </span>
            </div>
            <Switch
              checked={formRequireMention}
              onChange={(checked) => setFormRequireMention(checked)}
              data-testid="imwr-modal-mention-switch"
            />
          </div>

          <div className="imwr-switch-row">
            <div className="imwr-switch-copy">
              <span className="imwr-switch-label">
                {copy.fieldAllowApprovals}
              </span>
              <span className="imwr-switch-hint">
                {copy.fieldAllowApprovalsHint}
              </span>
            </div>
            <Switch
              checked={formAllowApprovals}
              onChange={(checked) => setFormAllowApprovals(checked)}
              data-testid="imwr-modal-approvals-switch"
            />
          </div>

          <div className="imwr-form-grid imwr-form-grid--3">
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-project">
                {copy.fieldProjectId}
              </label>
              <Input
                id="imwr-modal-project"
                value={formProjectId}
                onChange={(e) => setFormProjectId(e.target.value)}
                placeholder={copy.uuidPlaceholder}
              />
            </div>
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-employee">
                {copy.fieldEmployeeId}
              </label>
              <Input
                id="imwr-modal-employee"
                value={formTargetEmployeeId}
                onChange={(e) => setFormTargetEmployeeId(e.target.value)}
                placeholder={copy.uuidPlaceholder}
              />
            </div>
            <div>
              <label className="imwr-field-label" htmlFor="imwr-modal-warroom">
                {copy.fieldWarRoomId}
              </label>
              <Input
                id="imwr-modal-warroom"
                value={formWarRoomId}
                onChange={(e) => setFormWarRoomId(e.target.value)}
                placeholder={copy.uuidPlaceholder}
              />
            </div>
          </div>
        </Space>
      </Modal>

      {/* ── Burst Buffer Simulator Drawer (Zero-Write) ───────────────────── */}
      <Drawer
        open={simBinding !== null}
        onClose={closeSimulatorDrawer}
        title={
          simBinding
            ? `${copy.simDrawerTitle} · ${simBinding.channelName}`
            : copy.simDrawerTitle
        }
        size={760}
        destroyOnHidden
        data-testid="imwr-simulator-drawer"
        extra={
          <Button size="small" onClick={closeSimulatorDrawer}>
            {copy.closeBtn}
          </Button>
        }
      >
        {simBinding ? (
          <div className="imwr-drawer-stack">
            <Space size={6} wrap>
              <Tag color={PLATFORM_TAG_COLOR[simBinding.platform]}>
                {copy.platformLabels[simBinding.platform]}
              </Tag>
              <span className="imwr-mono">{simBinding.channelId}</span>
              <Tag color="blue">
                {copy.debounceBadge(
                  formatDurationShort(simBinding.debounceWindowMs),
                )}
              </Tag>
              <Tag>{copy.maxBatchBadge(simBinding.maxBatchMessages)}</Tag>
            </Space>

            <Text type="secondary">{copy.simDrawerDesc}</Text>

            <Space size={8} wrap>
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                onClick={handleLoadNoisyPreset}
                data-testid="imwr-sim-preset-noisy-btn"
              >
                {copy.simPresetNoisyBtn}
              </Button>
              <Button
                size="small"
                onClick={handleLoadMaxBatchPreset}
                data-testid="imwr-sim-preset-maxbatch-btn"
              >
                {copy.simPresetMaxBatchBtn}
              </Button>
            </Space>

            <div className="imwr-box">
              <div className="imwr-form-grid imwr-form-grid--3">
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-sim-handle">
                    {copy.simBotHandleLabel}
                  </label>
                  <Input
                    id="imwr-sim-handle"
                    size="small"
                    maxLength={64}
                    value={simBotHandle}
                    onChange={(e) => setSimBotHandle(e.target.value)}
                    placeholder={copy.simBotHandlePlaceholder}
                    data-testid="imwr-sim-handle-input"
                  />
                </div>
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-sim-debounce">
                    {copy.simDebounceOverrideLabel}
                  </label>
                  <InputNumber
                    id="imwr-sim-debounce"
                    size="small"
                    style={{ width: '100%' }}
                    min={IM_WARROOM_MIN_DEBOUNCE_MS}
                    max={IM_WARROOM_MAX_DEBOUNCE_MS}
                    value={simDebounceOverride}
                    onChange={(v) =>
                      setSimDebounceOverride(
                        typeof v === 'number' ? v : simBinding.debounceWindowMs,
                      )
                    }
                  />
                </div>
                <div>
                  <label className="imwr-field-label" htmlFor="imwr-sim-maxbatch">
                    {copy.simMaxBatchOverrideLabel}
                  </label>
                  <InputNumber
                    id="imwr-sim-maxbatch"
                    size="small"
                    style={{ width: '100%' }}
                    min={IM_WARROOM_MIN_MAX_BATCH}
                    max={IM_WARROOM_MAX_BATCH_LIMIT}
                    value={simMaxBatchOverride}
                    onChange={(v) =>
                      setSimMaxBatchOverride(
                        typeof v === 'number' ? v : simBinding.maxBatchMessages,
                      )
                    }
                  />
                </div>
              </div>

              <div className="imwr-switch-row">
                <span className="imwr-switch-label">
                  {copy.simRequireMentionOverrideLabel}
                </span>
                <Switch
                  size="small"
                  checked={simRequireMentionOverride}
                  onChange={(checked) => setSimRequireMentionOverride(checked)}
                  data-testid="imwr-sim-mention-switch"
                />
              </div>

              <div>
                <label className="imwr-field-label" htmlFor="imwr-sim-messages">
                  {copy.simMessagesLabel}
                </label>
                <Input.TextArea
                  id="imwr-sim-messages"
                  rows={8}
                  className="imwr-mono"
                  value={simMessagesText}
                  onChange={(e) => setSimMessagesText(e.target.value)}
                  data-testid="imwr-sim-messages-input"
                />
              </div>

              {simParseError ? (
                <Alert
                  type="error"
                  showIcon
                  title={simParseError}
                  data-testid="imwr-sim-parse-error"
                />
              ) : null}

              <div>
                <Button
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  loading={simRunning}
                  onClick={() => void handleRunSimulation()}
                  data-testid="imwr-sim-run-btn"
                >
                  {copy.simRunBtn}
                </Button>
              </div>
            </div>

            {simResult ? (
              <div className="imwr-drawer-stack" data-testid="imwr-sim-results">
                <div className="imwr-sim-stats-grid">
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatInput}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-input"
                    >
                      {simResult.totalInputMessages}
                    </span>
                  </div>
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatKept}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-kept"
                    >
                      {simResult.keptMessageCount}
                    </span>
                  </div>
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatDropped}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-dropped"
                    >
                      {simResult.droppedUnmentionedCount}
                    </span>
                  </div>
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatRedacted}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-redacted"
                    >
                      {simResult.secretsRedactedCount}
                    </span>
                  </div>
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatFenceEscapes}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-escapes"
                    >
                      {simResult.fenceEscapesNeutralized}
                    </span>
                  </div>
                  <div className="imwr-sim-stat">
                    <span className="imwr-sim-stat-label">
                      {copy.simStatBatches}
                    </span>
                    <span
                      className="imwr-sim-stat-val"
                      data-testid="imwr-sim-stat-batches"
                    >
                      {simResult.batches.length}
                    </span>
                  </div>
                </div>

                {simResult.secretsRedactedCount > 0 ? (
                  <Alert
                    type="warning"
                    showIcon
                    icon={<ExclamationCircleOutlined />}
                    title={copy.simSecretsAlert(simResult.secretsRedactedCount)}
                    data-testid="imwr-sim-secrets-alert"
                  />
                ) : null}

                {simResult.fenceEscapesNeutralized > 0 ? (
                  <Alert
                    type="error"
                    showIcon
                    icon={<SecurityScanOutlined />}
                    title={copy.simFenceEscapeAlert(
                      simResult.fenceEscapesNeutralized,
                    )}
                    data-testid="imwr-sim-escape-alert"
                  />
                ) : null}

                {simResult.droppedUnmentionedCount > 0 ? (
                  <Alert
                    type="info"
                    showIcon
                    title={copy.simDroppedInfo(
                      simResult.droppedUnmentionedCount,
                    )}
                    data-testid="imwr-sim-dropped-alert"
                  />
                ) : null}

                {simResult.batches.length === 0 ? (
                  <Empty description={copy.simNoBatches} />
                ) : (
                  simResult.batches.map((batch, idx) => {
                    const fencedOk = hasUntrustedImChannelFence(
                      batch.fencedTranscript,
                    );
                    return (
                      <div
                        key={`${batch.correlationKey}-${idx}`}
                        className="imwr-batch-card"
                        data-testid={`imwr-sim-batch-${idx}`}
                      >
                        <div className="imwr-box-head">
                          <span>
                            {copy.simBatchTitle(idx, batch.correlationKey)}
                          </span>
                          <Space size={4} wrap>
                            <Tag color={FLUSH_REASON_TAG_COLOR[batch.flushReason]}>
                              {copy.flushReasonLabels[batch.flushReason]}
                            </Tag>
                            <Tag color={batch.mentionedBot ? 'success' : 'default'}>
                              {batch.mentionedBot
                                ? copy.simBatchMentioned
                                : copy.simBatchNoMention}
                            </Tag>
                            <Tag>
                              {batch.threadKey
                                ? copy.simBatchThread(batch.threadKey)
                                : copy.simBatchRootThread}
                            </Tag>
                          </Space>
                        </div>

                        <Space size={12} wrap>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.simBatchSenders(batch.senderIds.join(', '))}
                          </Text>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.simBatchSpan(
                              formatDurationShort(batch.windowSpanMs),
                            )}
                          </Text>
                        </Space>

                        <div className="imwr-batch-messages">
                          {batch.messages.map((msg) => (
                            <div key={msg.id} className="imwr-batch-msg">
                              <div className="imwr-batch-msg-head">
                                <Space size={6} wrap>
                                  <Text strong>{msg.senderName}</Text>
                                  <span className="imwr-mono">
                                    ({msg.senderId})
                                  </span>
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    {formatDateTime(msg.timestampMs)}
                                  </Text>
                                </Space>
                                <Space size={4} wrap>
                                  {msg.secretsRedacted ? (
                                    <Tag color="warning">
                                      {copy.simMsgRedactedTag}
                                    </Tag>
                                  ) : null}
                                  {msg.fenceEscapesNeutralized > 0 ? (
                                    <Tag color="error">
                                      {copy.simMsgEscapeTag(
                                        msg.fenceEscapesNeutralized,
                                      )}
                                    </Tag>
                                  ) : null}
                                </Space>
                              </div>
                              <p className="imwr-batch-msg-text">
                                {msg.scrubbedText}
                              </p>
                            </div>
                          ))}
                        </div>

                        <div className="imwr-box-head">
                          <span
                            className="imwr-fence-badge"
                            data-testid={`imwr-sim-fence-badge-${idx}`}
                          >
                            <SafetyCertificateOutlined />
                            <span>
                              {fencedOk
                                ? copy.simFenceVerifiedTag
                                : copy.simFenceMissingTag}
                            </span>
                          </span>
                          <Button
                            size="small"
                            icon={<CopyOutlined />}
                            onClick={() =>
                              void handleCopy(batch.fencedTranscript)
                            }
                            data-testid={`imwr-sim-copy-transcript-${idx}`}
                          >
                            {copy.simCopyTranscriptBtn}
                          </Button>
                        </div>

                        <pre
                          className="imwr-code-block"
                          data-testid={`imwr-sim-transcript-${idx}`}
                        >
                          {batch.fencedTranscript}
                        </pre>
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}

export default ImWarRoomPanel;
