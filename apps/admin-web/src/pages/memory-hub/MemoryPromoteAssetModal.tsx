// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1249 > 900、MemoryPromoteAssetModal@L596 函数体 731 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * W46-7 · 记忆治理「升格为知识库文档 / 生成 SOP 修订建议」双模式弹窗。
 *
 * 供记忆治理页已审核活跃经验行一键唤起：
 *  - Tab 1「升格为知识库文档」：对接 `POST /api/memory-governance/:id/promote-to-kb`，
 *    填写标题 / 可见范围 / 目录 / 标签，提交后展示血缘与同步结果并直达新文档；
 *  - Tab 2「生成 SOP 修订建议」：对接 `POST /api/memory-governance/:id/propose-sop-amendment`，
 *    选择或输入目标 SOP ID，展示只读 `diffPreview` 增删对比，并明示「仅预览不自动发布」。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Result,
  Segmented,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  BookOutlined,
  CheckCircleOutlined,
  CopyOutlined,
  DiffOutlined,
  ExportOutlined,
  EyeOutlined,
  FileTextOutlined,
  SafetyOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import {
  PROMOTED_KB_FOLDER_MAX_LENGTH,
  PROMOTED_KB_MAX_TAGS,
  PROMOTED_KB_TAG_MAX_LENGTH,
  PROMOTED_KB_TITLE_MAX_LENGTH,
  SOP_AMENDMENT_NOTE_MAX_LENGTH,
  promoteMemoryToKb,
  proposeSopAmendmentFromMemory,
  type PromoteMemoryToKbResult,
  type PromotedKbVisibility,
  type SopAmendmentProposal,
} from '../../api/memoryAssetBridge';
import { projectsApi, type ProjectViewRow } from '../../api/projects';
import { sopsApi, type Sop } from '../../api/sops';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

const { Paragraph, Text } = Typography;

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MemoryPromoteModalTab = 'kb' | 'sop';

/** 与 `GovernanceMemory` 结构兼容的最小记忆输入形态。 */
export interface PromoteMemoryTarget {
  id: string;
  employeeId?: string;
  scope?: string;
  content: string;
  sensitivity?: string;
  importance?: number;
  status?: string;
  tags?: string | string[] | null;
}

export interface MemoryPromoteAssetModalProps {
  open: boolean;
  memory: PromoteMemoryTarget | null;
  defaultTab?: MemoryPromoteModalTab;
  onClose: () => void;
  /** 成功升格为知识库文档后的回调（可用于刷新列表或标记状态）。 */
  onPromotedToKb?: (result: PromoteMemoryToKbResult) => void;
  /** 成功生成 SOP 修订建议预览后的回调。 */
  onProposedSopAmendment?: (proposal: SopAmendmentProposal) => void;
  /** 自定义点击「直达新文档」行为；缺省跳转 `/knowledge-base?docId=<docId>`。 */
  onNavigateKbDoc?: (docId: string, result: PromoteMemoryToKbResult) => void;
  /** 自定义点击「前往 SOP」行为；缺省跳转 `/sops?sop=<sopId>`。 */
  onNavigateSop?: (sopId: string, proposal: SopAmendmentProposal) => void;
}

interface KbFormValues {
  title?: string;
  visibility: PromotedKbVisibility;
  projectId?: string;
  folder?: string;
  tags?: string[];
}

interface SopFormValues {
  sopId: string;
  note?: string;
}

interface CopyBundle {
  modalTitle: string;
  close: string;
  sourcePreviewLabel: string;
  scopeLabel: string;
  sensitivityLabel: string;
  statusLabel: string;
  notActiveWarnTitle: string;
  notActiveWarnDesc: string;
  privateOnlyKbHint: string;
  sopBlockedBySensitivityTitle: string;
  sopBlockedBySensitivityDesc: string;
  tabKb: string;
  tabSop: string;
  kbTitleLabel: string;
  kbTitlePlaceholder: string;
  kbVisibilityLabel: string;
  kbVisAuthenticated: string;
  kbVisProject: string;
  kbVisPrivate: string;
  kbProjectLabel: string;
  kbProjectPlaceholder: string;
  kbProjectRequired: string;
  kbProjectUuidInvalid: string;
  kbFolderLabel: string;
  kbFolderPlaceholder: string;
  kbFolderDefault: string;
  kbTagsLabel: string;
  kbTagsPlaceholder: string;
  kbTagsExtra: string;
  kbTagsMaxError: string;
  kbSubmitBtn: string;
  kbSuccessTitle: string;
  kbSuccessSubTitle: string;
  kbDocIdLabel: string;
  kbChunkSyncLabel: string;
  kbLineageLabel: string;
  kbOpenDocBtn: string;
  kbPromoteAnotherBtn: string;
  chunkSyncStatuses: Record<string, string>;
  sopSafetyTitle: string;
  sopSafetyDesc: string;
  sopSelectLabel: string;
  sopSelectPlaceholder: string;
  sopManualToggle: string;
  sopListToggle: string;
  sopManualPlaceholder: string;
  sopRequired: string;
  sopUuidInvalid: string;
  sopNoteLabel: string;
  sopNotePlaceholder: string;
  sopGenerateBtn: string;
  sopDraftOnlyBadge: string;
  sopVersionLabel: (ver: string | null) => string;
  sopViewDiff: string;
  sopViewAddition: string;
  sopViewExcerpt: string;
  sopCopyAddition: string;
  sopCopyDiff: string;
  sopOpenBtn: string;
  sopPreviewEmpty: string;
  diffAddedCount: (n: number) => string;
  diffRemovedCount: (n: number) => string;
  copiedToast: string;
  copyFailedToast: string;
  kbPromotedToast: string;
  sopProposedToast: string;
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    modalTitle: '经验资产升格与修订建议',
    close: '关闭',
    sourcePreviewLabel: '来源已审核经验',
    scopeLabel: '域',
    sensitivityLabel: '敏感级',
    statusLabel: '状态',
    notActiveWarnTitle: '该记忆当前不处于已审核活跃（active）状态',
    notActiveWarnDesc: '仅已批准且活跃的经验记忆允许升格为知识库文档或生成 SOP 修订建议。',
    privateOnlyKbHint: '当前记忆属于敏感级或私人域，按安全策略仅允许升格为「仅自己可见」知识文档。',
    sopBlockedBySensitivityTitle: '敏感级或私人域记忆不可生成共享 SOP 修订建议',
    sopBlockedBySensitivityDesc: '请先在记忆治理页脱敏或调整范围，或使用「升格为知识库文档」生成私人文档。',
    tabKb: '升格为知识库文档',
    tabSop: '生成 SOP 修订建议',
    kbTitleLabel: '文档标题',
    kbTitlePlaceholder: '留空将自动从经验正文首行生成标题',
    kbVisibilityLabel: '可见范围',
    kbVisAuthenticated: '团队可见（所有已登录成员）',
    kbVisProject: '项目可见（指定项目成员）',
    kbVisPrivate: '仅自己可见（私密）',
    kbProjectLabel: '所属项目',
    kbProjectPlaceholder: '请选择目标项目',
    kbProjectRequired: '项目可见文档必须指定所属项目',
    kbProjectUuidInvalid: '请输入有效的项目 UUID',
    kbFolderLabel: '知识目录',
    kbFolderPlaceholder: '默认写入「经验沉淀」目录',
    kbFolderDefault: '经验沉淀',
    kbTagsLabel: '附加标签',
    kbTagsPlaceholder: '输入标签后按回车确认（可选）',
    kbTagsExtra: '提交后自动与原记忆标签合并去重，并附加 promoted-from-memory 血缘标签。',
    kbTagsMaxError: `最多添加 ${PROMOTED_KB_MAX_TAGS} 个标签`,
    kbSubmitBtn: '确认升格为知识库文档',
    kbSuccessTitle: '已成功升格为正式知识库文档',
    kbSuccessSubTitle: '文档已写入血缘来源（source_memory_ids）并触发检索分块同步。',
    kbDocIdLabel: '文档 ID',
    kbChunkSyncLabel: '分块同步状态',
    kbLineageLabel: '来源记忆血缘',
    kbOpenDocBtn: '直达新文档',
    kbPromoteAnotherBtn: '再次编辑参数',
    chunkSyncStatuses: {
      synced: '已同步检索索引',
      unchanged: '内容未变更',
      skipped: '已跳过同步',
      failed: '同步失败（文档已落库）',
    },
    sopSafetyTitle: '仅预览不自动发布',
    sopSafetyDesc: '本操作只读解析目标 SOP 与经验正文并生成增删对比（Unified Diff），绝不修改 SOP 正文或自动发布新版本。',
    sopSelectLabel: '目标 SOP',
    sopSelectPlaceholder: '搜索并选择要修订的目标 SOP',
    sopManualToggle: '手动输入 SOP ID',
    sopListToggle: '从列表选择',
    sopManualPlaceholder: '请输入目标 SOP UUID',
    sopRequired: '请选择或输入目标 SOP ID',
    sopUuidInvalid: 'SOP ID 须为标准 UUID 格式',
    sopNoteLabel: '修订意图说明（可选）',
    sopNotePlaceholder: '说明希望补充到 SOP 的前提条件、触发场景或注意事项…',
    sopGenerateBtn: '生成修订建议预览',
    sopDraftOnlyBadge: '仅预览 · 不自动发布',
    sopVersionLabel: (ver) => (ver ? `当前版本 v${ver}` : '未发布草稿'),
    sopViewDiff: '增删对比 (Diff)',
    sopViewAddition: '建议追加段落',
    sopViewExcerpt: '当前 SOP 摘录',
    sopCopyAddition: '复制修订段落',
    sopCopyDiff: '复制 Diff',
    sopOpenBtn: '前往 SOP 编辑草稿',
    sopPreviewEmpty: '选择目标 SOP 并点击「生成修订建议预览」，即可查看只读增删对比。',
    diffAddedCount: (n) => `+${n} 新增`,
    diffRemovedCount: (n) => `-${n} 删除`,
    copiedToast: '已复制到剪贴板',
    copyFailedToast: '复制失败，请手动选中复制',
    kbPromotedToast: '已升格为正式知识库文档',
    sopProposedToast: '已生成 SOP 修订建议预览（仅预览不自动发布）',
  },
  en: {
    modalTitle: 'Promote Experience Asset',
    close: 'Close',
    sourcePreviewLabel: 'Approved Source Experience',
    scopeLabel: 'Scope',
    sensitivityLabel: 'Sensitivity',
    statusLabel: 'Status',
    notActiveWarnTitle: 'This memory is not in approved active status',
    notActiveWarnDesc:
      'Only approved active memories can be promoted to knowledge base docs or SOP amendment proposals.',
    privateOnlyKbHint:
      'Because this memory is sensitive or private-scoped, it can only be promoted as a private KB document.',
    sopBlockedBySensitivityTitle: 'Sensitive or private memories cannot propose shared SOP amendments',
    sopBlockedBySensitivityDesc:
      'Sanitize or change scope in Memory Governance first, or promote it as a private KB document instead.',
    tabKb: 'Promote to KB Doc',
    tabSop: 'Propose SOP Amendment',
    kbTitleLabel: 'Document Title',
    kbTitlePlaceholder: 'Leave blank to derive automatically from the experience content',
    kbVisibilityLabel: 'Visibility',
    kbVisAuthenticated: 'Team (all authenticated users)',
    kbVisProject: 'Project members only',
    kbVisPrivate: 'Private (owner only)',
    kbProjectLabel: 'Project',
    kbProjectPlaceholder: 'Select target project',
    kbProjectRequired: 'Project is required when visibility is set to Project',
    kbProjectUuidInvalid: 'Please enter a valid project UUID',
    kbFolderLabel: 'Knowledge Folder',
    kbFolderPlaceholder: 'Defaults to "经验沉淀"',
    kbFolderDefault: '经验沉淀',
    kbTagsLabel: 'Tags',
    kbTagsPlaceholder: 'Type a tag and press Enter (optional)',
    kbTagsExtra:
      'Merged & deduplicated with original memory tags plus the promoted-from-memory lineage tag.',
    kbTagsMaxError: `Up to ${PROMOTED_KB_MAX_TAGS} tags allowed`,
    kbSubmitBtn: 'Promote to Knowledge Base',
    kbSuccessTitle: 'Promoted to Knowledge Base Document',
    kbSuccessSubTitle:
      'Lineage (source_memory_ids) has been recorded and retrieval chunk sync triggered.',
    kbDocIdLabel: 'Document ID',
    kbChunkSyncLabel: 'Chunk Sync',
    kbLineageLabel: 'Source Memory Lineage',
    kbOpenDocBtn: 'Open New Document',
    kbPromoteAnotherBtn: 'Edit & Promote Again',
    chunkSyncStatuses: {
      synced: 'Synced to retrieval index',
      unchanged: 'Unchanged',
      skipped: 'Skipped',
      failed: 'Sync failed (doc saved)',
    },
    sopSafetyTitle: 'Preview only — never auto-publishes',
    sopSafetyDesc:
      'Generates a read-only amendment suggestion and unified diff against the selected SOP without modifying or publishing it.',
    sopSelectLabel: 'Target SOP',
    sopSelectPlaceholder: 'Search and select target SOP',
    sopManualToggle: 'Enter SOP UUID manually',
    sopListToggle: 'Choose from list',
    sopManualPlaceholder: 'Paste target SOP UUID',
    sopRequired: 'Please select or enter a target SOP ID',
    sopUuidInvalid: 'SOP ID must be a valid UUID',
    sopNoteLabel: 'Amendment Intent Note (Optional)',
    sopNotePlaceholder: 'Explain why this SOP should be amended or any preconditions…',
    sopGenerateBtn: 'Generate Amendment Preview',
    sopDraftOnlyBadge: 'Preview only · Never auto-publishes',
    sopVersionLabel: (ver) => (ver ? `Current v${ver}` : 'Draft (unpublished)'),
    sopViewDiff: 'Unified Diff',
    sopViewAddition: 'Proposed Addition',
    sopViewExcerpt: 'Current SOP Excerpt',
    sopCopyAddition: 'Copy Addition',
    sopCopyDiff: 'Copy Diff',
    sopOpenBtn: 'Open SOP Draft',
    sopPreviewEmpty:
      'Choose a target SOP and click "Generate Amendment Preview" to inspect the read-only diff.',
    diffAddedCount: (n) => `+${n} added`,
    diffRemovedCount: (n) => `-${n} removed`,
    copiedToast: 'Copied to clipboard',
    copyFailedToast: 'Copy failed',
    kbPromotedToast: 'Promoted to Knowledge Base document',
    sopProposedToast: 'SOP amendment preview generated (preview only)',
  },
};

function deriveDefaultTitle(content: string): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0);
  if (!firstLine) return '';
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

function parseInitialTags(raw: string | string[] | null | undefined): string[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : raw.split(',');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const t = item.trim().slice(0, PROMOTED_KB_TAG_MAX_LENGTH);
    if (t && !seen.has(t) && out.length < PROMOTED_KB_MAX_TAGS) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

interface DiffLineItem {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
}

function parseUnifiedDiff(diffText: string): {
  lines: DiffLineItem[];
  added: number;
  removed: number;
} {
  const rawLines = diffText.split(/\r?\n/);
  const lines: DiffLineItem[] = [];
  let added = 0;
  let removed = 0;
  for (const line of rawLines) {
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      lines.push({ kind: 'meta', text: line });
    } else if (line.startsWith('@@')) {
      lines.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      added += 1;
      lines.push({ kind: 'add', text: line });
    } else if (line.startsWith('-')) {
      removed += 1;
      lines.push({ kind: 'del', text: line });
    } else {
      lines.push({ kind: 'ctx', text: line });
    }
  }
  return { lines, added, removed };
}

function UnifiedDiffViewer({
  diffPreview,
  copy,
}: {
  diffPreview: string;
  copy: CopyBundle;
}) {
  const { token } = theme.useToken();
  const parsed = useMemo(() => parseUnifiedDiff(diffPreview), [diffPreview]);

  return (
    <div
      data-testid="sop-amendment-diff-preview"
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
        overflow: 'hidden',
        background: token.colorBgContainer,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 10px',
          background: token.colorFillAlter,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 12,
        }}
      >
        <Space size={6}>
          <DiffOutlined style={{ color: token.colorPrimary }} />
          <Text strong style={{ fontSize: 12 }}>
            Unified Diff
          </Text>
        </Space>
        <Space size={6}>
          <Tag color="success" style={{ marginInlineEnd: 0 }}>
            {copy.diffAddedCount(parsed.added)}
          </Tag>
          {parsed.removed > 0 ? (
            <Tag color="error" style={{ marginInlineEnd: 0 }}>
              {copy.diffRemovedCount(parsed.removed)}
            </Tag>
          ) : null}
        </Space>
      </div>

      <div
        style={{
          maxHeight: 300,
          overflow: 'auto',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 12,
          lineHeight: 1.6,
        }}
      >
        {parsed.lines.map((item, idx) => {
          let bg = 'transparent';
          let fg = token.colorText;
          let accent = 'transparent';
          let weight: number | undefined;

          if (item.kind === 'add') {
            bg = token.colorSuccessBg;
            fg = token.colorSuccessText;
            accent = token.colorSuccess;
          } else if (item.kind === 'del') {
            bg = token.colorErrorBg;
            fg = token.colorErrorText;
            accent = token.colorError;
          } else if (item.kind === 'hunk') {
            bg = token.colorInfoBg;
            fg = token.colorInfoText;
            accent = token.colorInfo;
            weight = 600;
          } else if (item.kind === 'meta') {
            bg = token.colorFillQuaternary;
            fg = token.colorTextSecondary;
            weight = 600;
          }

          return (
            <div
              key={`${idx}-${item.kind}`}
              data-diff-kind={item.kind}
              style={{
                display: 'flex',
                background: bg,
                color: fg,
                borderLeft: `3px solid ${accent}`,
                padding: '1px 10px 1px 6px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontWeight: weight,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 30,
                  flexShrink: 0,
                  textAlign: 'right',
                  paddingRight: 8,
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                }}
              >
                {idx + 1}
              </span>
              <span style={{ flex: 1 }}>{item.text || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface NavigateCtaButtonProps {
  path: string;
  label: string;
  type?: 'primary' | 'default' | 'link';
  testId: string;
  onBeforeNavigate?: () => void;
  onCustomNavigate?: () => void;
}

function RouterNavigateCtaButton({
  path,
  label,
  type,
  testId,
  onBeforeNavigate,
}: Omit<NavigateCtaButtonProps, 'onCustomNavigate'>) {
  const navigate = useNavigate();
  return (
    <Button
      type={type}
      icon={<ExportOutlined />}
      data-testid={testId}
      onClick={() => {
        onBeforeNavigate?.();
        navigate(path);
      }}
    >
      {label}
    </Button>
  );
}

function SafeNavigateCtaButton({
  path,
  label,
  type = 'primary',
  testId,
  onBeforeNavigate,
  onCustomNavigate,
}: NavigateCtaButtonProps) {
  const inRouter = useInRouterContext();
  if (onCustomNavigate) {
    return (
      <Button
        type={type}
        icon={<ExportOutlined />}
        data-testid={testId}
        onClick={() => {
          onBeforeNavigate?.();
          onCustomNavigate();
        }}
      >
        {label}
      </Button>
    );
  }
  if (inRouter) {
    return (
      <RouterNavigateCtaButton
        path={path}
        label={label}
        type={type}
        testId={testId}
        onBeforeNavigate={onBeforeNavigate}
      />
    );
  }
  return (
    <Button
      type={type}
      icon={<ExportOutlined />}
      data-testid={testId}
      onClick={() => {
        onBeforeNavigate?.();
        window.history.pushState({}, '', path);
      }}
    >
      {label}
    </Button>
  );
}

export function MemoryPromoteAssetModal({
  open,
  memory,
  defaultTab = 'kb',
  onClose,
  onPromotedToKb,
  onProposedSopAmendment,
  onNavigateKbDoc,
  onNavigateSop,
}: MemoryPromoteAssetModalProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const copy = isZh ? COPY.zh : COPY.en;

  const [activeTab, setActiveTab] = useState<MemoryPromoteModalTab>(defaultTab);
  const [kbForm] = Form.useForm<KbFormValues>();
  const [sopForm] = Form.useForm<SopFormValues>();

  const [projects, setProjects] = useState<ProjectViewRow[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const [sops, setSops] = useState<Sop[]>([]);
  const [sopsLoading, setSopsLoading] = useState(false);
  const [manualSopId, setManualSopId] = useState(false);

  const [promotingKb, setPromotingKb] = useState(false);
  const [kbResult, setKbResult] = useState<PromoteMemoryToKbResult | null>(null);

  const [proposingSop, setProposingSop] = useState(false);
  const [sopProposal, setSopProposal] = useState<SopAmendmentProposal | null>(null);
  const [sopViewMode, setSopViewMode] = useState<'diff' | 'addition' | 'excerpt'>('diff');

  const watchedVisibility = Form.useWatch('visibility', kbForm);

  const isNotActive = Boolean(memory?.status && memory.status !== 'active');
  const isPrivateOnlyKb = Boolean(
    memory && (memory.sensitivity === 'sensitive' || memory.scope === 'private'),
  );
  const sopBlocked = isNotActive || isPrivateOnlyKb;

  // Reset form & state when modal opens or switches target memory
  useEffect(() => {
    if (!open || !memory) return;
    setActiveTab(defaultTab);
    setKbResult(null);
    setSopProposal(null);
    setSopViewMode('diff');
    setManualSopId(false);

    const restricted = memory.sensitivity === 'sensitive' || memory.scope === 'private';
    kbForm.setFieldsValue({
      title: deriveDefaultTitle(memory.content),
      visibility: restricted ? 'private' : 'authenticated',
      projectId: undefined,
      folder: copy.kbFolderDefault,
      tags: parseInitialTags(memory.tags),
    });
    sopForm.resetFields();
  }, [open, memory, defaultTab, kbForm, sopForm, copy.kbFolderDefault]);

  // Load projects & SOP options while modal is open
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const controller = new AbortController();

    setProjectsLoading(true);
    projectsApi
      .list(controller.signal)
      .then((rows) => {
        if (!cancelled) setProjects(rows);
      })
      .catch(() => {
        if (!cancelled) setProjects([]);
      })
      .finally(() => {
        if (!cancelled) setProjectsLoading(false);
      });

    setSopsLoading(true);
    sopsApi
      .list({ page: 1, pageSize: 100 })
      .then((page) => {
        if (!cancelled) setSops(page.items);
      })
      .catch(() => {
        if (!cancelled) setSops([]);
      })
      .finally(() => {
        if (!cancelled) setSopsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open]);

  const handleCopy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) message.success(copy.copiedToast);
      else message.error(copy.copyFailedToast);
    },
    [copy.copiedToast, copy.copyFailedToast],
  );

  const handlePromoteToKb = useCallback(async () => {
    if (!memory || isNotActive) return;
    let values: KbFormValues;
    try {
      values = await kbForm.validateFields();
    } catch {
      return;
    }

    const cleanTags = (values.tags ?? [])
      .map((tag) => tag.trim().slice(0, PROMOTED_KB_TAG_MAX_LENGTH))
      .filter(Boolean)
      .slice(0, PROMOTED_KB_MAX_TAGS);

    setPromotingKb(true);
    try {
      const res = await promoteMemoryToKb(memory.id, {
        title: values.title?.trim() || undefined,
        visibility: values.visibility,
        projectId: values.visibility === 'project' ? values.projectId?.trim() || undefined : undefined,
        folder: values.folder?.trim() || undefined,
        tags: cleanTags.length > 0 ? cleanTags : undefined,
      });
      setKbResult(res);
      message.success(copy.kbPromotedToast);
      onPromotedToKb?.(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setPromotingKb(false);
    }
  }, [memory, isNotActive, kbForm, copy.kbPromotedToast, onPromotedToKb]);

  const handleProposeSop = useCallback(async () => {
    if (!memory || sopBlocked) return;
    let values: SopFormValues;
    try {
      values = await sopForm.validateFields();
    } catch {
      return;
    }

    setProposingSop(true);
    try {
      const res = await proposeSopAmendmentFromMemory(memory.id, {
        sopId: values.sopId.trim(),
        note: values.note?.trim() || undefined,
      });
      setSopProposal(res);
      setSopViewMode('diff');
      message.success(copy.sopProposedToast);
      onProposedSopAmendment?.(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setProposingSop(false);
    }
  }, [memory, sopBlocked, sopForm, copy.sopProposedToast, onProposedSopAmendment]);

  const visibilityOptions = useMemo(
    () => [
      { value: 'authenticated' as const, label: copy.kbVisAuthenticated, disabled: isPrivateOnlyKb },
      { value: 'project' as const, label: copy.kbVisProject, disabled: isPrivateOnlyKb },
      { value: 'private' as const, label: copy.kbVisPrivate, disabled: false },
    ],
    [copy, isPrivateOnlyKb],
  );

  const sopOptions = useMemo(
    () =>
      sops.map((sop) => ({
        value: sop.id,
        label: `${sop.title} (${sop.slug}) · ${sop.status}${sop.currentVersion ? ` v${sop.currentVersion}` : ''}`,
      })),
    [sops],
  );

  const kbTabContent = kbResult ? (
    <div data-testid="promote-kb-result">
      <Result
        status="success"
        title={copy.kbSuccessTitle}
        subTitle={copy.kbSuccessSubTitle}
        style={{ padding: '16px 8px 8px' }}
        extra={[
          <SafeNavigateCtaButton
            key="open-doc"
            path={`/knowledge-base?docId=${encodeURIComponent(kbResult.docId)}`}
            label={copy.kbOpenDocBtn}
            type="primary"
            testId="promote-kb-open-doc"
            onBeforeNavigate={onClose}
            onCustomNavigate={
              onNavigateKbDoc ? () => onNavigateKbDoc(kbResult.docId, kbResult) : undefined
            }
          />,
          <Button key="again" onClick={() => setKbResult(null)}>
            {copy.kbPromoteAnotherBtn}
          </Button>,
        ]}
      />
      <Descriptions
        size="small"
        bordered
        column={1}
        style={{ marginTop: 8 }}
        items={[
          {
            key: 'docId',
            label: copy.kbDocIdLabel,
            children: (
              <Space size={6}>
                <Text code>{kbResult.docId}</Text>
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined />}
                  onClick={() => void handleCopy(kbResult.docId)}
                />
              </Space>
            ),
          },
          {
            key: 'title',
            label: copy.kbTitleLabel,
            children: <Text strong>{kbResult.title}</Text>,
          },
          {
            key: 'visibility',
            label: copy.kbVisibilityLabel,
            children: (
              <Space size={6} wrap>
                <Tag color="blue">{kbResult.visibility}</Tag>
                <Tag>{kbResult.folder}</Tag>
              </Space>
            ),
          },
          {
            key: 'tags',
            label: copy.kbTagsLabel,
            children: (
              <Space size={4} wrap>
                {kbResult.tags.map((tg) => (
                  <Tag key={tg}>{tg}</Tag>
                ))}
              </Space>
            ),
          },
          {
            key: 'sync',
            label: copy.kbChunkSyncLabel,
            children: (
              <Tag
                color={
                  kbResult.chunkSyncStatus === 'synced'
                    ? 'success'
                    : kbResult.chunkSyncStatus === 'failed'
                      ? 'warning'
                      : 'default'
                }
                icon={kbResult.chunkSyncStatus === 'synced' ? <CheckCircleOutlined /> : undefined}
              >
                {copy.chunkSyncStatuses[kbResult.chunkSyncStatus] ?? kbResult.chunkSyncStatus}
              </Tag>
            ),
          },
          {
            key: 'lineage',
            label: copy.kbLineageLabel,
            children: (
              <Space size={4} wrap>
                {kbResult.sourceMemoryIds.map((mid) => (
                  <Text key={mid} code>
                    {mid}
                  </Text>
                ))}
              </Space>
            ),
          },
        ]}
      />
    </div>
  ) : (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {isPrivateOnlyKb ? (
        <Alert type="info" showIcon title={copy.privateOnlyKbHint} />
      ) : null}

      <Form<KbFormValues>
        form={kbForm}
        layout="vertical"
        disabled={isNotActive || promotingKb}
        data-testid="promote-kb-form"
      >
        <Form.Item
          name="title"
          label={copy.kbTitleLabel}
          rules={[{ max: PROMOTED_KB_TITLE_MAX_LENGTH }]}
        >
          <Input
            maxLength={PROMOTED_KB_TITLE_MAX_LENGTH}
            showCount
            placeholder={copy.kbTitlePlaceholder}
            data-testid="promote-kb-title-input"
          />
        </Form.Item>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Form.Item
            name="visibility"
            label={copy.kbVisibilityLabel}
            rules={[{ required: true }]}
          >
            <Select options={visibilityOptions} data-testid="promote-kb-visibility-select" />
          </Form.Item>

          <Form.Item
            name="folder"
            label={copy.kbFolderLabel}
            rules={[{ max: PROMOTED_KB_FOLDER_MAX_LENGTH }]}
          >
            <Input
              maxLength={PROMOTED_KB_FOLDER_MAX_LENGTH}
              placeholder={copy.kbFolderPlaceholder}
              data-testid="promote-kb-folder-input"
            />
          </Form.Item>
        </div>

        {watchedVisibility === 'project' ? (
          <Form.Item
            name="projectId"
            label={copy.kbProjectLabel}
            rules={[
              { required: true, message: copy.kbProjectRequired },
              {
                validator: (_, val: string | undefined) => {
                  if (!val || UUID_SHAPE.test(val.trim())) return Promise.resolve();
                  return Promise.reject(new Error(copy.kbProjectUuidInvalid));
                },
              },
            ]}
          >
            {projects.length > 0 ? (
              <Select
                showSearch
                loading={projectsLoading}
                optionFilterProp="label"
                placeholder={copy.kbProjectPlaceholder}
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
                data-testid="promote-kb-project-select"
              />
            ) : (
              <Input
                placeholder={copy.kbProjectPlaceholder}
                data-testid="promote-kb-project-input"
              />
            )}
          </Form.Item>
        ) : null}

        <Form.Item
          name="tags"
          label={copy.kbTagsLabel}
          extra={copy.kbTagsExtra}
          rules={[
            {
              validator: (_, val: string[] | undefined) => {
                if (!val || val.length <= PROMOTED_KB_MAX_TAGS) return Promise.resolve();
                return Promise.reject(new Error(copy.kbTagsMaxError));
              },
            },
          ]}
        >
          <Select
            mode="tags"
            tokenSeparators={[',', '，']}
            placeholder={copy.kbTagsPlaceholder}
            maxTagCount="responsive"
            data-testid="promote-kb-tags-select"
          />
        </Form.Item>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose} disabled={promotingKb}>
            {copy.close}
          </Button>
          <Button
            type="primary"
            icon={<BookOutlined />}
            loading={promotingKb}
            disabled={isNotActive}
            onClick={() => void handlePromoteToKb()}
            data-testid="promote-kb-submit"
          >
            {copy.kbSubmitBtn}
          </Button>
        </div>
      </Form>
    </Space>
  );

  const sopTabContent = (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        icon={<SafetyOutlined />}
        title={copy.sopSafetyTitle}
        description={copy.sopSafetyDesc}
        data-testid="sop-amendment-readonly-notice"
      />

      {isPrivateOnlyKb ? (
        <Alert
          type="warning"
          showIcon
          title={copy.sopBlockedBySensitivityTitle}
          description={copy.sopBlockedBySensitivityDesc}
        />
      ) : null}

      <Form<SopFormValues>
        form={sopForm}
        layout="vertical"
        disabled={sopBlocked || proposingSop}
        data-testid="propose-sop-form"
      >
        <Form.Item
          name="sopId"
          label={
            <Space size={8}>
              <span>{copy.sopSelectLabel}</span>
              <Button
                size="small"
                type="link"
                style={{ padding: 0, height: 'auto', fontSize: 12 }}
                onClick={() => {
                  setManualSopId((prev) => !prev);
                  sopForm.setFieldValue('sopId', undefined);
                }}
              >
                {manualSopId ? copy.sopListToggle : copy.sopManualToggle}
              </Button>
            </Space>
          }
          rules={[
            { required: true, message: copy.sopRequired },
            {
              validator: (_, val: string | undefined) => {
                if (!val || UUID_SHAPE.test(val.trim())) return Promise.resolve();
                return Promise.reject(new Error(copy.sopUuidInvalid));
              },
            },
          ]}
        >
          {manualSopId || (sops.length === 0 && !sopsLoading) ? (
            <Input
              placeholder={copy.sopManualPlaceholder}
              data-testid="propose-sop-id-input"
            />
          ) : (
            <Select
              showSearch
              loading={sopsLoading}
              optionFilterProp="label"
              placeholder={copy.sopSelectPlaceholder}
              options={sopOptions}
              notFoundContent={sopsLoading ? <Spin size="small" /> : undefined}
              data-testid="propose-sop-id-select"
            />
          )}
        </Form.Item>

        <Form.Item
          name="note"
          label={copy.sopNoteLabel}
          rules={[{ max: SOP_AMENDMENT_NOTE_MAX_LENGTH }]}
        >
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 4 }}
            maxLength={SOP_AMENDMENT_NOTE_MAX_LENGTH}
            showCount
            placeholder={copy.sopNotePlaceholder}
            data-testid="propose-sop-note-input"
          />
        </Form.Item>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            type="primary"
            icon={<DiffOutlined />}
            loading={proposingSop}
            disabled={sopBlocked}
            onClick={() => void handleProposeSop()}
            data-testid="propose-sop-submit"
          >
            {copy.sopGenerateBtn}
          </Button>
        </div>
      </Form>

      {sopProposal ? (
        <Space
          orientation="vertical"
          size={10}
          style={{ width: '100%' }}
          data-testid="sop-amendment-proposal-result"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              padding: '8px 10px',
              background: token.colorFillAlter,
              borderRadius: token.borderRadius,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space size={6} wrap>
              <FileTextOutlined style={{ color: token.colorPrimary }} />
              <Text strong>{sopProposal.sopTitle}</Text>
              <Text type="secondary" code>
                {sopProposal.sopSlug}
              </Text>
              <Tag>{copy.sopVersionLabel(sopProposal.sopCurrentVersion)}</Tag>
              {sopProposal.draftOnly ? (
                <Tag
                  color="purple"
                  icon={<EyeOutlined />}
                  data-testid="sop-amendment-draft-only-tag"
                >
                  {copy.sopDraftOnlyBadge}
                </Tag>
              ) : null}
            </Space>

            <Space size={6} wrap>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy(sopProposal.proposedAddition)}
                data-testid="sop-amendment-copy-addition"
              >
                {copy.sopCopyAddition}
              </Button>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy(sopProposal.diffPreview)}
                data-testid="sop-amendment-copy-diff"
              >
                {copy.sopCopyDiff}
              </Button>
              <SafeNavigateCtaButton
                path={`/sops?sop=${encodeURIComponent(sopProposal.sopId)}`}
                label={copy.sopOpenBtn}
                type="default"
                testId="sop-amendment-open-sop"
                onBeforeNavigate={onClose}
                onCustomNavigate={
                  onNavigateSop
                    ? () => onNavigateSop(sopProposal.sopId, sopProposal)
                    : undefined
                }
              />
            </Space>
          </div>

          <Segmented<'diff' | 'addition' | 'excerpt'>
            size="small"
            value={sopViewMode}
            onChange={(val) => setSopViewMode(val)}
            options={[
              { value: 'diff', label: copy.sopViewDiff },
              { value: 'addition', label: copy.sopViewAddition },
              { value: 'excerpt', label: copy.sopViewExcerpt },
            ]}
          />

          {sopViewMode === 'diff' ? (
            <UnifiedDiffViewer diffPreview={sopProposal.diffPreview} copy={copy} />
          ) : (
            <pre
              data-testid={`sop-amendment-${sopViewMode}`}
              style={{
                margin: 0,
                padding: 12,
                maxHeight: 280,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                fontSize: 12,
                lineHeight: 1.6,
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadius,
              }}
            >
              {sopViewMode === 'addition'
                ? sopProposal.proposedAddition
                : sopProposal.currentExcerpt}
            </pre>
          )}
        </Space>
      ) : (
        <div
          style={{
            padding: '14px 12px',
            borderRadius: token.borderRadius,
            border: `1px dashed ${token.colorBorder}`,
            textAlign: 'center',
          }}
        >
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.sopPreviewEmpty}
          </Text>
        </div>
      )}
    </Space>
  );

  return (
    <Modal
      open={open}
      title={copy.modalTitle}
      width={720}
      destroyOnHidden
      onCancel={onClose}
      footer={null}
      data-testid="memory-promote-asset-modal"
    >
      {memory ? (
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {/* Source approved memory summary */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: token.borderRadius,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                marginBottom: 6,
              }}
            >
              <Text strong style={{ fontSize: 12 }}>
                {copy.sourcePreviewLabel}
              </Text>
              <Space size={4} wrap>
                {memory.scope ? (
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {copy.scopeLabel}: {memory.scope}
                  </Tag>
                ) : null}
                {memory.sensitivity ? (
                  <Tag
                    color={memory.sensitivity === 'sensitive' ? 'volcano' : 'default'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.sensitivityLabel}: {memory.sensitivity}
                  </Tag>
                ) : null}
                {memory.status ? (
                  <Tag
                    color={memory.status === 'active' ? 'success' : 'warning'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {copy.statusLabel}: {memory.status}
                  </Tag>
                ) : null}
              </Space>
            </div>
            <Paragraph
              ellipsis={{ rows: 3, expandable: true }}
              style={{ marginBottom: 0, fontSize: 13 }}
            >
              {memory.content}
            </Paragraph>
          </div>

          {isNotActive ? (
            <Alert
              type="warning"
              showIcon
              title={copy.notActiveWarnTitle}
              description={copy.notActiveWarnDesc}
            />
          ) : null}

          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as MemoryPromoteModalTab)}
            items={[
              {
                key: 'kb',
                label: (
                  <Space size={6}>
                    <BookOutlined />
                    <span>{copy.tabKb}</span>
                  </Space>
                ),
                children: kbTabContent,
              },
              {
                key: 'sop',
                label: (
                  <Space size={6}>
                    <DiffOutlined />
                    <span>{copy.tabSop}</span>
                  </Space>
                ),
                children: sopTabContent,
              },
            ]}
          />
        </Space>
      ) : null}
    </Modal>
  );
}

export default MemoryPromoteAssetModal;
