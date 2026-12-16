import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Card, Drawer, Empty, Form, Input, Modal, Pagination, Popconfirm,
  Select, Space, Table, Tag, Tooltip, Typography,
  // TOAST-01 的例外：`message.useMessage()` 是 **Hook**，必须由组件直接从
  // 'antd' 调用（utils/toast 只桥接命令式静态方法，不导出 Hook）。该 Hook
  // 返回的实例本身就在 React 树内，已消费主题，不需要再走桥。
  message as antdMessage,
} from 'antd';
import {
  DeleteOutlined, EditOutlined, PlusOutlined, ProfileOutlined, TeamOutlined, UserAddOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useDebounce } from '../hooks/useDebounce';
import {
  projectsApi,
  type CreateProjectDto,
  type ProjectMemberRow,
  type ProjectRemovalImpact,
  type ProjectRole,
  type ProjectViewRow,
} from '../api/projects';
// 常量走独立模块（constants/），**不从 api/projects 取**——该模块在 13 个单测
// 文件里被整体 vi.mock，mock 不提供运行时常量，页面会拿到 undefined 并让默认
// 项目的置灰逻辑静默失效。详见 constants/project.ts 头注。
import { DEFAULT_PROJECT_ID } from '../constants/project';
import { queryKeys } from '../api/queries';
import { usersApi } from '../api/users';
import { isAdminUser, useAuthStore } from '../store/auth';
// TOAST-01：命令式 message 必须走主题化出口（antd 静态方法渲染在 React 树
// 之外，暗色主题下仍是亮面、英文界面下文案回落中文）。本文件原先从 'antd'
// 直接导入 message，与本仓约定不符。
import { message } from '../utils/toast';
import { getErrMsg, isFormValidationError, showApiError } from '../utils/error';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
import { formatDateTime } from '../utils/timeFormat';
import PageHeader from '../components/PageHeader';
// 新建/编辑弹窗外提（本页棘轮已顶格，弹窗与列表零耦合 ⇒ 纯搬移）
import ProjectFormModal from './projects/ProjectFormModal';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
// UI-09 第三轮：≤768px 表格 → 卡片列表的结构级降级（对齐 TaskListPage/
// ApplicationListPage 的 MOBILE-CARD-01 先例；断点与 index.css ui09 媒体查询同值）
import { useIsMobile } from '../hooks/useIsMobile';
// A11Y-DRAWER-01：成员抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
import { useDrawerA11y } from '../hooks/useDrawerA11y';
import '../i18n';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';

const { Text } = Typography;

/**
 * AUTH-02 后续：项目管理页。
 *
 * 列表读面与后端一致（ADMIN 全量 / 普通用户「默认项目 ∪ 成员项目」），
 * 每行「我的角色」徽标来自 myRole。成员管理 Drawer：ADMIN 可增删改角色
 * （后端成员写面 ADMIN-only），普通用户只读——既有 RequireAdmin 形态在此
 * 不适用（路由本身全员可达），改用 isAdminUser 门控操作区渲染。
 *
 * PROJECT-CRUD-01（生产反馈「没看到项目管理可以新增或者别的操作地方」）：
 * 后端 POST/PATCH/DELETE /projects 一直是 ADMIN-only 可用状态，但前端**全站
 * 没有入口**——页面只有每行的「成员」按钮，用户无从新建项目，也无从改名/删除。
 * 本轮补齐：页头「新建项目」+ 行内「编辑 / 删除」（全部 isAdmin 门控，与成员
 * 写面同一道闸）。默认项目恒不可改名/删除（后端 404 PROJECT_DEFAULT_IMMUTABLE），
 * 故该行两个按钮**置灰**并给 tooltip 说明——让「为什么点不动」在界面上有答案，
 * 而不是点下去弹一句英文 404。
 */

type TFn = import('i18next').TFunction;

const ROLE_COLOR: Record<ProjectRole, string> = {
  viewer: 'default',
  editor: 'blue',
  admin: 'gold',
};
const roleLabel = (role: ProjectRole, t: TFn): string => t(`projects.role.${role}`);

function RoleTag({ role, t }: { role: ProjectRole | null; t: TFn }) {
  if (!role) return <Text type="secondary">—</Text>;
  return <Tag color={ROLE_COLOR[role]}>{roleLabel(role, t)}</Tag>;
}

/** 默认项目：后端拒绝改名/删除，界面上提前置灰（见文件头注释）。 */
const isDefaultProject = (id: string) => id === DEFAULT_PROJECT_ID;

/**
 * 影响面是否有「值得展开看详情」的内容。
 *
 * 空项目（无任务、无成员）走**快速通道**：气泡里的「该项目下没有任务或成员」
 * 已经说完了全部事实，再弹一个内容相同的 Modal 纯属浪费一次点击。
 */
const hasImpactDetail = (impact: ProjectRemovalImpact | null): boolean =>
  impact !== null && (impact.taskCount > 0 || impact.memberCount > 0);

interface DeleteProjectButtonProps {
  row: ProjectViewRow;
  isAdmin: boolean;
  /** 禁用原因（默认项目 / 非管理员）；undefined = 可删。 */
  hint?: string;
  /**
   * 真正执行删除（分页钳制等父级状态留在父组件）。**失败时会抛出**——
   * 气泡/弹窗据此保持打开，而不是先关掉再弹 toast。
   */
  onConfirmDelete: (row: ProjectViewRow) => Promise<void>;
  /** 桌面表格与移动端卡片用不同尺寸（link 按钮 vs 普通小按钮）。 */
  variant: 'table' | 'card';
}

/**
 * PROJECT-IMPACT-01 · 方案 B-lite：删除入口。
 *
 * ## 为什么不是「先拉数据再弹 Modal」
 *
 * 首版是 `handleDeleteClick` 里 `await removalImpact()` 之后再
 * `Modal.confirm(...)`——点击到弹窗之间有一个网络往返（100~300ms，慢网更久），
 * 期间界面上**没有任何反馈**。用户看到的是「删除按钮点不动」，于是再点一次，
 * 变成两次请求两次弹窗。
 *
 * ## 本方案的时序
 *
 *   t=0ms    点击 → Popconfirm **立刻**出现（纯本地渲染，零延迟）
 *   t=0ms    气泡里显示「正在统计影响…」，同时发起 impact 请求
 *   t≈200ms  数字就地替换加载态（气泡不跳、不重开）
 *   ① 空项目   → 气泡已说清（无任务/无成员），点「删除」一步删完
 *   ② 非空项目 → 点「查看影响并删除」打开 Modal 逐条列后果，在 Modal 里最终确认
 *
 * 非空项目的确定键文案是「查看影响并删除」而不是「删除」——按钮必须诚实：
 * 它这一下**不会**删掉任何东西，只是展开详情。让按钮说「删除」却只弹窗，
 * 是同一类「文案与行为不符」的缺陷。
 *
 * ## 为什么每次打开都重取影响面
 *
 * 影响面会随时间变化（期间有人往项目里加了任务）。缓存上一次的数字比不显示
 * 更危险——用户会照着**过期**的数字决定删不删。故 `onOpenChange(true)` 时
 * 无条件重取，并用请求序号丢弃过期响应（连点开关时后发的请求才是权威）。
 */
function DeleteProjectButton({
  row,
  isAdmin,
  hint,
  onConfirmDelete,
  variant,
}: DeleteProjectButtonProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const disabled = !isAdmin || isDefaultProject(row.id);

  const [impact, setImpact] = useState<ProjectRemovalImpact | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [popOpen, setPopOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // 请求序号：连点开关时，只有最后一次发出的请求可以写状态。
  const seqRef = useRef(0);

  const fetchImpact = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const data = await projectsApi.removalImpact(row.id);
      if (seq !== seqRef.current) return;
      setImpact(data);
    } catch {
      if (seq !== seqRef.current) return;
      setFailed(true);
      setImpact(null);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [row.id]);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setPopOpen(open);
      if (open) void fetchImpact();
    },
    [fetchImpact],
  );

  /** 返回是否成功；失败时调用方保持气泡/弹窗打开（错误 toast 已由父级弹出）。 */
  const doDelete = useCallback(async (): Promise<boolean> => {
    setDeleting(true);
    try {
      await onConfirmDelete(row);
      setDetailOpen(false);
      setPopOpen(false);
      return true;
    } catch {
      return false;
    } finally {
      setDeleting(false);
    }
  }, [onConfirmDelete, row]);

  const detail = !loading && !failed && hasImpactDetail(impact);
  /**
   * 确定键是否可用。
   *
   * 三态而非「拿到数据才可用」：
   *  · 加载中          → **禁用**（不知道后果就不许确认，这正是本功能的意义）；
   *  · 成功            → 可用；
   *  · 失败（降级）    → **也可用**。预览是增强、不是闸门——一次接口抖动不该让
   *    管理员彻底删不掉东西（与 application.service.describeRemovalImpact 的
   *    「影响面拉取失败不阻断删除」同一姿态）。此时气泡文案已明说"未能获取"，
   *    用户是在知情的前提下确认的。
   */
  const dataReady = !loading;

  const button = (
    <Button
      type={variant === 'table' ? 'link' : 'default'}
      size="small"
      danger
      icon={<DeleteOutlined aria-hidden />}
      disabled={disabled || deleting}
      loading={deleting}
      aria-label={t('projects.action.delete')}
    >
      {t('projects.action.delete')}
    </Button>
  );

  // 禁用态：只挂 Tooltip 解释原因。**不再**嵌套 Popconfirm——rc-trigger 的
  // hover 与 click 是两套独立 trigger，Tooltip 包 Popconfirm 时浮层互相顶掉
  // （仓库既有写法是 Tooltip→Button 直接相邻，见 ApplicationListPage 操作列）。
  if (disabled) {
    return <Tooltip title={hint}>{button}</Tooltip>;
  }

  const description = loading ? (
    <span>{t('projects.deletePop.loading')}</span>
  ) : failed || impact === null ? (
    <span>{t('projects.deleteImpact.unavailable')}</span>
  ) : hasImpactDetail(impact) ? (
    <div>
      {impact.taskCount > 0 && (
        <div>
          {t('projects.deletePop.tasks', {
            count: impact.taskCount,
            active: impact.activeTaskCount,
          })}
        </div>
      )}
      {impact.memberCount > 0 && (
        <div>{t('projects.deletePop.members', { count: impact.memberCount })}</div>
      )}
    </div>
  ) : (
    <span>{t('projects.deleteImpact.none')}</span>
  );

  return (
    <>
      <Popconfirm
        title={t('projects.deleteConfirmTitle', { name: row.name })}
        description={description}
        okText={detail ? t('projects.deletePop.continue') : t('projects.deletePop.ok')}
        cancelText={t('projects.deleteConfirmCancel')}
        okButtonProps={{
          danger: true,
          // 加载中不许点：此时按钮文案还是「删除」，而影响面未知——让用户在
          // 不知道后果时确认，正是这个功能要消灭的东西。
          disabled: !dataReady,
          loading: deleting,
        }}
        // 375px 下 topRight 会让气泡以目标右缘对齐、向左展开；卡片里删除键
        // 未必靠右，居中（top）更稳。桌面用 topRight 贴近操作列。
        placement={isMobile ? 'top' : 'topRight'}
        onOpenChange={handleOpenChange}
        open={popOpen}
        onConfirm={() => {
          if (detail) {
            // 非空项目：这一下只展开详情，不删（按钮文案已说明）
            setPopOpen(false);
            setDetailOpen(true);
            return;
          }
          void doDelete();
        }}
        onCancel={() => setPopOpen(false)}
      >
        {button}
      </Popconfirm>

      <Modal
        title={t('projects.deleteModal.title', { name: row.name })}
        open={detailOpen}
        onOk={() => void doDelete()}
        onCancel={() => setDetailOpen(false)}
        okText={t('projects.deleteModal.ok')}
        okButtonProps={{ danger: true, loading: deleting }}
        cancelText={t('projects.deleteConfirmCancel')}
        destroyOnHidden
      >
        <p style={{ marginBottom: 8 }}>{t('projects.deleteConfirmBody')}</p>
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          {impact && impact.taskCount > 0 && (
            <li>
              {t('projects.deleteImpact.tasks', {
                count: impact.taskCount,
                active: impact.activeTaskCount,
              })}
            </li>
          )}
          {impact && impact.memberCount > 0 && (
            <li>{t('projects.deleteImpact.members', { count: impact.memberCount })}</li>
          )}
        </ul>
      </Modal>
    </>
  );
}

/**
 * R20/task-82 A：ProjectsPage 的 q/page/pageSize → URL 回写。
 *
 * 必须用函数式更新：`new URLSearchParams()` 整体重建会把 `project`（MainLayout
 * 「当前项目切换器」消费的**全局项目上下文**，不是本页私有筛选）与 `keep` 等
 * 其它查询键一起抹掉——首帧回写就让选择器从「默认项目 / 具体项目」回落为
 * 「全部项目」，与 R19 对 ApplicationDetail 的判定口径一致。受控键自身保持旧
 * 语义：偏离默认值才写入，回到默认即删除。
 */
function useProjectsUrlSync(q: string, page: number, pageSize: number): void {
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const write = (key: string, value: string) => (value ? next.set(key, value) : next.delete(key));
      write('q', q);
      write('page', page !== 1 ? String(page) : '');
      write('pageSize', pageSize !== DEFAULT_PAGE_SIZE ? String(pageSize) : '');
      return next;
    }, { replace: true });
  }, [q, page, pageSize, setSearchParams]);
}

/**
 * 移动端空态三态（B 组审计 390×844）：① 搜索无结果 → `projects.search.emptyResult`；
 * ② 无搜索且 page > 1 且 total > 0 → **页码越界但库里有数据**，诚实报
 * 「当前页无数据（共 N 个项目）」并给「回到第一页」；③ 真·空库才显示
 * `projects.empty` + 「创建第一个项目」。缺陷形态：此前空态描述只看
 * debouncedSearch，移动端分页器又只在 rows.length > 0 时渲染 ⇒ 库里有 1 个项目
 * 时打开 `/projects?page=999` 显示「暂无项目 / 创建第一个项目」，既否认已有数据，
 * 也没有回退入口（桌面端有分页器兜底）。内联而非抽组件：ProjectsPage 已顶到
 * size-cap 基线，保持非注释行不增长。
 */
export default function ProjectsPage() {
  const { t } = useTranslation();
  // UI-09 第三轮：≤768px 结构级降级开关（表格→卡片）
  const isMobile = useIsMobile();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const queryClient = useQueryClient();

  const [membersProject, setMembersProject] = useState<ProjectViewRow | null>(null);
  // PROJECT-CRUD-01：新建/编辑共用一个弹窗（editingProject 为 null = 新建）
  const [editingProject, setEditingProject] = useState<ProjectViewRow | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [projectForm] = Form.useForm<CreateProjectDto>();

  // URL-SYNC-01：page/pageSize 以 URL 为初始源并回写（对齐 UserManagementPage/
  // AgentSessionsPage 先例）；非法深链值（?page=abc、负数、浮点、pageSize>100）
  // 回落默认值，不空屏不报错。上限 100 与后端钳制纪律一致。
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() =>
    parsePageSize(searchParams.get('pageSize')),
  );
  // P1-2：关键字搜索（后端按名称/描述字面量模糊匹配）。输入框绑定即时值
  // `search` 保证回显，列表查询跟随防抖后的 `debouncedSearch`；q 进 URL 可分享。
  const [search, setSearch] = useState(() => searchParams.get('q')?.trim() ?? '');
  const debouncedSearch = useDebounce(search, 300);

  // 列表：后端已按主体过滤，前端零额外处理；R3 起走服务端分页（信封形状，
  // list/items 双键取 list）。queryKey 带上 page/pageSize/q——翻页/各关键字
  // 各自缓存；成员变更的失效走 queryKeys.projects.list 前缀（v5 前缀语义覆盖）。
  const projectsQuery = useQuery({
    queryKey: [...queryKeys.projects.list, page, pageSize, debouncedSearch],
    queryFn: ({ signal }) => {
      // 无关键字时不传第 4 参 q：保持既有 3 参调用形状，避免显式 undefined
      // 落到 mock 调用参数里把既有用例的 toHaveBeenLastCalledWith 顶成多参不匹配。
      const q = debouncedSearch || undefined;
      // 请求边界兜底：任何 state 写入路径都发不出 page>10000（后端 @Max(10000)）。
      const safePage = parsePage(page);
      return q
        ? projectsApi.listPaged(safePage, pageSize, signal, q)
        : projectsApi.listPaged(safePage, pageSize, signal);
    },
  });
  const rows: ProjectViewRow[] = projectsQuery.data?.list ?? [];
  const total: number = projectsQuery.data?.total ?? 0;
  const totalPages: number | undefined = projectsQuery.data?.totalPages;
  // 越界（有数据但当前页无行）不是「空库」：空态文案必须区分（见上方空态注释）。
  const outOfRange = page > 1 && total > 0 && rows.length === 0;
  // 桌面端分页器把越界 current 视觉夹到末页却不触发 onChange（URL 仍 page=999、
  // 行仍为 0），数据到达后主动钳制；移动端保留「当前页无数据 + 回到第一页」出口。
  useEffect(() => {
    if (!isMobile && totalPages !== undefined && totalPages >= 1 && page > totalPages) setPage(totalPages);
  }, [isMobile, page, totalPages]);

  // 关键字变化回到第 1 页（防抖值变了才触发，避免输入中途翻页）。
  // 挂载首次不重置：否则会把深链 ?page=2 打回第 1 页。
  const prevSearchRef = useRef(debouncedSearch);
  useEffect(() => {
    if (prevSearchRef.current === debouncedSearch) return;
    prevSearchRef.current = debouncedSearch;
    setPage(1);
  }, [debouncedSearch]);

  // URL-SYNC-01：状态→URL 回写（replace 不制造历史记录；默认值不写入保持 URL 干净）。
  // R20/task-82 A：函数式更新只动 q/page/pageSize，保留 project 等其它键（见 hook 头注）。
  useProjectsUrlSync(debouncedSearch, page, pageSize);

  // ── PROJECT-CRUD-01：新建 / 编辑 / 删除 ──────────────────────────────
  /**
   * 写后失效：列表 + **项目详情面**（Round13-A）。
   *
   * 缺陷形态（本轮实测复现，见 __tests__/projects-detail-cache-invalidation.test.tsx）：
   * 写面在本页（改名/改描述/删项目/增删成员），读面却有两个——
   *   · 列表 `queryKeys.projects.list`（此处一直失效 ✅）
   *   · 详情 `projects.detail(id)` + `projects.summary(id)`（`ProjectDetailPage`
   *     的两个数据源，**写后从不失效** ❌）
   * TanStack 的失效是**纯前缀匹配**：`['projects','list']` 与
   * `['projects','detail',id]` 第二段就不同 ⇒ 兄弟，不是父子。于是「列表里改名 →
   * 点详情」读到的是写前快照：全局 `staleTime: 30_000` 且
   * `refetchOnWindowFocus: false`，详情页自己也没有轮询 ⇒ 30s 内重新挂载不重取，
   * 标题/描述/成员数停在旧值，**全程无报错**。
   *
   * 与 D-24（`projects.myRoles`）同型、同一根因：**只能显式列出兄弟键**，不能靠
   * 恢复 `projects.all` 级联（该键已按 NETOPT-F P3 移除，且会静默级联刷新
   * members/candidate-users）。这里用 `projects.detail`/`projects.summary` 的
   * **函数式前缀**：传 `['projects','detail']` 会命中所有 id 的详情缓存——
   * 改名只影响一行，但多失效几条详情缓存的代价是一次 GET，远比读到旧标题便宜。
   */
  const invalidateList = useCallback(() => {
    // 前缀失效：覆盖全部分页键（v5 前缀语义）
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.list });
    // Round13-A：项目实体/统计的详情面（见上方注释）。函数式键去掉 id 段 ⇒ 前缀。
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.detailAll });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.summaryAll });
    // D-24（2026-11-03）：删除项目 CASCADE 清 project_members ⇒ myRoles 变陈旧；
    // `['projects','list']` 不前缀匹配 `['projects','me','roles']`（第二段不同），
    // 不显式失效会让 ExecutorDetailPage 编辑入口停在旧快照；三路径共用，统一失效。
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.myRoles });
  }, [queryClient]);

  const openCreate = useCallback(() => {
    setEditingProject(null);
    projectForm.resetFields();
    setModalOpen(true);
  }, [projectForm]);

  const openEdit = useCallback(
    (row: ProjectViewRow) => {
      setEditingProject(row);
      projectForm.setFieldsValue({ name: row.name, description: row.description ?? '' });
      setModalOpen(true);
    },
    [projectForm],
  );

  /**
   * 保存（新建或编辑）。
   *
   * `validateFields` 的 rejection 必须有消费方：校验失败由 Form 自带红字呈现
   * （isFormValidationError 分支静默），其余异常兜底 toast——与
   * UserManagementPage.handleCreateSubmit 同款，消除 unhandled rejection。
   */
  // FORM-IDEM：saving 要到 validateFields().then 里才置位 ⇒ 校验在途连点会各建一个
  // 项目（真机即重复行 + 唯一名冲突）。同步 ref 在入口判定（state 批处理挡不住
  // 同帧连点），finally / 校验失败 catch 两条出口都释放；loading 语义与提示不变。
  const submitLockRef = useRef(false);
  const handleSubmit = useCallback(() => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    projectForm
      .validateFields()
      .then(async (values) => {
        setSaving(true);
        try {
          const dto: CreateProjectDto = {
            name: values.name.trim(),
            // 空描述显式传空串而不是省略：后端 description 可空，省略等于「不改」，
            // 编辑时用户清空描述必须能落库（与 UserManagementPage 的显式传参口径一致）。
            description: (values.description ?? '').trim(),
          };
          if (editingProject) {
            await projectsApi.update(editingProject.id, dto);
            message.success(t('projects.updated'));
          } else {
            await projectsApi.create(dto);
            message.success(t('projects.created'));
          }
          setModalOpen(false);
          setEditingProject(null);
          projectForm.resetFields();
          invalidateList();
        } catch (err: unknown) {
          showApiError(err, editingProject ? t('projects.updateFail') : t('projects.createFail'));
        } finally {
          setSaving(false);
          submitLockRef.current = false;
        }
      })
      .catch((err: unknown) => {
        submitLockRef.current = false;
        if (isFormValidationError(err)) return;
        showApiError(err, t('projects.createFail'));
      });
  }, [editingProject, invalidateList, projectForm, t]);

  /**
   * 真正执行删除（影响面已在气泡/弹窗里展示过）。
   *
   * **失败时重新抛出**：`DeleteProjectButton` 的 `onConfirmDelete` 契约就是
   * 「失败要抛」——气泡与详情弹窗据此保持打开，用户可原地重试。若在这里
   * 吞掉异常，antd 会把 Popconfirm 关掉，用户看到"弹窗没了"，回列表才发现
   * 项目还在——典型的假成功。
   */
  const performDelete = useCallback(
    async (row: ProjectViewRow) => {
      try {
        await projectsApi.remove(row.id);
        message.success(t('projects.deleted'));
        // 空页钳制：删掉当前页最后一条且不在第 1 页时回退一页（对齐
        // UserManagementPage 的删除后分页处理——否则会停在空页）。
        if (rows.length === 1 && page > 1) setPage(page - 1);
        invalidateList();
      } catch (err: unknown) {
        showApiError(err, t('projects.deleteFail'));
        throw err;
      }
    },
    [invalidateList, page, rows.length, t],
  );

  const columns = useMemo(
    () => [
      // UI 打磨：name 弹性列不设宽；描述单行 ellipsis（tooltip 看全文）；
      // 时间/角色固定宽防折行；操作列 fixed right + scroll.x 窄屏横向滚动
      {
        title: t('projects.col.name'),
        dataIndex: 'name',
        key: 'name',
        // COLWIDTH-01：弹性列必须给 width——antd 的 useWidthColumns 只在
        // 「所有列都有 width」时才不把剩余宽度全塞给唯一的弹性列。此前这里
        // 不设 width，宽屏下名称列被撑到 900px+（1920 实测），表格观感失衡。
        width: 280,
        ellipsis: { showTitle: false },
        render: (v: string, row: ProjectViewRow) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <Text strong style={{ flex: 1, minWidth: 0 }} ellipsis={{ tooltip: v }}>
              {v}
            </Text>
            {isDefaultProject(row.id) && (
              <Tag color="default">{t('projects.defaultBadge')}</Tag>
            )}
          </div>
        ),
      },
      {
        title: t('projects.col.description'),
        dataIndex: 'description',
        key: 'description',
        ellipsis: { showTitle: false },
        render: (v: string | null) =>
          v ? (
            <Text style={{ display: 'block' }} ellipsis={{ tooltip: v }}>
              {v}
            </Text>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: t('projects.col.myRole'),
        dataIndex: 'myRole',
        key: 'myRole',
        width: 100,
        render: (v: ProjectRole | null) => <RoleTag role={v} t={t} />,
      },
      {
        title: t('projects.col.createdAt'),
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 170,
        render: (v: string) => formatDateTime(v),
      },
      {
        title: t('projects.col.actions'),
        key: 'actions',
        // PROJECT-CRUD-01：「成员 / 编辑 / 删除」三个带文字按钮合计约 200px。
        // 宽度不足会让内容溢出单元格——而**溢出正是 fixed 列失效的直接原因**
        // （sticky 元素的内容比自身宽时，右侧溢出部分会被滚动容器裁掉，看起来
        // 就是「操作列没固定住」）。故这里给足 220 并保持 fixed right。
        width: 310,
        fixed: 'right' as const,
        render: (_: unknown, row: ProjectViewRow) => {
          const immutable = isDefaultProject(row.id);
          // 禁用原因统一在一处推导：ADMIN 看到的是「默认项目不可改」，
          // 普通用户看到的是「仅管理员可改」——两者都不该点下去才弹一句英文 404。
          const editHint = !isAdmin
            ? t('projects.editDisableHint')
            : immutable
              ? t('projects.defaultImmutable')
              : undefined;
          const deleteHint = !isAdmin
            ? t('projects.deleteDisableHint')
            : immutable
              ? t('projects.defaultImmutable')
              : undefined;
          return (
            <Space size={0}>
              {/* P1-2：进入项目详情（统计 + 最近失败/活动）。 */}
              <Button
                type="link"
                size="small"
                icon={<ProfileOutlined aria-hidden />}
                onClick={() => navigate(`/projects/${row.id}`)}
              >
                {t('projects.action.detail')}
              </Button>
              <Button
                type="link"
                size="small"
                icon={<TeamOutlined aria-hidden />}
                onClick={() => setMembersProject(row)}
              >
                {t('projects.members.view')}
              </Button>
              <Tooltip title={editHint}>
                <Button
                  type="link"
                  size="small"
                  icon={<EditOutlined aria-hidden />}
                  disabled={!isAdmin || immutable}
                  onClick={() => openEdit(row)}
                >
                  {t('projects.action.edit')}
                </Button>
              </Tooltip>
              {/* 删除走自包含的 DeleteProjectButton：气泡即时出现 + 影响面在
                  气泡内异步长出，空项目一步删完，非空项目再展开 Modal 详情。
                  详见该组件的头注（PROJECT-IMPACT-01 · 方案 B-lite）。 */}
              <DeleteProjectButton
                row={row}
                isAdmin={isAdmin}
                hint={deleteHint}
                onConfirmDelete={performDelete}
                variant="table"
              />
            </Space>
          );
        },
      },
    ],
    [isAdmin, navigate, openEdit, performDelete, t],
  );

  const modal = (
    <ProjectFormModal
      open={modalOpen}
      isEditing={editingProject !== null}
      form={projectForm}
      saving={saving}
      onOk={handleSubmit}
      onCancel={() => {
        setModalOpen(false);
        setEditingProject(null);
      }}
    />
  );

  const headerExtra = (
    <>
      <Tooltip title={isAdmin ? undefined : t('projects.createDisableHint')}>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={openCreate}
          disabled={!isAdmin}
        >
          {t('projects.create')}
        </Button>
      </Tooltip>
    </>
  );

  if (projectsQuery.isLoading) {
    return (
      <div>
        <PageHeader
          title={t('projects.title')}
          description={t('projects.description')}
          extra={headerExtra}
        />
        <PageSkeleton variant="table" />
      </div>
    );
  }
  if (projectsQuery.error) {
    return (
      <div>
        <PageHeader
          title={t('projects.title')}
          description={t('projects.description')}
          extra={headerExtra}
        />
        <StateError error={projectsQuery.error} onRetry={() => void projectsQuery.refetch()} />
      </div>
    );
  }

  return (
    <div className="cx-page cx-list-page sys-page">
      <PageHeader
        title={t('projects.title')}
        description={t('projects.description')}
        extra={headerExtra}
      />
      {/* 一页一个面板：搜索作为面板工具条，与表格同卡（此前搜索框是一条裸控件，
          和表格之间没有任何容器关系）。 */}
      <section className="cx-card">
        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
            {/* P1-2：关键字搜索（名称/描述，后端字面量匹配；防抖后随 q 进 URL）。 */}
            <Input.Search
              className="cx-toolbar-search"
              allowClear
              placeholder={t('projects.search.placeholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t('projects.search.placeholder')}
            />
          </div>
        </div>
      <div className="cx-card-body cx-card-body--table">
      {/* UI-09 第三轮：≤768px 卡片列表（MOBILE-CARD-01 同款结构级降级）——
          项目卡按首查信息组织：名称+我的角色 → 描述 → 创建时间 → 成员/编辑/删除；
          桌面保留 5 列表格（fixed 操作列 + scroll.x）。服务端分页两侧共用
          同一 state（URL-SYNC-01 回写不变）。 */}
      {isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0' }}>
          {rows.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={debouncedSearch ? t('projects.search.emptyResult') : outOfRange ? t('projects.empty.outOfRange', { count: total }) : t('projects.empty')}
            >
              {outOfRange ? (
                <Button type="primary" onClick={() => setPage(1)}>{t('projects.backToFirstPage')}</Button>
              ) : isAdmin && !debouncedSearch ? (
                <Button type="primary" onClick={openCreate}>{t('projects.empty.createFirst')}</Button>
              ) : null}
            </Empty>
          ) : (
            rows.map((row) => {
              const immutable = isDefaultProject(row.id);
              // 与桌面表格同一套禁用原因推导（见 columns 的 editHint/deleteHint）
              const editHint = !isAdmin
                ? t('projects.editDisableHint')
                : immutable
                  ? t('projects.defaultImmutable')
                  : undefined;
              const deleteHint = !isAdmin
                ? t('projects.deleteDisableHint')
                : immutable
                  ? t('projects.defaultImmutable')
                  : undefined;
              return (
                <Card key={row.id} size="small">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
                      <Text strong ellipsis={{ tooltip: row.name }} style={{ flex: 1, minWidth: 0 }}>{row.name}</Text>
                      {immutable && <Tag color="default">{t('projects.defaultBadge')}</Tag>}
                    </div>
                    <RoleTag role={row.myRole} t={t} />
                  </div>
                  {row.description && (
                    <Text
                      type="secondary"
                      style={{ display: 'block', marginTop: 4, fontSize: 12 }}
                      ellipsis={{ tooltip: row.description }}
                    >
                      {row.description}
                    </Text>
                  )}
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                    {t('projects.col.createdAt_colon')}{formatDateTime(row.createdAt)}
                  </div>
                  <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    <Button
                      size="small"
                      icon={<ProfileOutlined aria-hidden />}
                      onClick={() => navigate(`/projects/${row.id}`)}
                    >
                      {t('projects.action.detail')}
                    </Button>
                    <Button
                      size="small"
                      icon={<TeamOutlined aria-hidden />}
                      onClick={() => setMembersProject(row)}
                    >
                      {t('projects.members.view')}
                    </Button>
                    <Tooltip title={editHint}>
                      <Button
                        size="small"
                        icon={<EditOutlined aria-hidden />}
                        disabled={!isAdmin || immutable}
                        onClick={() => openEdit(row)}
                      >
                        {t('projects.action.edit')}
                      </Button>
                    </Tooltip>
                    <DeleteProjectButton
                      row={row}
                      isAdmin={isAdmin}
                      hint={deleteHint}
                      onConfirmDelete={performDelete}
                      variant="card"
                    />
                  </div>
                </Card>
              );
            })
          )}
          {rows.length > 0 && (
            <Pagination
              size="small"
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger={false}
              onChange={(p, ps) => {
                setPage(p);
                setPageSize(parsePageSize(ps));
              }}
              style={{ alignSelf: 'flex-end' }}
            />
          )}
        </div>
      ) : (
        <Table
          rowKey="id"
          size="middle"
          columns={columns}
          dataSource={rows}
          // COLWIDTH-01：scroll.x 必须 ≥ 各列 width 之和（280 + 弹性描述 + 100 +
          // 170 + 220）。此前 880 < 固定列之和，rc-table 的 useWidthColumns 会把
          // 差额从弹性列里扣，名称列被压到 262px 且描述列几乎不可读；同时
          // scroll.x < 容器宽时表格整体不产生横向滚动，fixed 列反而在容器内
          // 「跟着滚」——这正是「操作列没固定住」的观感来源。
          scroll={{ x: 1270 }}
          // UI 打磨：loading 直传 isFetching——翻页/重取期间表格有反馈，
          // 首屏（无数据）仍走上方整页骨架
          loading={projectsQuery.isFetching}
          locale={{
            emptyText: debouncedSearch
              ? t('projects.search.emptyResult')
              : outOfRange
                ? t('projects.empty.outOfRange', { count: total })
                : t('projects.empty'),
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => t('projects.count', { count }),
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(parsePageSize(ps));
            },
          }}
        />
      )}
      </div>
      </section>
      {modal}
      <MembersDrawer
        project={membersProject}
        isAdmin={isAdmin}
        onClose={() => setMembersProject(null)}
      />
    </div>
  );
}

interface MembersDrawerProps {
  project: ProjectViewRow | null;
  isAdmin: boolean;
  onClose: () => void;
}

function MembersDrawer({ project, isAdmin, onClose }: MembersDrawerProps) {
  const { t } = useTranslation();
  // UI-09 第三轮：成员抽屉窄屏满宽（桌面保留 size="large" 的 736px）
  const isMobile = useIsMobile();
  // A11Y-DRAWER-01：抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
  const drawerA11y = useDrawerA11y();
  const queryClient = useQueryClient();
  const [addForm] = Form.useForm<{ userId: number; role: ProjectRole }>();
  const [messageApi, contextHolder] = antdMessage.useMessage();
  const open = project !== null;

  const membersQuery = useQuery({
    queryKey: queryKeys.projects.members(project?.id ?? ''),
    queryFn: ({ signal }) => projectsApi.getMembers(project!.id, signal),
    enabled: open,
  });

  // ADMIN 的添加成员表单需要可选用户清单（/users 为 ADMIN-only 端点，
  // 打开 Drawer 且 isAdmin 时才拉取）
  //
  // 用 listAll 而非 list(1, 200)：后端 pageSize 上限是 100，此前写死 200
  // 必然 400（"Validation failed: pageSize must not be greater than 100"），
  // 于是**管理员一打开成员面板就整块报错**（普通用户看不到——该请求
  // enabled 条件是 isAdmin）。listAll 按 total 翻页取全，用户数 >100 也不会截断。
  const usersQuery = useQuery({
    queryKey: queryKeys.projects.candidateUsers,
    queryFn: ({ signal }) => usersApi.listAll(signal),
    enabled: open && isAdmin,
  });

  const invalidate = () => {
    if (project) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.projects.members(project.id),
      });
    }
    // NETOPT-D P3: 成员变化影响当前用户的 myRole/成员态——projects.list 行
    // 依赖它，不失效则列表页该行角色展示滞后到下次挂载重取。
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.list });
    // D-24 hotfix（2026-11-03）：成员变化也影响「当前用户在各项目的角色」——
    // `ExecutorDetailPage` 的编辑/配置热更入口可见性就靠它。此前只失效上面两键，
    // 而 `['projects','list']` **不**前缀匹配 `['projects','me','roles']`
    // （第二段不同）⇒ 非 admin 的入口可见性停在旧快照，需整页刷新。
    // 必须**显式**列出本键，不能靠恢复 `projects.all` 级联（见 queries.ts 注释）。
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.myRoles });
    // Round13-A：成员增删直接改变 `projects.summary(id).memberCount` 与详情页的
    // 成员数格——而 summary 是 `['projects','summary',id]`，上面的 list/members
    // 都不是它的前缀（第二段不同）⇒ 不显式失效则详情页成员数停在增删前。
    // 用函数式前缀（无 id）覆盖所有已缓存的 summary/detail 条目。
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.summaryAll });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.detailAll });
  };

  const addMutation = useMutation({
    mutationFn: (dto: { userId: number; role: ProjectRole }) =>
      projectsApi.addMember(project!.id, dto.userId, dto.role),
    onSuccess: () => {
      messageApi.success(t('projects.members.addOk'));
      addForm.resetFields();
      invalidate();
    },
    onError: (e) => messageApi.error(getErrMsg(e)),
  });
  // FORM-IDEM：提交按钮 loading 要到 mutate 之后才置位 ⇒ 校验在途连点会各加一次成员。
  // 同步 ref 在入口判定，onSettled 释放（与本页新建/编辑项目的 submitLockRef 同口径）。
  const addLockRef = useRef(false);
  const handleAddMember = (v: { userId: number; role: ProjectRole }) => {
    if (addLockRef.current) return;
    addLockRef.current = true;
    addMutation.mutate(v, { onSettled: () => { addLockRef.current = false; } });
  };
  const removeMutation = useMutation({
    mutationFn: (userId: number) => projectsApi.removeMember(project!.id, userId),
    onSuccess: () => {
      messageApi.success(t('projects.members.removeOk'));
      invalidate();
    },
    onError: (e) => messageApi.error(getErrMsg(e)),
  });

  return (
    // antd 6：width 已并入 size（number|string|'large'|'default'）——
    // 窄屏 '100%' 满宽，桌面保留 size="large"（736px）
    <Drawer
      title={
        project
          ? t('projects.members.title', { name: project.name })
          : t('projects.members.title', { name: '' })
      }
      size={isMobile ? '100%' : 'large'}
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      destroyOnHidden
    >
      {/* A11Y-DRAWER-01：内容包一层 ref 定位容器——焦点首站查询收窄到本抽屉 */}
      <div ref={drawerA11y.contentRef}>
      {contextHolder}
      {membersQuery.error ? (
        <StateError error={membersQuery.error} onRetry={() => void membersQuery.refetch()} />
      ) : (
        <Table
          rowKey="userId"
          size="small"
          loading={membersQuery.isLoading}
          dataSource={membersQuery.data ?? []}
          pagination={false}
          locale={{ emptyText: t('projects.members.empty') }}
          columns={[
            {
              // 2026-10-23：此前这一列直接渲染 `userId`，面板上就是「用户 1」
              // ——而旁边的候选下拉写着 `#1 admin`，同一块 UI 两种口径，
              // 管理员根本认不出成员是谁。现在主显 username，ID 降为副信息
              // （tooltip + 已删除场景的兜底），三态如实区分：
              //   有 username → 名字（禁用账号加「已禁用」标记）
              //   username === null → 用户已被删除（成员行残留，无 FK）
              //   键缺席 → 后端身份补全不可用，退回 #N，绝不编造名字
              title: t('projects.members.member'),
              key: 'member',
              render: (_: unknown, row: ProjectMemberRow) => {
                const hasName = typeof row.username === 'string' && row.username.length > 0;
                const deleted = row.username === null;
                if (hasName) {
                  return (
                    <Space size={4} wrap={false}>
                      <Tooltip title={`#${row.userId}${row.email ? ` · ${row.email}` : ''}`}>
                        <Typography.Text strong>{row.username}</Typography.Text>
                      </Tooltip>
                      {row.userActive === false && (
                        <Tag color="default">{t('projects.members.userDisabled')}</Tag>
                      )}
                    </Space>
                  );
                }
                return (
                  <Tooltip
                    title={
                      deleted
                        ? t('projects.members.userDeletedHint', { id: row.userId })
                        : t('projects.members.identityUnavailable', { id: row.userId })
                    }
                  >
                    <Typography.Text type="secondary">
                      {deleted
                        ? t('projects.members.userDeleted', { id: row.userId })
                        : `#${row.userId}`}
                    </Typography.Text>
                  </Tooltip>
                );
              },
            },
            {
              title: t('projects.members.role'),
              dataIndex: 'role',
              key: 'role',
              render: (v: ProjectRole) => <RoleTag role={v} t={t} />,
            },
            ...(isAdmin
              ? [
                  {
                    title: t('projects.col.actions'),
                    key: 'actions',
                    render: (_: unknown, row: { userId: number }) => (
                      <Button
                        danger
                        size="small"
                        icon={<DeleteOutlined aria-hidden />}
                        loading={removeMutation.isPending && removeMutation.variables === row.userId}
                        onClick={() => removeMutation.mutate(row.userId)}
                      >
                        {t('projects.members.remove')}
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}

      {isAdmin && (
        <Form
          form={addForm}
          layout="vertical"
          style={{ marginTop: 16 }}
          onFinish={(v) => handleAddMember(v)}
        >
          {/* 候选用户清单拉取失败不再静默成空下拉——原位给出错误块 + 重试入口
              （对齐上方 membersQuery 错误态口径）。否则管理员看到的是"没有可选
              用户"，无从分辨是列表为空还是请求失败。 */}
          {usersQuery.isError && (
            <StateError
              error={usersQuery.error}
              title={t('projects.members.candidatesFail')}
              onRetry={() => void usersQuery.refetch()}
              style={{ marginBottom: 16 }}
            />
          )}
          <Form.Item
            name="userId"
            label={t('projects.members.userId')}
            rules={[{ required: true, message: t('projects.members.userIdRequired') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder={t('projects.members.userIdPlaceholder')}
              options={(usersQuery.data ?? []).map((u) => ({
                value: u.id,
                label: `#${u.id} ${u.username}`,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="role"
            label={t('projects.members.role')}
            initialValue="viewer"
            rules={[{ required: true }]}
          >
            <Select
              options={(['viewer', 'editor', 'admin'] as ProjectRole[]).map((r) => ({
                value: r,
                label: roleLabel(r, t),
              }))}
            />
          </Form.Item>
          <Space>
            <Button
              type="primary"
              icon={<UserAddOutlined aria-hidden />}
              htmlType="submit"
              loading={addMutation.isPending}
            >
              {t('projects.members.add')}
            </Button>
          </Space>
        </Form>
      )}
      </div>
    </Drawer>
  );
}
