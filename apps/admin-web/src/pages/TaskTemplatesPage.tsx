/**
 * ALLOW: 模板列表页的删除防重入 ref 锁/关键字搜索/导入·编辑·预览弹窗与卡片栅格集中在同一组件，
 * TaskTemplatesPage 函数体 302 行（阈值 300）；拆分属独立重构任务。2026-12-16 S1-7 登记：
 * 基线条目已达 99 绝对上界，未新增基线条目；增长来自 99cc518c3 的删除防重复提交守卫。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Card,
  Typography,
  Tag,
  Space,
  Button,
  Empty,
  Tooltip,
  Input,
  theme,
} from 'antd';
import { message } from '../utils/toast';
import { dangerPopconfirm } from '../utils/dangerPopconfirm';
import {
  CopyOutlined,
  DeleteOutlined,
  FileTextOutlined,
  ApiOutlined,
  FieldTimeOutlined,
  CodeOutlined,
  EyeOutlined,
  EditOutlined,
  DownloadOutlined,
  ImportOutlined,
  SearchOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { taskTemplatesApi, TaskTemplate } from '../api/task-templates';
import { useTaskTemplates } from '../api/queries';
import { showApiError } from '../utils/error';
import { isAdminUser, useAuthStore, type AuthUser } from '../store/auth';
import PageHeader from '../components/PageHeader';
// QUEUE-PAGES-V5：本页私有版式词汇（页头描述限宽 / 模板栅格 / 工具条）
import '../styles/queue-pages-v5.css';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import TemplateImportModal from '../components/TemplateImportModal';
import TemplateEditModal from '../components/TemplateEditModal';
import TemplatePreviewModal from '../components/TemplatePreviewModal';
import TemplateUseDialog from '../components/TemplateUseDialog';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';

const { Text, Paragraph } = Typography;

type TFn = import('i18next').TFunction;

const TRIGGER_LABEL = (t: TFn): Record<string, string> => ({
  manual: t('templates.trigger.manual'),
  cron: t('templates.trigger.cron'),
  fixed_rate: t('templates.trigger.fixedRate'),
  api: t('templates.trigger.api'),
});
const CATEGORY_COLOR: Record<string, string> = {
  备份: 'blue',
  巡检: 'green',
  同步: 'purple',
  清理: 'orange',
  通知: 'cyan',
  报表: 'geekblue',
};

/**
 * UX-10（本轮体验审查）：模板分类的展示标签与配色。
 *
 * 缺陷：`category` 在 admin-api 里是自由文本 `varchar(32)`
 * （task-template.entity.ts），官方种子值写死为中文（task-template.constants.ts
 * 的「备份/巡检/同步/清理/通知」）。前端直接 `{tpl.category}` 渲染，于是：
 *   · **英文界面下分类标签仍是中文**——同一张卡片上的触发方式已走 t() 显示
 *     "Cron Schedule"，分类却是"备份"，中英混排；
 *   · 配色表以**中文显示名**为键，一旦有人把分类改成英文/本地化文案，配色
 *     静默退回 default 灰——即"改个文案就掉色"，键与语义错位。
 *
 * 修法：分类 → i18n key 的映射表（键仍是后端实际存的中文种子值，因为那是
 * 数据契约，不能前端擅自改），渲染时过 t()，英文界面即显示 Backup 等。
 *
 * 未知分类回退**原始值**（不显示"未知"）：分类是用户自建模板时自由填写的，
 * 露出原文才可诊断；配色回退 default 灰。
 */
const CATEGORY_T_KEY: Record<string, string> = {
  备份: 'templates.category.backup',
  巡检: 'templates.category.inspection',
  同步: 'templates.category.sync',
  清理: 'templates.category.cleanup',
  通知: 'templates.category.notify',
  报表: 'templates.category.report',
};

/** 分类展示文本：已知分类走 i18n，未知分类回退原始值。 */
function categoryLabel(category: string | null | undefined, t: TFn): string {
  if (!category) return '';
  const key = CATEGORY_T_KEY[category];
  return key ? t(key) : category;
}

type ConfigSummaryBit = string | { prefix: string; entrypoint: string };

/** 摘要保持数字与单位同排，只有实际入口路径允许在窄卡片内折行。 */
function configSummary(config: Record<string, unknown>, t: TFn): ConfigSummaryBit[] {
  const bits: ConfigSummaryBit[] = [];
  const trigger = config.triggerType as string | undefined;
  if (trigger) {
    let label = TRIGGER_LABEL(t)[trigger] || trigger;
    if (trigger === 'cron' && config.cronExpression)
      label += t('templates.config.cron', {
        expr: String(config.cronExpression),
      });
    if (trigger === 'fixed_rate' && config.fixedRate)
      label += t('templates.config.fixedRate', {
        rate: String(config.fixedRate),
      });
    bits.push(label);
  }
  if (config.runtime) {
    // 「开箱即跑」模板带内联脚本（glueSource），没有 entrypoint——继续渲染
    // `runtime · —` 会让用户以为模板缺入口文件。有 glueSource 时显示 glue。
    const hasGlue =
      typeof config.glueSource === 'string' &&
      config.glueSource.trim().length > 0;
    const { entrypoint } = config;
    const prefix = `${config.runtime} · `;
    if (!hasGlue && typeof entrypoint === 'string' && entrypoint.trim()) {
      bits.push({ prefix, entrypoint });
    } else {
      bits.push(`${prefix}${hasGlue ? t('templates.config.glue') : (entrypoint ?? '—')}`);
    }
  }
  if (config.timeoutSeconds)
    bits.push(
      t('templates.config.timeout', { seconds: String(config.timeoutSeconds) }),
    );
  if (config.maxRetry != null)
    bits.push(t('templates.config.retry', { count: String(config.maxRetry) }));
  return bits;
}

/**
 * 编辑/删除入口的前端预检：与后端 assertMutable / isTemplateOwner 同口径，
 * 只隐藏注定 403 的按钮（官方只读在首行拦截）。
 * 新键 `user:<id>|<name>` 只认 id（删号后同名新号不继承）；legacy 裸 username
 * 精确比对；createdBy 为空一律非属主，仅 ADMIN 可管。
 */
function canManageTemplate(
  tpl: TaskTemplate,
  user: AuthUser | null | undefined,
): boolean {
  if (tpl.isOfficial) return false;
  if (isAdminUser(user)) return true;
  // 身份尚未 hydration（user 缺席）且旧载荷连 createdBy 字段都没有时，保留旧的
  // 「非官方即可见」展示口径，避免把「未知身份」误判成已登录非属主；写请求仍由
  // 后端 assertMutable 兜底。显式 null / 历史 username 行一律走下方严格判定。
  if (!user && tpl.createdBy === undefined) return true;
  const raw = tpl.createdBy;
  if (raw == null || raw === '') return false;
  const keyed = /^user:(\d+)\|/.exec(raw);
  if (keyed) {
    const ownerId = Number(keyed[1]);
    if (Number.isSafeInteger(ownerId) && ownerId > 0) {
      // id 是唯一权威；requester.id 缺失（运行时坏数据）fail-closed。
      return typeof user?.id === 'number' && user.id === ownerId;
    }
  }
  // 非 keyed（或非法 id 回退）按字面 username 精确比，对齐后端 legacy 口径。
  return raw === user?.username;
}

export default function TaskTemplatesPage() {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：主色图标走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const nav = useNavigate();
  const user = useAuthStore((s) => s.user);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // FORM-IDEM：同步 ref 锁——删除按钮的 loading 不阻断同一帧内的二次点击，
  // 只靠 deletingId state 判定会在双击时发出两次 DELETE（与任务列表单删
  // deletingIdRef 同纪律）。
  const deletingRef = useRef(false);

  // 「使用模板」= 直接实例化：弹窗只采集任务名，其余 config 由后端展开。
  const [usingTpl, setUsingTpl] = useState<TaskTemplate | null>(null);

  // FEAT-17: useRequest 换 useTaskTemplates（模板删除后 refresh 走 refetch）。
  const {
    data: templates,
    isLoading: loading,
    error,
    refetch,
  } = useTaskTemplates();
  const refresh = () => void refetch();
  // P2：模板列表不再只能靠手动刷新；60s 轮询让别的标签页新建的模板可见。
  useEffect(() => {
    const timer = window.setInterval(() => {
      // R3（web-runtime-round2 P2）：失焦暂停——后台标签页不刷新（对齐
      // ExecutorPackagesPage/AgentSessionsPage 先例），定时器保留，回前台下一拍自然恢复。
      if (document.visibilityState !== 'visible') return;
      void refetch();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refetch]);

  // P1-5：关键字搜索 + 导入 / 编辑 / 预览弹窗状态。
  const [keyword, setKeyword] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<TaskTemplate | null>(null);
  const [previewTpl, setPreviewTpl] = useState<TaskTemplate | null>(null);

  const filteredTemplates = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const list = templates ?? [];
    if (!kw) return list;
    return list.filter((tpl) => {
      const hay = [
        tpl.name,
        tpl.description ?? '',
        tpl.category ?? '',
        JSON.stringify(tpl.config ?? {}),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [templates, keyword]);

  const handleExport = (tpl: TaskTemplate) => {
    try {
      taskTemplatesApi.exportDefinition(tpl);
      message.success(t('templates.exported', { name: tpl.name }));
    } catch (err: unknown) {
      showApiError(err, t('templates.exportFail'));
    }
  };

  const handleDelete = async (id: string) => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeletingId(id);
    try {
      await taskTemplatesApi.remove(id);
      message.success(t('templates.deleted'));
      refresh();
    } catch (err: unknown) {
      // DUP-TOAST 对齐：client.ts 拦截器已对 HTTP 失败弹过全局 toast，此前这里
      // 再补一条通用「删除失败」形成双报错，且把后端具体拒因（如官方模板 403）
      // 吞掉。走 showApiError 去重并透出后端文案。
      showApiError(err, t('templates.deleteFail'));
    } finally {
      deletingRef.current = false;
      setDeletingId(null);
    }
  };

  // UI-08：首屏加载（卡片页形态）以骨架屏替代裸 Spin
  if (loading) {
    return (
      <div className="cx-page cx-list-page">
        <PageHeader
          title={t('templates.title')}
          description={
            <span className="qp-page-desc">{t('templates.description')}</span>
          }
        />
        <PageSkeleton variant="cards" rows={4} />
      </div>
    );
  }

  return (
    <div className="cx-page cx-list-page">
      {/* UI-03：页头标准化（原 Typography.Title 区块迁入 PageHeader，导入模板迁 extra）
          QUEUE-PAGES-V5：描述同样收窄限行（与 /sops 同族，两页页头必须同形）。 */}
      <PageHeader
        title={t('templates.title')}
        description={
          <span className="qp-page-desc">{t('templates.description')}</span>
        }
        extra={
          <Space>
            <Button icon={<ReloadOutlined aria-hidden />} onClick={refresh}>
              {t('taskDetail.refresh')}
            </Button>
            <Button
              icon={<ImportOutlined aria-hidden />}
              onClick={() => setImportOpen(true)}
            >
              {t('templates.import')}
            </Button>
          </Space>
        }
      />

      {/* UI-08：错误态标准化——原仅 Alert 提示，升级为「重试 + 复制错误信息」错误块 */}
      {error && (
        <StateError
          error={error}
          onRetry={refresh}
          title={t('templates.error.title')}
          style={{ marginBottom: 16 }}
        />
      )}

      {!error && (!templates || templates.length === 0) && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('templates.empty')}
        />
      )}

      {!error && (
        /*
         * QUEUE-PAGES-V5：搜索从「裸 Input + 独立外边距」收进 `cx-toolbar`
         * （与 /sops、/inbox、/agent-sessions 同一条工具条词汇），并在右侧给出
         * 结果计数——此前卡片栅格上方既没有筛选入口的归属，也没有"筛出来几条"。
         */
        <div className="cx-card qp-panel">
          <div className="cx-toolbar">
            <div className="cx-toolbar-row">
              <Input
                allowClear
                className="cx-toolbar-search"
                aria-label={t('templates.searchPlaceholder')}
                prefix={<SearchOutlined aria-hidden />}
                placeholder={t('templates.searchPlaceholder')}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
              <span className="cx-toolbar-spacer" />
              <span className="cx-toolbar-note">
                {t('execList.count', {
                  filtered: filteredTemplates.length,
                  total: templates?.length ?? 0,
                })}
              </span>
            </div>
          </div>
        </div>
      )}

      {!error &&
        (templates?.length ?? 0) > 0 &&
        filteredTemplates.length === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('templates.searchNoResult')}
          />
        )}

      {/*
       * QUEUE-PAGES-V5：antd `Row/Col` 换成 `qp-tpl-grid`（auto-fill minmax(260px,1fr)）。
       *
       * 原因不是审美：`Col xl={6}` 在 1280–1600 之间固定四列，卡片可用宽度约 241px，
       * 卡片头里的「模板名 + 官方 Tag」与操作行的五个按钮都要在这 241px 里折行，
       * 历史上正是它们互相重叠。auto-fill 让列数随可用宽度决定，最小 260px 是
       * 「名称 + Tag 同排不折」的下界。
       *
       * 卡片仍是 `.ant-card`（`task-templates-page.test.tsx` 按 closest('.ant-card')
       * 定位编辑/删除按钮），只是外层栅格不再由 antd 提供。
       */}
      <div className="qp-tpl-grid">
        {filteredTemplates.map((tpl) => {
          const summaryBits = configSummary(tpl.config, t);
          return (
            <div key={tpl.id}>
              <Card
                style={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                }}
                styles={{
                  body: { flex: 1, display: 'flex', flexDirection: 'column' },
                }}
                title={
                  // UI 打磨：模板名过长时（title 为 Space 节点，antd 默认省略号
                  // 不生效）用 Text ellipsis+tooltip 收口，卡片等高避免换行锯齿
                  <Space style={{ maxWidth: '100%' }} size={6}>
                    {/* 图标按钮 a11y：随文字的装饰图标对读屏器隐藏（aria-hidden） */}
                    <FileTextOutlined
                      aria-hidden
                      style={{ color: token.colorPrimary, flexShrink: 0 }}
                    />
                    <Text
                      ellipsis={{ tooltip: tpl.name }}
                      style={{ maxWidth: '100%' }}
                    >
                      {tpl.name}
                    </Text>
                  </Space>
                }
                extra={
                  tpl.isOfficial ? (
                    <Tag color="gold">{t('templates.official')}</Tag>
                  ) : (
                    <Tag>{t('templates.custom')}</Tag>
                  )
                }
              >
                <Paragraph
                  type="secondary"
                  ellipsis={{
                    rows: 2,
                    tooltip: tpl.description || t('templates.noDesc'),
                  }}
                  style={{ minHeight: 44, marginBottom: 8 }}
                >
                  {tpl.description || t('templates.noDesc')}
                </Paragraph>
                <Space size={4} wrap style={{ marginBottom: 8 }}>
                  {tpl.category && (
                    // UX-10：此前直接渲染 {tpl.category}（中文种子值），英文界面
                    // 下与相邻已翻译的触发方式标签中英混排。
                    <Tag color={CATEGORY_COLOR[tpl.category] || 'default'}>
                      {categoryLabel(tpl.category, t)}
                    </Tag>
                  )}
                  <Tag icon={<ApiOutlined aria-hidden />}>
                    {TRIGGER_LABEL(t)[tpl.config.triggerType as string] ??
                      tpl.config.triggerType ??
                      '—'}
                  </Tag>
                  {tpl.config.runtime ? (
                    <Tag icon={<CodeOutlined aria-hidden />}>
                      {String(tpl.config.runtime)}
                    </Tag>
                  ) : null}
                </Space>
                <div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    <FieldTimeOutlined aria-hidden />{' '}
                    {summaryBits.length > 0
                      ? summaryBits.map((bit, idx) => (
                          <span key={idx} style={{ whiteSpace: 'nowrap' }}>
                            {idx > 0 ? t('common.listSep.space') : ''}
                            {typeof bit === 'string' ? (
                              bit
                            ) : (
                              <>
                                {bit.prefix}
                                <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                                  {bit.entrypoint}
                                </span>
                              </>
                            )}
                          </span>
                        ))
                      : '—'}
                  </Text>
                </div>
                {/* 操作行：不用 Card 等分 actions——窄卡片(xl=6, 约 241px)下 5 个 link 按钮
                  被 antd 压进等宽 li,文字 nowrap 溢出相邻按钮形成横向重叠。改为 body 内
                  flex-wrap 自绘行 + marginTop: 'auto' 让同行卡片底部操作栏严格水平对齐。 */}
                <div
                  style={{
                    marginTop: 'auto',
                    paddingTop: 8,
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 4,
                  }}
                >
                  <Button
                    type="link"
                    size="small"
                    icon={<CopyOutlined aria-hidden />}
                    onClick={() => setUsingTpl(tpl)}
                  >
                    {t('templates.use')}
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    icon={<EyeOutlined aria-hidden />}
                    onClick={() => setPreviewTpl(tpl)}
                  >
                    {t('templates.preview')}
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    icon={<DownloadOutlined aria-hidden />}
                    onClick={() => handleExport(tpl)}
                  >
                    {t('templates.export')}
                  </Button>
                  {canManageTemplate(tpl, user) && (
                    <Button
                      type="link"
                      size="small"
                      icon={<EditOutlined aria-hidden />}
                      onClick={() => setEditingTpl(tpl)}
                    >
                      {t('templates.edit')}
                    </Button>
                  )}
                  {/* UI-09 图标按钮 a11y：删除按钮是 icon-only——antd 不会把
                    Tooltip 转成 aria-label，必须显式补 aria-label（可访问名
                    不再依赖图标的 aria-label="delete"）；图标本身纯装饰。 */}
                  {canManageTemplate(tpl, user) && (
                    <Tooltip title={t('templates.delete')}>
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        aria-label={t('templates.delete')}
                        loading={deletingId === tpl.id}
                        onClick={(event) => {
                          void dangerPopconfirm({
                            title: t('templates.deleteConfirm'),
                            okText: t('templates.deleteOk'),
                            cancelText: t('templates.cancel'),
                            event,
                          }).then((confirmed) => {
                            if (confirmed) handleDelete(tpl.id);
                          });
                        }}
                      />
                    </Tooltip>
                  )}
                </div>
              </Card>
            </div>
          );
        })}
      </div>

      <TemplateUseDialog
        template={usingTpl}
        onClose={() => setUsingTpl(null)}
        onCreated={(id) => nav(`/tasks/${id}`)}
      />

      <TemplateImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        existing={templates ?? []}
        onImported={refresh}
      />
      <TemplateEditModal
        open={editingTpl !== null}
        template={editingTpl}
        onClose={() => setEditingTpl(null)}
        onSaved={refresh}
      />
      <TemplatePreviewModal
        open={previewTpl !== null}
        template={previewTpl}
        onClose={() => setPreviewTpl(null)}
      />
    </div>
  );
}
