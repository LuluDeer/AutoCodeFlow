// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3177 > 900、InboundTriggersPage@L896 函数体 2400 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 企业级签名入站事件触发器管理台（W45-6 / UI-21）。
 *
 * 完整覆盖运维闭环：
 * 1. 触发器列表：来源协议标签、目标路由、会话策略（隔离 vs 活跃 Steer 合并）、防风暴合并窗、
 *    掩码密钥 + 一键轮换、一键复制 Ingest URL、启停开关；
 * 2. 新建/编辑弹窗：GitHub PR / Alertmanager / GitLab Pipeline 快捷预设、可视化 AND 匹配规则编辑器、
 *    去重键路径、合并窗秒数、提示词模板（`{{payload.xxx}}`）；
 * 3. 一次性签名密钥揭示弹窗：创建或轮换后立刻展示明文密钥、Ingest URL、Webhook 配置指引与可复制 `curl` 命令；
 * 4. 试跑模拟器抽屉（`/test`）：零副作用模拟 JSON 载荷，逐条展示规则命中、去重键提取与提示词渲染结果；
 * 5. 投递流水抽屉（`/deliveries`）：彩色展示 6 种处置状态，支持按状态/去重键筛选与 `sessionId` 一键跳转。
 */
import '../../styles/ux-enterprise-pages.css';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Row,
  Segmented,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AlertOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DeploymentUnitOutlined,
  EditOutlined,
  ExperimentOutlined,
  ExportOutlined,
  GithubOutlined,
  GitlabOutlined,
  HistoryOutlined,
  KeyOutlined,
  MergeCellsOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  SyncOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import {
  INBOUND_TRIGGER_DELIVERY_STATUSES,
  INBOUND_TRIGGER_MATCH_OPS,
  INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC,
  INBOUND_TRIGGER_MAX_MATCH_RULES,
  INBOUND_TRIGGER_SOURCE_TYPES,
  buildInboundTriggerIngestUrl,
  inboundTriggersApi,
  type CreateInboundTriggerPayload,
  type InboundTriggerDeliveryStatus,
  type InboundTriggerDeliveryView,
  type InboundTriggerMatchOp,
  type InboundTriggerMatchRule,
  type InboundTriggerRuleEval,
  type InboundTriggerSessionStrategy,
  type InboundTriggerSourceType,
  type InboundTriggerTargetKind,
  type InboundTriggerTestResult,
  type InboundTriggerView,
  type InboundTriggerWithSecret,
  type UpdateInboundTriggerPayload,
} from '../../api/inboundTriggers';
import { employeesApi, type Employee } from '../../api/employees';
import { projectsApi, type ProjectViewRow } from '../../api/projects';
import { tasksApi, type Task } from '../../api/tasks';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
const SourceInvestigationsAndEmailPanel = lazy(
  () => import('./SourceInvestigationsAndEmailPanel'),
);
const ImWarRoomPanel = lazy(
  () => import('../im-warroom/ImWarRoomPanel'),
);
const InboundTriggerLiveInspectorDrawer = lazy(() =>
  import('./InboundTriggerLiveInspectorDrawer').then((m) => ({
    default: m.InboundTriggerLiveInspectorDrawer,
  })),
);
const InboundTriggerSimulatorDrawer = lazy(() =>
  import('./InboundTriggerSimulatorDrawer').then((m) => ({
    default: m.InboundTriggerSimulatorDrawer,
  })),
);
const CronGovernanceDrawer = lazy(
  () => import('../../components/scheduler/CronGovernanceDrawer'),
);
const DependencyDagBlastModal = lazy(
  () => import('../../components/scheduler/DependencyDagBlastModal'),
);
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Paragraph, Text } = Typography;

const DEFAULT_PAGE_SIZE = 20;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COALESCE_QUICK_SECONDS = [0, 60, 180, 300, 900] as const;

const PROMPT_PLACEHOLDER_CHIPS = [
  '{{payload}}',
  '{{payload.status}}',
  '{{payload.commonLabels.alertname}}',
  '{{payload.commonLabels.severity}}',
  '{{payload.commonAnnotations.summary}}',
  '{{payload.repository.full_name}}',
  '{{payload.pull_request.title}}',
  '{{payload.pull_request.html_url}}',
  '{{payload.object_attributes.ref}}',
] as const;

interface TriggerFormValues {
  name: string;
  sourceType: InboundTriggerSourceType;
  projectId?: string | null;
  targetKind: InboundTriggerTargetKind;
  targetId: string;
  sessionStrategy: InboundTriggerSessionStrategy;
  coalesceWindowSec: number;
  dedupKeyPath?: string;
  matchRules: Array<{
    path?: string;
    op?: InboundTriggerMatchOp;
    value?: string;
  }>;
  promptTemplate: string;
  enabled: boolean;
}

interface SecretRevealState {
  mode: 'created' | 'rotated';
  trigger: InboundTriggerWithSecret;
}

type PresetKey = 'github_pr' | 'alertmanager_alert' | 'gitlab_pipeline';

interface TriggerPreset {
  key: PresetKey;
  sourceType: InboundTriggerSourceType;
  name: string;
  matchRules: InboundTriggerMatchRule[];
  dedupKeyPath: string;
  coalesceWindowSec: number;
  sessionStrategy: InboundTriggerSessionStrategy;
  promptTemplate: string;
}

function getPresets(isZh: boolean): TriggerPreset[] {
  return [
    {
      key: 'github_pr',
      sourceType: 'github',
      name: isZh ? 'GitHub PR 自动代码审查' : 'GitHub PR Automated Review',
      matchRules: [
        { path: 'action', op: 'eq', value: 'opened' },
        { path: 'pull_request.number', op: 'exists' },
      ],
      dedupKeyPath: 'pull_request.html_url',
      coalesceWindowSec: 120,
      sessionStrategy: 'reuse_active_steer',
      promptTemplate: isZh
        ? '收到 GitHub PR 事件：仓库 {{payload.repository.full_name}} #{{payload.pull_request.number}}「{{payload.pull_request.title}}」（作者：{{payload.sender.login}}，链接：{{payload.pull_request.html_url}}）。请检查变更风险、边界条件与安全隐患，输出结构化评审意见。'
        : 'Received GitHub PR event for {{payload.repository.full_name}} #{{payload.pull_request.number}} "{{payload.pull_request.title}}" by {{payload.sender.login}} ({{payload.pull_request.html_url}}). Review code changes, edge cases, and security risks, then provide structured feedback.',
    },
    {
      key: 'alertmanager_alert',
      sourceType: 'alertmanager',
      name: isZh
        ? 'Alertmanager 生产严重告警排查'
        : 'Alertmanager Critical Alert Triage',
      matchRules: [
        { path: 'status', op: 'eq', value: 'firing' },
        { path: 'commonLabels.severity', op: 'eq', value: 'critical' },
      ],
      dedupKeyPath: 'commonLabels.alertname',
      coalesceWindowSec: 300,
      sessionStrategy: 'reuse_active_steer',
      promptTemplate: isZh
        ? '收到 Alertmanager 告警：{{payload.commonLabels.alertname}}（级别：{{payload.commonLabels.severity}}，状态：{{payload.status}}，服务：{{payload.commonLabels.service}}）。摘要：{{payload.commonAnnotations.summary}}。请立即排查根因、评估影响面并给出止损建议。'
        : 'Alertmanager alert fired: {{payload.commonLabels.alertname}} (severity: {{payload.commonLabels.severity}}, status: {{payload.status}}, service: {{payload.commonLabels.service}}). Summary: {{payload.commonAnnotations.summary}}. Investigate root cause, assess blast radius, and propose mitigation.',
    },
    {
      key: 'gitlab_pipeline',
      sourceType: 'gitlab',
      name: isZh
        ? 'GitLab Pipeline 失败自动诊断'
        : 'GitLab Pipeline Failure Diagnostics',
      matchRules: [
        { path: 'object_kind', op: 'eq', value: 'pipeline' },
        { path: 'object_attributes.status', op: 'eq', value: 'failed' },
      ],
      dedupKeyPath: 'object_attributes.ref',
      coalesceWindowSec: 180,
      sessionStrategy: 'reuse_active_steer',
      promptTemplate: isZh
        ? 'GitLab 流水线失败：项目 {{payload.project.path_with_namespace}}，Pipeline #{{payload.object_attributes.id}}，分支 {{payload.object_attributes.ref}}，提交「{{payload.commit.message}}」。请分析失败原因并给出修复步骤。'
        : 'GitLab pipeline failed for {{payload.project.path_with_namespace}} (Pipeline #{{payload.object_attributes.id}}, ref {{payload.object_attributes.ref}}, commit "{{payload.commit.message}}"). Diagnose the failure and provide actionable fix steps.',
    },
  ];
}

function getSamplePayload(
  sourceType: InboundTriggerSourceType,
): Record<string, unknown> {
  switch (sourceType) {
    case 'github':
      return {
        action: 'opened',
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
      };
    case 'gitlab':
      return {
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
      };
    case 'alertmanager':
      return {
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
      };
    case 'hmac_generic':
      return {
        event: 'deployment.failed',
        environment: 'production',
        service: 'order-worker',
        releaseId: 'rel-20261226-04',
        summary: 'Canary health check timed out after 120s',
      };
  }
}

function buildWebhookCurlSnippet(
  sourceType: InboundTriggerSourceType,
  ingestUrl: string,
  signingSecret: string,
): string {
  const sampleBody = JSON.stringify(getSamplePayload(sourceType));
  const escapedBody = sampleBody.replace(/'/g, `'\\''`);
  switch (sourceType) {
    case 'github':
      return [
        `SECRET='${signingSecret}'`,
        `BODY='${escapedBody}'`,
        `SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')"`,
        `curl -i -X POST '${ingestUrl}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H "X-Hub-Signature-256: $SIG" \\`,
        `  -H 'X-GitHub-Event: pull_request' \\`,
        `  -H "X-GitHub-Delivery: $(uuidgen 2>/dev/null || date +%s)" \\`,
        `  --data-raw "$BODY"`,
      ].join('\n');
    case 'gitlab':
      return [
        `SECRET='${signingSecret}'`,
        `BODY='${escapedBody}'`,
        `curl -i -X POST '${ingestUrl}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H "X-Gitlab-Token: $SECRET" \\`,
        `  -H 'X-Gitlab-Event: Pipeline Hook' \\`,
        `  -H "X-Gitlab-Event-UUID: $(uuidgen 2>/dev/null || date +%s)" \\`,
        `  --data-raw "$BODY"`,
      ].join('\n');
    case 'alertmanager':
      return [
        `SECRET='${signingSecret}'`,
        `BODY='${escapedBody}'`,
        `curl -i -X POST '${ingestUrl}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H "Authorization: Bearer $SECRET" \\`,
        `  -H "X-ACF-Delivery-ID: $(uuidgen 2>/dev/null || date +%s)" \\`,
        `  --data-raw "$BODY"`,
      ].join('\n');
    case 'hmac_generic':
      return [
        `SECRET='${signingSecret}'`,
        `BODY='${escapedBody}'`,
        `SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')"`,
        `curl -i -X POST '${ingestUrl}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H "X-ACF-Signature: $SIG" \\`,
        `  -H 'X-ACF-Event-Type: deployment.failed' \\`,
        `  -H "X-ACF-Delivery-ID: $(uuidgen 2>/dev/null || date +%s)" \\`,
        `  --data-raw "$BODY"`,
      ].join('\n');
  }
}

function buildAlertmanagerYamlSnippet(
  ingestUrl: string,
  signingSecret: string,
): string {
  return [
    'receivers:',
    '  - name: autocodeflow-inbound',
    '    webhook_configs:',
    `      - url: '${ingestUrl}'`,
    '        send_resolved: true',
    '        http_config:',
    '          authorization:',
    '            type: Bearer',
    `            credentials: '${signingSecret}'`,
  ].join('\n');
}

function shortUuid(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function isRequestCanceled(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return (
    e.code === 'ERR_CANCELED' ||
    e.name === 'CanceledError' ||
    e.name === 'AbortError'
  );
}

const COPY = {
  zh: {
    pageTitle: '入站事件触发器',
    pageDesc:
      '接收经恒时签名的 GitHub、GitLab、Alertmanager 与通用 HMAC Webhook 事件，按规则过滤、去重防风暴合并并自动路由至数字员工或自动化任务。',
    refresh: '刷新',
    createBtn: '新建触发器',
    kpiTotal: '触发器总数',
    kpiEnabled: '本页已启用',
    kpiSteer: '活跃会话 Steer 合并',
    kpiProtocols: '支持验签协议',
    filterSource: '来源类型',
    filterTarget: '目标类型',
    filterStatus: '启停状态',
    filterProject: '关联项目',
    all: '全部',
    enabled: '已启用',
    disabled: '已停用',
    resetFilters: '重置筛选',
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: '通用 HMAC',
    } as Record<InboundTriggerSourceType, string>,
    sourceAuthHints: {
      github: '校验 X-Hub-Signature-256 (sha256=<hex>)；幂等头 X-GitHub-Delivery',
      gitlab: '恒时校验 X-Gitlab-Token；幂等头 X-Gitlab-Event-UUID',
      alertmanager:
        '支持 Authorization: Bearer <secret> 或 X-ACF-Signature (sha256=<hex>)；默认自动提取 groupKey / alertname 去重',
      hmac_generic:
        '校验 X-ACF-Signature (sha256=<hex>)；可选 X-ACF-Delivery-ID 与 X-ACF-Event-Type',
    } as Record<InboundTriggerSourceType, string>,
    targetKindLabels: {
      employee: '数字员工',
      task: '自动化任务',
    } as Record<InboundTriggerTargetKind, string>,
    strategyLabels: {
      isolated: '新开隔离会话',
      reuse_active_steer: '活跃会话 Steer 合并注入',
    } as Record<InboundTriggerSessionStrategy, string>,
    strategyDesc: {
      isolated: '每次命中独立创建新会话，适合互不干扰的离散事件',
      reuse_active_steer:
        '24h 内复用同触发器/同去重键的活跃会话并 Steer 注入，避免告警风暴反复拉起新会话',
    } as Record<InboundTriggerSessionStrategy, string>,
    opLabels: {
      eq: '等于 (eq)',
      contains: '包含 (contains)',
      regex: '正则 (regex)',
      exists: '存在 (exists)',
    } as Record<InboundTriggerMatchOp, string>,
    deliveryStatusLabels: {
      accepted: '已受理',
      deduplicated: '幂等去重',
      coalesced: '风暴窗合并',
      filtered: '规则过滤',
      dispatched: '已派发',
      failed: '派发失败',
    } as Record<InboundTriggerDeliveryStatus, string>,
    colName: '触发器名称与接入地址',
    colSource: '来源类型',
    colTarget: '路由目标',
    colStrategy: '会话与防风暴策略',
    colSecret: '签名密钥',
    colEnabled: '启用',
    colActions: '操作',
    copyIngestUrl: '复制 Ingest URL',
    copiedIngestUrl: '已复制完整 Ingest URL',
    copiedSecret: '已复制签名密钥',
    copiedSnippet: '已复制配置片段',
    copiedPrompt: '已复制渲染后的提示词',
    copiedId: '已复制 ID',
    copyFailed: '复制失败，请手动选中复制',
    coalesceWindowFmt: (sec: number) =>
      sec > 0 ? `合并窗 ${sec}s` : '关闭防风暴合并',
    rulesCountFmt: (count: number) =>
      count > 0 ? `${count} 条规则 (AND)` : '全量放行',
    dedupKeyLabel: '去重键',
    alertmanagerAutoDedup: 'Alertmanager 自动提取',
    rotateBtn: '轮换',
    rotateConfirmTitle: '确认轮换签名密钥？',
    rotateConfirmDesc:
      '立即签发新的 256-bit 签名密钥并作废旧密钥。使用旧密钥的外部 Webhook 将立刻验签失败。',
    rotateOk: '立即轮换',
    rotateSuccess: '已签发新签名密钥，请立刻复制保存',
    deleteBtn: '删除',
    deleteConfirmTitle: '确认删除该入站触发器？',
    deleteConfirmDesc: '删除后外部入站请求将返回 404，关联投递流水也将被清理。',
    deleteSuccess: '触发器已删除',
    toggleEnabledOn: '触发器已启用',
    toggleEnabledOff: '触发器已停用',
    testBtn: '试跑',
    deliveriesBtn: '流水',
    editBtn: '编辑',
    cancel: '取消',
    confirm: '确认',
    save: '保存',
    createSubmit: '创建并生成密钥',
    emptyTitle: '暂无入站事件触发器',
    emptyDesc:
      '创建一个签名 Webhook 触发器，将 GitHub PR、Alertmanager 告警或 GitLab Pipeline 自动路由给数字员工。',
    loadFail: '加载入站触发器列表失败',
    retry: '重试',
    totalFmt: (total: number) => `共 ${total} 条`,
    modalCreateTitle: '新建入站事件触发器',
    modalEditTitle: '编辑入站事件触发器',
    presetsLabel: '运维快捷预设（一键填充推荐规则与模板）：',
    presetApplied: (name: string) => `已填充预设「${name}」`,
    fieldName: '触发器名称',
    fieldNamePlaceholder: '例如：生产 Alertmanager 严重告警自动排查',
    fieldNameReq: '请输入触发器名称',
    fieldSourceType: '事件源适配器',
    fieldProject: '关联项目（可选）',
    fieldProjectPlaceholder: '不限项目 / 默认归属',
    fieldEnabled: '创建后立即启用',
    fieldTargetKind: '目标类型',
    fieldTargetId: '路由目标',
    fieldTargetSelectPlaceholder: (kind: InboundTriggerTargetKind) =>
      kind === 'employee'
        ? '搜索并选择数字员工'
        : '搜索并选择自动化任务',
    fieldTargetManualPlaceholder: '输入目标 UUID（例如 550e8400-e29b-41d4-a716-446655440000）',
    fieldTargetManualToggle: '手动填 UUID',
    fieldTargetReq: '请选择或输入合法的目标 UUID',
    fieldTargetUuidInvalid: '请输入标准 UUID 格式',
    fieldSessionStrategy: '会话策略',
    fieldCoalesceWindow: '防风暴合并窗口（秒）',
    fieldCoalesceTooltip:
      '相同去重键在该秒数窗口内的重复事件会被标记为 coalesced 不重复派发；填 0 表示关闭合并（上限 86400 秒）。',
    fieldDedupKeyPath: '去重合并键 JSON 路径（可选）',
    fieldDedupKeyPlaceholder:
      '例如：commonLabels.alertname 或 pull_request.html_url',
    fieldDedupKeyExtra:
      '支持点分与下标（如 alerts[0].labels.alertname）；Alertmanager 留空时默认提取 groupKey / commonLabels.alertname。',
    fieldMatchRules: '载荷匹配规则（AND 逻辑，留空表示放行全部验签通过事件）',
    rulePathPlaceholder: 'JSON 路径，如 commonLabels.severity',
    rulePathReq: '必填路径',
    ruleValuePlaceholder: '匹配值，如 critical',
    ruleValueReq: '必填值',
    ruleValueDisabledPlaceholder: 'exists 无需填写',
    addRule: '添加匹配规则',
    maxRulesHint: `最多支持 ${INBOUND_TRIGGER_MAX_MATCH_RULES} 条规则`,
    fieldPromptTemplate: '提示词模板',
    fieldPromptPlaceholder:
      '收到事件 {{payload.commonLabels.alertname}}，请立刻排查并给出处置建议。',
    fieldPromptReq: '请输入提示词模板',
    promptChipHint: '点击插入载荷变量（支持 {{payload}} 与 {{payload.xxx}}）：',
    updateSuccess: '触发器配置已更新',
    secretModalCreatedTitle: '触发器已创建 — 请立即保存签名密钥',
    secretModalRotatedTitle: '签名密钥已轮换 — 请立即更新外部 Webhook',
    secretOneTimeWarningTitle: '明文签名密钥仅在此处展示一次',
    secretOneTimeWarningDesc:
      '服务端仅保存密文。关闭弹窗后将无法再次查看此密钥；如遗失请点击列表中的「轮换」重新生成。',
    secretIngestUrlLabel: 'Webhook 接入地址（Ingest URL）',
    secretValueLabel: '签名密钥（Signing Secret）',
    secretTabGuide: '平台配置指引',
    secretTabCurl: 'curl 验签测试命令',
    secretSavedClose: '我已妥善保存密钥，关闭',
    copyBtn: '复制',
    guideSteps: {
      github: [
        '打开目标仓库或组织的 Settings → Webhooks → Add webhook。',
        'Payload URL 填写上方 Ingest URL；Content type 选择 application/json。',
        'Secret 填写上方签名密钥；平台将通过 X-Hub-Signature-256 (HMAC-SHA256) 恒时验签，并以 X-GitHub-Delivery 自动幂等去重。',
      ],
      gitlab: [
        '打开项目或群组的 Settings → Webhooks → Add new webhook。',
        'URL 填写上方 Ingest URL；Secret token 填写上方签名密钥。',
        '平台将恒时校验 X-Gitlab-Token，并以 X-Gitlab-Event-UUID 自动幂等去重。',
      ],
      alertmanager: [
        '在 alertmanager.yml 中新增 webhook_configs 接收器（配置示例见下方 YAML）。',
        '推荐通过 Authorization: Bearer <Signing Secret> 鉴权，亦支持 X-ACF-Signature: sha256=<hmac-hex>。',
        '平台默认提取 groupKey / commonLabels.alertname 参与防风暴合并窗与活跃会话 Steer 注入。',
      ],
      hmac_generic: [
        '在调用方使用上方 Signing Secret 对 HTTP 原始请求体（Raw Body）计算 HMAC-SHA256 Hex 摘要。',
        '发送 POST application/json 至 Ingest URL，并附带请求头 X-ACF-Signature: sha256=<64-hex>。',
        '建议附带 X-ACF-Delivery-ID（用于幂等去重）与 X-ACF-Event-Type（用于审计摘要）。',
      ],
    } as Record<InboundTriggerSourceType, string[]>,
    testDrawerTitle: '载荷试跑模拟器（零副作用）',
    testDrawerAlert:
      '本测试仅评估规则匹配、去重键提取与提示词渲染，不写入投递流水，也不会实际触发员工或任务执行。',
    testPayloadLabel: '模拟入站 JSON 载荷',
    testLoadSample: '填入样例：',
    testFormatJson: '格式化 JSON',
    testJsonInvalid: 'JSON 格式无效，请填写合法的 JSON 对象（须为 {...} 键值对）',
    testRunBtn: '运行模拟测试',
    testMatchedTitle: '规则全部命中 — 入站事件将进入去重/合并并派发目标',
    testFilteredTitle: '未命中全部规则 — 入站事件将被过滤（filtered）',
    testDedupKeyExtracted: '提取的去重键 (dedupKey)',
    testDedupKeyNone: '未提取（不按去重键合并）',
    testRuleResultsTitle: '逐条规则评估结果',
    testNoRulesPass: '当前未配置匹配规则，所有验签通过的载荷均默认放行。',
    testColRulePath: '路径',
    testColRuleOp: '运算符',
    testColRuleExpected: '期望值',
    testColRuleActual: '实际值预览',
    testColRuleResult: '命中',
    testHit: '命中',
    testMiss: '未命中',
    testRenderedPromptTitle: '渲染后的最终提示词',
    testPayloadSummaryTitle: '载荷摘要 (payloadSummary)',
    deliveriesDrawerTitle: '投递与去重合并流水',
    deliveriesFilterStatus: '按处置状态筛选',
    deliveriesFilterDedup: '按 dedupKey 精确搜索',
    deliveriesEmpty: '暂无投递流水记录',
    deliveriesLoadFail: '加载投递流水失败',
    delivColTime: '接收时间',
    delivColStatus: '处置状态',
    delivColKeys: '投递 ID / 去重键',
    delivColSession: '关联会话',
    delivColSummary: '摘要与错误',
    delivOpenSession: '直达会话',
    delivNoSession: '—',
    delivClickFilterTip: '点击按该去重键筛选',
    delivPayloadJson: '完整载荷摘要 (payloadSummary)',
    delivErrorDetail: '失败详情',
  },
  en: {
    pageTitle: 'Inbound Event Triggers',
    pageDesc:
      'Ingest constant-time verified webhooks from GitHub, GitLab, Alertmanager, and generic HMAC sources with rule matching, storm coalescing, and routing to Digital Employees or Tasks.',
    refresh: 'Refresh',
    createBtn: 'New Trigger',
    kpiTotal: 'Total Triggers',
    kpiEnabled: 'Enabled (Page)',
    kpiSteer: 'Active Steer Merge',
    kpiProtocols: 'Verified Protocols',
    filterSource: 'Source Type',
    filterTarget: 'Target Kind',
    filterStatus: 'Status',
    filterProject: 'Project',
    all: 'All',
    enabled: 'Enabled',
    disabled: 'Disabled',
    resetFilters: 'Reset',
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: 'Generic HMAC',
    } as Record<InboundTriggerSourceType, string>,
    sourceAuthHints: {
      github:
        'Verifies X-Hub-Signature-256 (sha256=<hex>); idempotency header X-GitHub-Delivery',
      gitlab:
        'Constant-time X-Gitlab-Token check; idempotency header X-Gitlab-Event-UUID',
      alertmanager:
        'Supports Authorization: Bearer <secret> or X-ACF-Signature (sha256=<hex>); auto-extracts groupKey / alertname',
      hmac_generic:
        'Verifies X-ACF-Signature (sha256=<hex>); optional X-ACF-Delivery-ID & X-ACF-Event-Type',
    } as Record<InboundTriggerSourceType, string>,
    targetKindLabels: {
      employee: 'Digital Employee',
      task: 'Automation Task',
    } as Record<InboundTriggerTargetKind, string>,
    strategyLabels: {
      isolated: 'New Isolated Session',
      reuse_active_steer: 'Active Session Steer Merge',
    } as Record<InboundTriggerSessionStrategy, string>,
    strategyDesc: {
      isolated: 'Spawns an isolated session for each matched event',
      reuse_active_steer:
        'Reuses an active session within 24h for the same trigger/dedupKey via Steer injection to suppress alert storms',
    } as Record<InboundTriggerSessionStrategy, string>,
    opLabels: {
      eq: 'Equals (eq)',
      contains: 'Contains',
      regex: 'Regex',
      exists: 'Exists',
    } as Record<InboundTriggerMatchOp, string>,
    deliveryStatusLabels: {
      accepted: 'Accepted',
      deduplicated: 'Deduplicated',
      coalesced: 'Coalesced',
      filtered: 'Filtered',
      dispatched: 'Dispatched',
      failed: 'Failed',
    } as Record<InboundTriggerDeliveryStatus, string>,
    colName: 'Trigger Name & Ingest URL',
    colSource: 'Source',
    colTarget: 'Target',
    colStrategy: 'Session & Storm Policy',
    colSecret: 'Signing Secret',
    colEnabled: 'Enabled',
    colActions: 'Actions',
    copyIngestUrl: 'Copy Ingest URL',
    copiedIngestUrl: 'Copied full Ingest URL',
    copiedSecret: 'Copied signing secret',
    copiedSnippet: 'Copied snippet',
    copiedPrompt: 'Copied rendered prompt',
    copiedId: 'Copied ID',
    copyFailed: 'Copy failed; please copy manually',
    coalesceWindowFmt: (sec: number) =>
      sec > 0 ? `Coalesce ${sec}s` : 'Coalescing Off',
    rulesCountFmt: (count: number) =>
      count > 0 ? `${count} rules (AND)` : 'Match all',
    dedupKeyLabel: 'Dedup key',
    alertmanagerAutoDedup: 'Alertmanager auto',
    rotateBtn: 'Rotate',
    rotateConfirmTitle: 'Rotate signing secret?',
    rotateConfirmDesc:
      'Immediately issues a new 256-bit secret and invalidates the old secret. External webhooks using the old secret will fail verification.',
    rotateOk: 'Rotate Now',
    rotateSuccess: 'New signing secret issued — copy it immediately',
    deleteBtn: 'Delete',
    deleteConfirmTitle: 'Delete this inbound trigger?',
    deleteConfirmDesc:
      'Incoming webhooks will return 404 and associated delivery logs will be removed.',
    deleteSuccess: 'Trigger deleted',
    toggleEnabledOn: 'Trigger enabled',
    toggleEnabledOff: 'Trigger disabled',
    testBtn: 'Test',
    deliveriesBtn: 'Deliveries',
    editBtn: 'Edit',
    cancel: 'Cancel',
    confirm: 'Confirm',
    save: 'Save',
    createSubmit: 'Create & Reveal Secret',
    emptyTitle: 'No inbound triggers yet',
    emptyDesc:
      'Create a signed webhook trigger to route GitHub PRs, Alertmanager alerts, or GitLab pipelines to Digital Employees.',
    loadFail: 'Failed to load inbound triggers',
    retry: 'Retry',
    totalFmt: (total: number) => `${total} total`,
    modalCreateTitle: 'New Inbound Event Trigger',
    modalEditTitle: 'Edit Inbound Event Trigger',
    presetsLabel: 'Quick Presets (populate rules & prompt template):',
    presetApplied: (name: string) => `Applied preset "${name}"`,
    fieldName: 'Trigger Name',
    fieldNamePlaceholder: 'e.g. Production Alertmanager Critical Triage',
    fieldNameReq: 'Please enter a trigger name',
    fieldSourceType: 'Source Adapter',
    fieldProject: 'Project (Optional)',
    fieldProjectPlaceholder: 'No project / default scope',
    fieldEnabled: 'Enable immediately',
    fieldTargetKind: 'Target Kind',
    fieldTargetId: 'Routing Target',
    fieldTargetSelectPlaceholder: (kind: InboundTriggerTargetKind) =>
      kind === 'employee'
        ? 'Search and select a Digital Employee'
        : 'Search and select an Automation Task',
    fieldTargetManualPlaceholder:
      'Enter target UUID (e.g. 550e8400-e29b-41d4-a716-446655440000)',
    fieldTargetManualToggle: 'Manual UUID',
    fieldTargetReq: 'Please select or enter a valid target UUID',
    fieldTargetUuidInvalid: 'Must be a valid UUID',
    fieldSessionStrategy: 'Session Strategy',
    fieldCoalesceWindow: 'Storm Coalescing Window (sec)',
    fieldCoalesceTooltip:
      'Events sharing the same dedupKey within this window are coalesced without duplicate dispatches. Set 0 to disable (max 86400s).',
    fieldDedupKeyPath: 'Dedup Key JSON Path (Optional)',
    fieldDedupKeyPlaceholder:
      'e.g. commonLabels.alertname or pull_request.html_url',
    fieldDedupKeyExtra:
      'Supports dot/bracket notation (e.g. alerts[0].labels.alertname). Alertmanager defaults to groupKey / commonLabels.alertname when blank.',
    fieldMatchRules:
      'Payload Match Rules (AND logic; empty allows all signature-verified events)',
    rulePathPlaceholder: 'JSON path, e.g. commonLabels.severity',
    rulePathReq: 'Path required',
    ruleValuePlaceholder: 'Expected value, e.g. critical',
    ruleValueReq: 'Value required',
    ruleValueDisabledPlaceholder: 'Not needed for exists',
    addRule: 'Add Match Rule',
    maxRulesHint: `Up to ${INBOUND_TRIGGER_MAX_MATCH_RULES} rules`,
    fieldPromptTemplate: 'Prompt Template',
    fieldPromptPlaceholder:
      'Alert {{payload.commonLabels.alertname}} fired — investigate root cause and suggest mitigation.',
    fieldPromptReq: 'Please enter a prompt template',
    promptChipHint:
      'Click to append payload variables ({{payload}} / {{payload.xxx}}):',
    updateSuccess: 'Trigger updated',
    secretModalCreatedTitle: 'Trigger Created — Save Signing Secret Now',
    secretModalRotatedTitle: 'Secret Rotated — Update External Webhook Now',
    secretOneTimeWarningTitle: 'Plaintext secret is shown ONLY ONCE',
    secretOneTimeWarningDesc:
      'Only ciphertext is stored server-side. Once you close this dialog, the secret cannot be viewed again — use Rotate if lost.',
    secretIngestUrlLabel: 'Webhook Ingest URL',
    secretValueLabel: 'Signing Secret',
    secretTabGuide: 'Webhook Setup Guide',
    secretTabCurl: 'curl Verification Command',
    secretSavedClose: 'I Have Saved the Secret, Close',
    copyBtn: 'Copy',
    guideSteps: {
      github: [
        'Open Repository or Organization Settings → Webhooks → Add webhook.',
        'Paste the Ingest URL into Payload URL and select application/json as Content type.',
        'Paste the Signing Secret into Secret. Verification uses constant-time X-Hub-Signature-256 (HMAC-SHA256) and deduplicates via X-GitHub-Delivery.',
      ],
      gitlab: [
        'Open Project or Group Settings → Webhooks → Add new webhook.',
        'Paste the Ingest URL into URL and the Signing Secret into Secret token.',
        'Verification uses constant-time X-Gitlab-Token and deduplicates via X-Gitlab-Event-UUID.',
      ],
      alertmanager: [
        'Add a webhook_configs receiver in alertmanager.yml (see YAML snippet below).',
        'Recommended auth is Authorization: Bearer <Signing Secret>; X-ACF-Signature: sha256=<hmac-hex> is also accepted.',
        'Default dedupKey extracts groupKey / commonLabels.alertname for storm coalescing and active-session Steer.',
      ],
      hmac_generic: [
        'Compute HMAC-SHA256 hex digest over the raw HTTP request body using the Signing Secret.',
        'Send POST application/json to the Ingest URL with header X-ACF-Signature: sha256=<64-hex>.',
        'Optionally pass X-ACF-Delivery-ID (idempotency) and X-ACF-Event-Type (audit summary).',
      ],
    } as Record<InboundTriggerSourceType, string[]>,
    testDrawerTitle: 'Dry-Run Payload Simulator (Zero Side Effects)',
    testDrawerAlert:
      'Evaluates match rules, dedupKey extraction, and prompt rendering only. Does not persist deliveries or dispatch runs.',
    testPayloadLabel: 'Simulated JSON Payload',
    testLoadSample: 'Load sample:',
    testFormatJson: 'Format JSON',
    testJsonInvalid: 'Invalid JSON: must be a valid JSON object ({...})',
    testRunBtn: 'Run Dry-Run Simulation',
    testMatchedTitle:
      'All rules matched — event would proceed to dedup/coalesce & dispatch',
    testFilteredTitle:
      'Did not match all rules — event would be filtered out',
    testDedupKeyExtracted: 'Extracted Dedup Key',
    testDedupKeyNone: 'None (no dedup key extracted)',
    testRuleResultsTitle: 'Per-Rule Evaluation',
    testNoRulesPass:
      'No match rules configured; all verified payloads pass by default.',
    testColRulePath: 'Path',
    testColRuleOp: 'Operator',
    testColRuleExpected: 'Expected',
    testColRuleActual: 'Actual Preview',
    testColRuleResult: 'Result',
    testHit: 'Matched',
    testMiss: 'Missed',
    testRenderedPromptTitle: 'Rendered Prompt',
    testPayloadSummaryTitle: 'Payload Summary',
    deliveriesDrawerTitle: 'Deliveries & Coalescing Ledger',
    deliveriesFilterStatus: 'Filter by status',
    deliveriesFilterDedup: 'Exact dedupKey filter',
    deliveriesEmpty: 'No delivery records yet',
    deliveriesLoadFail: 'Failed to load deliveries',
    delivColTime: 'Received At',
    delivColStatus: 'Status',
    delivColKeys: 'Delivery ID / Dedup Key',
    delivColSession: 'Session',
    delivColSummary: 'Summary & Error',
    delivOpenSession: 'Open Session',
    delivNoSession: '—',
    delivClickFilterTip: 'Click to filter by this dedupKey',
    delivPayloadJson: 'Full Payload Summary',
    delivErrorDetail: 'Error Detail',
  },
};

function renderSourceTag(
  sourceType: InboundTriggerSourceType,
  labels: Record<InboundTriggerSourceType, string>,
) {
  switch (sourceType) {
    case 'github':
      return (
        <Tag icon={<GithubOutlined />} color="geekblue">
          {labels.github}
        </Tag>
      );
    case 'gitlab':
      return (
        <Tag icon={<GitlabOutlined />} color="orange">
          {labels.gitlab}
        </Tag>
      );
    case 'alertmanager':
      return (
        <Tag icon={<AlertOutlined />} color="volcano">
          {labels.alertmanager}
        </Tag>
      );
    case 'hmac_generic':
      return (
        <Tag icon={<SafetyCertificateOutlined />} color="blue">
          {labels.hmac_generic}
        </Tag>
      );
  }
}

const DELIVERY_STATUS_COLORS: Record<InboundTriggerDeliveryStatus, string> = {
  accepted: 'processing',
  deduplicated: 'cyan',
  coalesced: 'purple',
  filtered: 'gold',
  dispatched: 'success',
  failed: 'error',
};

export function InboundTriggersPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const L = isZh ? COPY.zh : COPY.en;
  const presets = useMemo(() => getPresets(isZh), [isZh]);
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const navigate = useNavigate();

  // ── 列表与筛选状态 ───────────────────────────────────────────────────────
  const [items, setItems] = useState<InboundTriggerView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sourceFilter, setSourceFilter] = useState<
    InboundTriggerSourceType | undefined
  >(undefined);
  const [targetKindFilter, setTargetKindFilter] = useState<
    InboundTriggerTargetKind | undefined
  >(undefined);
  const [enabledFilter, setEnabledFilter] = useState<
    'all' | 'enabled' | 'disabled'
  >('all');
  const [projectFilter, setProjectFilter] = useState<string | undefined>(
    undefined,
  );

  // ── 引用选项（项目 / 数字员工 / 任务，静默兜底） ─────────────────────────
  const [projects, setProjects] = useState<ProjectViewRow[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);

  // ── 行级在途状态 ─────────────────────────────────────────────────────────
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // ── 新建 / 编辑弹窗状态 ──────────────────────────────────────────────────
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const [activeSection, setActiveSection] = useState<'webhooks' | 'sources-email' | 'im-warroom'>('webhooks');
  const [formOpen, setFormOpen] = useState(false);
  const [liveInspectorOpen, setLiveInspectorOpen] = useState(false);
  const [cronGovernanceOpen, setCronGovernanceOpen] = useState(false);
  const [dagOpen, setDagOpen] = useState(false);
  const [simulatorTrigger, setSimulatorTrigger] = useState<InboundTriggerView | null>(null);
  const [editingTrigger, setEditingTrigger] =
    useState<InboundTriggerView | null>(null);
  const [saving, setSaving] = useState(false);
  const [manualTargetUuid, setManualTargetUuid] = useState(false);
  const [form] = Form.useForm<TriggerFormValues>();
  const watchedSourceType =
    Form.useWatch('sourceType', form) ?? 'alertmanager';
  const watchedTargetKind = Form.useWatch('targetKind', form) ?? 'employee';

  // ── 一次性密钥展示弹窗 ───────────────────────────────────────────────────
  const [secretReveal, setSecretReveal] = useState<SecretRevealState | null>(
    null,
  );

  // ── 试跑模拟器抽屉状态 ───────────────────────────────────────────────────
  const [testTrigger, setTestTrigger] = useState<InboundTriggerView | null>(
    null,
  );
  const [testPayloadText, setTestPayloadText] = useState('');
  const [testJsonError, setTestJsonError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<InboundTriggerTestResult | null>(
    null,
  );

  // ── 投递流水抽屉状态 ─────────────────────────────────────────────────────
  const [deliveriesTrigger, setDeliveriesTrigger] =
    useState<InboundTriggerView | null>(null);
  const [deliveries, setDeliveries] = useState<InboundTriggerDeliveryView[]>(
    [],
  );
  const [deliveriesTotal, setDeliveriesTotal] = useState(0);
  const [deliveriesPage, setDeliveriesPage] = useState(1);
  const [deliveriesPageSize, setDeliveriesPageSize] =
    useState(DEFAULT_PAGE_SIZE);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null);
  const [deliveriesStatus, setDeliveriesStatus] = useState<
    InboundTriggerDeliveryStatus | undefined
  >(undefined);
  const [deliveriesDedupKey, setDeliveriesDedupKey] = useState<string>('');
  const [deliveriesDedupInput, setDeliveriesDedupInput] = useState<string>('');

  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );
  const employeeMap = useMemo(
    () => new Map(employees.map((e) => [e.id, e])),
    [employees],
  );
  const taskMap = useMemo(
    () => new Map(tasks.map((item) => [item.id, item])),
    [tasks],
  );

  // 加载下拉引用数据（不影响主表展示）
  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      projectsApi.list(controller.signal),
      employeesApi.list({ page: 1, pageSize: 100 }, controller.signal),
      tasksApi.list({ page: 1, pageSize: 100 }, controller.signal),
    ]).then(([projRes, empRes, taskRes]) => {
      if (controller.signal.aborted) return;
      if (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) {
        setProjects(projRes.value);
      }
      if (empRes.status === 'fulfilled' && Array.isArray(empRes.value.items)) {
        setEmployees(empRes.value.items);
      }
      if (
        taskRes.status === 'fulfilled' &&
        Array.isArray(taskRes.value.items)
      ) {
        setTasks(taskRes.value.items);
      }
    });
    return () => controller.abort();
  }, []);

  // 加载主列表
  const loadTriggers = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await inboundTriggersApi.list(
          {
            sourceType: sourceFilter,
            targetKind: targetKindFilter,
            enabled:
              enabledFilter === 'all'
                ? undefined
                : enabledFilter === 'enabled',
            projectId: projectFilter,
            page,
            pageSize,
          },
          signal,
        );
        if (!signal?.aborted) {
          setItems(Array.isArray(res.items) ? res.items : []);
          setTotal(typeof res.total === 'number' ? res.total : 0);
        }
      } catch (err: unknown) {
        if (signal?.aborted || isRequestCanceled(err)) return;
        setLoadError(getErrMsg(err, L.loadFail));
        showApiError(err, L.loadFail);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [
      sourceFilter,
      targetKindFilter,
      enabledFilter,
      projectFilter,
      page,
      pageSize,
      L.loadFail,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTriggers(controller.signal);
    return () => controller.abort();
  }, [loadTriggers]);

  // 加载投递流水
  const loadDeliveries = useCallback(
    async (triggerId: string, signal?: AbortSignal) => {
      setDeliveriesLoading(true);
      setDeliveriesError(null);
      try {
        const res = await inboundTriggersApi.listDeliveries(
          triggerId,
          {
            status: deliveriesStatus,
            dedupKey: deliveriesDedupKey.trim() || undefined,
            page: deliveriesPage,
            pageSize: deliveriesPageSize,
          },
          signal,
        );
        if (!signal?.aborted) {
          setDeliveries(Array.isArray(res.items) ? res.items : []);
          setDeliveriesTotal(typeof res.total === 'number' ? res.total : 0);
        }
      } catch (err: unknown) {
        if (signal?.aborted || isRequestCanceled(err)) return;
        setDeliveriesError(getErrMsg(err, L.deliveriesLoadFail));
        showApiError(err, L.deliveriesLoadFail);
      } finally {
        if (!signal?.aborted) setDeliveriesLoading(false);
      }
    },
    [
      deliveriesStatus,
      deliveriesDedupKey,
      deliveriesPage,
      deliveriesPageSize,
      L.deliveriesLoadFail,
    ],
  );

  useEffect(() => {
    if (!deliveriesTrigger) return;
    const controller = new AbortController();
    void loadDeliveries(deliveriesTrigger.id, controller.signal);
    return () => controller.abort();
  }, [deliveriesTrigger, loadDeliveries]);

  const handleCopy = useCallback(
    async (text: string, successText: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(successText);
      } else {
        message.error(L.copyFailed);
      }
    },
    [L.copyFailed],
  );

  // ── 打开新建 / 编辑弹窗 ──────────────────────────────────────────────────
  const openCreateModal = useCallback(() => {
    setEditingTrigger(null);
    setManualTargetUuid(false);
    form.resetFields();
    form.setFieldsValue({
      name: '',
      sourceType: 'alertmanager',
      projectId: projectFilter ?? undefined,
      targetKind: 'employee',
      targetId: undefined,
      sessionStrategy: 'reuse_active_steer',
      coalesceWindowSec: 60,
      dedupKeyPath: 'commonLabels.alertname',
      matchRules: [],
      promptTemplate: isZh
        ? '收到告警 {{payload.commonLabels.alertname}}（状态：{{payload.status}}），请立即排查根因并给出处置建议。'
        : 'Received alert {{payload.commonLabels.alertname}} (status: {{payload.status}}). Investigate root cause and propose mitigation.',
      enabled: true,
    });
    setFormOpen(true);
  }, [form, projectFilter, isZh]);

  const openEditModal = useCallback(
    (record: InboundTriggerView) => {
      setEditingTrigger(record);
      const existsInSelect =
        record.targetKind === 'employee'
          ? employeeMap.has(record.targetId)
          : taskMap.has(record.targetId);
      setManualTargetUuid(!existsInSelect);
      form.resetFields();
      form.setFieldsValue({
        name: record.name,
        sourceType: record.sourceType,
        projectId: record.projectId ?? undefined,
        targetKind: record.targetKind,
        targetId: record.targetId,
        sessionStrategy: record.sessionStrategy,
        coalesceWindowSec: record.coalesceWindowSec,
        dedupKeyPath: record.dedupKeyPath ?? '',
        matchRules: (record.matchRules ?? []).map((r) => ({
          path: r.path,
          op: r.op,
          value: r.value,
        })),
        promptTemplate: record.promptTemplate,
        enabled: record.enabled,
      });
      setFormOpen(true);
    },
    [form, employeeMap, taskMap],
  );

  const applyPreset = useCallback(
    (preset: TriggerPreset) => {
      form.setFieldsValue({
        name: preset.name,
        sourceType: preset.sourceType,
        matchRules: preset.matchRules.map((r) => ({ ...r })),
        dedupKeyPath: preset.dedupKeyPath,
        coalesceWindowSec: preset.coalesceWindowSec,
        sessionStrategy: preset.sessionStrategy,
        promptTemplate: preset.promptTemplate,
      });
      message.success(L.presetApplied(preset.name));
    },
    [form, L],
  );

  const appendPlaceholderToTemplate = useCallback(
    (placeholder: string) => {
      const current = String(form.getFieldValue('promptTemplate') ?? '');
      const next = current ? `${current} ${placeholder}` : placeholder;
      form.setFieldValue('promptTemplate', next);
    },
    [form],
  );

  const handleFormFinish = useCallback(
    async (values: TriggerFormValues) => {
      setSaving(true);
      try {
        const cleanedRules: InboundTriggerMatchRule[] = (
          values.matchRules ?? []
        )
          .filter((r) => r && r.path && r.path.trim() && r.op)
          .map((r) => {
            const op = r.op as InboundTriggerMatchOp;
            const rule: InboundTriggerMatchRule = {
              path: (r.path ?? '').trim(),
              op,
            };
            if (op !== 'exists' && r.value !== undefined) {
              rule.value = r.value;
            }
            return rule;
          });

        const dedupTrimmed = (values.dedupKeyPath ?? '').trim();

        if (editingTrigger) {
          const payload: UpdateInboundTriggerPayload = {
            name: values.name.trim(),
            sourceType: values.sourceType,
            projectId: values.projectId || null,
            targetKind: values.targetKind,
            targetId: values.targetId.trim(),
            sessionStrategy: values.sessionStrategy,
            coalesceWindowSec: Number(values.coalesceWindowSec ?? 0),
            dedupKeyPath: dedupTrimmed || null,
            matchRules: cleanedRules,
            promptTemplate: values.promptTemplate,
            enabled: Boolean(values.enabled),
          };
          await inboundTriggersApi.update(editingTrigger.id, payload);
          message.success(L.updateSuccess);
          setFormOpen(false);
          setEditingTrigger(null);
          await loadTriggers();
        } else {
          const payload: CreateInboundTriggerPayload = {
            name: values.name.trim(),
            sourceType: values.sourceType,
            projectId: values.projectId || null,
            targetKind: values.targetKind,
            targetId: values.targetId.trim(),
            sessionStrategy: values.sessionStrategy,
            coalesceWindowSec: Number(values.coalesceWindowSec ?? 60),
            dedupKeyPath: dedupTrimmed || null,
            matchRules: cleanedRules,
            promptTemplate: values.promptTemplate,
            enabled: Boolean(values.enabled),
          };
          const created = await inboundTriggersApi.create(payload);
          setFormOpen(false);
          setSecretReveal({ mode: 'created', trigger: created });
          setPage(1);
          await loadTriggers();
        }
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setSaving(false);
      }
    },
    [editingTrigger, loadTriggers, L.updateSuccess],
  );

  // ── 行内启停 / 轮换密钥 / 删除 ──────────────────────────────────────────
  const handleToggleEnabled = useCallback(
    async (record: InboundTriggerView, nextEnabled: boolean) => {
      setTogglingId(record.id);
      try {
        const updated = await inboundTriggersApi.update(record.id, {
          enabled: nextEnabled,
        });
        setItems((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        message.success(
          nextEnabled ? L.toggleEnabledOn : L.toggleEnabledOff,
        );
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setTogglingId(null);
      }
    },
    [L.toggleEnabledOn, L.toggleEnabledOff],
  );

  const handleRotateSecret = useCallback(
    async (record: InboundTriggerView) => {
      setRotatingId(record.id);
      try {
        const rotated = await inboundTriggersApi.rotateSecret(record.id);
        setItems((prev) =>
          prev.map((item) =>
            item.id === rotated.id ? { ...item, updatedAt: rotated.updatedAt } : item,
          ),
        );
        message.success(L.rotateSuccess);
        setSecretReveal({ mode: 'rotated', trigger: rotated });
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setRotatingId(null);
      }
    },
    [L.rotateSuccess],
  );

  const handleDelete = useCallback(
    async (record: InboundTriggerView) => {
      setDeletingId(record.id);
      try {
        await inboundTriggersApi.remove(record.id);
        message.success(L.deleteSuccess);
        if (items.length === 1 && page > 1) {
          setPage((p) => p - 1);
        } else {
          await loadTriggers();
        }
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setDeletingId(null);
      }
    },
    [items.length, page, loadTriggers, L.deleteSuccess],
  );

  // ── 打开试跑模拟器抽屉 ───────────────────────────────────────────────────
  const openTestDrawer = useCallback((record: InboundTriggerView) => {
    setTestTrigger(record);
    setTestPayloadText(
      JSON.stringify(getSamplePayload(record.sourceType), null, 2),
    );
    setTestJsonError(null);
    setTestResult(null);
  }, []);

  const handleFormatTestJson = useCallback(() => {
    try {
      const parsed: unknown = JSON.parse(testPayloadText);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        setTestJsonError(L.testJsonInvalid);
        return;
      }
      setTestPayloadText(JSON.stringify(parsed, null, 2));
      setTestJsonError(null);
    } catch {
      setTestJsonError(L.testJsonInvalid);
    }
  }, [testPayloadText, L.testJsonInvalid]);

  const handleRunTest = useCallback(async () => {
    if (!testTrigger) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(testPayloadText);
    } catch {
      setTestJsonError(L.testJsonInvalid);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setTestJsonError(L.testJsonInvalid);
      return;
    }

    setTestJsonError(null);
    setTesting(true);
    try {
      const res = await inboundTriggersApi.test(testTrigger.id, {
        payload: parsed as Record<string, unknown>,
      });
      setTestResult(res);
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setTesting(false);
    }
  }, [testTrigger, testPayloadText, L.testJsonInvalid]);

  // ── 打开投递流水抽屉 ─────────────────────────────────────────────────────
  const openDeliveriesDrawer = useCallback((record: InboundTriggerView) => {
    setDeliveriesTrigger(record);
    setDeliveries([]);
    setDeliveriesTotal(0);
    setDeliveriesPage(1);
    setDeliveriesStatus(undefined);
    setDeliveriesDedupKey('');
    setDeliveriesDedupInput('');
    setDeliveriesError(null);
  }, []);

  const hasActiveFilters = Boolean(
    sourceFilter ||
      targetKindFilter ||
      enabledFilter !== 'all' ||
      projectFilter,
  );

  const resetFilters = useCallback(() => {
    setSourceFilter(undefined);
    setTargetKindFilter(undefined);
    setEnabledFilter('all');
    setProjectFilter(undefined);
    setPage(1);
  }, []);

  // ── KPI 摘要计算 ─────────────────────────────────────────────────────────
  const enabledCountOnPage = useMemo(
    () => items.filter((item) => item.enabled).length,
    [items],
  );
  const steerCountOnPage = useMemo(
    () =>
      items.filter((item) => item.sessionStrategy === 'reuse_active_steer')
        .length,
    [items],
  );

  // ── 目标选择器选项 ───────────────────────────────────────────────────────
  const employeeOptions = useMemo(
    () =>
      employees.map((e) => ({
        value: e.id,
        label: e.title ? `${e.name} · ${e.title}` : e.name,
        status: e.status,
      })),
    [employees],
  );

  const taskOptions = useMemo(
    () =>
      tasks.map((t) => ({
        value: t.id,
        label: t.name,
        status: t.status,
      })),
    [tasks],
  );

  // ── 主列表列定义 ─────────────────────────────────────────────────────────
  const columns: ColumnsType<InboundTriggerView> = useMemo(
    () => [
      {
        title: L.colName,
        dataIndex: 'name',
        key: 'name',
        width: 300,
        render: (_: string, record) => {
          const ingestUrl = buildInboundTriggerIngestUrl(record);
          const proj = record.projectId
            ? projectMap.get(record.projectId)
            : undefined;
          return (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Space size={6} wrap>
                <Text strong>{record.name}</Text>
                {record.projectId ? (
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {proj ? proj.name : shortUuid(record.projectId)}
                  </Tag>
                ) : null}
              </Space>
              <Space size={4} style={{ maxWidth: '100%' }}>
                <Tooltip title={ingestUrl}>
                  <Text
                    code
                    style={{
                      fontSize: 12,
                      maxWidth: 230,
                      display: 'inline-block',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      verticalAlign: 'bottom',
                    }}
                  >
                    {record.ingestPath}
                  </Text>
                </Tooltip>
                <Tooltip title={L.copyIngestUrl}>
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    aria-label={L.copyIngestUrl}
                    onClick={() => void handleCopy(ingestUrl, L.copiedIngestUrl)}
                  />
                </Tooltip>
              </Space>
            </Space>
          );
        },
      },
      {
        title: L.colSource,
        dataIndex: 'sourceType',
        key: 'sourceType',
        width: 140,
        render: (sourceType: InboundTriggerSourceType) => (
          <Tooltip title={L.sourceAuthHints[sourceType]}>
            <span>{renderSourceTag(sourceType, L.sourceLabels)}</span>
          </Tooltip>
        ),
      },
      {
        title: L.colTarget,
        key: 'target',
        width: 210,
        render: (_, record) => {
          const isEmployee = record.targetKind === 'employee';
          const resolvedName = isEmployee
            ? employeeMap.get(record.targetId)?.name
            : taskMap.get(record.targetId)?.name;
          const targetRoute = isEmployee
            ? `/employees/${encodeURIComponent(record.targetId)}`
            : `/tasks/${encodeURIComponent(record.targetId)}`;
          return (
            <Space orientation="vertical" size={2}>
              <Tag
                icon={isEmployee ? <RobotOutlined /> : <ScheduleOutlined />}
                color={isEmployee ? 'cyan' : 'purple'}
                style={{ marginInlineEnd: 0 }}
              >
                {L.targetKindLabels[record.targetKind]}
              </Tag>
              <Tooltip title={record.targetId}>
                <Link to={targetRoute} style={{ fontSize: 13 }}>
                  {resolvedName ?? shortUuid(record.targetId)}
                </Link>
              </Tooltip>
            </Space>
          );
        },
      },
      {
        title: L.colStrategy,
        key: 'strategy',
        width: 250,
        render: (_, record) => {
          const isSteer = record.sessionStrategy === 'reuse_active_steer';
          return (
            <Space orientation="vertical" size={4}>
              <Tag
                icon={isSteer ? <MergeCellsOutlined /> : <ThunderboltOutlined />}
                color={isSteer ? 'processing' : 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                {L.strategyLabels[record.sessionStrategy]}
              </Tag>
              <Space size={4} wrap>
                <Tag
                  color={record.coalesceWindowSec > 0 ? 'blue' : 'default'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {L.coalesceWindowFmt(record.coalesceWindowSec)}
                </Tag>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {L.rulesCountFmt(record.matchRules?.length ?? 0)}
                </Tag>
              </Space>
              {record.dedupKeyPath ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {L.dedupKeyLabel}:{' '}
                  <Text code style={{ fontSize: 11 }}>
                    {record.dedupKeyPath}
                  </Text>
                </Text>
              ) : record.sourceType === 'alertmanager' ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {L.dedupKeyLabel}: {L.alertmanagerAutoDedup}
                </Text>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: L.colSecret,
        dataIndex: 'secretMasked',
        key: 'secretMasked',
        width: 175,
        render: (secretMasked: string, record) => (
          <Space size={6} wrap>
            <Text code style={{ fontSize: 12 }}>
              {secretMasked}
            </Text>
            <Popconfirm
              title={L.rotateConfirmTitle}
              description={L.rotateConfirmDesc}
              okText={L.rotateOk}
              cancelText={L.cancel}
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleRotateSecret(record)}
            >
              <Button
                size="small"
                type="link"
                icon={<SyncOutlined />}
                loading={rotatingId === record.id}
                style={{ paddingInline: 2 }}
              >
                {L.rotateBtn}
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
      {
        title: L.colEnabled,
        dataIndex: 'enabled',
        key: 'enabled',
        width: 84,
        align: 'center',
        render: (enabled: boolean, record) => (
          <Switch
            size="small"
            checked={enabled}
            loading={togglingId === record.id}
            onChange={(checked) => void handleToggleEnabled(record, checked)}
          />
        ),
      },
      {
        title: L.colActions,
        key: 'actions',
        width: 245,
        fixed: isMobile ? undefined : 'right',
        render: (_, record) => (
          <Space size={4} wrap>
            <Button
              size="small"
              icon={<ExperimentOutlined />}
              onClick={() => openTestDrawer(record)}
            >
              {L.testBtn}
            </Button>
            <Button
              size="small"
              icon={<HistoryOutlined />}
              onClick={() => openDeliveriesDrawer(record)}
            >
              {L.deliveriesBtn}
            </Button>
            <Tooltip title={L.editBtn}>
              <Button
                size="small"
                icon={<EditOutlined />}
                aria-label={L.editBtn}
                onClick={() => openEditModal(record)}
              />
            </Tooltip>
            <Tooltip title={L.deleteBtn}>
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                aria-label={L.deleteBtn}
                loading={deletingId === record.id}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: L.deleteConfirmTitle,
                    description: L.deleteConfirmDesc,
                    okText: L.deleteBtn,
                    cancelText: L.cancel,
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleDelete(record);
                  });
                }}
              />
            </Tooltip>
          </Space>
        ),
      },
    ],
    [
      L,
      projectMap,
      employeeMap,
      taskMap,
      handleCopy,
      handleRotateSecret,
      handleToggleEnabled,
      handleDelete,
      openTestDrawer,
      openDeliveriesDrawer,
      openEditModal,
      rotatingId,
      togglingId,
      deletingId,
      isMobile,
    ],
  );

  // ── 试跑规则评估列 ───────────────────────────────────────────────────────
  const ruleEvalColumns: ColumnsType<InboundTriggerRuleEval> = useMemo(
    () => [
      {
        title: L.testColRulePath,
        dataIndex: 'path',
        key: 'path',
        render: (p: string) => <Text code>{p}</Text>,
      },
      {
        title: L.testColRuleOp,
        dataIndex: 'op',
        key: 'op',
        width: 110,
        render: (op: InboundTriggerMatchOp) => <Tag>{op}</Tag>,
      },
      {
        title: L.testColRuleExpected,
        dataIndex: 'value',
        key: 'value',
        render: (v?: string) => (v !== undefined ? <Text code>{v}</Text> : '—'),
      },
      {
        title: L.testColRuleActual,
        dataIndex: 'actualPreview',
        key: 'actualPreview',
        render: (preview: string | null) =>
          preview !== null ? (
            <Text code style={{ wordBreak: 'break-all' }}>
              {preview}
            </Text>
          ) : (
            <Text type="secondary">null / undefined</Text>
          ),
      },
      {
        title: L.testColRuleResult,
        dataIndex: 'matched',
        key: 'matched',
        width: 96,
        render: (matched: boolean) =>
          matched ? (
            <Tag icon={<CheckCircleOutlined />} color="success">
              {L.testHit}
            </Tag>
          ) : (
            <Tag icon={<CloseCircleOutlined />} color="error">
              {L.testMiss}
            </Tag>
          ),
      },
    ],
    [L],
  );

  // ── 投递流水列 ───────────────────────────────────────────────────────────
  const deliveryColumns: ColumnsType<InboundTriggerDeliveryView> = useMemo(
    () => [
      {
        title: L.delivColTime,
        dataIndex: 'receivedAt',
        key: 'receivedAt',
        width: 168,
        render: (ts: string) => (
          <Text style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
            {formatDateTime(ts)}
          </Text>
        ),
      },
      {
        title: L.delivColStatus,
        dataIndex: 'status',
        key: 'status',
        width: 118,
        render: (status: InboundTriggerDeliveryStatus) => (
          <Tag color={DELIVERY_STATUS_COLORS[status]}>
            {L.deliveryStatusLabels[status]}
          </Tag>
        ),
      },
      {
        title: L.delivColKeys,
        key: 'keys',
        width: 220,
        render: (_, record) => (
          <Space orientation="vertical" size={2}>
            {record.dedupKey ? (
              <Tooltip title={L.delivClickFilterTip}>
                <Tag
                  color="blue"
                  style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                  onClick={() => {
                    setDeliveriesDedupInput(record.dedupKey ?? '');
                    setDeliveriesDedupKey(record.dedupKey ?? '');
                    setDeliveriesPage(1);
                  }}
                >
                  dedup: {record.dedupKey}
                </Tag>
              </Tooltip>
            ) : null}
            {record.deliveryId ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                id:{' '}
                <Text code style={{ fontSize: 11 }}>
                  {record.deliveryId}
                </Text>
              </Text>
            ) : null}
            {!record.dedupKey && !record.deliveryId ? (
              <Text type="secondary">—</Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: L.delivColSession,
        dataIndex: 'sessionId',
        key: 'sessionId',
        width: 155,
        render: (sessionId: string | null) =>
          sessionId ? (
            <Space size={4}>
              <Tooltip title={sessionId}>
                <Button
                  type="link"
                  size="small"
                  icon={<ExportOutlined />}
                  style={{ paddingInline: 0 }}
                  onClick={() => {
                    setDeliveriesTrigger(null);
                    navigate(
                      `/agent-sessions?session=${encodeURIComponent(sessionId)}`,
                    );
                  }}
                >
                  {L.delivOpenSession}
                </Button>
              </Tooltip>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                aria-label={L.copyBtn}
                onClick={() => void handleCopy(sessionId, L.copiedId)}
              />
            </Space>
          ) : (
            <Text type="secondary">{L.delivNoSession}</Text>
          ),
      },
      {
        title: L.delivColSummary,
        key: 'summary',
        render: (_, record) => {
          if (record.errorMessage) {
            return (
              <Text
                type="danger"
                ellipsis={{ tooltip: record.errorMessage }}
                style={{ maxWidth: 220, fontSize: 12 }}
              >
                {record.errorMessage}
              </Text>
            );
          }
          const keys = Object.keys(record.payloadSummary ?? {});
          if (keys.length === 0) return <Text type="secondary">—</Text>;
          const preview = JSON.stringify(record.payloadSummary);
          return (
            <Text
              type="secondary"
              ellipsis={{ tooltip: preview }}
              style={{ maxWidth: 220, fontSize: 12 }}
            >
              {preview}
            </Text>
          );
        },
      },
    ],
    [L, navigate, handleCopy],
  );

  // ── 一次性密钥展示内容计算 ───────────────────────────────────────────────
  const revealIngestUrl = secretReveal
    ? buildInboundTriggerIngestUrl(secretReveal.trigger)
    : '';
  const revealCurl = secretReveal
    ? buildWebhookCurlSnippet(
        secretReveal.trigger.sourceType,
        revealIngestUrl,
        secretReveal.trigger.signingSecret,
      )
    : '';
  const revealAlertmanagerYaml =
    secretReveal && secretReveal.trigger.sourceType === 'alertmanager'
      ? buildAlertmanagerYamlSnippet(
          revealIngestUrl,
          secretReveal.trigger.signingSecret,
        )
      : '';

  return (
    <PageCanvas testId="inbound-triggers-page">
      <PageHeader
        title={L.pageTitle}
        description={L.pageDesc}
        extra={
          <Space wrap>
            <Button
              icon={<SyncOutlined />}
              onClick={() => setLiveInspectorOpen(true)}
              data-testid="inbound-triggers-live-inspector-btn"
            >
              {isZh ? '实时调试台' : 'Live Inspector'}
            </Button>
            <Button
              icon={<ScheduleOutlined />}
              onClick={() => setCronGovernanceOpen(true)}
              data-testid="inbound-triggers-cron-governance-btn"
            >
              {isZh ? 'Cron 治理 / 错峰' : 'Cron Governance / Stagger'}
            </Button>
            <Button
              icon={<DeploymentUnitOutlined />}
              onClick={() => setDagOpen(true)}
              data-testid="inbound-triggers-dependency-dag-btn"
            >
              {isZh ? '依赖拓扑 / 爆炸半径' : 'Dependency DAG'}
            </Button>
            {items.length > 0 ? (
              <Button
                icon={<ExperimentOutlined />}
                onClick={() => setSimulatorTrigger(items[0] ?? null)}
                data-testid="inbound-triggers-simulator-btn"
              >
                {isZh ? '签名模拟演练' : 'Signature Simulator'}
              </Button>
            ) : null}
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void loadTriggers()}
              loading={loading}
            >
              {L.refresh}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateModal}
              data-testid="inbound-triggers-create-btn"
            >
              {L.createBtn}
            </Button>
          </Space>
        }
      />

      <Tabs
        activeKey={activeSection}
        onChange={(key) => setActiveSection(key as 'webhooks' | 'sources-email' | 'im-warroom')}
        data-testid="inbound-triggers-section-tabs"
        items={[
          {
            key: 'webhooks',
            label: isZh ? 'Webhook 入站触发器' : 'Webhook Triggers',
            children: (
              <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {/* 顶部轻量化指标概览 */}
      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title={L.kpiTotal}
              value={total}
              prefix={<ThunderboltOutlined style={{ color: token.colorPrimary }} />}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title={L.kpiEnabled}
              value={enabledCountOnPage}
              suffix={`/ ${items.length}`}
              prefix={<CheckCircleOutlined style={{ color: token.colorSuccess }} />}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic
              title={L.kpiSteer}
              value={steerCountOnPage}
              prefix={<MergeCellsOutlined style={{ color: token.colorInfo }} />}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                {L.kpiProtocols}
              </Text>
              <Space size={4} wrap>
                <Tag color="geekblue">GitHub</Tag>
                <Tag color="orange">GitLab</Tag>
                <Tag color="volcano">Alertmanager</Tag>
                <Tag color="blue">HMAC</Tag>
              </Space>
            </Space>
          </Card>
        </Col>
      </Row>

      {/* 筛选栏 + 触发器主表 */}
      <Card
        size="small"
        title={
          <Space wrap size={12}>
            <Select<InboundTriggerSourceType>
              allowClear
              style={{ width: 160 }}
              placeholder={L.filterSource}
              value={sourceFilter}
              onChange={(val) => {
                setSourceFilter(val);
                setPage(1);
              }}
              options={INBOUND_TRIGGER_SOURCE_TYPES.map((st) => ({
                value: st,
                label: L.sourceLabels[st],
              }))}
            />
            <Select<InboundTriggerTargetKind>
              allowClear
              style={{ width: 150 }}
              placeholder={L.filterTarget}
              value={targetKindFilter}
              onChange={(val) => {
                setTargetKindFilter(val);
                setPage(1);
              }}
              options={[
                { value: 'employee', label: L.targetKindLabels.employee },
                { value: 'task', label: L.targetKindLabels.task },
              ]}
            />
            <Select<'all' | 'enabled' | 'disabled'>
              style={{ width: 130 }}
              value={enabledFilter}
              onChange={(val) => {
                setEnabledFilter(val);
                setPage(1);
              }}
              options={[
                { value: 'all', label: `${L.filterStatus}: ${L.all}` },
                { value: 'enabled', label: L.enabled },
                { value: 'disabled', label: L.disabled },
              ]}
            />
            {projects.length > 0 ? (
              <Select<string>
                allowClear
                showSearch
                optionFilterProp="label"
                style={{ width: 190 }}
                placeholder={L.filterProject}
                value={projectFilter}
                onChange={(val) => {
                  setProjectFilter(val);
                  setPage(1);
                }}
                options={projects.map((p) => ({
                  value: p.id,
                  label: p.name,
                }))}
              />
            ) : null}
            {hasActiveFilters ? (
              <Button type="link" size="small" onClick={resetFilters}>
                {L.resetFilters}
              </Button>
            ) : null}
          </Space>
        }
      >
        {loadError ? (
          <Alert
            type="error"
            showIcon
            title={loadError}
            style={{ marginBottom: 16 }}
            action={
              <Button size="small" onClick={() => void loadTriggers()}>
                {L.retry}
              </Button>
            }
          />
        ) : null}

        <Table<InboundTriggerView>
          rowKey="id"
          loading={loading}
          dataSource={items}
          columns={columns}
          scroll={{ x: 1220 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => L.totalFmt(t),
            onChange: (nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            },
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Space orientation="vertical" size={4}>
                    <Text strong>{L.emptyTitle}</Text>
                    <Text type="secondary">{L.emptyDesc}</Text>
                  </Space>
                }
              >
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={openCreateModal}
                >
                  {L.createBtn}
                </Button>
              </Empty>
            ),
          }}
        />
      </Card>
              </Space>
            ),
          },
          {
            key: 'sources-email',
            label: isZh ? '外部来源与邮件触发' : 'External Sources & Email',
            children:
              activeSection === 'sources-email' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <SourceInvestigationsAndEmailPanel canManage={isAdmin} />
                </Suspense>
              ) : null,
          },
          {
            key: 'im-warroom',
            label: isZh ? 'IM 作战室缓冲与审批卡' : 'IM War-Room & Approval Cards',
            children:
              activeSection === 'im-warroom' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <ImWarRoomPanel canManage={isAdmin} />
                </Suspense>
              ) : null,
          },
        ]}
      />

      {/* 新建 / 编辑触发器弹窗 */}
      <Modal
        title={editingTrigger ? L.modalEditTitle : L.modalCreateTitle}
        open={formOpen}
        width={isMobile ? '96vw' : 820}
        destroyOnHidden
        confirmLoading={saving}
        okText={editingTrigger ? L.save : L.createSubmit}
        cancelText={L.cancel}
        onCancel={() => {
          setFormOpen(false);
          setEditingTrigger(null);
        }}
        onOk={() => void form.submit()}
        data-testid="inbound-trigger-form-modal"
      >
        {!editingTrigger ? (
          <div
            style={{
              marginBottom: 16,
              padding: token.paddingSM,
              borderRadius: token.borderRadiusLG,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {L.presetsLabel}
              </Text>
              <Space wrap size={8}>
                {presets.map((preset) => (
                  <Button
                    key={preset.key}
                    size="small"
                    icon={
                      preset.sourceType === 'github' ? (
                        <GithubOutlined />
                      ) : preset.sourceType === 'gitlab' ? (
                        <GitlabOutlined />
                      ) : (
                        <AlertOutlined />
                      )
                    }
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.name}
                  </Button>
                ))}
              </Space>
            </Space>
          </div>
        ) : null}

        <Form<TriggerFormValues>
          form={form}
          layout="vertical"
          onFinish={(vals) => void handleFormFinish(vals)}
        >
          <Row gutter={16}>
            <Col xs={24} md={14}>
              <Form.Item
                label={L.fieldName}
                name="name"
                rules={[
                  { required: true, whitespace: true, message: L.fieldNameReq },
                  { max: 120 },
                ]}
              >
                <Input
                  placeholder={L.fieldNamePlaceholder}
                  maxLength={120}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={10}>
              <Form.Item label={L.fieldProject} name="projectId">
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={L.fieldProjectPlaceholder}
                  options={projects.map((p) => ({
                    value: p.id,
                    label: p.name,
                  }))}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col xs={24} md={16}>
              <Form.Item
                label={L.fieldSourceType}
                name="sourceType"
                extra={L.sourceAuthHints[watchedSourceType]}
                rules={[{ required: true }]}
              >
                <Segmented
                  block
                  options={INBOUND_TRIGGER_SOURCE_TYPES.map((st) => ({
                    value: st,
                    label: L.sourceLabels[st],
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                label={L.fieldEnabled}
                name="enabled"
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item
                label={L.fieldTargetKind}
                name="targetKind"
                rules={[{ required: true }]}
              >
                <Segmented
                  block
                  options={[
                    { value: 'employee', label: L.targetKindLabels.employee },
                    { value: 'task', label: L.targetKindLabels.task },
                  ]}
                  onChange={() => {
                    form.setFieldValue('targetId', undefined);
                    setManualTargetUuid(false);
                  }}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={16}>
              <Form.Item
                label={
                  <Space size={12}>
                    <span>{L.fieldTargetId}</span>
                    <Space size={4}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {L.fieldTargetManualToggle}
                      </Text>
                      <Switch
                        size="small"
                        checked={manualTargetUuid}
                        onChange={(checked) => setManualTargetUuid(checked)}
                      />
                    </Space>
                  </Space>
                }
                name="targetId"
                rules={[
                  { required: true, message: L.fieldTargetReq },
                  {
                    pattern: UUID_PATTERN,
                    message: L.fieldTargetUuidInvalid,
                  },
                ]}
              >
                {manualTargetUuid ? (
                  <Input placeholder={L.fieldTargetManualPlaceholder} />
                ) : (
                  <Select
                    showSearch
                    optionFilterProp="label"
                    placeholder={L.fieldTargetSelectPlaceholder(
                      watchedTargetKind,
                    )}
                    options={
                      watchedTargetKind === 'employee'
                        ? employeeOptions
                        : taskOptions
                    }
                    optionRender={(opt) => (
                      <Space
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span>{opt.data.label}</span>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {shortUuid(String(opt.data.value))}
                        </Text>
                      </Space>
                    )}
                  />
                )}
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            label={L.fieldSessionStrategy}
            name="sessionStrategy"
            rules={[{ required: true }]}
          >
            <Radio.Group style={{ width: '100%' }}>
              <Row gutter={[12, 12]}>
                <Col xs={24} md={12}>
                  <Card size="small" styles={{ body: { padding: 12 } }}>
                    <Radio value="reuse_active_steer">
                      <Space orientation="vertical" size={2}>
                        <Text strong>
                          {L.strategyLabels.reuse_active_steer}
                        </Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {L.strategyDesc.reuse_active_steer}
                        </Text>
                      </Space>
                    </Radio>
                  </Card>
                </Col>
                <Col xs={24} md={12}>
                  <Card size="small" styles={{ body: { padding: 12 } }}>
                    <Radio value="isolated">
                      <Space orientation="vertical" size={2}>
                        <Text strong>{L.strategyLabels.isolated}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {L.strategyDesc.isolated}
                        </Text>
                      </Space>
                    </Radio>
                  </Card>
                </Col>
              </Row>
            </Radio.Group>
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} md={13}>
              <Form.Item
                label={L.fieldDedupKeyPath}
                name="dedupKeyPath"
                extra={L.fieldDedupKeyExtra}
                rules={[{ max: 160 }]}
              >
                <Input
                  placeholder={L.fieldDedupKeyPlaceholder}
                  maxLength={160}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={11}>
              <Form.Item
                label={L.fieldCoalesceWindow}
                name="coalesceWindowSec"
                tooltip={L.fieldCoalesceTooltip}
                rules={[
                  {
                    type: 'number',
                    min: 0,
                    max: INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC,
                  },
                ]}
              >
                <InputNumber
                  min={0}
                  max={INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC}
                  step={30}
                  style={{ width: '100%' }}
                  suffix="s"
                />
              </Form.Item>
              <Space size={4} wrap style={{ marginTop: -16, marginBottom: 16 }}>
                {COALESCE_QUICK_SECONDS.map((sec) => (
                  <Tag
                    key={sec}
                    style={{ cursor: 'pointer' }}
                    onClick={() => form.setFieldValue('coalesceWindowSec', sec)}
                  >
                    {sec === 0 ? '0s (Off)' : `${sec}s`}
                  </Tag>
                ))}
              </Space>
            </Col>
          </Row>

          {/* 载荷匹配规则编辑器 */}
          <div style={{ marginBottom: 16 }}>
            <Space
              style={{
                width: '100%',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <Text strong>{L.fieldMatchRules}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {L.maxRulesHint}
              </Text>
            </Space>
            <Form.List name="matchRules">
              {(fields, { add, remove }) => (
                <Space
                  orientation="vertical"
                  size={8}
                  style={{ width: '100%' }}
                >
                  {fields.map((field) => (
                    <Form.Item
                      key={field.key}
                      noStyle
                      shouldUpdate={(prev, curr) =>
                        prev.matchRules?.[field.name]?.op !==
                        curr.matchRules?.[field.name]?.op
                      }
                    >
                      {({ getFieldValue }) => {
                        const rowOp = getFieldValue([
                          'matchRules',
                          field.name,
                          'op',
                        ]) as InboundTriggerMatchOp | undefined;
                        const isExists = rowOp === 'exists';
                        return (
                          <Row gutter={8} align="top">
                            <Col xs={24} md={9}>
                              <Form.Item
                                name={[field.name, 'path']}
                                rules={[
                                  {
                                    required: true,
                                    whitespace: true,
                                    message: L.rulePathReq,
                                  },
                                  { max: 160 },
                                ]}
                                style={{ marginBottom: 0 }}
                              >
                                <Input
                                  placeholder={L.rulePathPlaceholder}
                                  maxLength={160}
                                />
                              </Form.Item>
                            </Col>
                            <Col xs={10} md={6}>
                              <Form.Item
                                name={[field.name, 'op']}
                                initialValue="eq"
                                rules={[{ required: true }]}
                                style={{ marginBottom: 0 }}
                              >
                                <Select
                                  options={INBOUND_TRIGGER_MATCH_OPS.map(
                                    (op) => ({
                                      value: op,
                                      label: L.opLabels[op],
                                    }),
                                  )}
                                />
                              </Form.Item>
                            </Col>
                            <Col xs={11} md={7}>
                              <Form.Item
                                name={[field.name, 'value']}
                                rules={
                                  isExists
                                    ? []
                                    : [
                                        {
                                          required: true,
                                          message: L.ruleValueReq,
                                        },
                                        { max: 500 },
                                      ]
                                }
                                style={{ marginBottom: 0 }}
                              >
                                <Input
                                  disabled={isExists}
                                  placeholder={
                                    isExists
                                      ? L.ruleValueDisabledPlaceholder
                                      : L.ruleValuePlaceholder
                                  }
                                  maxLength={500}
                                />
                              </Form.Item>
                            </Col>
                            <Col xs={3} md={2} style={{ textAlign: 'right' }}>
                              <Button
                                danger
                                type="text"
                                icon={<DeleteOutlined />}
                                aria-label={L.deleteBtn}
                                onClick={() => remove(field.name)}
                              />
                            </Col>
                          </Row>
                        );
                      }}
                    </Form.Item>
                  ))}
                  <Button
                    type="dashed"
                    block
                    icon={<PlusOutlined />}
                    disabled={fields.length >= INBOUND_TRIGGER_MAX_MATCH_RULES}
                    onClick={() => add({ path: '', op: 'eq', value: '' })}
                  >
                    {L.addRule}
                  </Button>
                </Space>
              )}
            </Form.List>
          </div>

          {/* 提示词模板编辑器 */}
          <Form.Item
            label={L.fieldPromptTemplate}
            name="promptTemplate"
            rules={[
              {
                required: true,
                whitespace: true,
                message: L.fieldPromptReq,
              },
              { max: 16000 },
            ]}
            extra={
              <div style={{ marginTop: 6 }}>
                <Text
                  type="secondary"
                  style={{ fontSize: 12, display: 'block', marginBottom: 4 }}
                >
                  {L.promptChipHint}
                </Text>
                <Space size={[4, 4]} wrap>
                  {PROMPT_PLACEHOLDER_CHIPS.map((chip) => (
                    <Tag
                      key={chip}
                      style={{ cursor: 'pointer', fontFamily: 'monospace' }}
                      onClick={() => appendPlaceholderToTemplate(chip)}
                    >
                      {chip}
                    </Tag>
                  ))}
                </Space>
              </div>
            }
          >
            <Input.TextArea
              rows={5}
              maxLength={16000}
              showCount
              placeholder={L.fieldPromptPlaceholder}
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* 一次性签名密钥揭示弹窗（创建成功 / 轮换密钥后立即弹出） */}
      <Modal
        open={Boolean(secretReveal)}
        maskClosable={false}
        closable={false}
        width={isMobile ? '96vw' : 720}
        title={
          <Space>
            <KeyOutlined style={{ color: token.colorWarning }} />
            <span>
              {secretReveal?.mode === 'rotated'
                ? L.secretModalRotatedTitle
                : L.secretModalCreatedTitle}
            </span>
          </Space>
        }
        footer={
          <Button
            type="primary"
            onClick={() => setSecretReveal(null)}
            data-testid="inbound-trigger-secret-confirm-btn"
          >
            {L.secretSavedClose}
          </Button>
        }
        data-testid="inbound-trigger-secret-modal"
      >
        {secretReveal ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Alert
              type="warning"
              showIcon
              title={L.secretOneTimeWarningTitle}
              description={L.secretOneTimeWarningDesc}
            />

            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label={L.colName}>
                <Space wrap>
                  <Text strong>{secretReveal.trigger.name}</Text>
                  {renderSourceTag(
                    secretReveal.trigger.sourceType,
                    L.sourceLabels,
                  )}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={L.secretIngestUrlLabel}>
                <Space
                  style={{
                    width: '100%',
                    justifyContent: 'space-between',
                  }}
                >
                  <Text
                    code
                    style={{ wordBreak: 'break-all', fontSize: 12 }}
                  >
                    {revealIngestUrl}
                  </Text>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void handleCopy(revealIngestUrl, L.copiedIngestUrl)
                    }
                  >
                    {L.copyBtn}
                  </Button>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={L.secretValueLabel}>
                <Space
                  style={{
                    width: '100%',
                    justifyContent: 'space-between',
                  }}
                >
                  <Text
                    code
                    strong
                    style={{
                      wordBreak: 'break-all',
                      fontSize: 13,
                      color: token.colorWarningText,
                    }}
                  >
                    {secretReveal.trigger.signingSecret}
                  </Text>
                  <Button
                    size="small"
                    type="primary"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void handleCopy(
                        secretReveal.trigger.signingSecret,
                        L.copiedSecret,
                      )
                    }
                  >
                    {L.copyBtn}
                  </Button>
                </Space>
              </Descriptions.Item>
            </Descriptions>

            <Tabs
              size="small"
              items={[
                {
                  key: 'guide',
                  label: L.secretTabGuide,
                  children: (
                    <Space
                      orientation="vertical"
                      size={10}
                      style={{ width: '100%' }}
                    >
                      <ol style={{ margin: 0, paddingLeft: 20 }}>
                        {L.guideSteps[secretReveal.trigger.sourceType].map(
                          (step, idx) => (
                            <li key={idx} style={{ marginBottom: 6 }}>
                              <Text>{step}</Text>
                            </li>
                          ),
                        )}
                      </ol>
                      {revealAlertmanagerYaml ? (
                        <div style={{ position: 'relative' }}>
                          <Button
                            size="small"
                            icon={<CopyOutlined />}
                            style={{ position: 'absolute', top: 8, right: 8 }}
                            onClick={() =>
                              void handleCopy(
                                revealAlertmanagerYaml,
                                L.copiedSnippet,
                              )
                            }
                          >
                            {L.copyBtn}
                          </Button>
                          <pre
                            style={{
                              margin: 0,
                              padding: 12,
                              paddingRight: 80,
                              borderRadius: token.borderRadius,
                              background: token.colorFillAlter,
                              border: `1px solid ${token.colorBorderSecondary}`,
                              fontSize: 12,
                              overflowX: 'auto',
                            }}
                          >
                            {revealAlertmanagerYaml}
                          </pre>
                        </div>
                      ) : null}
                    </Space>
                  ),
                },
                {
                  key: 'curl',
                  label: (
                    <Space size={4}>
                      <CodeOutlined />
                      <span>{L.secretTabCurl}</span>
                    </Space>
                  ),
                  children: (
                    <div style={{ position: 'relative' }}>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        style={{ position: 'absolute', top: 8, right: 8 }}
                        onClick={() =>
                          void handleCopy(revealCurl, L.copiedSnippet)
                        }
                      >
                        {L.copyBtn}
                      </Button>
                      <pre
                        style={{
                          margin: 0,
                          padding: 12,
                          paddingRight: 80,
                          borderRadius: token.borderRadius,
                          background: token.colorFillAlter,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          fontSize: 12,
                          overflowX: 'auto',
                        }}
                      >
                        {revealCurl}
                      </pre>
                    </div>
                  ),
                },
              ]}
            />
          </Space>
        ) : null}
      </Modal>

      {/* 抽屉 1：试跑模拟器（POST /api/inbound-triggers/:id/test） */}
      <Drawer
        title={
          <Space>
            <ExperimentOutlined style={{ color: token.colorPrimary }} />
            <span>{L.testDrawerTitle}</span>
            {testTrigger ? <Tag>{testTrigger.name}</Tag> : null}
          </Space>
        }
        open={Boolean(testTrigger)}
        size={isMobile ? 'default' : 'large'}
        styles={
          isMobile
            ? { wrapper: { width: '100%' } }
            : { wrapper: { width: 760 } }
        }
        onClose={() => {
          setTestTrigger(null);
          setTestResult(null);
        }}
        data-testid="inbound-trigger-test-drawer"
      >
        {testTrigger ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Alert type="info" showIcon title={L.testDrawerAlert} />

            <Descriptions size="small" column={isMobile ? 1 : 2} bordered>
              <Descriptions.Item label={L.colSource}>
                {renderSourceTag(testTrigger.sourceType, L.sourceLabels)}
              </Descriptions.Item>
              <Descriptions.Item label={L.colStrategy}>
                <Tag
                  color={
                    testTrigger.sessionStrategy === 'reuse_active_steer'
                      ? 'processing'
                      : 'default'
                  }
                >
                  {L.strategyLabels[testTrigger.sessionStrategy]}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={L.dedupKeyLabel}>
                {testTrigger.dedupKeyPath ? (
                  <Text code>{testTrigger.dedupKeyPath}</Text>
                ) : testTrigger.sourceType === 'alertmanager' ? (
                  <Text type="secondary">{L.alertmanagerAutoDedup}</Text>
                ) : (
                  <Text type="secondary">—</Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={L.fieldCoalesceWindow}>
                {L.coalesceWindowFmt(testTrigger.coalesceWindowSec)}
              </Descriptions.Item>
            </Descriptions>

            <div>
              <Space
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
                wrap
              >
                <Text strong>{L.testPayloadLabel}</Text>
                <Space size={6} wrap>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {L.testLoadSample}
                  </Text>
                  {INBOUND_TRIGGER_SOURCE_TYPES.map((st) => (
                    <Button
                      key={st}
                      size="small"
                      type={
                        st === testTrigger.sourceType ? 'dashed' : 'default'
                      }
                      onClick={() => {
                        setTestPayloadText(
                          JSON.stringify(getSamplePayload(st), null, 2),
                        );
                        setTestJsonError(null);
                      }}
                    >
                      {L.sourceLabels[st]}
                    </Button>
                  ))}
                  <Button size="small" onClick={handleFormatTestJson}>
                    {L.testFormatJson}
                  </Button>
                </Space>
              </Space>

              <Input.TextArea
                rows={10}
                value={testPayloadText}
                onChange={(e) => {
                  setTestPayloadText(e.target.value);
                  if (testJsonError) setTestJsonError(null);
                }}
                style={{ fontFamily: 'monospace', fontSize: 12 }}
                status={testJsonError ? 'error' : undefined}
              />

              {testJsonError ? (
                <Alert
                  type="error"
                  showIcon
                  title={testJsonError}
                  style={{ marginTop: 8 }}
                />
              ) : null}

              <div style={{ marginTop: 12 }}>
                <Button
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  loading={testing}
                  onClick={() => void handleRunTest()}
                  data-testid="inbound-trigger-test-run-btn"
                >
                  {L.testRunBtn}
                </Button>
              </div>
            </div>

            {testResult ? (
              <Space
                orientation="vertical"
                size={14}
                style={{ width: '100%' }}
              >
                <Alert
                  type={testResult.matched ? 'success' : 'warning'}
                  showIcon
                  title={
                    testResult.matched
                      ? L.testMatchedTitle
                      : L.testFilteredTitle
                  }
                />

                <Card size="small">
                  <Space
                    style={{ width: '100%', justifyContent: 'space-between' }}
                    wrap
                  >
                    <Text strong>{L.testDedupKeyExtracted}</Text>
                    {testResult.extractedDedupKey ? (
                      <Space size={6}>
                        <Tag color="blue" style={{ fontFamily: 'monospace' }}>
                          {testResult.extractedDedupKey}
                        </Tag>
                        <Button
                          size="small"
                          type="text"
                          icon={<CopyOutlined />}
                          onClick={() =>
                            void handleCopy(
                              testResult.extractedDedupKey ?? '',
                              L.copiedId,
                            )
                          }
                        />
                      </Space>
                    ) : (
                      <Text type="secondary">{L.testDedupKeyNone}</Text>
                    )}
                  </Space>
                </Card>

                <Card
                  size="small"
                  title={
                    <Space>
                      <span>{L.testRuleResultsTitle}</span>
                      <Badge
                        count={testResult.ruleResults.length}
                        showZero
                        color={token.colorPrimary}
                      />
                    </Space>
                  }
                >
                  {testResult.ruleResults.length === 0 ? (
                    <Text type="secondary">{L.testNoRulesPass}</Text>
                  ) : (
                    <Table<InboundTriggerRuleEval>
                      size="small"
                      pagination={false}
                      rowKey={(row, idx) => `${row.path}-${row.op}-${idx}`}
                      dataSource={testResult.ruleResults}
                      columns={ruleEvalColumns}
                    />
                  )}
                </Card>

                <Card
                  size="small"
                  title={L.testRenderedPromptTitle}
                  extra={
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void handleCopy(
                          testResult.renderedPrompt,
                          L.copiedPrompt,
                        )
                      }
                    >
                      {L.copyBtn}
                    </Button>
                  }
                >
                  <Paragraph
                    style={{
                      margin: 0,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontFamily: 'monospace',
                      fontSize: 13,
                      padding: 12,
                      borderRadius: token.borderRadius,
                      background: token.colorFillAlter,
                    }}
                  >
                    {testResult.renderedPrompt}
                  </Paragraph>
                </Card>

                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'summary',
                      label: L.testPayloadSummaryTitle,
                      children: (
                        <pre
                          style={{
                            margin: 0,
                            fontSize: 12,
                            overflowX: 'auto',
                          }}
                        >
                          {JSON.stringify(
                            testResult.payloadSummary ?? {},
                            null,
                            2,
                          )}
                        </pre>
                      ),
                    },
                  ]}
                />
              </Space>
            ) : null}
          </Space>
        ) : null}
      </Drawer>

      {/* 抽屉 2：投递 / 去重 / 合并 / 过滤 / 派发流水（GET /api/inbound-triggers/:id/deliveries） */}
      <Drawer
        title={
          <Space>
            <HistoryOutlined style={{ color: token.colorPrimary }} />
            <span>{L.deliveriesDrawerTitle}</span>
            {deliveriesTrigger ? <Tag>{deliveriesTrigger.name}</Tag> : null}
          </Space>
        }
        open={Boolean(deliveriesTrigger)}
        size={isMobile ? 'default' : 'large'}
        styles={
          isMobile
            ? { wrapper: { width: '100%' } }
            : { wrapper: { width: 880 } }
        }
        onClose={() => setDeliveriesTrigger(null)}
        data-testid="inbound-trigger-deliveries-drawer"
      >
        {deliveriesTrigger ? (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Space wrap size={10} style={{ width: '100%' }}>
              <Select<InboundTriggerDeliveryStatus>
                allowClear
                style={{ width: 170 }}
                placeholder={L.deliveriesFilterStatus}
                value={deliveriesStatus}
                onChange={(val) => {
                  setDeliveriesStatus(val);
                  setDeliveriesPage(1);
                }}
                options={INBOUND_TRIGGER_DELIVERY_STATUSES.map((st) => ({
                  value: st,
                  label: (
                    <Tag color={DELIVERY_STATUS_COLORS[st]}>
                      {L.deliveryStatusLabels[st]}
                    </Tag>
                  ),
                }))}
              />
              <Input.Search
                allowClear
                style={{ width: 250 }}
                placeholder={L.deliveriesFilterDedup}
                value={deliveriesDedupInput}
                onChange={(e) => {
                  setDeliveriesDedupInput(e.target.value);
                  if (!e.target.value) {
                    setDeliveriesDedupKey('');
                    setDeliveriesPage(1);
                  }
                }}
                onSearch={(val) => {
                  setDeliveriesDedupKey(val.trim());
                  setDeliveriesPage(1);
                }}
              />
              <Button
                icon={<ReloadOutlined />}
                loading={deliveriesLoading}
                onClick={() => void loadDeliveries(deliveriesTrigger.id)}
              >
                {L.refresh}
              </Button>
            </Space>

            {deliveriesError ? (
              <Alert
                type="error"
                showIcon
                title={deliveriesError}
                action={
                  <Button
                    size="small"
                    onClick={() => void loadDeliveries(deliveriesTrigger.id)}
                  >
                    {L.retry}
                  </Button>
                }
              />
            ) : null}

            <Table<InboundTriggerDeliveryView>
              rowKey="id"
              size="small"
              loading={deliveriesLoading}
              dataSource={deliveries}
              columns={deliveryColumns}
              scroll={{ x: 760 }}
              expandable={{
                expandedRowRender: (record) => (
                  <Space
                    orientation="vertical"
                    size={10}
                    style={{ width: '100%' }}
                  >
                    {record.errorMessage ? (
                      <Alert
                        type="error"
                        showIcon
                        title={L.delivErrorDetail}
                        description={record.errorMessage}
                      />
                    ) : null}
                    <div>
                      <Text
                        type="secondary"
                        style={{
                          fontSize: 12,
                          display: 'block',
                          marginBottom: 4,
                        }}
                      >
                        {L.delivPayloadJson}
                      </Text>
                      <pre
                        style={{
                          margin: 0,
                          padding: 10,
                          borderRadius: token.borderRadius,
                          background: token.colorFillAlter,
                          fontSize: 12,
                          overflowX: 'auto',
                        }}
                      >
                        {JSON.stringify(record.payloadSummary ?? {}, null, 2)}
                      </pre>
                    </div>
                  </Space>
                ),
              }}
              pagination={{
                current: deliveriesPage,
                pageSize: deliveriesPageSize,
                total: deliveriesTotal,
                showSizeChanger: true,
                showTotal: (t) => L.totalFmt(t),
                onChange: (nextPage, nextSize) => {
                  setDeliveriesPage(nextPage);
                  setDeliveriesPageSize(nextSize);
                },
              }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={L.deliveriesEmpty}
                  />
                ),
              }}
            />
          </Space>
        ) : null}
      </Drawer>
      {liveInspectorOpen ? (
        <Suspense fallback={null}>
          <InboundTriggerLiveInspectorDrawer
            open
            onClose={() => setLiveInspectorOpen(false)}
            onOpenSession={(sid) => navigate(`/agent-sessions?session=${encodeURIComponent(sid)}`)}
          />
        </Suspense>
      ) : null}
      {simulatorTrigger ? (
        <Suspense fallback={null}>
          <InboundTriggerSimulatorDrawer
            trigger={simulatorTrigger}
            open
            onClose={() => setSimulatorTrigger(null)}
            onOpenSession={(sid) => navigate(`/agent-sessions?session=${encodeURIComponent(sid)}`)}
          />
        </Suspense>
      ) : null}
      {cronGovernanceOpen ? (
        <Suspense fallback={null}>
          <CronGovernanceDrawer
            open
            onClose={() => setCronGovernanceOpen(false)}
          />
        </Suspense>
      ) : null}
      {dagOpen ? (
        <Suspense fallback={null}>
          <DependencyDagBlastModal
            open
            onClose={() => setDagOpen(false)}
          />
        </Suspense>
      ) : null}
    </PageCanvas>
  );
}

export default InboundTriggersPage;
