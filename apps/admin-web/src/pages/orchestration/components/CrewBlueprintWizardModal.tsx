// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1821 > 900、CrewBlueprintWizardModal@L543 函数体 1360 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Crew Blueprint Gallery & Role-Binding Wizard Modal (2-step enterprise wizard).
 *
 * Step 1: Browse curated multi-agent crew blueprints filtered by category
 * (`incident_ops | release_qa | compliance_review | data_pipeline`), each
 * rendered with a crisp 44px inline SVG mini topology sparkline preview and
 * role-slot count badge.
 *
 * Step 2: Configure graph name, owner digital employee, optional dedupeKey /
 * description, and per-slot digital employee bindings annotated with cognitive
 * slot recommendations (`planner`, `reasoning_coding`, `verifier`, etc.), then
 * call `POST /orchestration-blueprints/:slug/instantiate` and invoke `onCreated`.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Tooltip,
  Typography,
} from 'antd';
import {
  ApartmentOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  instantiateOrchestrationBlueprint,
  listOrchestrationBlueprints,
} from '../../../api/orchestrationBlueprints';
import { getErrMsg } from '../../../utils/error';
import { prefersReducedMotion } from '../../../utils/scroll-reduced';
import { message } from '../../../utils/toast';
import {
  CREW_BLUEPRINT_CATEGORIES,
  computeMiniTopologyLayout,
  type CrewBlueprintCategory,
  type CrewBlueprintItem,
  type CrewBlueprintRoleBindingInput,
  type CrewBlueprintRoleSlot,
  type CrewEmployeeOption,
  type InstantiateCrewBlueprintPayload,
  type InstantiateCrewBlueprintResponse,
} from '../orchestrationBlueprintsTypes';

const { Text } = Typography;

export type CrewBlueprintCategoryFilter = 'all' | CrewBlueprintCategory;

export interface CrewBlueprintWizardModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (
    graphId: string,
    result?: InstantiateCrewBlueprintResponse,
  ) => void;
  /** Optional digital employee catalog for searchable select; manual UUID input is always supported. */
  employees?: readonly CrewEmployeeOption[];
  /** Optional default owner digital employee UUID. */
  defaultOwnerEmployeeId?: string;
  /** Optional initial category filter tab. */
  initialCategory?: CrewBlueprintCategoryFilter;
}

interface SlotBindingDraft {
  employeeId: string;
  maxAttempts?: number;
}

interface WizardCopy {
  modalTitle: string;
  step1Label: string;
  step2Label: string;
  step1Subtitle: string;
  step2Subtitle: string;
  categoryAll: string;
  categories: Record<CrewBlueprintCategory, string>;
  searchPlaceholder: string;
  refreshTooltip: string;
  loadErrorFallback: string;
  retryBtn: string;
  emptyGallery: string;
  emptyFiltered: string;
  roleSlotsBadge: (count: number) => string;
  topologyMeta: (nodes: number, edges: number) => string;
  topologyAriaLabel: (name: string) => string;
  selectedTag: string;
  nextStepBtn: string;
  backStepBtn: string;
  cancelBtn: string;
  submitBtn: string;
  submittingBtn: string;
  changeBlueprintBtn: string;
  graphNameLabel: string;
  graphNamePlaceholder: string;
  ownerLabel: string;
  ownerSelectPlaceholder: string;
  ownerUuidPlaceholder: string;
  switchToUuid: string;
  switchToSelect: string;
  dedupeKeyLabel: string;
  dedupeKeyPlaceholder: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  roleBindingsTitle: string;
  roleBindingsProgress: (bound: number, total: number) => string;
  autoFillBtn: string;
  bindAllOwnerBtn: string;
  slotEmployeePlaceholder: string;
  slotUuidPlaceholder: string;
  maxAttemptsLabel: string;
  requiredBadge: string;
  optionalBadge: string;
  cognitiveRecPrefix: string;
  cognitiveSlotLabels: Record<string, string>;
  cognitiveSlotTip: (slot: string) => string;
  nodeTypeLabels: Record<string, string>;
  validationNameRequired: string;
  validationOwnerRequired: string;
  validationSlotRequired: (slotLabel: string) => string;
  instantiateErrorFallback: string;
  instantiateSuccessToast: (name: string, nodes: number, edges: number) => string;
  gallerySummaryCount: (visible: number, total: number) => string;
}

const ZH_COPY: WizardCopy = {
  modalTitle: '从多智能体蓝图创建编排图',
  step1Label: '1. 选择团队蓝图',
  step2Label: '2. 绑定数字员工',
  step1Subtitle: '按场景挑选预置多角色拓扑，查看精简结构预览后进入角色槽位绑定。',
  step2Subtitle: '指定编排负责人与各角色槽位的数字员工，提交后将自动实例化完整编排图。',
  categoryAll: '全部场景',
  categories: {
    incident_ops: '故障应急',
    release_qa: '发布质检',
    compliance_review: '合规审查',
    data_pipeline: '数据流水线',
  },
  searchPlaceholder: '搜索蓝图名称、简介或角色槽位...',
  refreshTooltip: '刷新蓝图库',
  loadErrorFallback: '加载团队蓝图列表失败',
  retryBtn: '重试',
  emptyGallery: '当前分类暂无可用的团队蓝图。',
  emptyFiltered: '没有匹配当前搜索关键词的蓝图。',
  roleSlotsBadge: (count) => `${count} 个角色槽位`,
  topologyMeta: (nodes, edges) => `${nodes} 节点 · ${edges} 边`,
  topologyAriaLabel: (name) => `${name} 拓扑结构预览`,
  selectedTag: '已选中',
  nextStepBtn: '下一步：绑定角色',
  backStepBtn: '上一步',
  cancelBtn: '取消',
  submitBtn: '实例化编排图',
  submittingBtn: '正在创建...',
  changeBlueprintBtn: '更换蓝图',
  graphNameLabel: '编排图名称',
  graphNamePlaceholder: '例如：核心支付 P1 应急处置编排',
  ownerLabel: '负责数字员工',
  ownerSelectPlaceholder: '选择负责该编排图的数字员工',
  ownerUuidPlaceholder: '输入负责数字员工 UUID',
  switchToUuid: '改用 UUID 输入',
  switchToSelect: '从列表选择',
  dedupeKeyLabel: '幂等去重键（可选）',
  dedupeKeyPlaceholder: '可选，用于防止重复实例化',
  descriptionLabel: '编排说明（可选）',
  descriptionPlaceholder: '补充适用范围、SLA 约定或交接备注',
  roleBindingsTitle: '角色槽位绑定',
  roleBindingsProgress: (bound, total) => `已绑定 ${bound} / ${total}`,
  autoFillBtn: '按推荐槽位自动填充',
  bindAllOwnerBtn: '全部复用负责人',
  slotEmployeePlaceholder: '选择执行该槽位的数字员工',
  slotUuidPlaceholder: '输入数字员工 UUID',
  maxAttemptsLabel: '最大尝试',
  requiredBadge: '必填',
  optionalBadge: '可选',
  cognitiveRecPrefix: '推荐认知档',
  cognitiveSlotLabels: {
    planner: '规划 planner',
    executor: '执行 executor',
    reasoning_coding: '推理编码 reasoning_coding',
    verifier: '校验 verifier',
    multimodal: '多模态 multimodal',
    auto_review: '自动评审 auto_review',
    compaction: '压缩 compaction',
    timeline_summary: '复盘摘要 timeline_summary',
  },
  cognitiveSlotTip: (slot) => `建议绑定配置了「${slot}」认知路由档位的数字员工`,
  nodeTypeLabels: {
    employee_node: '数字员工节点',
    agent_run: 'Agent 运行',
    human_approval: '人工审批门',
    merge_decision: '汇合决策',
    script: '脚本任务',
    sop: '标准作业 SOP',
    wait_event: '事件等待',
  },
  validationNameRequired: '请填写编排图名称。',
  validationOwnerRequired: '请选择或输入负责数字员工 ID。',
  validationSlotRequired: (slotLabel) => `请为必填角色槽位「${slotLabel}」绑定数字员工。`,
  instantiateErrorFallback: '实例化团队蓝图失败，请检查配置后重试。',
  instantiateSuccessToast: (name, nodes, edges) =>
    `已创建编排图「${name}」（${nodes} 节点 / ${edges} 边）`,
  gallerySummaryCount: (visible, total) => `共 ${visible} / ${total} 个蓝图`,
};

const EN_COPY: WizardCopy = {
  modalTitle: 'Create Orchestration Graph from Crew Blueprint',
  step1Label: '1. Choose Blueprint',
  step2Label: '2. Bind Digital Employees',
  step1Subtitle:
    'Pick a curated multi-agent topology by scenario, inspect its mini graph preview, and proceed to role binding.',
  step2Subtitle:
    'Assign an owner and bind each role slot to a digital employee to instantiate a ready-to-run orchestration graph.',
  categoryAll: 'All',
  categories: {
    incident_ops: 'Incident Ops',
    release_qa: 'Release QA',
    compliance_review: 'Compliance Review',
    data_pipeline: 'Data Pipeline',
  },
  searchPlaceholder: 'Search blueprint name, summary, or role slots...',
  refreshTooltip: 'Refresh blueprint gallery',
  loadErrorFallback: 'Failed to load crew blueprints',
  retryBtn: 'Retry',
  emptyGallery: 'No crew blueprints are available for this category.',
  emptyFiltered: 'No crew blueprints match your search query.',
  roleSlotsBadge: (count) => `${count} Role Slots`,
  topologyMeta: (nodes, edges) => `${nodes} nodes · ${edges} edges`,
  topologyAriaLabel: (name) => `${name} topology preview`,
  selectedTag: 'Selected',
  nextStepBtn: 'Next: Bind Roles',
  backStepBtn: 'Back',
  cancelBtn: 'Cancel',
  submitBtn: 'Instantiate Graph',
  submittingBtn: 'Instantiating...',
  changeBlueprintBtn: 'Change Blueprint',
  graphNameLabel: 'Graph Name',
  graphNamePlaceholder: 'e.g. Payments P1 Incident Response Crew',
  ownerLabel: 'Owner Digital Employee',
  ownerSelectPlaceholder: 'Select owner digital employee',
  ownerUuidPlaceholder: 'Enter owner digital employee UUID',
  switchToUuid: 'Manual UUID',
  switchToSelect: 'Select from list',
  dedupeKeyLabel: 'Dedupe Key (optional)',
  dedupeKeyPlaceholder: 'Optional idempotency key',
  descriptionLabel: 'Description (optional)',
  descriptionPlaceholder: 'Add scope notes, SLA expectations, or handoff context',
  roleBindingsTitle: 'Role Slot Bindings',
  roleBindingsProgress: (bound, total) => `${bound} / ${total} bound`,
  autoFillBtn: 'Auto-fill by Slot',
  bindAllOwnerBtn: 'Use Owner for All',
  slotEmployeePlaceholder: 'Select digital employee for this slot',
  slotUuidPlaceholder: 'Enter digital employee UUID',
  maxAttemptsLabel: 'Max attempts',
  requiredBadge: 'Required',
  optionalBadge: 'Optional',
  cognitiveRecPrefix: 'Cognitive Slot',
  cognitiveSlotLabels: {
    planner: 'planner',
    executor: 'executor',
    reasoning_coding: 'reasoning_coding',
    verifier: 'verifier',
    multimodal: 'multimodal',
    auto_review: 'auto_review',
    compaction: 'compaction',
    timeline_summary: 'timeline_summary',
  },
  cognitiveSlotTip: (slot) =>
    `Recommended digital employee cognitive routing tier: ${slot}`,
  nodeTypeLabels: {
    employee_node: 'Employee Node',
    agent_run: 'Agent Run',
    human_approval: 'Human Approval',
    merge_decision: 'Merge Decision',
    script: 'Script',
    sop: 'SOP',
    wait_event: 'Wait Event',
  },
  validationNameRequired: 'Please enter a graph name.',
  validationOwnerRequired: 'Please select or enter an owner digital employee ID.',
  validationSlotRequired: (slotLabel) =>
    `Please bind a digital employee for required slot "${slotLabel}".`,
  instantiateErrorFallback:
    'Failed to instantiate crew blueprint. Check your configuration and try again.',
  instantiateSuccessToast: (name, nodes, edges) =>
    `Created graph "${name}" (${nodes} nodes / ${edges} edges)`,
  gallerySummaryCount: (visible, total) => `${visible} / ${total} blueprints`,
};

function categoryTokenPalette(category: CrewBlueprintCategory): {
  bg: string;
  border: string;
  text: string;
} {
  switch (category) {
    case 'incident_ops':
      return {
        bg: 'var(--acf-color-danger-bg)',
        border: 'var(--acf-color-danger-border)',
        text: 'var(--acf-color-danger-text)',
      };
    case 'release_qa':
      return {
        bg: 'var(--acf-color-info-bg)',
        border: 'var(--acf-color-info-border)',
        text: 'var(--acf-color-info-text)',
      };
    case 'compliance_review':
      return {
        bg: 'var(--acf-color-warning-bg)',
        border: 'var(--acf-color-warning-border)',
        text: 'var(--acf-color-warning-text)',
      };
    case 'data_pipeline':
      return {
        bg: 'var(--acf-color-success-bg)',
        border: 'var(--acf-color-success-border)',
        text: 'var(--acf-color-success-text)',
      };
  }
}

function cognitiveSlotTokenPalette(slot: string): {
  bg: string;
  border: string;
  text: string;
} {
  switch (slot) {
    case 'planner':
      return {
        bg: 'var(--acf-color-info-bg)',
        border: 'var(--acf-color-info-border)',
        text: 'var(--acf-color-info-text)',
      };
    case 'reasoning_coding':
      return {
        bg: 'var(--acf-color-accent-soft)',
        border: 'var(--acf-color-accent-line)',
        text: 'var(--acf-color-primary)',
      };
    case 'verifier':
    case 'auto_review':
      return {
        bg: 'var(--acf-color-success-bg)',
        border: 'var(--acf-color-success-border)',
        text: 'var(--acf-color-success-text)',
      };
    case 'multimodal':
      return {
        bg: 'var(--acf-color-warning-bg)',
        border: 'var(--acf-color-warning-border)',
        text: 'var(--acf-color-warning-text)',
      };
    default:
      return {
        bg: 'var(--acf-color-neutral-bg)',
        border: 'var(--acf-color-neutral-border)',
        text: 'var(--acf-color-neutral-text)',
      };
  }
}

function sparklineNodeFill(nodeType: string): string {
  switch (nodeType) {
    case 'human_approval':
      return 'var(--acf-color-warning)';
    case 'merge_decision':
      return 'var(--acf-color-success)';
    case 'agent_run':
      return 'var(--acf-color-info)';
    case 'script':
    case 'sop':
      return 'var(--acf-color-text-secondary)';
    default:
      return 'var(--acf-color-primary)';
  }
}

function localizedBlueprintName(item: CrewBlueprintItem, isZh: boolean): string {
  return isZh ? item.name : item.nameEn || item.name;
}

function localizedBlueprintSummary(item: CrewBlueprintItem, isZh: boolean): string {
  if (isZh) return item.summary || item.description || '';
  return item.summaryEn || item.descriptionEn || item.summary || item.description || '';
}

function localizedSlotLabel(slot: CrewBlueprintRoleSlot, isZh: boolean): string {
  if (isZh) return slot.label || slot.displayName || slot.slotKey;
  return slot.labelEn || slot.label || slot.displayName || slot.slotKey;
}

function localizedSlotDescription(
  slot: CrewBlueprintRoleSlot,
  isZh: boolean,
): string {
  return isZh
    ? slot.description || slot.responsibility || ''
    : slot.descriptionEn || slot.description || slot.responsibility || '';
}

function MiniTopologySparkline({
  blueprint,
  ariaLabel,
  highlighted,
}: {
  blueprint: CrewBlueprintItem;
  ariaLabel: string;
  highlighted?: boolean;
}) {
  const markerId = useId();
  const layout = useMemo(
    () => computeMiniTopologyLayout(blueprint, 180, 44),
    [blueprint],
  );

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      data-testid={`blueprint-sparkline-${blueprint.slug}`}
      style={{
        height: 44,
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 'var(--acf-radius-sm)',
        border: '1px solid var(--acf-color-border)',
        background: 'var(--acf-color-surface-raised)',
        overflow: 'hidden',
      }}
    >
      <svg
        width="100%"
        height={44}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 6 6"
            refX="5"
            refY="3"
            markerWidth="4"
            markerHeight="4"
            orient="auto-start-reverse"
          >
            <path
              d="M 0 0.8 L 5 3 L 0 5.2 z"
              fill={
                highlighted
                  ? 'var(--acf-color-primary)'
                  : 'var(--acf-color-border-strong)'
              }
            />
          </marker>
        </defs>
        {layout.edges.map((edge) => (
          <path
            key={edge.id}
            d={edge.path}
            fill="none"
            stroke={
              highlighted
                ? 'var(--acf-color-primary)'
                : 'var(--acf-color-border-strong)'
            }
            strokeWidth={highlighted ? 1.6 : 1.3}
            strokeOpacity={highlighted ? 0.9 : 0.78}
            markerEnd={`url(#${markerId})`}
          />
        ))}
        {layout.nodes.map((node) => {
          const isGate = node.nodeType === 'human_approval';
          const isMerge = node.nodeType === 'merge_decision';
          const fill = sparklineNodeFill(node.nodeType);
          if (isGate) {
            return (
              <polygon
                key={node.key}
                points={`${node.x},${node.y - 5.5} ${node.x + 5.5},${node.y} ${node.x},${node.y + 5.5} ${node.x - 5.5},${node.y}`}
                fill={fill}
                stroke="var(--acf-color-surface)"
                strokeWidth={1.4}
              />
            );
          }
          if (isMerge) {
            return (
              <rect
                key={node.key}
                x={node.x - 4.8}
                y={node.y - 4.8}
                width={9.6}
                height={9.6}
                rx={2.2}
                fill={fill}
                stroke="var(--acf-color-surface)"
                strokeWidth={1.4}
              />
            );
          }
          return (
            <circle
              key={node.key}
              cx={node.x}
              cy={node.y}
              r={5}
              fill={fill}
              stroke="var(--acf-color-surface)"
              strokeWidth={1.5}
            />
          );
        })}
      </svg>
    </div>
  );
}

export function CrewBlueprintWizardModal({
  open,
  onClose,
  onCreated,
  employees = [],
  defaultOwnerEmployeeId = '',
  initialCategory = 'all',
}: CrewBlueprintWizardModalProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const copy = isZh ? ZH_COPY : EN_COPY;
  const reducedMotion = prefersReducedMotion();

  const [step, setStep] = useState<1 | 2>(1);
  const [category, setCategory] =
    useState<CrewBlueprintCategoryFilter>(initialCategory);
  const [searchText, setSearchText] = useState('');
  const [blueprints, setBlueprints] = useState<CrewBlueprintItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const [selectedBlueprint, setSelectedBlueprint] =
    useState<CrewBlueprintItem | null>(null);
  const [graphName, setGraphName] = useState('');
  const [ownerEmployeeId, setOwnerEmployeeId] = useState(defaultOwnerEmployeeId);
  const [dedupeKey, setDedupeKey] = useState('');
  const [description, setDescription] = useState('');
  const [manualUuidMode, setManualUuidMode] = useState(employees.length === 0);
  const [slotBindings, setSlotBindings] = useState<
    Record<string, SlotBindingDraft>
  >({});

  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const hasEmployees = employees.length > 0;
  const prevHasEmployeesRef = useRef(hasEmployees);

  useEffect(() => {
    if (!hasEmployees) {
      setManualUuidMode(true);
    } else if (!prevHasEmployeesRef.current) {
      setManualUuidMode(false);
    }
    prevHasEmployeesRef.current = hasEmployees;
  }, [hasEmployees]);

  // Reset wizard state cleanly whenever opened.
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setCategory(initialCategory);
    setSearchText('');
    setSelectedBlueprint(null);
    setGraphName('');
    setOwnerEmployeeId(defaultOwnerEmployeeId);
    setDedupeKey('');
    setDescription('');
    setSlotBindings({});
    setFormError(null);
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, initialCategory, defaultOwnerEmployeeId]);

  // Load crew blueprints when modal is open or category changes.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    void (async () => {
      try {
        const res = await listOrchestrationBlueprints(
          category === 'all' ? undefined : { category },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const items = Array.isArray(res.items) ? res.items : [];
        setBlueprints(items);
        setTotal(typeof res.total === 'number' ? res.total : items.length);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setBlueprints([]);
        setTotal(0);
        setLoadError(getErrMsg(err, copy.loadErrorFallback));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [open, category, refreshCounter, copy.loadErrorFallback]);

  const filteredBlueprints = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return blueprints;
    return blueprints.filter((bp) => {
      const hay = [
        bp.slug,
        bp.name,
        bp.nameEn ?? '',
        bp.summary ?? '',
        bp.summaryEn ?? '',
        bp.description ?? '',
        bp.descriptionEn ?? '',
        ...(bp.tags ?? []),
        ...bp.roleSlots.flatMap((slot) => [
          slot.slotKey,
          slot.label ?? '',
          slot.labelEn ?? '',
          slot.displayName ?? '',
          slot.description ?? '',
          slot.responsibility ?? '',
          slot.recommendedCognitiveSlot ?? '',
        ]),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [blueprints, searchText]);

  const employeeOptions = useMemo(
    () =>
      employees.map((emp) => ({
        value: emp.id,
        label: emp.title ? `${emp.name} (${emp.title})` : emp.name,
        searchText: `${emp.name} ${emp.title ?? ''} ${emp.roleCode ?? ''} ${emp.cognitiveSlot ?? ''} ${emp.id}`.toLowerCase(),
      })),
    [employees],
  );

  const initializeStep2FromBlueprint = useCallback(
    (blueprint: CrewBlueprintItem) => {
      setSelectedBlueprint(blueprint);
      setGraphName(localizedBlueprintName(blueprint, isZh));
      setDescription(localizedBlueprintSummary(blueprint, isZh));
      setDedupeKey('');
      setFormError(null);

      const initialOwner =
        ownerEmployeeId.trim() ||
        defaultOwnerEmployeeId.trim() ||
        employees[0]?.id ||
        '';
      if (initialOwner && !ownerEmployeeId.trim()) {
        setOwnerEmployeeId(initialOwner);
      }

      const nextBindings: Record<string, SlotBindingDraft> = {};
      blueprint.roleSlots.forEach((slot) => {
        const matchedEmp =
          slot.recommendedCognitiveSlot && employees.length > 0
            ? employees.find(
                (emp) => emp.cognitiveSlot === slot.recommendedCognitiveSlot,
              )
            : undefined;
        nextBindings[slot.slotKey] = {
          employeeId: matchedEmp?.id ?? '',
          maxAttempts: slot.defaultMaxAttempts ?? 2,
        };
      });
      setSlotBindings(nextBindings);
    },
    [defaultOwnerEmployeeId, employees, isZh, ownerEmployeeId],
  );

  const handleAdvanceToStep2 = useCallback(
    (blueprintOverride?: CrewBlueprintItem) => {
      const target = blueprintOverride ?? selectedBlueprint;
      if (!target) return;
      initializeStep2FromBlueprint(target);
      setStep(2);
    },
    [initializeStep2FromBlueprint, selectedBlueprint],
  );

  const handleAutoFillSlots = useCallback(() => {
    if (!selectedBlueprint || employees.length === 0) return;
    setSlotBindings((prev) => {
      const next: Record<string, SlotBindingDraft> = { ...prev };
      selectedBlueprint.roleSlots.forEach((slot, idx) => {
        const exact = slot.recommendedCognitiveSlot
          ? employees.find(
              (emp) => emp.cognitiveSlot === slot.recommendedCognitiveSlot,
            )
          : undefined;
        const chosen = exact ?? employees[idx % employees.length];
        next[slot.slotKey] = {
          employeeId: chosen.id,
          maxAttempts: prev[slot.slotKey]?.maxAttempts ?? slot.defaultMaxAttempts ?? 2,
        };
      });
      return next;
    });
    setFormError(null);
  }, [employees, selectedBlueprint]);

  const handleBindAllToOwner = useCallback(() => {
    if (!selectedBlueprint) return;
    const owner = ownerEmployeeId.trim();
    if (!owner) {
      setFormError(copy.validationOwnerRequired);
      return;
    }
    setSlotBindings((prev) => {
      const next: Record<string, SlotBindingDraft> = { ...prev };
      selectedBlueprint.roleSlots.forEach((slot) => {
        next[slot.slotKey] = {
          employeeId: owner,
          maxAttempts: prev[slot.slotKey]?.maxAttempts ?? slot.defaultMaxAttempts ?? 2,
        };
      });
      return next;
    });
    setFormError(null);
  }, [copy.validationOwnerRequired, ownerEmployeeId, selectedBlueprint]);

  const updateSlotBinding = useCallback(
    (slotKey: string, patch: Partial<SlotBindingDraft>) => {
      setSlotBindings((prev) => ({
        ...prev,
        [slotKey]: {
          employeeId: prev[slotKey]?.employeeId ?? '',
          maxAttempts: prev[slotKey]?.maxAttempts,
          ...patch,
        },
      }));
      setFormError(null);
    },
    [],
  );

  const boundSlotCount = useMemo(() => {
    if (!selectedBlueprint) return 0;
    return selectedBlueprint.roleSlots.filter((slot) =>
      Boolean(slotBindings[slot.slotKey]?.employeeId?.trim()),
    ).length;
  }, [selectedBlueprint, slotBindings]);

  const handleSubmit = useCallback(async () => {
    if (!selectedBlueprint || submittingRef.current) return;

    const trimmedName = graphName.trim();
    if (!trimmedName) {
      setFormError(copy.validationNameRequired);
      return;
    }
    const trimmedOwner = ownerEmployeeId.trim();
    if (!trimmedOwner) {
      setFormError(copy.validationOwnerRequired);
      return;
    }

    const roleBindingsPayload: Record<string, CrewBlueprintRoleBindingInput> = {};
    for (const slot of selectedBlueprint.roleSlots) {
      const draft = slotBindings[slot.slotKey];
      const empId = draft?.employeeId?.trim() ?? '';
      const isRequired = slot.required !== false;
      if (isRequired && !empId) {
        setFormError(copy.validationSlotRequired(localizedSlotLabel(slot, isZh)));
        return;
      }
      if (empId) {
        const entry: CrewBlueprintRoleBindingInput = { employeeId: empId };
        if (
          typeof draft?.maxAttempts === 'number' &&
          Number.isInteger(draft.maxAttempts) &&
          draft.maxAttempts >= 1
        ) {
          entry.maxAttempts = Math.min(5, draft.maxAttempts);
        }
        roleBindingsPayload[slot.slotKey] = entry;
      }
    }

    const payload: InstantiateCrewBlueprintPayload = {
      name: trimmedName,
      ownerEmployeeId: trimmedOwner,
      roleBindings: roleBindingsPayload,
      ...(dedupeKey.trim() ? { dedupeKey: dedupeKey.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    };

    submittingRef.current = true;
    setSubmitting(true);
    setFormError(null);

    try {
      const result = await instantiateOrchestrationBlueprint(
        selectedBlueprint.slug,
        payload,
      );
      message.success(
        copy.instantiateSuccessToast(
          result.name || trimmedName,
          result.nodeCount,
          result.edgeCount,
        ),
      );
      onCreated(result.graphId, result);
      onClose();
    } catch (err: unknown) {
      setFormError(getErrMsg(err, copy.instantiateErrorFallback));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    copy,
    dedupeKey,
    description,
    graphName,
    isZh,
    onClose,
    onCreated,
    ownerEmployeeId,
    selectedBlueprint,
    slotBindings,
  ]);

  const cardTransition = reducedMotion
    ? 'none'
    : 'border-color var(--acf-dur-fast) var(--acf-ease), box-shadow var(--acf-dur-fast) var(--acf-ease), background-color var(--acf-dur-fast) var(--acf-ease)';

  const categoryOptions = useMemo(
    () => [
      { value: 'all' as const, label: copy.categoryAll },
      ...CREW_BLUEPRINT_CATEGORIES.map((cat) => ({
        value: cat,
        label: copy.categories[cat],
      })),
    ],
    [copy],
  );

  return (
    <Modal
      open={open}
      onCancel={submitting ? undefined : onClose}
      mask={{ closable: !submitting }}
      keyboard={!submitting}
      destroyOnHidden
      width={840}
      title={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--acf-space-2)',
          }}
        >
          <ApartmentOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{copy.modalTitle}</span>
        </div>
      }
      footer={
        step === 1 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--acf-space-3)',
              flexWrap: 'wrap',
            }}
          >
            <Text style={{ color: 'var(--acf-color-text-tertiary)', fontSize: 'var(--acf-font-xs)' }}>
              {copy.gallerySummaryCount(filteredBlueprints.length, total)}
            </Text>
            <Space size={8}>
              <Button onClick={onClose} data-testid="blueprint-wizard-cancel">
                {copy.cancelBtn}
              </Button>
              <Button
                type="primary"
                icon={<ArrowRightOutlined />}
                iconPlacement="end"
                disabled={!selectedBlueprint}
                onClick={() => handleAdvanceToStep2()}
                data-testid="blueprint-wizard-next"
              >
                {copy.nextStepBtn}
              </Button>
            </Space>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--acf-space-3)',
              flexWrap: 'wrap',
            }}
          >
            <Button
              icon={<ArrowLeftOutlined />}
              disabled={submitting}
              onClick={() => {
                setStep(1);
                setFormError(null);
              }}
              data-testid="blueprint-wizard-back"
            >
              {copy.backStepBtn}
            </Button>
            <Space size={8}>
              <Button
                disabled={submitting}
                onClick={onClose}
                data-testid="blueprint-wizard-cancel"
              >
                {copy.cancelBtn}
              </Button>
              <Button
                type="primary"
                loading={submitting}
                disabled={submitting}
                onClick={() => void handleSubmit()}
                data-testid="blueprint-wizard-submit"
              >
                {submitting ? copy.submittingBtn : copy.submitBtn}
              </Button>
            </Space>
          </div>
        )
      }
      data-testid="crew-blueprint-wizard-modal"
    >
      {/* 2-step enterprise stepper bar */}
      <div
        role="tablist"
        aria-label={copy.modalTitle}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 'var(--acf-space-2)',
          marginBottom: 'var(--acf-space-4)',
          padding: 'var(--acf-space-2)',
          borderRadius: 'var(--acf-radius-md)',
          border: '1px solid var(--acf-color-border)',
          background: 'var(--acf-color-surface-raised)',
        }}
      >
        <div
          role="tab"
          aria-selected={step === 1}
          data-testid="blueprint-wizard-step-1"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--acf-space-2)',
            padding: 'var(--acf-space-2) var(--acf-space-3)',
            borderRadius: 'var(--acf-radius-sm)',
            background:
              step === 1 ? 'var(--acf-color-surface)' : 'transparent',
            border:
              step === 1
                ? '1px solid var(--acf-color-primary)'
                : '1px solid transparent',
            color:
              step === 1
                ? 'var(--acf-color-text)'
                : 'var(--acf-color-text-secondary)',
            fontWeight: step === 1 ? 600 : 500,
            fontSize: 'var(--acf-font-sm)',
          }}
        >
          <ApartmentOutlined
            style={{
              color:
                step === 1
                  ? 'var(--acf-color-primary)'
                  : 'var(--acf-color-text-tertiary)',
            }}
          />
          <span>{copy.step1Label}</span>
        </div>
        <div
          role="tab"
          aria-selected={step === 2}
          data-testid="blueprint-wizard-step-2"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--acf-space-2)',
            padding: 'var(--acf-space-2) var(--acf-space-3)',
            borderRadius: 'var(--acf-radius-sm)',
            background:
              step === 2 ? 'var(--acf-color-surface)' : 'transparent',
            border:
              step === 2
                ? '1px solid var(--acf-color-primary)'
                : '1px solid transparent',
            color:
              step === 2
                ? 'var(--acf-color-text)'
                : 'var(--acf-color-text-secondary)',
            fontWeight: step === 2 ? 600 : 500,
            fontSize: 'var(--acf-font-sm)',
          }}
        >
          <TeamOutlined
            style={{
              color:
                step === 2
                  ? 'var(--acf-color-primary)'
                  : 'var(--acf-color-text-tertiary)',
            }}
          />
          <span>{copy.step2Label}</span>
        </div>
      </div>

      {step === 1 ? (
        <div data-testid="blueprint-gallery-step">
          <p
            style={{
              margin: '0 0 var(--acf-space-3) 0',
              color: 'var(--acf-color-text-secondary)',
              fontSize: 'var(--acf-font-sm)',
            }}
          >
            {copy.step1Subtitle}
          </p>

          {/* Filter bar: category segmented + search + refresh */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--acf-space-2)',
              marginBottom: 'var(--acf-space-4)',
            }}
          >
            <Segmented<CrewBlueprintCategoryFilter>
              value={category}
              options={categoryOptions}
              onChange={(val) => {
                setCategory(val);
                setSelectedBlueprint(null);
              }}
              data-testid="blueprint-category-filter"
            />
            <Space size={8}>
              <Input
                allowClear
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                prefix={<SearchOutlined />}
                placeholder={copy.searchPlaceholder}
                style={{ width: 230 }}
                data-testid="blueprint-search-input"
              />
              <Tooltip title={copy.refreshTooltip}>
                <Button
                  icon={<ReloadOutlined />}
                  loading={loading}
                  onClick={() => setRefreshCounter((c) => c + 1)}
                  aria-label={copy.refreshTooltip}
                  data-testid="blueprint-refresh-btn"
                />
              </Tooltip>
            </Space>
          </div>

          {loadError ? (
            <Alert
              type="error"
              showIcon
              role="alert"
              title={loadError}
              action={
                <Button
                  size="small"
                  onClick={() => setRefreshCounter((c) => c + 1)}
                >
                  {copy.retryBtn}
                </Button>
              }
              data-testid="blueprint-load-error"
            />
          ) : loading ? (
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                padding: 'var(--acf-space-7) 0',
              }}
              data-testid="blueprint-gallery-loading"
            >
              <Spin />
            </div>
          ) : filteredBlueprints.length === 0 ? (
            <Empty
              description={
                blueprints.length === 0
                  ? copy.emptyGallery
                  : copy.emptyFiltered
              }
              style={{ padding: 'var(--acf-space-6) 0' }}
              data-testid="blueprint-gallery-empty"
            />
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                gap: 'var(--acf-space-3)',
                maxHeight: 440,
                overflowY: 'auto',
                paddingRight: 2,
              }}
              data-testid="blueprint-gallery-grid"
            >
              {filteredBlueprints.map((bp) => {
                const isSelected = selectedBlueprint?.slug === bp.slug;
                const catPalette = categoryTokenPalette(bp.category);
                const bpName = localizedBlueprintName(bp, isZh);
                const bpSummary = localizedBlueprintSummary(bp, isZh);
                const nodeCount =
                  bp.nodeCount ??
                  bp.nodes?.length ??
                  bp.topology?.nodes?.length ??
                  bp.roleSlots.length;
                const edgeCount =
                  bp.edgeCount ??
                  bp.edges?.length ??
                  bp.topology?.edges?.length ??
                  Math.max(0, nodeCount - 1);

                return (
                  <button
                    key={bp.slug}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedBlueprint(bp)}
                    onDoubleClick={() => handleAdvanceToStep2(bp)}
                    data-testid={`blueprint-card-${bp.slug}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--acf-space-2)',
                      textAlign: 'left',
                      padding: 'var(--acf-space-3)',
                      borderRadius: 'var(--acf-radius-md)',
                      border: isSelected
                        ? '1.5px solid var(--acf-color-primary)'
                        : '1px solid var(--acf-color-border)',
                      background: isSelected
                        ? 'var(--acf-color-accent-soft)'
                        : 'var(--acf-color-surface)',
                      boxShadow: isSelected
                        ? 'var(--acf-shadow-2)'
                        : 'var(--acf-shadow-1)',
                      cursor: 'pointer',
                      color: 'var(--acf-color-text)',
                      transition: cardTransition,
                    }}
                  >
                    {/* Header row: category pill + role slot count badge */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--acf-space-2)',
                        width: '100%',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          fontSize: 'var(--acf-font-xs)',
                          fontWeight: 600,
                          background: catPalette.bg,
                          border: `1px solid ${catPalette.border}`,
                          color: catPalette.text,
                        }}
                      >
                        {copy.categories[bp.category]}
                      </span>
                      <span
                        data-testid={`blueprint-slot-count-${bp.slug}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: '999px',
                          fontSize: 'var(--acf-font-xs)',
                          fontWeight: 500,
                          background: 'var(--acf-color-neutral-bg)',
                          border: '1px solid var(--acf-color-neutral-border)',
                          color: 'var(--acf-color-neutral-text)',
                        }}
                      >
                        <TeamOutlined style={{ fontSize: 11 }} />
                        {copy.roleSlotsBadge(bp.roleSlots.length)}
                      </span>
                    </div>

                    {/* Title + selected indicator */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--acf-space-2)',
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 'var(--acf-font-md)',
                          color: 'var(--acf-color-text)',
                          lineHeight: 'var(--acf-lh-tight)',
                        }}
                      >
                        {bpName}
                      </span>
                      {isSelected ? (
                        <CheckCircleFilled
                          aria-label={copy.selectedTag}
                          style={{
                            color: 'var(--acf-color-primary)',
                            flexShrink: 0,
                          }}
                        />
                      ) : null}
                    </div>

                    {/* Inline 44px SVG mini topology sparkline preview */}
                    <MiniTopologySparkline
                      blueprint={bp}
                      ariaLabel={copy.topologyAriaLabel(bpName)}
                      highlighted={isSelected}
                    />

                    {/* Summary */}
                    {bpSummary ? (
                      <span
                        style={{
                          fontSize: 'var(--acf-font-xs)',
                          color: 'var(--acf-color-text-secondary)',
                          lineHeight: 'var(--acf-lh-snug)',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {bpSummary}
                      </span>
                    ) : null}

                    {/* Footer: cognitive slot tags + topology counts */}
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--acf-space-1)',
                        marginTop: 'auto',
                        paddingTop: 'var(--acf-space-1)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 4,
                        }}
                      >
                        {bp.roleSlots.slice(0, 3).map((slot) => (
                          <span
                            key={slot.slotKey}
                            style={{
                              fontSize: 11,
                              padding: '1px 6px',
                              borderRadius: 'var(--acf-radius-sm)',
                              border: '1px solid var(--acf-color-border)',
                              background: 'var(--acf-color-surface)',
                              color: 'var(--acf-color-text-secondary)',
                            }}
                          >
                            {localizedSlotLabel(slot, isZh)}
                          </span>
                        ))}
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          color: 'var(--acf-color-text-tertiary)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {copy.topologyMeta(nodeCount, edgeCount)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : selectedBlueprint ? (
        <div
          data-testid="blueprint-role-binding-step"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--acf-space-4)',
          }}
        >
          <p
            style={{
              margin: 0,
              color: 'var(--acf-color-text-secondary)',
              fontSize: 'var(--acf-font-sm)',
            }}
          >
            {copy.step2Subtitle}
          </p>

          {/* Compact selected blueprint banner */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) 180px',
              gap: 'var(--acf-space-3)',
              alignItems: 'center',
              padding: 'var(--acf-space-3)',
              borderRadius: 'var(--acf-radius-md)',
              border: '1px solid var(--acf-color-border)',
              background: 'var(--acf-color-surface-raised)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--acf-space-2)',
                  flexWrap: 'wrap',
                }}
              >
                <span
                  style={{
                    fontWeight: 600,
                    fontSize: 'var(--acf-font-md)',
                    color: 'var(--acf-color-text)',
                  }}
                >
                  {localizedBlueprintName(selectedBlueprint, isZh)}
                </span>
                <span
                  style={{
                    fontSize: 'var(--acf-font-xs)',
                    padding: '1px 8px',
                    borderRadius: '999px',
                    background: categoryTokenPalette(selectedBlueprint.category).bg,
                    border: `1px solid ${categoryTokenPalette(selectedBlueprint.category).border}`,
                    color: categoryTokenPalette(selectedBlueprint.category).text,
                    fontWeight: 600,
                  }}
                >
                  {copy.categories[selectedBlueprint.category]}
                </span>
                <Button
                  type="link"
                  size="small"
                  disabled={submitting}
                  onClick={() => {
                    setStep(1);
                    setFormError(null);
                  }}
                  style={{ padding: 0 }}
                >
                  {copy.changeBlueprintBtn}
                </Button>
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {localizedBlueprintSummary(selectedBlueprint, isZh)}
              </div>
            </div>
            <MiniTopologySparkline
              blueprint={selectedBlueprint}
              ariaLabel={copy.topologyAriaLabel(
                localizedBlueprintName(selectedBlueprint, isZh),
              )}
              highlighted
            />
          </div>

          {formError ? (
            <Alert
              type="error"
              showIcon
              role="alert"
              title={formError}
              data-testid="blueprint-form-error"
            />
          ) : null}

          {/* Graph basics: name + owner employee */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 'var(--acf-space-3)',
            }}
          >
            <div>
              <label
                htmlFor="blueprint-graph-name"
                style={{
                  display: 'block',
                  marginBottom: 6,
                  fontSize: 'var(--acf-font-sm)',
                  fontWeight: 600,
                  color: 'var(--acf-color-text)',
                }}
              >
                {copy.graphNameLabel}
              </label>
              <Input
                id="blueprint-graph-name"
                maxLength={128}
                disabled={submitting}
                value={graphName}
                onChange={(e) => {
                  setGraphName(e.target.value);
                  setFormError(null);
                }}
                placeholder={copy.graphNamePlaceholder}
                data-testid="blueprint-graph-name-input"
              />
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <label
                  htmlFor="blueprint-owner-employee"
                  style={{
                    fontSize: 'var(--acf-font-sm)',
                    fontWeight: 600,
                    color: 'var(--acf-color-text)',
                  }}
                >
                  {copy.ownerLabel}
                </label>
                {hasEmployees ? (
                  <Button
                    type="link"
                    size="small"
                    disabled={submitting}
                    onClick={() => setManualUuidMode((prev) => !prev)}
                    style={{ padding: 0, height: 'auto', fontSize: 'var(--acf-font-xs)' }}
                    data-testid="blueprint-toggle-uuid-mode"
                  >
                    {manualUuidMode ? copy.switchToSelect : copy.switchToUuid}
                  </Button>
                ) : null}
              </div>
              {hasEmployees && !manualUuidMode ? (
                <Select
                  id="blueprint-owner-employee"
                  showSearch
                  allowClear
                  disabled={submitting}
                  style={{ width: '100%' }}
                  placeholder={copy.ownerSelectPlaceholder}
                  value={ownerEmployeeId || undefined}
                  onChange={(val) => {
                    setOwnerEmployeeId(val ?? '');
                    setFormError(null);
                  }}
                  optionFilterProp="label"
                  filterOption={(input, option) =>
                    String(option?.searchText ?? '').includes(input.toLowerCase())
                  }
                  options={employeeOptions}
                  data-testid="blueprint-owner-select"
                />
              ) : (
                <Input
                  id="blueprint-owner-employee"
                  disabled={submitting}
                  prefix={<UserOutlined />}
                  value={ownerEmployeeId}
                  onChange={(e) => {
                    setOwnerEmployeeId(e.target.value);
                    setFormError(null);
                  }}
                  placeholder={copy.ownerUuidPlaceholder}
                  style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                  data-testid="blueprint-owner-input"
                />
              )}
            </div>
          </div>

          {/* Optional dedupeKey & description */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 'var(--acf-space-3)',
            }}
          >
            <div>
              <label
                htmlFor="blueprint-dedupe-key"
                style={{
                  display: 'block',
                  marginBottom: 6,
                  fontSize: 'var(--acf-font-xs)',
                  fontWeight: 500,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.dedupeKeyLabel}
              </label>
              <Input
                id="blueprint-dedupe-key"
                disabled={submitting}
                value={dedupeKey}
                onChange={(e) => setDedupeKey(e.target.value)}
                placeholder={copy.dedupeKeyPlaceholder}
                style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                data-testid="blueprint-dedupe-input"
              />
            </div>

            <div>
              <label
                htmlFor="blueprint-description"
                style={{
                  display: 'block',
                  marginBottom: 6,
                  fontSize: 'var(--acf-font-xs)',
                  fontWeight: 500,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {copy.descriptionLabel}
              </label>
              <Input
                id="blueprint-description"
                disabled={submitting}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={copy.descriptionPlaceholder}
                data-testid="blueprint-description-input"
              />
            </div>
          </div>

          {/* Role-slot binding list */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--acf-space-2)',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--acf-space-2)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--acf-space-2)',
                }}
              >
                <span
                  style={{
                    fontWeight: 600,
                    fontSize: 'var(--acf-font-sm)',
                    color: 'var(--acf-color-text)',
                  }}
                >
                  {copy.roleBindingsTitle}
                </span>
                <span
                  style={{
                    fontSize: 'var(--acf-font-xs)',
                    padding: '1px 8px',
                    borderRadius: '999px',
                    background: 'var(--acf-color-neutral-bg)',
                    border: '1px solid var(--acf-color-neutral-border)',
                    color: 'var(--acf-color-neutral-text)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                  data-testid="blueprint-bindings-progress"
                >
                  {copy.roleBindingsProgress(
                    boundSlotCount,
                    selectedBlueprint.roleSlots.length,
                  )}
                </span>
              </div>
              <Space size={8}>
                {hasEmployees ? (
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined />}
                    disabled={submitting}
                    onClick={handleAutoFillSlots}
                    data-testid="blueprint-autofill-slots"
                  >
                    {copy.autoFillBtn}
                  </Button>
                ) : null}
                <Button
                  size="small"
                  disabled={submitting || !ownerEmployeeId.trim()}
                  onClick={handleBindAllToOwner}
                  data-testid="blueprint-bind-all-owner"
                >
                  {copy.bindAllOwnerBtn}
                </Button>
              </Space>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--acf-space-2)',
                maxHeight: 280,
                overflowY: 'auto',
                paddingRight: 2,
              }}
              data-testid="blueprint-slot-list"
            >
              {selectedBlueprint.roleSlots.map((slot) => {
                const draft = slotBindings[slot.slotKey] ?? {
                  employeeId: '',
                  maxAttempts: slot.defaultMaxAttempts ?? 2,
                };
                const slotLabel = localizedSlotLabel(slot, isZh);
                const slotDesc = localizedSlotDescription(slot, isZh);
                const isRequired = slot.required !== false;
                const recSlot = slot.recommendedCognitiveSlot;
                const recPalette = recSlot
                  ? cognitiveSlotTokenPalette(recSlot)
                  : null;
                const resolvedNodeType = slot.nodeType ?? slot.defaultNodeType;
                const nodeTypeText = resolvedNodeType
                  ? copy.nodeTypeLabels[resolvedNodeType] ?? resolvedNodeType
                  : null;

                return (
                  <div
                    key={slot.slotKey}
                    data-testid={`blueprint-slot-row-${slot.slotKey}`}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) 240px 106px',
                      gap: 'var(--acf-space-3)',
                      alignItems: 'center',
                      padding: 'var(--acf-space-3)',
                      borderRadius: 'var(--acf-radius-md)',
                      border: '1px solid var(--acf-color-border)',
                      background: 'var(--acf-color-surface)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontWeight: 600,
                            fontSize: 'var(--acf-font-sm)',
                            color: 'var(--acf-color-text)',
                          }}
                        >
                          {slotLabel}
                        </span>
                        <code
                          style={{
                            fontSize: 11,
                            fontFamily: 'var(--acf-font-family-mono)',
                            padding: '1px 5px',
                            borderRadius: 'var(--acf-radius-sm)',
                            background: 'var(--acf-color-surface-raised)',
                            color: 'var(--acf-color-text-secondary)',
                          }}
                        >
                          {slot.slotKey}
                        </code>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '1px 6px',
                            borderRadius: '999px',
                            background: isRequired
                              ? 'var(--acf-color-danger-bg)'
                              : 'var(--acf-color-neutral-bg)',
                            border: isRequired
                              ? '1px solid var(--acf-color-danger-border)'
                              : '1px solid var(--acf-color-neutral-border)',
                            color: isRequired
                              ? 'var(--acf-color-danger-text)'
                              : 'var(--acf-color-neutral-text)',
                          }}
                        >
                          {isRequired ? copy.requiredBadge : copy.optionalBadge}
                        </span>
                        {recSlot && recPalette ? (
                          <Tooltip title={copy.cognitiveSlotTip(recSlot)}>
                            <span
                              data-testid={`blueprint-slot-cognitive-${slot.slotKey}`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 11,
                                fontWeight: 600,
                                padding: '1px 7px',
                                borderRadius: '999px',
                                background: recPalette.bg,
                                border: `1px solid ${recPalette.border}`,
                                color: recPalette.text,
                              }}
                            >
                              <ThunderboltOutlined style={{ fontSize: 10 }} />
                              {copy.cognitiveSlotLabels[recSlot] ?? recSlot}
                            </span>
                          </Tooltip>
                        ) : null}
                      </div>
                      {slotDesc || nodeTypeText ? (
                        <div
                          style={{
                            marginTop: 4,
                            fontSize: 'var(--acf-font-xs)',
                            color: 'var(--acf-color-text-tertiary)',
                          }}
                        >
                          {nodeTypeText ? `[${nodeTypeText}] ` : ''}
                          {slotDesc}
                        </div>
                      ) : null}
                    </div>

                    <div>
                      {hasEmployees && !manualUuidMode ? (
                        <Select
                          showSearch
                          allowClear
                          disabled={submitting}
                          style={{ width: '100%' }}
                          placeholder={copy.slotEmployeePlaceholder}
                          value={draft.employeeId || undefined}
                          onChange={(val) =>
                            updateSlotBinding(slot.slotKey, {
                              employeeId: val ?? '',
                            })
                          }
                          optionFilterProp="label"
                          filterOption={(input, option) =>
                            String(option?.searchText ?? '').includes(
                              input.toLowerCase(),
                            )
                          }
                          options={employeeOptions}
                          aria-label={slotLabel}
                          data-testid={`blueprint-slot-select-${slot.slotKey}`}
                        />
                      ) : (
                        <Input
                          disabled={submitting}
                          value={draft.employeeId}
                          onChange={(e) =>
                            updateSlotBinding(slot.slotKey, {
                              employeeId: e.target.value,
                            })
                          }
                          placeholder={copy.slotUuidPlaceholder}
                          aria-label={slotLabel}
                          style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                          data-testid={`blueprint-slot-input-${slot.slotKey}`}
                        />
                      )}
                    </div>

                    <div>
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--acf-color-text-tertiary)',
                          marginBottom: 2,
                        }}
                      >
                        {copy.maxAttemptsLabel}
                      </div>
                      <InputNumber
                        min={1}
                        max={5}
                        precision={0}
                        disabled={submitting}
                        value={draft.maxAttempts ?? 2}
                        onChange={(val) =>
                          updateSlotBinding(slot.slotKey, {
                            maxAttempts:
                              typeof val === 'number' && Number.isFinite(val)
                                ? Math.max(1, Math.min(5, Math.round(val)))
                                : undefined,
                          })
                        }
                        style={{ width: '100%' }}
                        aria-label={`${slotLabel} ${copy.maxAttemptsLabel}`}
                        data-testid={`blueprint-slot-attempts-${slot.slotKey}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

export default CrewBlueprintWizardModal;
