// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1855 > 900、InboundTriggerSimulatorDrawer@L800 函数体 1174 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 入站触发器离线模拟器抽屉（UX-INBOUND-SIMULATOR-UI）。
 *
 * 严格零副作用干跑演练面板，对接：
 * - `GET /api/inbound-triggers/sample-payloads`：拉取 4 类预设样例（GitHub / GitLab / Alertmanager / HMAC）；
 * - `POST /api/inbound-triggers/:id/simulate`：离线模拟 5 阶段流水线（验签 → 规则过滤 → 去重键 → 合并冲突 → 提示词渲染与派发判定）。
 *
 * 设计约束：
 * - 中英双语自适应（通过 `useTranslation().i18n` 读取语言，不引入未注册全局 i18n key）；
 * - 所有类型在此组件内定义，由 `src/api/inboundSimulator.ts` 通过 `export type` 重导出，遵守 `check-web-type-drift`；
 * - 禁用全属性 CSS 过渡动画，全部颜色来自 Ant Design 6 主题 token，深浅色主题自适应。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Drawer,
  Input,
  Space,
  Spin,
  Steps,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { StepsProps } from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  ExportOutlined,
  GithubOutlined,
  GitlabOutlined,
  KeyOutlined,
  MergeCellsOutlined,
  MinusCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import type {
  InboundTriggerSessionStrategy,
  InboundTriggerSourceType,
  InboundTriggerTargetKind,
  InboundTriggerView,
} from '../../api/inboundTriggers';
import { inboundSimulatorApi } from '../../api/inboundSimulator';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';

const { Paragraph, Text } = Typography;

// ── 契约类型定义（供 src/api/inboundSimulator.ts 重导出） ────────────────────

export type InboundSimulationStageStatus = 'pass' | 'warn' | 'fail' | 'skipped';

export type InboundSimulationConflictKind =
  | 'none'
  | 'delivery_id_deduplicated'
  | 'coalesce_window'
  | 'active_session_steer';

export interface InboundSimulationStage {
  stage: string;
  status: InboundSimulationStageStatus;
  detail?: string | Record<string, unknown> | null;
  durationMs?: number;
}

export interface InboundSimulationCoalesceConflict {
  matched?: boolean;
  hasConflict?: boolean;
  conflictKind?: InboundSimulationConflictKind;
  matchedDeliveryRecordId?: string | null;
  activeSessionId?: string | null;
  matchedReceivedAt?: string | null;
  windowSec?: number;
  remainingWindowSec?: number | null;
  strategy?: InboundTriggerSessionStrategy | string;
  reason?: string;
}

export interface InboundSimulationSideEffects {
  sessionCreated: false;
  databaseMutations: 0;
}

export interface InboundSimulationTriggerSummary {
  id: string;
  name: string;
  sourceType: InboundTriggerSourceType;
  targetEmployeeId?: string | null;
  targetKind?: InboundTriggerTargetKind;
  targetId?: string;
  sessionStrategy?: InboundTriggerSessionStrategy;
  coalesceWindowSec?: number;
  dedupKeyPath?: string | null;
  enabled?: boolean;
}

export interface InboundTriggerSimulateRequest {
  payload: Record<string, unknown>;
  headers?: Record<string, string>;
  skipSignatureCheck?: boolean;
  rawBody?: string;
}

export interface InboundTriggerSimulateResponse {
  trigger: InboundSimulationTriggerSummary;
  wouldDispatch: boolean;
  stages: InboundSimulationStage[];
  renderedPrompt?: string;
  computedDedupeKey?: string | null;
  coalesceConflict?: InboundSimulationCoalesceConflict | null;
  sideEffects: InboundSimulationSideEffects;
  deliveryId?: string | null;
  eventType?: string | null;
  payloadSummary?: Record<string, unknown>;
}

export interface InboundSamplePayloadPreset {
  key: string;
  sourceType: InboundTriggerSourceType;
  eventKey?: string;
  label: string;
  description?: string;
  signatureHeader?: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

export interface InboundTriggerSimulatorDrawerProps {
  /** 要进行离线模拟演练的触发器；为 null 时抽屉不展示内容 */
  trigger: InboundTriggerView | null;
  /** 控制抽屉显隐；缺省时按 `Boolean(trigger)` 推导 */
  open?: boolean;
  /** 关闭抽屉回调 */
  onClose: () => void;
  /** 可选：点击合并目标活跃会话时的跳转回调 */
  onOpenSession?: (sessionId: string) => void;
}

// ── 内部状态类型 ─────────────────────────────────────────────────────────────

interface HeaderEntry {
  id: string;
  key: string;
  value: string;
}

type VerdictKind = 'coalesce' | 'dispatch' | 'blocked';

interface JsonValidationState {
  valid: boolean;
  parsed: Record<string, unknown> | null;
  errorMessage: string | null;
  keyCount: number;
  byteLength: number;
}

// ── 兜底本地预设样例（服务端 `/sample-payloads` 不可达或加载中时的即时可用保障） ──

function getFallbackSamplePresets(isZh: boolean): InboundSamplePayloadPreset[] {
  return [
    {
      key: 'github',
      sourceType: 'github',
      label: isZh ? 'GitHub Push / PR' : 'GitHub Push / PR',
      description: isZh
        ? '模拟 GitHub Pull Request 打开事件与标准签名头'
        : 'Simulates a GitHub Pull Request opened event with standard webhook headers',
      headers: {
        'X-GitHub-Event': 'pull_request',
        'X-GitHub-Delivery': 'sim-gh-20261226-001',
        'X-Hub-Signature-256':
          'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      payload: {
        action: 'opened',
        ref: 'refs/heads/main',
        repository: {
          full_name: 'acme/payments-service',
          default_branch: 'main',
        },
        pull_request: {
          number: 418,
          title: 'fix: harden webhook signature verification',
          html_url: 'https://github.com/acme/payments-service/pull/418',
          draft: false,
        },
        sender: {
          login: 'release-bot',
        },
      },
    },
    {
      key: 'gitlab',
      sourceType: 'gitlab',
      label: isZh ? 'GitLab Pipeline' : 'GitLab Pipeline',
      description: isZh
        ? '模拟 GitLab CI 流水线失败事件与令牌头'
        : 'Simulates a failed GitLab CI pipeline event with webhook token header',
      headers: {
        'X-Gitlab-Event': 'Pipeline Hook',
        'X-Gitlab-Event-UUID': 'sim-gl-20261226-002',
        'X-Gitlab-Token': 'demo-gitlab-secret-token',
      },
      payload: {
        object_kind: 'pipeline',
        project: {
          path_with_namespace: 'platform/billing-api',
          web_url: 'https://gitlab.example.com/platform/billing-api',
        },
        object_attributes: {
          id: 90215,
          ref: 'main',
          status: 'failed',
          duration: 142,
        },
        commit: {
          id: 'c8f1a20e4d',
          message: 'chore: bump dependency lockfile',
        },
      },
    },
    {
      key: 'alertmanager',
      sourceType: 'alertmanager',
      label: isZh ? 'Alertmanager Firing' : 'Alertmanager Firing',
      description: isZh
        ? '模拟 Prometheus Alertmanager 严重告警触发事件'
        : 'Simulates a firing Prometheus Alertmanager critical alert payload',
      headers: {
        Authorization: 'Bearer demo-alertmanager-secret',
        'Content-Type': 'application/json',
      },
      payload: {
        version: '4',
        groupKey: '{}:{alertname="HighErrorRate",service="checkout-api"}',
        status: 'firing',
        receiver: 'autocodeflow-sre',
        commonLabels: {
          alertname: 'HighErrorRate',
          severity: 'critical',
          service: 'checkout-api',
          env: 'prod',
        },
        commonAnnotations: {
          summary: '5xx error rate exceeded 5% for 5m on checkout-api',
        },
        alerts: [
          {
            status: 'firing',
            labels: {
              alertname: 'HighErrorRate',
              severity: 'critical',
              instance: 'checkout-api-7d9c',
            },
          },
        ],
      },
    },
    {
      key: 'hmac_generic',
      sourceType: 'hmac_generic',
      label: isZh ? 'Custom HMAC' : 'Custom HMAC',
      description: isZh
        ? '模拟自定义通用 HMAC-SHA256 签名入站事件'
        : 'Simulates a generic custom HMAC-SHA256 signed webhook event',
      headers: {
        'X-ACF-Event-Type': 'deployment.failed',
        'X-ACF-Delivery-ID': 'sim-hmac-20261226-004',
        'X-ACF-Signature':
          'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      payload: {
        event: 'deployment.failed',
        environment: 'production',
        service: 'order-worker',
        releaseId: 'rel-20261226-04',
        summary: 'Canary health check timed out after 120s',
      },
    },
  ];
}

// ── 双语文案表（零未注册全局 i18n key） ──────────────────────────────────────

const COPY = {
  zh: {
    drawerTitle: '入站触发器离线模拟器',
    dryRunTag: '离线干跑',
    safetyBannerTitle: '零副作用安全演练沙箱',
    safetyBannerDesc:
      '本模拟仅在内存只读执行完整 5 阶段入站判定链，不会创建会话、不写入数据库或投递流水，也不会实际派发任务。',
    badgeNoSession: '未创建会话 (sessionCreated: false)',
    badgeZeroWrites: '零数据库写入 (databaseMutations: 0)',
    metaSource: '来源协议',
    metaStrategy: '会话策略',
    metaDedupPath: '去重键路径',
    metaCoalesce: '风暴合并窗',
    metaStatus: '触发器状态',
    metaTarget: '路由目标',
    enabledTag: '已启用',
    disabledTag: '已停用',
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: 'Custom HMAC',
    } as Record<InboundTriggerSourceType, string>,
    strategyLabels: {
      isolated: '每次新建隔离会话',
      reuse_active_steer: '复用活跃会话 Steer',
    } as Record<InboundTriggerSessionStrategy, string>,
    targetKindLabels: {
      employee: '数字员工',
      task: '自动化任务',
    } as Record<InboundTriggerTargetKind, string>,
    coalesceFmt: (sec: number) => (sec > 0 ? `${sec} 秒` : '已关闭（0 秒）'),
    alertmanagerAutoDedup: '默认 groupKey / alertname',
    presetsTitle: '一键加载预设样例',
    presetsLoading: '正在加载服务端样例…',
    presetsFallbackNote: '服务端预设样例暂不可用，已切换至内置 4 类标准样例',
    presetLoaded: (label: string) => `已加载预设样例「${label}」`,
    payloadTitle: 'JSON Payload 编辑器',
    payloadAriaLabel: '模拟 JSON Payload',
    payloadValidTag: 'JSON 语法有效',
    payloadInvalidTag: 'JSON 语法错误',
    payloadMetaFmt: (keys: number, bytes: number) => `${keys} 个顶层字段 · ${bytes} B`,
    formatJsonBtn: '格式化 JSON',
    jsonFormatted: 'JSON 已格式化',
    jsonEmptyErr: '请输入有效的 JSON 对象载荷，例如 {"action": "opened"}',
    jsonObjectErr: 'Payload 根节点必须是 JSON 对象（{...}），不能是数组或原始值',
    jsonParseErr: (detail: string) => `JSON 语法错误：${detail}`,
    headersTitle: 'HTTP 请求头（Headers）',
    headersAddBtn: '添加请求头',
    headersClearBtn: '清空',
    headersEmpty: '当前未配置请求头。如需验证签名头、事件类型或投递 ID，可添加键值对或一键加载上方预设样例。',
    headerKeyPlaceholder: 'Header 名称，如 X-GitHub-Event',
    headerValuePlaceholder: 'Header 值，如 pull_request',
    headerKeyAria: (idx: number) => `请求头名称 ${idx + 1}`,
    headerValueAria: (idx: number) => `请求头值 ${idx + 1}`,
    headerRemoveAria: (idx: number) => `删除请求头 ${idx + 1}`,
    headersDuplicateWarn: '检测到重复请求头键名（不区分大小写），提交时将以后一条为准。',
    skipSigLabel: '跳过签名校验',
    skipSigOnHint: '演练模式下跳过 HMAC / Token 验签，专注验证规则过滤、去重合并与提示词渲染。',
    skipSigOffHint: '严格校验上方请求头中的签名凭据，适合排查 Webhook 签名头配置错误。',
    resetBtn: '重置',
    runBtn: '模拟演练',
    runningBtn: '演练中…',
    simulateFailedTitle: '离线模拟请求失败',
    retryBtn: '重试',
    verdictDispatchTitle: '会触发派发',
    verdictDispatchDesc: '所有阶段校验通过且未命中合并冲突；真实入站时将派发新会话/执行。',
    verdictBlockedTitle: '被过滤拦截',
    verdictBlockedDesc: (stageLabel: string, reason: string) =>
      stageLabel
        ? `事件在「${stageLabel}」阶段被拦截${reason ? `：${reason}` : '，真实入站时不会派发。'}`
        : '事件未通过前置校验或规则过滤，真实入站时不会派发。',
    verdictCoalesceTitle: '将合并至现有活跃会话',
    verdictCoalesceDesc:
      '检测到合并窗口内存在相同去重键的活跃会话；真实入站时将合并/Steer 至该会话，不重复创建新会话。',
    verdictCoalesceRemainingFmt: (sec: number) => `合并窗口剩余约 ${sec} 秒`,
    activeSessionLabel: '命中活跃会话',
    openSessionBtn: '打开会话',
    stagesCardTitle: '5 阶段流水线步骤条',
    expandAllBtn: '全部展开',
    collapseAllBtn: '全部收起',
    expandStageBtn: '展开详情',
    collapseStageBtn: '收起详情',
    stageEmptyDetail: '该阶段无额外详细输出。',
    stageStatusLabels: {
      pass: '通过',
      warn: '警告',
      fail: '失败',
      skipped: '已跳过',
    } as Record<InboundSimulationStageStatus, string>,
    stageNameMap: {
      enabled_check: '1. 触发器启用状态检查',
      enabled: '1. 触发器启用状态检查',
      signature_check: '2. 签名校验',
      signature: '2. 签名校验',
      signature_verify: '2. 签名校验',
      verify_signature: '2. 签名校验',
      auth: '2. 签名校验',
      filter_match: '3. 匹配规则过滤',
      match_rules: '3. 匹配规则过滤',
      rules: '3. 匹配规则过滤',
      rule_match: '3. 匹配规则过滤',
      rule_evaluation: '3. 匹配规则过滤',
      filter: '3. 匹配规则过滤',
      dedupe_coalesce_preview: '4. 去重与风暴合并预览',
      dedupe: '4. 去重键提取与幂等检查',
      dedup: '4. 去重键提取与幂等检查',
      dedupe_key: '4. 去重键提取与幂等检查',
      deduplication: '4. 去重键提取与幂等检查',
      idempotency: '4. 去重键提取与幂等检查',
      coalesce: '4. 风暴合并与活跃会话检查',
      coalescing: '4. 风暴合并与活跃会话检查',
      storm_coalesce: '4. 风暴合并与活跃会话检查',
      session_coalesce: '4. 风暴合并与活跃会话检查',
      prompt_render: '5. 提示词渲染与派发预览',
      render_prompt: '5. 提示词渲染与派发预览',
      template: '5. 提示词渲染与派发预览',
      dispatch: '5. 提示词渲染与派发预览',
      dispatch_preview: '5. 提示词渲染与派发预览',
      routing: '5. 提示词渲染与派发预览',
    } as Record<string, string>,
    dedupeCardTitle: '计算出的去重键（Dedupe Key）',
    dedupeNone: '未提取到去重键（本次事件不参与去重合并）',
    coalesceNoConflict: '未命中活跃会话合并冲突',
    promptCardTitle: '渲染后的最终提示词预览',
    promptEmpty: '未生成最终提示词（事件已在前置阶段被拦截或模板内容为空）',
    promptCharsFmt: (len: number) => `${len} 字符`,
    copyBtn: '复制',
    copiedDedupe: '已复制 Dedupe Key',
    copiedPrompt: '已复制渲染后的提示词',
    copiedSession: '已复制活跃会话 ID',
    copyFailed: '复制失败，请手动选中复制',
    closeBtn: '关闭',
  },
  en: {
    drawerTitle: 'Inbound Trigger Offline Simulator',
    dryRunTag: 'Dry-Run',
    safetyBannerTitle: 'Zero-Side-Effect Dry-Run Sandbox',
    safetyBannerDesc:
      'Executes the full 5-stage inbound evaluation pipeline strictly in memory. No sessions are created, no database mutations occur, and no downstream runs are dispatched.',
    badgeNoSession: 'No session created (sessionCreated: false)',
    badgeZeroWrites: 'Zero DB writes (databaseMutations: 0)',
    metaSource: 'Source Adapter',
    metaStrategy: 'Session Strategy',
    metaDedupPath: 'Dedup Key Path',
    metaCoalesce: 'Coalesce Window',
    metaStatus: 'Trigger Status',
    metaTarget: 'Routing Target',
    enabledTag: 'Enabled',
    disabledTag: 'Disabled',
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: 'Custom HMAC',
    } as Record<InboundTriggerSourceType, string>,
    strategyLabels: {
      isolated: 'Isolated Session',
      reuse_active_steer: 'Reuse Active Session (Steer)',
    } as Record<InboundTriggerSessionStrategy, string>,
    targetKindLabels: {
      employee: 'Digital Employee',
      task: 'Automation Task',
    } as Record<InboundTriggerTargetKind, string>,
    coalesceFmt: (sec: number) => (sec > 0 ? `${sec}s` : 'Disabled (0s)'),
    alertmanagerAutoDedup: 'Default groupKey / alertname',
    presetsTitle: 'One-Click Sample Payloads',
    presetsLoading: 'Loading server samples…',
    presetsFallbackNote: 'Server sample presets unavailable — using built-in 4 standard presets',
    presetLoaded: (label: string) => `Loaded preset "${label}"`,
    payloadTitle: 'JSON Payload Editor',
    payloadAriaLabel: 'Simulated JSON Payload',
    payloadValidTag: 'Valid JSON',
    payloadInvalidTag: 'Invalid JSON',
    payloadMetaFmt: (keys: number, bytes: number) => `${keys} top-level keys · ${bytes} B`,
    formatJsonBtn: 'Format JSON',
    jsonFormatted: 'JSON formatted',
    jsonEmptyErr: 'Enter a valid JSON object payload, e.g. {"action": "opened"}',
    jsonObjectErr: 'Root payload must be a JSON object ({...}), not an array or primitive',
    jsonParseErr: (detail: string) => `JSON syntax error: ${detail}`,
    headersTitle: 'HTTP Headers',
    headersAddBtn: 'Add Header',
    headersClearBtn: 'Clear',
    headersEmpty: 'No headers configured. Add key-value pairs or load a preset above to test signatures, event types, or delivery IDs.',
    headerKeyPlaceholder: 'Header name, e.g. X-GitHub-Event',
    headerValuePlaceholder: 'Header value, e.g. pull_request',
    headerKeyAria: (idx: number) => `Header name ${idx + 1}`,
    headerValueAria: (idx: number) => `Header value ${idx + 1}`,
    headerRemoveAria: (idx: number) => `Remove header ${idx + 1}`,
    headersDuplicateWarn: 'Duplicate header names detected (case-insensitive); later entries override earlier ones.',
    skipSigLabel: 'Skip Signature Check',
    skipSigOnHint: 'Bypasses HMAC / token verification during dry-run to focus on rules, dedup, coalescing, and prompt rendering.',
    skipSigOffHint: 'Strictly validates signature headers above against the trigger secret.',
    resetBtn: 'Reset',
    runBtn: 'Run Simulation',
    runningBtn: 'Simulating…',
    simulateFailedTitle: 'Offline simulation request failed',
    retryBtn: 'Retry',
    verdictDispatchTitle: 'Would Dispatch',
    verdictDispatchDesc:
      'All pipeline checks passed with no coalesce conflict; a live webhook delivery would dispatch a new run.',
    verdictBlockedTitle: 'Filtered / Blocked',
    verdictBlockedDesc: (stageLabel: string, reason: string) =>
      stageLabel
        ? `Blocked at stage "${stageLabel}"${reason ? `: ${reason}` : ' — live delivery would not dispatch.'}`
        : 'Event did not pass verification or match rules; live delivery would not dispatch.',
    verdictCoalesceTitle: 'Will Coalesce into Active Session',
    verdictCoalesceDesc:
      'An active session matching this dedupe key exists within the coalesce window; live delivery would coalesce/steer into it instead of creating a new session.',
    verdictCoalesceRemainingFmt: (sec: number) => `${sec}s remaining in coalesce window`,
    activeSessionLabel: 'Active Session',
    openSessionBtn: 'Open Session',
    stagesCardTitle: '5-Stage Pipeline Stepper',
    expandAllBtn: 'Expand All',
    collapseAllBtn: 'Collapse All',
    expandStageBtn: 'Expand detail',
    collapseStageBtn: 'Collapse detail',
    stageEmptyDetail: 'No additional detail emitted for this stage.',
    stageStatusLabels: {
      pass: 'Pass',
      warn: 'Warn',
      fail: 'Fail',
      skipped: 'Skipped',
    } as Record<InboundSimulationStageStatus, string>,
    stageNameMap: {
      enabled_check: '1. Trigger Enabled Check',
      enabled: '1. Trigger Enabled Check',
      signature_check: '2. Signature Verification',
      signature: '2. Signature Verification',
      signature_verify: '2. Signature Verification',
      verify_signature: '2. Signature Verification',
      auth: '2. Signature Verification',
      filter_match: '3. Match Rules Filter',
      match_rules: '3. Match Rules Filter',
      rules: '3. Match Rules Filter',
      rule_match: '3. Match Rules Filter',
      rule_evaluation: '3. Match Rules Filter',
      filter: '3. Match Rules Filter',
      dedupe_coalesce_preview: '4. Dedupe & Coalesce Preview',
      dedupe: '4. Dedupe Key & Idempotency',
      dedup: '4. Dedupe Key & Idempotency',
      dedupe_key: '4. Dedupe Key & Idempotency',
      deduplication: '4. Dedupe Key & Idempotency',
      idempotency: '4. Dedupe Key & Idempotency',
      coalesce: '4. Storm Coalesce & Active Session',
      coalescing: '4. Storm Coalesce & Active Session',
      storm_coalesce: '4. Storm Coalesce & Active Session',
      session_coalesce: '4. Storm Coalesce & Active Session',
      prompt_render: '5. Prompt Render & Dispatch Preview',
      render_prompt: '5. Prompt Render & Dispatch Preview',
      template: '5. Prompt Render & Dispatch Preview',
      dispatch: '5. Prompt Render & Dispatch Preview',
      dispatch_preview: '5. Prompt Render & Dispatch Preview',
      routing: '5. Prompt Render & Dispatch Preview',
    } as Record<string, string>,
    dedupeCardTitle: 'Computed Dedupe Key',
    dedupeNone: 'No dedupe key computed (event will not participate in deduplication/coalescing)',
    coalesceNoConflict: 'No active session coalesce conflict',
    promptCardTitle: 'Rendered Final Prompt Preview',
    promptEmpty: 'No prompt rendered (blocked at an earlier stage or empty prompt template)',
    promptCharsFmt: (len: number) => `${len} chars`,
    copyBtn: 'Copy',
    copiedDedupe: 'Dedupe key copied',
    copiedPrompt: 'Rendered prompt copied',
    copiedSession: 'Active session ID copied',
    copyFailed: 'Copy failed — please select and copy manually',
    closeBtn: 'Close',
  },
};

// ── 纯辅助函数（模块内私有，避免违反 react-refresh/only-export-components） ──

function createHeaderEntries(headers: Record<string, string>): HeaderEntry[] {
  return Object.entries(headers).map(([key, value], idx) => ({
    id: `hdr-${idx}-${key}`,
    key,
    value,
  }));
}

function serializeHeaders(entries: HeaderEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of entries) {
    const trimmedKey = row.key.trim();
    if (!trimmedKey) continue;
    out[trimmedKey] = row.value;
  }
  return out;
}

function hasDuplicateHeaderKeys(entries: HeaderEntry[]): boolean {
  const seen = new Set<string>();
  for (const row of entries) {
    const normalized = row.key.trim().toLowerCase();
    if (!normalized) continue;
    if (seen.has(normalized)) return true;
    seen.add(normalized);
  }
  return false;
}

function validateJsonObjectText(
  rawText: string,
  L: (typeof COPY)['zh'],
): JsonValidationState {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      valid: false,
      parsed: null,
      errorMessage: L.jsonEmptyErr,
      keyCount: 0,
      byteLength: 0,
    };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        valid: false,
        parsed: null,
        errorMessage: L.jsonObjectErr,
        keyCount: 0,
        byteLength: new TextEncoder().encode(rawText).length,
      };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      valid: true,
      parsed: obj,
      errorMessage: null,
      keyCount: Object.keys(obj).length,
      byteLength: new TextEncoder().encode(rawText).length,
    };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      parsed: null,
      errorMessage: L.jsonParseErr(detail),
      keyCount: 0,
      byteLength: new TextEncoder().encode(rawText).length,
    };
  }
}

function humanizeStageKey(stage: string, map: Record<string, string>): string {
  const normalized = stage.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (map[normalized]) return map[normalized];
  if (!stage.trim()) return 'Stage';
  return stage
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function summarizeStageDetail(
  detail: InboundSimulationStage['detail'],
): string {
  if (typeof detail === 'string') {
    const firstLine = detail.trim().split('\n')[0] ?? '';
    return firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;
  }
  if (detail && typeof detail === 'object') {
    const record = detail as Record<string, unknown>;
    const preferredKeys = ['message', 'reason', 'summary', 'description', 'status'];
    for (const k of preferredKeys) {
      const val = record[k];
      if (typeof val === 'string' && val.trim()) {
        return val.trim().length > 140 ? `${val.trim().slice(0, 140)}…` : val.trim();
      }
    }
    try {
      const compact = JSON.stringify(detail);
      return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
    } catch {
      return '';
    }
  }
  return '';
}

function isCoalesceMatched(
  conflict: InboundSimulationCoalesceConflict | null | undefined,
): boolean {
  if (!conflict) return false;
  if (conflict.matched === true) return true;
  if (
    conflict.conflictKind === 'coalesce_window' ||
    conflict.conflictKind === 'active_session_steer'
  ) {
    return true;
  }
  if (
    conflict.hasConflict === true &&
    conflict.conflictKind !== 'delivery_id_deduplicated'
  ) {
    return true;
  }
  return false;
}

function resolveVerdict(result: InboundTriggerSimulateResponse): VerdictKind {
  const hasHardStageFailure = result.stages.some((s) => s.status === 'fail');
  if (hasHardStageFailure) {
    return 'blocked';
  }
  if (isCoalesceMatched(result.coalesceConflict)) {
    return 'coalesce';
  }
  if (result.wouldDispatch) {
    return 'dispatch';
  }
  return 'blocked';
}

function renderSourceIcon(sourceType: InboundTriggerSourceType) {
  switch (sourceType) {
    case 'github':
      return <GithubOutlined />;
    case 'gitlab':
      return <GitlabOutlined />;
    case 'alertmanager':
      return <AlertOutlined />;
    case 'hmac_generic':
      return <SafetyCertificateOutlined />;
  }
}

function renderSourceTag(
  sourceType: InboundTriggerSourceType,
  labels: Record<InboundTriggerSourceType, string>,
) {
  const colorMap: Record<InboundTriggerSourceType, string> = {
    github: 'geekblue',
    gitlab: 'orange',
    alertmanager: 'volcano',
    hmac_generic: 'blue',
  };
  return (
    <Tag icon={renderSourceIcon(sourceType)} color={colorMap[sourceType]}>
      {labels[sourceType]}
    </Tag>
  );
}

function renderStageStatusTag(
  status: InboundSimulationStageStatus,
  labels: Record<InboundSimulationStageStatus, string>,
) {
  const colorMap: Record<InboundSimulationStageStatus, string> = {
    pass: 'success',
    warn: 'warning',
    fail: 'error',
    skipped: 'default',
  };
  return <Tag color={colorMap[status]}>{labels[status]}</Tag>;
}

type StepItem = NonNullable<StepsProps['items']>[number];

function mapStageToAntdStepStatus(
  status: InboundSimulationStageStatus,
): StepItem['status'] {
  switch (status) {
    case 'pass':
      return 'finish';
    case 'warn':
      return 'process';
    case 'fail':
      return 'error';
    case 'skipped':
      return 'wait';
  }
}

function mergeServerAndFallbackPresets(
  serverPresets: InboundSamplePayloadPreset[],
  fallbackPresets: InboundSamplePayloadPreset[],
): InboundSamplePayloadPreset[] {
  if (serverPresets.length === 0) return fallbackPresets;
  const presentSources = new Set(serverPresets.map((item) => item.sourceType));
  const extras = fallbackPresets.filter((item) => !presentSources.has(item.sourceType));
  return [...serverPresets, ...extras];
}

// ── 主组件 ───────────────────────────────────────────────────────────────────

export function InboundTriggerSimulatorDrawer({
  trigger,
  open,
  onClose,
  onOpenSession,
}: InboundTriggerSimulatorDrawerProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const L = isZh ? COPY.zh : COPY.en;
  const { token } = theme.useToken();
  const isMobile = useIsMobile();

  const isOpen = open ?? Boolean(trigger);
  const fallbackPresets = useMemo(() => getFallbackSamplePresets(isZh), [isZh]);

  const [serverPresets, setServerPresets] = useState<InboundSamplePayloadPreset[]>([]);
  const [samplesLoading, setSamplesLoading] = useState(false);
  const [samplesFallbackUsed, setSamplesFallbackUsed] = useState(false);

  const presets = useMemo(
    () => mergeServerAndFallbackPresets(serverPresets, fallbackPresets),
    [serverPresets, fallbackPresets],
  );

  const [activePresetKey, setActivePresetKey] = useState<string | null>(null);
  const [payloadText, setPayloadText] = useState<string>('{}');
  const [headerRows, setHeaderRows] = useState<HeaderEntry[]>([]);
  const [skipSignatureCheck, setSkipSignatureCheck] = useState<boolean>(true);
  const [simulating, setSimulating] = useState<boolean>(false);
  const [simulateError, setSimulateError] = useState<string | null>(null);
  const [result, setResult] = useState<InboundTriggerSimulateResponse | null>(null);
  const [expandedStages, setExpandedStages] = useState<Record<number, boolean>>({});

  const userEditedRef = useRef<boolean>(false);
  const nextHeaderSeqRef = useRef<number>(100);
  const simulateAbortRef = useRef<AbortController | null>(null);

  const applyPresetToEditor = useCallback(
    (preset: InboundSamplePayloadPreset, notify = false) => {
      setActivePresetKey(preset.key);
      setPayloadText(JSON.stringify(preset.payload, null, 2));
      setHeaderRows(createHeaderEntries(preset.headers));
      setSimulateError(null);
      if (notify) {
        message.success(L.presetLoaded(preset.label));
      }
    },
    [L],
  );

  // 打开抽屉或切换触发器时：重置演练状态并预填对应来源协议的样例载荷
  useEffect(() => {
    if (!isOpen || !trigger) return;
    userEditedRef.current = false;
    setResult(null);
    setSimulateError(null);
    setExpandedStages({});
    setSkipSignatureCheck(true);

    const matched =
      fallbackPresets.find((p) => p.sourceType === trigger.sourceType) ??
      fallbackPresets[0];
    if (matched) {
      setActivePresetKey(matched.key);
      setPayloadText(JSON.stringify(matched.payload, null, 2));
      setHeaderRows(createHeaderEntries(matched.headers));
    }
  }, [isOpen, trigger, fallbackPresets]);

  // 打开抽屉时拉取服务端 `GET /api/inbound-triggers/sample-payloads`
  useEffect(() => {
    if (!isOpen || !trigger) return;
    const controller = new AbortController();
    setSamplesLoading(true);
    setSamplesFallbackUsed(false);

    inboundSimulatorApi
      .getSamplePayloads(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setServerPresets(items);
        if (items.length === 0) {
          setSamplesFallbackUsed(true);
          return;
        }
        // 用户尚未手动编辑时，将编辑器无感刷新为服务端返回的对应样例
        if (!userEditedRef.current) {
          const matched =
            items.find((p) => p.sourceType === trigger.sourceType) ?? items[0];
          if (matched) {
            setActivePresetKey(matched.key);
            setPayloadText(JSON.stringify(matched.payload, null, 2));
            setHeaderRows(createHeaderEntries(matched.headers));
          }
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSamplesFallbackUsed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setSamplesLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isOpen, trigger]);

  // 卸载或关闭时中止在途模拟请求
  useEffect(() => {
    if (!isOpen && simulateAbortRef.current) {
      simulateAbortRef.current.abort();
      simulateAbortRef.current = null;
    }
    return () => {
      if (simulateAbortRef.current) {
        simulateAbortRef.current.abort();
        simulateAbortRef.current = null;
      }
    };
  }, [isOpen]);

  const jsonValidation = useMemo(
    () => validateJsonObjectText(payloadText, L),
    [payloadText, L],
  );

  const validHeaderCount = useMemo(
    () => headerRows.filter((row) => row.key.trim().length > 0).length,
    [headerRows],
  );

  const duplicateHeaders = useMemo(
    () => hasDuplicateHeaderKeys(headerRows),
    [headerRows],
  );

  const handleCopy = useCallback(
    async (value: string, successText: string) => {
      const ok = await copyText(value);
      if (ok) {
        message.success(successText);
      } else {
        message.error(L.copyFailed);
      }
    },
    [L.copyFailed],
  );

  const handleFormatJson = useCallback(() => {
    if (!jsonValidation.valid || !jsonValidation.parsed) {
      return;
    }
    setPayloadText(JSON.stringify(jsonValidation.parsed, null, 2));
    message.success(L.jsonFormatted);
  }, [jsonValidation, L.jsonFormatted]);

  const handleAddHeaderRow = useCallback(() => {
    userEditedRef.current = true;
    nextHeaderSeqRef.current += 1;
    setHeaderRows((prev) => [
      ...prev,
      { id: `hdr-user-${nextHeaderSeqRef.current}`, key: '', value: '' },
    ]);
  }, []);

  const handleHeaderChange = useCallback(
    (id: string, field: 'key' | 'value', nextVal: string) => {
      userEditedRef.current = true;
      setHeaderRows((prev) =>
        prev.map((row) => (row.id === id ? { ...row, [field]: nextVal } : row)),
      );
    },
    [],
  );

  const handleRemoveHeaderRow = useCallback((id: string) => {
    userEditedRef.current = true;
    setHeaderRows((prev) => prev.filter((row) => row.id !== id));
  }, []);

  const handleClearHeaders = useCallback(() => {
    userEditedRef.current = true;
    setHeaderRows([]);
  }, []);

  const handleReset = useCallback(() => {
    if (!trigger) return;
    userEditedRef.current = false;
    setResult(null);
    setSimulateError(null);
    setExpandedStages({});
    setSkipSignatureCheck(true);
    const matched =
      presets.find((p) => p.sourceType === trigger.sourceType) ?? presets[0];
    if (matched) {
      applyPresetToEditor(matched, false);
    }
  }, [trigger, presets, applyPresetToEditor]);

  const handleRunSimulation = useCallback(async () => {
    if (!trigger || !jsonValidation.valid || !jsonValidation.parsed) return;

    if (simulateAbortRef.current) {
      simulateAbortRef.current.abort();
    }
    const controller = new AbortController();
    simulateAbortRef.current = controller;

    setSimulating(true);
    setSimulateError(null);

    const headersObj = serializeHeaders(headerRows);
    const reqBody: InboundTriggerSimulateRequest = {
      payload: jsonValidation.parsed,
      ...(Object.keys(headersObj).length > 0 ? { headers: headersObj } : {}),
      skipSignatureCheck,
    };

    try {
      const response = await inboundSimulatorApi.simulate(
        trigger.id,
        reqBody,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setResult(response);
      // 默认自动展开 fail / warn 阶段以便立刻排障，其他阶段按需逐级展开
      const initialExpanded: Record<number, boolean> = {};
      response.stages.forEach((stage, idx) => {
        if (stage.status === 'fail' || stage.status === 'warn') {
          initialExpanded[idx] = true;
        }
      });
      setExpandedStages(initialExpanded);
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setSimulateError(getErrMsg(err));
    } finally {
      if (simulateAbortRef.current === controller) {
        simulateAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setSimulating(false);
      }
    }
  }, [trigger, jsonValidation, headerRows, skipSignatureCheck]);

  const toggleStageExpanded = useCallback((idx: number) => {
    setExpandedStages((prev) => ({
      ...prev,
      [idx]: !prev[idx],
    }));
  }, []);

  const allStagesExpanded = useMemo(() => {
    if (!result || result.stages.length === 0) return false;
    return result.stages.every((_, idx) => Boolean(expandedStages[idx]));
  }, [result, expandedStages]);

  const handleToggleAllStages = useCallback(() => {
    if (!result) return;
    const nextValue = !allStagesExpanded;
    const nextState: Record<number, boolean> = {};
    result.stages.forEach((_, idx) => {
      nextState[idx] = nextValue;
    });
    setExpandedStages(nextState);
  }, [result, allStagesExpanded]);

  // ── 结果结论卡派生状态 ────────────────────────────────────────────────────

  const verdictInfo = useMemo(() => {
    if (!result) return null;
    const kind = resolveVerdict(result);
    if (kind === 'coalesce') {
      return {
        kind,
        title: L.verdictCoalesceTitle,
        description:
          result.coalesceConflict?.reason?.trim() || L.verdictCoalesceDesc,
        bg: token.colorInfoBg,
        border: token.colorInfoBorder,
        accent: token.colorPrimary,
        icon: <MergeCellsOutlined style={{ fontSize: 22, color: token.colorPrimary }} />,
      };
    }
    if (kind === 'dispatch') {
      return {
        kind,
        title: L.verdictDispatchTitle,
        description: L.verdictDispatchDesc,
        bg: token.colorSuccessBg,
        border: token.colorSuccessBorder,
        accent: token.colorSuccess,
        icon: <ThunderboltOutlined style={{ fontSize: 22, color: token.colorSuccess }} />,
      };
    }
    const blockingStage =
      result.stages.find((s) => s.status === 'fail') ??
      result.stages.find((s) => s.status === 'warn');
    const blockingLabel = blockingStage
      ? humanizeStageKey(blockingStage.stage, L.stageNameMap)
      : '';
    const blockingReason = blockingStage
      ? summarizeStageDetail(blockingStage.detail)
      : '';
    const hasFail = result.stages.some((s) => s.status === 'fail');
    return {
      kind,
      title: L.verdictBlockedTitle,
      description: L.verdictBlockedDesc(blockingLabel, blockingReason),
      bg: hasFail ? token.colorErrorBg : token.colorWarningBg,
      border: hasFail ? token.colorErrorBorder : token.colorWarningBorder,
      accent: hasFail ? token.colorError : token.colorWarning,
      icon: hasFail ? (
        <StopOutlined style={{ fontSize: 22, color: token.colorError }} />
      ) : (
        <ExclamationCircleOutlined
          style={{ fontSize: 22, color: token.colorWarning }}
        />
      ),
    };
  }, [result, L, token]);

  const stageStepItems: StepItem[] = useMemo(() => {
    if (!result) return [];
    return result.stages.map((stage, idx) => {
      const isExpanded = Boolean(expandedStages[idx]);
      const stageTitle = humanizeStageKey(stage.stage, L.stageNameMap);
      const summaryLine = summarizeStageDetail(stage.detail);

      let statusIcon = (
        <MinusCircleOutlined style={{ color: token.colorTextDisabled }} />
      );
      if (stage.status === 'pass') {
        statusIcon = (
          <CheckCircleOutlined style={{ color: token.colorSuccess }} />
        );
      } else if (stage.status === 'warn') {
        statusIcon = (
          <ExclamationCircleOutlined style={{ color: token.colorWarning }} />
        );
      } else if (stage.status === 'fail') {
        statusIcon = <CloseCircleOutlined style={{ color: token.colorError }} />;
      }

      const detailContent =
        stage.detail === undefined || stage.detail === null || stage.detail === '' ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {L.stageEmptyDetail}
          </Text>
        ) : typeof stage.detail === 'string' ? (
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 12,
              color: token.colorText,
            }}
          >
            {stage.detail}
          </pre>
        ) : (
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 12,
              color: token.colorText,
            }}
          >
            {JSON.stringify(stage.detail, null, 2)}
          </pre>
        );

      return {
        key: `${stage.stage}-${idx}`,
        status: mapStageToAntdStepStatus(stage.status),
        icon: statusIcon,
        title: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              width: '100%',
            }}
          >
            <Space size={6} wrap>
              <Text strong>{stageTitle}</Text>
              {renderStageStatusTag(stage.status, L.stageStatusLabels)}
              {typeof stage.durationMs === 'number' ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {stage.durationMs}ms
                </Text>
              ) : null}
            </Space>
            <Button
              type="link"
              size="small"
              icon={isExpanded ? <DownOutlined /> : <RightOutlined />}
              aria-expanded={isExpanded}
              data-testid={`simulator-stage-toggle-${idx}`}
              style={{ paddingInline: 4 }}
              onClick={() => toggleStageExpanded(idx)}
            >
              {isExpanded ? L.collapseStageBtn : L.expandStageBtn}
            </Button>
          </div>
        ),
        content: (
          <div style={{ paddingBottom: 6 }}>
            {!isExpanded && summaryLine ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {summaryLine}
              </Text>
            ) : null}
            {isExpanded ? (
              <div
                data-testid={`simulator-stage-detail-${idx}`}
                style={{
                  marginTop: 6,
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {detailContent}
              </div>
            ) : null}
          </div>
        ),
      };
    });
  }, [result, expandedStages, L, token, toggleStageExpanded]);

  const stageCounts = useMemo(() => {
    const counts: Record<InboundSimulationStageStatus, number> = {
      pass: 0,
      warn: 0,
      fail: 0,
      skipped: 0,
    };
    if (!result) return counts;
    for (const s of result.stages) {
      if (s.status in counts) {
        counts[s.status] += 1;
      }
    }
    return counts;
  }, [result]);

  return (
    <Drawer
      title={
        <Space size={8} wrap>
          <ExperimentOutlined style={{ color: token.colorPrimary }} />
          <span>{L.drawerTitle}</span>
          {trigger ? <Tag>{trigger.name}</Tag> : null}
          <Tag icon={<SafetyCertificateOutlined />} color="cyan">
            {L.dryRunTag}
          </Tag>
        </Space>
      }
      open={isOpen}
      size={isMobile ? 'default' : 'large'}
      styles={
        isMobile
          ? { wrapper: { width: '100%' } }
          : { wrapper: { width: 820 } }
      }
      onClose={onClose}
      data-testid="inbound-trigger-simulator-drawer"
      extra={
        <Button size="small" onClick={onClose}>
          {L.closeBtn}
        </Button>
      }
    >
      {trigger ? (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {/* 1. 顶部零副作用安全标识 */}
          <div data-testid="simulator-zero-side-effects-banner">
            <Alert
              type="info"
              showIcon
              icon={<SafetyCertificateOutlined />}
              title={L.safetyBannerTitle}
              description={
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  <Text style={{ fontSize: 13 }}>{L.safetyBannerDesc}</Text>
                  <Space size={6} wrap>
                    <Tag color="green" icon={<SafetyCertificateOutlined />}>
                      {L.badgeNoSession}
                    </Tag>
                    <Tag color="green" icon={<SafetyCertificateOutlined />}>
                      {L.badgeZeroWrites}
                    </Tag>
                  </Space>
                </Space>
              }
            />
          </div>

          {/* 触发器元数据只读概览 */}
          <Descriptions size="small" column={isMobile ? 1 : 2} bordered>
            <Descriptions.Item label={L.metaSource}>
              {renderSourceTag(trigger.sourceType, L.sourceLabels)}
            </Descriptions.Item>
            <Descriptions.Item label={L.metaStatus}>
              <Badge
                status={trigger.enabled ? 'success' : 'default'}
                text={trigger.enabled ? L.enabledTag : L.disabledTag}
              />
            </Descriptions.Item>
            <Descriptions.Item label={L.metaStrategy}>
              <Tag
                color={
                  trigger.sessionStrategy === 'reuse_active_steer'
                    ? 'processing'
                    : 'default'
                }
              >
                {L.strategyLabels[trigger.sessionStrategy]}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label={L.metaCoalesce}>
              {L.coalesceFmt(trigger.coalesceWindowSec)}
            </Descriptions.Item>
            <Descriptions.Item label={L.metaDedupPath}>
              {trigger.dedupKeyPath ? (
                <Text code>{trigger.dedupKeyPath}</Text>
              ) : trigger.sourceType === 'alertmanager' ? (
                <Text type="secondary">{L.alertmanagerAutoDedup}</Text>
              ) : (
                <Text type="secondary">—</Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={L.metaTarget}>
              <Space size={6} wrap>
                <Tag>{L.targetKindLabels[trigger.targetKind]}</Tag>
                <Text code style={{ fontSize: 12 }}>
                  {trigger.targetId}
                </Text>
              </Space>
            </Descriptions.Item>
          </Descriptions>

          {/* 2. 一键加载预设样例按钮组 */}
          <Card
            size="small"
            title={
              <Space size={8}>
                <span>{L.presetsTitle}</span>
                {samplesLoading ? (
                  <Space size={4}>
                    <Spin size="small" />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {L.presetsLoading}
                    </Text>
                  </Space>
                ) : null}
              </Space>
            }
          >
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Space size={8} wrap>
                {presets.map((preset) => {
                  const isActive = activePresetKey === preset.key;
                  const tooltipText = [preset.description, preset.signatureHeader]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <Tooltip key={preset.key} title={tooltipText || undefined}>
                      <Button
                        size="small"
                        type={isActive ? 'primary' : 'default'}
                        icon={renderSourceIcon(preset.sourceType)}
                        data-testid={`simulator-preset-${preset.key}`}
                        onClick={() => {
                          userEditedRef.current = true;
                          applyPresetToEditor(preset, true);
                        }}
                      >
                        {preset.label}
                      </Button>
                    </Tooltip>
                  );
                })}
              </Space>
              {samplesFallbackUsed ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {L.presetsFallbackNote}
                </Text>
              ) : null}
            </Space>
          </Card>

          {/* 3. JSON Payload 编辑器（实时语法校验 + 格式化 JSON） */}
          <Card
            size="small"
            title={
              <Space size={8} wrap>
                <CodeOutlined />
                <span>{L.payloadTitle}</span>
                {jsonValidation.valid ? (
                  <Tag
                    icon={<CheckCircleOutlined />}
                    color="success"
                    data-testid="simulator-json-status-valid"
                  >
                    {L.payloadValidTag}
                  </Tag>
                ) : (
                  <Tag
                    icon={<CloseCircleOutlined />}
                    color="error"
                    data-testid="simulator-json-status-invalid"
                  >
                    {L.payloadInvalidTag}
                  </Tag>
                )}
              </Space>
            }
            extra={
              <Space size={8}>
                {jsonValidation.valid ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L.payloadMetaFmt(
                      jsonValidation.keyCount,
                      jsonValidation.byteLength,
                    )}
                  </Text>
                ) : null}
                <Button
                  size="small"
                  icon={<CodeOutlined />}
                  disabled={!jsonValidation.valid}
                  data-testid="simulator-format-json-btn"
                  onClick={handleFormatJson}
                >
                  {L.formatJsonBtn}
                </Button>
              </Space>
            }
          >
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Input.TextArea
                rows={9}
                spellCheck={false}
                aria-label={L.payloadAriaLabel}
                data-testid="simulator-payload-input"
                value={payloadText}
                status={jsonValidation.valid ? undefined : 'error'}
                style={{
                  fontFamily:
                    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: 12,
                }}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setPayloadText(e.target.value);
                }}
              />
              {!jsonValidation.valid && jsonValidation.errorMessage ? (
                <Alert
                  type="error"
                  showIcon
                  data-testid="simulator-json-error-alert"
                  title={jsonValidation.errorMessage}
                />
              ) : null}
            </Space>
          </Card>

          {/* 4. HTTP Headers 键值编辑器 */}
          <Card
            size="small"
            title={
              <Space size={8}>
                <KeyOutlined />
                <span>{L.headersTitle}</span>
                <Badge
                  count={validHeaderCount}
                  showZero
                  color={token.colorPrimary}
                />
              </Space>
            }
            extra={
              <Space size={6}>
                {headerRows.length > 0 ? (
                  <Button
                    size="small"
                    type="text"
                    onClick={handleClearHeaders}
                    data-testid="simulator-clear-headers-btn"
                  >
                    {L.headersClearBtn}
                  </Button>
                ) : null}
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={handleAddHeaderRow}
                  data-testid="simulator-add-header-btn"
                >
                  {L.headersAddBtn}
                </Button>
              </Space>
            }
          >
            {headerRows.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {L.headersEmpty}
              </Text>
            ) : (
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                {headerRows.map((row, idx) => (
                  <div
                    key={row.id}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center',
                      flexWrap: isMobile ? 'wrap' : 'nowrap',
                    }}
                  >
                    <Input
                      size="small"
                      value={row.key}
                      placeholder={L.headerKeyPlaceholder}
                      aria-label={L.headerKeyAria(idx)}
                      data-testid={`simulator-header-key-${idx}`}
                      style={{
                        flex: '0 0 38%',
                        minWidth: 140,
                        fontFamily:
                          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      }}
                      onChange={(e) =>
                        handleHeaderChange(row.id, 'key', e.target.value)
                      }
                    />
                    <Input
                      size="small"
                      value={row.value}
                      placeholder={L.headerValuePlaceholder}
                      aria-label={L.headerValueAria(idx)}
                      data-testid={`simulator-header-value-${idx}`}
                      style={{
                        flex: 1,
                        minWidth: 160,
                        fontFamily:
                          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      }}
                      onChange={(e) =>
                        handleHeaderChange(row.id, 'value', e.target.value)
                      }
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={L.headerRemoveAria(idx)}
                      data-testid={`simulator-header-remove-${idx}`}
                      onClick={() => handleRemoveHeaderRow(row.id)}
                    />
                  </div>
                ))}
                {duplicateHeaders ? (
                  <Text type="warning" style={{ fontSize: 12 }}>
                    {L.headersDuplicateWarn}
                  </Text>
                ) : null}
              </Space>
            )}
          </Card>

          {/* 5. 跳过签名校验开关 + 模拟演练操作栏 */}
          <div
            style={{
              display: 'flex',
              alignItems: isMobile ? 'flex-start' : 'center',
              justifyContent: 'space-between',
              flexDirection: isMobile ? 'column' : 'row',
              gap: 12,
              padding: '12px 16px',
              borderRadius: token.borderRadiusLG,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space align="start" size={10}>
              <Switch
                checked={skipSignatureCheck}
                onChange={setSkipSignatureCheck}
                aria-label={L.skipSigLabel}
                data-testid="simulator-skip-signature-switch"
              />
              <div>
                <Text strong style={{ display: 'block', lineHeight: 1.4 }}>
                  {L.skipSigLabel}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {skipSignatureCheck ? L.skipSigOnHint : L.skipSigOffHint}
                </Text>
              </div>
            </Space>

            <Space size={8} style={{ flexShrink: 0 }}>
              <Button
                icon={<ReloadOutlined />}
                disabled={simulating}
                onClick={handleReset}
                data-testid="simulator-reset-btn"
              >
                {L.resetBtn}
              </Button>
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={simulating}
                disabled={!jsonValidation.valid || simulating}
                onClick={() => void handleRunSimulation()}
                data-testid="simulator-run-btn"
              >
                {simulating ? L.runningBtn : L.runBtn}
              </Button>
            </Space>
          </div>

          {/* 模拟请求失败错误提示 */}
          {simulateError ? (
            <Alert
              type="error"
              showIcon
              closable
              onClose={() => setSimulateError(null)}
              data-testid="simulator-error-alert"
              title={L.simulateFailedTitle}
              description={simulateError}
              action={
                <Button
                  size="small"
                  danger
                  onClick={() => void handleRunSimulation()}
                >
                  {L.retryBtn}
                </Button>
              }
            />
          ) : null}

          {/* 6. 模拟结果展示区 */}
          {result && verdictInfo ? (
            <Space
              orientation="vertical"
              size={14}
              style={{ width: '100%' }}
              data-testid="simulator-result-panel"
            >
              {/* 6.1 醒目结论卡 */}
              <div
                data-testid="simulator-verdict-card"
                data-verdict={verdictInfo.kind}
                style={{
                  padding: '16px 18px',
                  borderRadius: token.borderRadiusLG,
                  background: verdictInfo.bg,
                  border: `1px solid ${verdictInfo.border}`,
                }}
              >
                <Space orientation="vertical" size={10} style={{ width: '100%' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space align="start" size={12}>
                      <div style={{ marginTop: 2 }}>{verdictInfo.icon}</div>
                      <div>
                        <Text
                          strong
                          style={{
                            fontSize: 16,
                            color: verdictInfo.accent,
                            display: 'block',
                          }}
                        >
                          {verdictInfo.title}
                        </Text>
                        <Paragraph
                          style={{
                            margin: '4px 0 0',
                            fontSize: 13,
                            color: token.colorText,
                          }}
                        >
                          {verdictInfo.description}
                        </Paragraph>
                      </div>
                    </Space>

                    <Space size={6} wrap>
                      <Tag color="green" icon={<SafetyCertificateOutlined />}>
                        {`sessionCreated: ${String(result.sideEffects.sessionCreated)}`}
                      </Tag>
                      <Tag color="green" icon={<SafetyCertificateOutlined />}>
                        {`databaseMutations: ${result.sideEffects.databaseMutations}`}
                      </Tag>
                    </Space>
                  </div>

                  {isCoalesceMatched(result.coalesceConflict) &&
                  (result.coalesceConflict?.activeSessionId ||
                    typeof result.coalesceConflict?.remainingWindowSec ===
                      'number') ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                        paddingTop: 8,
                        borderTop: `1px dashed ${verdictInfo.border}`,
                      }}
                    >
                      <Space size={8} wrap>
                        {result.coalesceConflict?.activeSessionId ? (
                          <>
                            <Text strong style={{ fontSize: 12 }}>
                              {L.activeSessionLabel}
                            </Text>
                            <Tag
                              color="purple"
                              style={{ fontFamily: 'monospace' }}
                              data-testid="simulator-coalesce-session-id"
                            >
                              {result.coalesceConflict.activeSessionId}
                            </Tag>
                            <Button
                              size="small"
                              type="text"
                              icon={<CopyOutlined />}
                              aria-label={L.copyBtn}
                              onClick={() =>
                                void handleCopy(
                                  result.coalesceConflict?.activeSessionId ??
                                    '',
                                  L.copiedSession,
                                )
                              }
                            />
                          </>
                        ) : null}
                        {typeof result.coalesceConflict?.remainingWindowSec ===
                        'number' ? (
                          <Tag color="gold">
                            {L.verdictCoalesceRemainingFmt(
                              result.coalesceConflict.remainingWindowSec,
                            )}
                          </Tag>
                        ) : null}
                      </Space>

                      {onOpenSession &&
                      result.coalesceConflict?.activeSessionId ? (
                        <Button
                          size="small"
                          type="link"
                          icon={<ExportOutlined />}
                          onClick={() =>
                            onOpenSession(
                              result.coalesceConflict?.activeSessionId ?? '',
                            )
                          }
                        >
                          {L.openSessionBtn}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Space>
              </div>

              {/* 6.2 5 阶段流水线步骤条 */}
              <Card
                size="small"
                data-testid="simulator-stages-card"
                title={
                  <Space size={8} wrap>
                    <span>{L.stagesCardTitle}</span>
                    <Badge
                      count={result.stages.length}
                      showZero
                      color={token.colorPrimary}
                    />
                    {stageCounts.pass > 0 ? (
                      <Tag color="success">
                        {`${L.stageStatusLabels.pass} ${stageCounts.pass}`}
                      </Tag>
                    ) : null}
                    {stageCounts.warn > 0 ? (
                      <Tag color="warning">
                        {`${L.stageStatusLabels.warn} ${stageCounts.warn}`}
                      </Tag>
                    ) : null}
                    {stageCounts.fail > 0 ? (
                      <Tag color="error">
                        {`${L.stageStatusLabels.fail} ${stageCounts.fail}`}
                      </Tag>
                    ) : null}
                    {stageCounts.skipped > 0 ? (
                      <Tag color="default">
                        {`${L.stageStatusLabels.skipped} ${stageCounts.skipped}`}
                      </Tag>
                    ) : null}
                  </Space>
                }
                extra={
                  result.stages.length > 0 ? (
                    <Button
                      size="small"
                      type="link"
                      data-testid="simulator-toggle-all-stages-btn"
                      onClick={handleToggleAllStages}
                    >
                      {allStagesExpanded ? L.collapseAllBtn : L.expandAllBtn}
                    </Button>
                  ) : null
                }
              >
                <Steps
                  orientation="vertical"
                  size="small"
                  items={stageStepItems}
                />
              </Card>

              {/* 6.3 计算出的 Dedupe Key */}
              <Card
                size="small"
                data-testid="simulator-dedupe-key-card"
                title={L.dedupeCardTitle}
                extra={
                  result.computedDedupeKey ? (
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      data-testid="simulator-copy-dedupe-btn"
                      onClick={() =>
                        void handleCopy(
                          result.computedDedupeKey ?? '',
                          L.copiedDedupe,
                        )
                      }
                    >
                      {L.copyBtn}
                    </Button>
                  ) : null
                }
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  {result.computedDedupeKey ? (
                    <Tag
                      color="blue"
                      data-testid="simulator-dedupe-key-value"
                      style={{
                        fontFamily:
                          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        fontSize: 13,
                        padding: '3px 8px',
                        whiteSpace: 'normal',
                        wordBreak: 'break-all',
                      }}
                    >
                      {result.computedDedupeKey}
                    </Tag>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 13 }}>
                      {L.dedupeNone}
                    </Text>
                  )}

                  {!isCoalesceMatched(result.coalesceConflict) ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {L.coalesceNoConflict}
                    </Text>
                  ) : null}
                </Space>
              </Card>

              {/* 6.4 渲染后的最终提示词预览 */}
              <Card
                size="small"
                data-testid="simulator-rendered-prompt-card"
                title={
                  <Space size={8}>
                    <span>{L.promptCardTitle}</span>
                    {result.renderedPrompt ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {L.promptCharsFmt(result.renderedPrompt.length)}
                      </Text>
                    ) : null}
                  </Space>
                }
                extra={
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    disabled={!result.renderedPrompt}
                    data-testid="simulator-copy-prompt-btn"
                    onClick={() =>
                      void handleCopy(
                        result.renderedPrompt ?? '',
                        L.copiedPrompt,
                      )
                    }
                  >
                    {L.copyBtn}
                  </Button>
                }
              >
                {result.renderedPrompt ? (
                  <pre
                    data-testid="simulator-rendered-prompt-preview"
                    style={{
                      margin: 0,
                      padding: 12,
                      borderRadius: token.borderRadius,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      fontFamily:
                        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      fontSize: 12,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: 280,
                      overflowY: 'auto',
                    }}
                  >
                    {result.renderedPrompt}
                  </pre>
                ) : (
                  <Text type="secondary" style={{ fontSize: 13 }}>
                    {L.promptEmpty}
                  </Text>
                )}
              </Card>
            </Space>
          ) : null}
        </Space>
      ) : null}
    </Drawer>
  );
}

export default InboundTriggerSimulatorDrawer;
