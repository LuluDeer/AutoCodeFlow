import { useState, useCallback, useEffect, useRef } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Table,
  Button,
  Space,
  Modal,
  Form,
  Input,
  Select,
  Tag,
  Popconfirm,
  Card,
  Empty,
  Typography,
  Switch,
  Tooltip,
  Pagination,
  theme } from 'antd';
import { message } from '../utils/toast';
// MODAL-01：命令式确认弹窗走主题化出口（暗色主题/locale 语境，与 toast 同源动机）
import { Modal as confirmModal } from '../utils/modal';
import {
  PlusOutlined,
  SearchOutlined,
  LockOutlined,
  DeleteOutlined,
  EditOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usersApi, type User, type CreateUserDto, type UpdateUserDto } from '../api/users';
import { isFormValidationError, showApiError } from '../utils/error';
import { DEFAULT_PAGE_SIZE, parsePage, parsePageSize } from '../utils/pageSize';
// P1-1：读当前登录用户——自己那行的启用开关置灰（后端 400 兜底）
import { useAuthStore } from '../store/auth';
// 时间展示统一走共享 formatDateTime（locale 跟随 i18n 而非浏览器，见 utils/timeFormat）
import { formatDateTime } from '../utils/timeFormat';
import { useTranslation } from 'react-i18next';
// URL-SYNC-01：搜索/分页状态同步 URL（对齐 TaskListPage/ExecutionsPage 先例）——
// 刷新、后退、分享链接不再丢状态。
import { useSearchParams } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import PasswordStrengthMeter from '../components/PasswordStrengthMeter';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_PATTERN,
} from '../utils/passwordPolicy';
import StateError from '../components/StateError';
import PageSkeleton from '../components/PageSkeleton';
// 重置密码弹窗外提（本页棘轮已顶格，弹窗与列表零耦合 ⇒ 纯搬移）
import ResetPasswordModal from './user-management/ResetPasswordModal';
// R346：离职入口+弹窗整体外提（本页只逐行接线，见组件头注的 250px 列宽约束）
import UserOffboardingModal, {
  UserOffboardingTrigger,
} from '../components/users/UserOffboardingModal';
// R348：批量导入入口+三步向导自包含（页面只接一个组件与成功后失效）
import UserImportModal from '../components/users/UserImportModal';
// MOBILE-CARD-01：≤768px 表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../hooks/useIsMobile';
// S3（R8）：<1440 收掉低优先列；≥1440 全列恢复。
import { LIST_TABLE_NARROW_HIDDEN_KEYS, useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
// USER-SEARCH-01：搜索防抖（列表查询跟随 debounced 值，输入框即时回显）
import { useDebounce } from '../hooks/useDebounce';
// URL-SYNC-02（审计 P2）：双向 URL 同步（外部深链/前进后退真正生效）
import { useUrlStateSync } from '../hooks/useUrlStateSync';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import '../styles/console-lists-v5.css';
import '../styles/system-pages-v5.css';
import './user-management/user-management.css';

const { Option } = Select;

const ROLE_COLORS: Record<string, string> = {
  admin: 'red',
  user: 'blue',
};

const ROLE_LABELS = (t: (k: string) => string): Record<string, string> => ({
  admin: t('users.role.admin'),
  user: t('users.role.user'),
});

/** R8 体积守卫：列 render 的两段纯展示内联体提到模块级（行为逐字不变）。 */
function renderRoleTag(role: string, roleLabels: Record<string, string>): ReactElement {
  return <Tag color={ROLE_COLORS[role] ?? 'default'}>{roleLabels[role] ?? role}</Tag>;
}

function renderEmailCell(text: string, quaternary: string): ReactNode {
  return text || <span style={{ color: quaternary }}>—</span>;
}

/**
 * P1-1（对齐后端 ad5bdef4 isActive 写面）：行内启用/禁用开关（桌面状态列与
 * 移动端卡片共用）。交互口径对齐 TaskListPage 行内启停 Switch：
 *   · 禁用是影响性动作——onToggle(next=false) 由调用方弹二次确认后再落库；
 *   · 启用可逆——直接生效，不设确认；
 *   · 自己那行永久置灰 + Tooltip（后端 USER_SELF_DISABLE_FORBIDDEN 400 兜底）：
 *     禁用自己会让当前会话即刻失效，极易把唯一管理主体关在门外；
 *   · checked 以 `isActive !== false` 判定——字段缺省（旧后端/旧数据）按启用
 *     呈现，与状态列 Tag 的既有口径一致。
 */
function UserActiveSwitch(props: {
  user: User;
  /** 该行请求在途（开关 loading，防重复提交；口径同删除按钮 mutation.variables 精确到行） */
  busy: boolean;
  isSelf: boolean;
  onToggle: (user: User, next: boolean) => void;
}) {
  const { t } = useTranslation();
  const { user, busy, isSelf, onToggle } = props;
  const sw = (
    <Switch
      size="small"
      checked={user.isActive !== false}
      loading={busy}
      disabled={isSelf}
      aria-label={
        user.isActive === false
          ? t('users.action.enable')
          : t('users.action.disable')
      }
      onChange={(checked) => onToggle(user, checked)}
    />
  );
  if (!isSelf) return sw;
  // disabled 按钮不派发鼠标事件——Tooltip 需包一层可悬浮元素（antd 官方口径）
  return (
    <Tooltip title={t('users.selfDisableForbidden')}>
      <span style={{ display: 'inline-flex' }}>{sw}</span>
    </Tooltip>
  );
}

const USER_COMPACT_HIDDEN_KEYS = new Set(['email', 'role']);

/** AR-381-06：<1024 再收「创建时间」；列过滤与页面 state 解耦，避免主函数体变长。 */
function visibleUserColumns<T extends { key?: unknown }>(columns: T[], narrow: boolean): T[] {
  return columns.filter((c) => {
    const key = String(c.key);
    if (USER_COMPACT_HIDDEN_KEYS.has(key)) return false;
    return !(narrow && (LIST_TABLE_NARROW_HIDDEN_KEYS.users as readonly string[]).includes(key));
  });
}

export default function UserManagementPage() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  // URL-SYNC-01：筛选/分页以 URL 查询参数为初始源并回写
  const [searchParams] = useSearchParams();
  // F-15（DEEP_REVIEW 0ef3bbe）：占位次要色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const [searchText, setSearchText] = useState(() => searchParams.get('q') || '');
  // URL-SYNC-01：page/pageSize 以 URL 为初始源；非法深链值（?page=abc、负数）
  // 回落默认值，不空屏不报错；page 超 10000 钳到上界（后端 @Max(10000)）。
  const [page, setPage] = useState(() => parsePage(searchParams.get('page')));
  const [pageSize, setPageSize] = useState(() =>
    // URL-SYNC-01：pageSize 钳制 1..100（后端 @Max(100)）——越界回落默认 20，
    // 否则 UI 显示「999 条/页」而 API 层悄悄钳到 100/20，口径不一致。
    parsePageSize(searchParams.get('pageSize')),
  );
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [createForm] = Form.useForm();
  const [resetPwdModalOpen, setResetPwdModalOpen] = useState(false);
  const [resetPwdUser, setResetPwdUser] = useState<User | null>(null);
  const [resetPwdForm] = Form.useForm();
  // R346：弹窗状态放页面根部（行内组件在 fixed-right 单元格重挂载时不丢）
  const [offboardingUser, setOffboardingUser] = useState<User | null>(null);

  // SECURITY §3.1：两张表单各自的强度计实时读密码字段（字段级订阅，
  // 不让整页跟着每次击键重渲染）。
  const formWatchedPassword = Form.useWatch('password', createForm) as
    | string
    | undefined;
  const resetPwdWatchedPassword = Form.useWatch('newPassword', resetPwdForm) as
    | string
    | undefined;

  const roleLabels = ROLE_LABELS(t);

  // P1-1：自己那行的启用开关置灰（后端 400 USER_SELF_DISABLE_FORBIDDEN 兜底）
  const currentUserId = useAuthStore((s) => s.user)?.id;

  // USER-SEARCH-01：搜索走**后端** search 参数（username/email ILIKE 模糊匹配）
  // ——原先在前端 filter 当页数据，用户数超过一页时搜索结果不完整且误导
  // （total 还是全量数）。输入防抖 300ms，翻页/搜索互不拖累。
  const debouncedSearch = useDebounce(searchText);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['users', page, pageSize, debouncedSearch],
    queryFn: ({ signal }) =>
      // 请求边界兜底：任何 state 写入路径都发不出 page>10000（后端 @Max(10000)）。
      usersApi.list(parsePage(page), pageSize, signal, debouncedSearch || undefined),
  });

  const users: User[] = data?.items ?? [];
  const total: number = data?.total ?? 0;
  // usersApi.list 返回 PageEnvelope（标准分页信封，含可选 totalPages）。
  const totalPages: number | undefined = data?.totalPages;
  // 越界（有数据但当前页无行）不是「空库」：空态文案必须区分（见移动端分支）。
  const outOfRange = page > 1 && total > 0 && users.length === 0;
  // 分页器 current 不直接吐越界 page：antd 只做视觉夹取、不触发 onChange，
  // 数据到达后由下方 effect 真正钳到末页（出口兜底仍是 totalPages 不可用时保持原值）。
  const displayPage =
    totalPages !== undefined && totalPages >= 1 && page > totalPages ? totalPages : page;

  // URL-SYNC-02（审计 P2）：双向同步——外部深链/前进后退现在会真正生效。
  // 此前只有「初始值读 URL + 单向回写」，组件已挂载时改 URL 会被回写抹掉。
  // pageSize 的 URL→state setter 同样钳制：挂载后外部改 `?pageSize=999` 也不能
  // 绕过 1..100 口径。
  useUrlStateSync(
    { page, pageSize, q: debouncedSearch },
    { page: 1, pageSize: DEFAULT_PAGE_SIZE, q: '' },
    { page: (v) => setPage(parsePage(v)), pageSize: (v) => setPageSize(parsePageSize(v)), q: setSearchText },
  );

  // Reset to page 1 when search text changes（后端按新 search 重新分页）
  const handleSearch = (val: string) => { setSearchText(val); setPage(1); };

  const createMutation = useMutation({
    mutationFn: (dto: CreateUserDto) => usersApi.create(dto),
    onSuccess: () => {
      message.success(t('users.created'));
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setCreateModalOpen(false);
      createForm.resetFields();
    },
    onError: (err: unknown) => {
      showApiError(err, t('users.createFail'));
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, dto }: { id: number; dto: UpdateUserDto }) =>
      usersApi.update(id, dto),
    onSuccess: () => {
      message.success(t('users.updated'));
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setCreateModalOpen(false);
      createForm.resetFields();
    },
    onError: (err: unknown) => {
      showApiError(err, t('users.updateFail'));
    },
  });

  // P1-1 前端配套：启用/禁用落库（PATCH /users/:id { isActive }）。
  // 后端禁用即 bump sessionVersion——在途 JWT 即刻 401；API-Key 由 per-request
  // 属主闸（owner_inactive）拒绝。两个即时失效面都写进了禁用确认文案。
  // 成功后失效 ['users']：状态列 Tag 与开关即时回正（口径同 create/update）。
  const setActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: number; isActive: boolean }) =>
      usersApi.update(id, { isActive }),
    // i18n-key-check：t() 只收静态字面量键（动态键须登记 baseline）——
    // 按方向拆成静态调用而不是三元串键。
    onSuccess: (_data, vars) => {
      if (vars.isActive) message.success(t('users.enableSuccess'));
      else message.success(t('users.disableSuccess'));
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err: unknown, vars) => {
      if (vars.isActive) showApiError(err, t('users.enableFail'));
      else showApiError(err, t('users.disableFail'));
    },
  });

  /**
   * 开关翻转入口：禁用弹二次确认（影响性动作：该用户所有登录会话与 API-Key
   * 立即失效，可随时重新启用），启用直接生效。
   *
   * UI-15 同款（EventSubscriptionsSettings.handleReplay）：onOk 返回的 Promise
   * 会被确认弹层 await，rejection 需有终点——onError 已 toast，这里吞掉防
   * unhandled rejection。
   */
  const toggleActive = useCallback(
    (user: User, next: boolean) => {
      if (next) {
        setActiveMutation.mutate({ id: user.id, isActive: true });
        return;
      }
      confirmModal.confirm({
        title: t('users.disableConfirm'),
        content: t('users.disableConfirmDesc', { name: user.username }),
        okText: t('users.action.disable'),
        okButtonProps: { danger: true },
        cancelText: t('users.cancel'),
        onOk: async () => {
          try {
            await setActiveMutation.mutateAsync({ id: user.id, isActive: false });
          } catch {
            /* toast 已由 onError 呈现 */
          }
        },
      });
    },
    [setActiveMutation, t],
  );

  const deleteMutation = useMutation({
    mutationFn: (id: number) => usersApi.remove(id),
    onSuccess: () => {
      message.success(t('users.deleted'));
      // 空页钳制（一致性）：服务端分页下删除当前页最后一条后 page 状态不变，
      // 请求仍打在第 N 页返回空列表——antd 只钳制分页器显示，表格主体仍是空页。
      // 本页只剩一条且不在第 1 页时回退一页（page-1 必然是满页）。
      if (users.length === 1 && page > 1) setPage(page - 1);
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err: unknown) => {
      showApiError(err, t('users.deleteFail'));
    },
  });

  /**
   * R138-A1（数据层审计）：重置密码**故意不失效** ['users']。
   *
   * 判定依据（不是漏写）：本表展示的列是 username / email / role / isActive /
   * createdAt —— 后端改密码不会改动其中任何一个，失效只会白白触发一次列表
   * 重取（且会把用户正在看的第 N 页翻新）。同源判定见 queries.ts
   * invalidateExecutorData 的"删除执行器不联动任务面"。
   *
   * 前提条件（若日后改这里，先看这条）：一旦表格新增 updatedAt /
   * mustChangePassword / lastPasswordChangeAt 之类的列，本 mutation 必须补
   * `queryClient.invalidateQueries({ queryKey: ['users'] })`，否则该列会静默滞后。
   */
  const resetPwdMutation = useMutation({
    mutationFn: ({ id, password }: { id: number; password: string }) =>
      usersApi.update(id, { password }),
    onSuccess: () => {
      message.success(t('users.pwdReset'));
      setResetPwdModalOpen(false);
      resetPwdForm.resetFields();
    },
    onError: (err: unknown) => {
      showApiError(err, t('users.pwdResetFail'));
    },
  });

  const openCreate = useCallback(() => {
    setEditing(null);
    createForm.resetFields();
    setCreateModalOpen(true);
  }, [createForm]);

  const openEdit = useCallback(
    (user: User) => {
      setEditing(user);
      createForm.setFieldsValue({
        username: user.username,
        email: user.email,
        role: user.role,
      });
      setCreateModalOpen(true);
    },
    [createForm],
  );

  // FORM-IDEM：校验 await 窗口用同步 ref 挡连点（finally 释放，覆盖提前 return）。
  const createSubmitLockRef = useRef(false);
  const handleCreateSubmit = useCallback(async () => {
    if (createSubmitLockRef.current) return;
    createSubmitLockRef.current = true;
    try {
      // UI-15：校验 rejection 有消费方——Form 红字呈现 / 异常兜底 toast，消除 unhandled rejection。
      await createForm
        .validateFields()
        .then((values) => {
          if (editing) {
            const dto: UpdateUserDto = {
              username: values.username,
              email: values.email,
              role: values.role,
            };
            updateMutation.mutate({ id: editing.id, dto });
          } else {
            createMutation.mutate(values as CreateUserDto);
          }
        })
        .catch((err: unknown) => {
          if (isFormValidationError(err)) return;
          showApiError(err, t('users.submitFail'));
        });
    } finally {
      createSubmitLockRef.current = false;
    }
  }, [createForm, editing, createMutation, updateMutation, t]);

  const handleResetPwd = useCallback(
    (user: User) => {
      setResetPwdUser(user);
      resetPwdForm.resetFields();
      setResetPwdModalOpen(true);
    },
    [resetPwdForm],
  );

  // FORM-IDEM：独立锁（不共用 createSubmitLockRef），校验 await 窗口挡连点；finally 释放。
  const resetPwdSubmitLockRef = useRef(false);
  const handleResetPwdSubmit = useCallback(async () => {
    if (resetPwdSubmitLockRef.current) return;
    resetPwdSubmitLockRef.current = true;
    try {
      // UI-15：校验 rejection 有消费方，非校验异常兜底 toast（同 handleCreateSubmit）。
      await resetPwdForm.validateFields().then((values) => {
        if (!resetPwdUser) return;
        resetPwdMutation.mutate({ id: resetPwdUser.id, password: values.newPassword });
      }).catch((err: unknown) => {
        if (isFormValidationError(err)) return;
        showApiError(err, t('users.submitFail'));
      });
    } finally {
      resetPwdSubmitLockRef.current = false;
    }
  }, [resetPwdForm, resetPwdUser, resetPwdMutation, t]);

  // MOBILE-CARD-01：≤768px 表格 → 卡片列表
  const isMobile = useIsMobile();
  // S3（R8）：1024 内容宽 762，六列 1070 会内部横滚 308px。
  // <1440 只保留用户名/状态/创建时间/操作；邮箱/角色收进紧凑模式，≥1440 全部恢复。
  const isCompactTable = useListTableCompact();
  // AR-381-06：<1024 第二档——820 内容宽 698，再收「创建时间」（720→540）。
  const isNarrowTable = useListTableNarrow();

  // 桌面端：越界 page 数据到达后钳到末页（antd 分页器只视觉夹取、不触发 onChange，
  // 不主动 setPage 会停在「暂无用户 + 共 1 条」）；移动端保留「回到第一页」出口。
  useEffect(() => {
    if (!isMobile && totalPages !== undefined && totalPages >= 1 && page > totalPages) {
      setPage(totalPages);
    }
  }, [isMobile, page, totalPages]);

  const columns = [
    {
      title: t('users.col.username'),
      dataIndex: 'username',
      key: 'username',
      width: 160,
      ellipsis: true,
      render: (text: string) => <strong>{text}</strong>,
    },
{
        title: t('users.col.email'),
        dataIndex: 'email',
        key: 'email',
        width: 250,
        ellipsis: true,
        render: (text: string) => renderEmailCell(text, token.colorTextQuaternary),
    },
    {
      title: t('users.col.role'),
      dataIndex: 'role',
      key: 'role',
      width: 100,
      render: (role: string) => renderRoleTag(role, roleLabels),
    },
    {
      // P1-1：状态列补行内启用/禁用开关（对齐 TaskListPage 行内启停形态）。
      // 开关与 Tag 并排：Tag 是状态展示（口径不变），Switch 是操作入口——
      // 两者读同一字段，状态天然一致；成功后统一失效 ['users'] 回正。
      title: t('users.col.status'),
      dataIndex: 'isActive',
      key: 'isActive',
      width: 130,
      render: (isActive: boolean | undefined, record: User) => (
        <Space size={6}>
          <UserActiveSwitch
            user={record}
            busy={
              setActiveMutation.isPending &&
              setActiveMutation.variables?.id === record.id
            }
            isSelf={record.id === currentUserId}
            onToggle={toggleActive}
          />
          {isActive === false ? (
            <Tag color="orange">{t('users.status.disabled')}</Tag>
          ) : (
            <Tag color="green">{t('users.status.active')}</Tag>
          )}
        </Space>
      ),
    },
    {
      title: t('users.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      // 空/非法值由 formatDateTime 统一兜底为 '—'（原 hour12:false 收敛进共享
      // 设施后，en 界面回到 en-US 惯用的 12 小时 AM/PM 排版，与其它已统一页面一致）
      render: (v: string) => formatDateTime(v),
    },
    {
      title: t('users.col.actions'),
      key: 'actions',
      // UI 打磨：编辑/重置密码/删除三个带文字按钮合计 ~230px，原无宽度与
      // email 列抢空间导致按钮组换行；fixed right + scroll.x 成对。
      // R17 task-68：真机实测三个按钮的 Space 实际 245px，240px 的列宽让
      // 行内内容溢出 5px，表格 scrollWidth=1065 > width=1060——滚到最右时
      // fixed-end 与容器右缘正好差这 5px。列宽改 250（留 5px 余量），
      // scroll.x 同步 1060→1070（六列固定宽合计 1070）。
      width: 250,
      fixed: 'right' as const,
      render: (_: unknown, record: User) => (
        // R346：四个入口挤在固定 250px 操作列——统一收紧 Space/内边距，
        // 离职入口走图标「更多」菜单（文字项在弹层，不占列宽）。
        <Space size={4}>
          <Button type="link" size="small" icon={<EditOutlined />} style={{ paddingInline: 0 }} onClick={() => openEdit(record)}>
            {t('users.action.edit')}
          </Button>
          <Button type="link" size="small" icon={<LockOutlined />} style={{ paddingInline: 0 }} onClick={() => handleResetPwd(record)}>
            {t('users.action.resetPwd')}
          </Button>
          <Popconfirm
            title={t('users.deleteConfirm')}
            description={t('users.deleteConfirmDesc', { name: record.username })}
            onConfirm={() => deleteMutation.mutate(record.id)}
            okText={t('users.action.delete')}
            cancelText={t('users.cancel')}
            okButtonProps={{ danger: true }}
          >
            {/* 防重复提交+在途反馈：删除请求飞行中该行按钮置 loading（antd loading
                同时禁用点击），避免连点触发第二次 remove（第二次必然 404 报错噪音）。
                口径对齐 ProjectsPage 成员移除按钮（mutation.variables 精确到行）。 */}
            <Button type="link" size="small" danger icon={<DeleteOutlined />} style={{ paddingInline: 0 }} loading={deleteMutation.isPending && deleteMutation.variables === record.id}>
              {t('users.action.delete')}
            </Button>
          </Popconfirm>
          <UserOffboardingTrigger user={record} isSelf={record.id === currentUserId} onClick={() => setOffboardingUser(record)} />
        </Space>
      ),
    },
  ];

  // S3（R8）：紧凑模式过滤邮箱/角色两个低优先列（720px < 762 内容宽）；
  // AR-381-06：<1024 再收「创建时间」→ 540（820 内容宽 698）。
  const tableColumns = isCompactTable ? visibleUserColumns(columns, isNarrowTable) : columns;

  return (
    // UI 打磨：去掉页级 padding 24——MainLayout Content 已有 20/24 内边距，
    // 此前双重缩进使本页比其它列表页多一圈 48px，同类页面观感不一致
    <div className="cx-page cx-list-page sys-page user-mgmt-page">
      {/* UI-03/UI-08：页头标准化（主 CTA 置于 PageHeader.extra 右侧） */}
      <PageHeader
        title={t('users.title')}
        description={t('users.description')}
        extra={<><Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>{t('users.create')}</Button><UserImportModal onImported={() => queryClient.invalidateQueries({ queryKey: ['users'] })} /></>}
      />

      {error ? (
        <StateError
          error={error}
          title={t('users.error.title')}
          onRetry={() => void refetch()}
        />
      ) : null}

      <section className="cx-card">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('users.title')}</h2>
          </div>
        </div>
        {/* 搜索与表格同卡：此前搜索框单独占一条（页头下方一块裸控件），
            与「一页一个面板 + 工具条」的骨架不一致。 */}
        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
            <Input
              className="cx-toolbar-search"
              placeholder={t('users.searchPlaceholder')}
              prefix={<SearchOutlined />}
              allowClear
              value={searchText}
              onChange={(e) => handleSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
          {isMobile ? (
            /* MOBILE-CARD-01：≤768px 卡片列表——6 列定宽表格在 375px 需横向滚动。
               卡片按首查信息组织：用户名+角色·状态 / 邮箱 / 创建时间 / 操作。 */
            <div className="cx-mobile-cards" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0' }}>
              {users.length === 0 ? (
                error ? null : isLoading
                  ? <PageSkeleton variant="table" rows={4} />
                  : <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={debouncedSearch ? t('users.empty.noMatch') : outOfRange ? t('users.empty.outOfRange', { count: total }) : t('users.empty.none')}
                    >
                      {outOfRange ? <Button type="primary" onClick={() => setPage(1)}>{t('users.backToFirstPage')}</Button> : null}
                    </Empty>
              ) : (
                users.map((record: User) => (
                  <Card key={record.id} size="small">
                    <div className="user-card-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <Typography.Text strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{record.username}</Typography.Text>
                      <Space size={4} className="user-card-tags">
                        <Tag color={ROLE_COLORS[record.role] ?? 'default'} style={{ marginInlineEnd: 0 }}>{roleLabels[record.role] ?? record.role}</Tag>
                        {record.isActive === false
                          ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('users.status.disabled')}</Tag>
                          : <Tag color="green" style={{ marginInlineEnd: 0 }}>{t('users.status.active')}</Tag>}
                      </Space>
                    </div>
                    <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                      {record.email || '—'}
                    </div>
                    <div style={{ marginTop: 4, fontSize: 12, color: 'var(--chart-axis-text)' }}>
                      {t('users.col.createdAt_colon')}{formatDateTime(record.createdAt)}
                    </div>
                    <div className="user-card-actions" style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                      {/* P1-1：卡片同款启用/禁用开关——MOBILE-CARD-01 功能对等口径，
                          与桌面共用 UserActiveSwitch（确认弹窗/自禁置灰逻辑单源） */}
                      <UserActiveSwitch
                        user={record}
                        busy={
                          setActiveMutation.isPending &&
                          setActiveMutation.variables?.id === record.id
                        }
                        isSelf={record.id === currentUserId}
                        onToggle={toggleActive}
                      />
                      <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(record)}>
                        {t('users.action.edit')}
                      </Button>
                      <Button type="link" size="small" icon={<LockOutlined />} onClick={() => handleResetPwd(record)}>
                        {t('users.action.resetPwd')}
                      </Button>
                      <Popconfirm
                        title={t('users.deleteConfirm')}
                        description={t('users.deleteConfirmDesc', { name: record.username })}
                        onConfirm={() => deleteMutation.mutate(record.id)}
                        okText={t('users.action.delete')}
                        cancelText={t('users.cancel')}
                        okButtonProps={{ danger: true }}
                      >
                        {/* 同桌面口径：删除在途该行按钮 loading（防重复提交） */}
                        <Button type="link" size="small" danger icon={<DeleteOutlined />}
                          loading={deleteMutation.isPending && deleteMutation.variables === record.id}>
                          {t('users.action.delete')}
                        </Button>
                      </Popconfirm>
                      <UserOffboardingTrigger user={record} isSelf={record.id === currentUserId} onClick={() => setOffboardingUser(record)} />
                    </div>
                  </Card>
                ))
              )}
              {/* 移动端分页入口：此前卡片列表无任何翻页入口（深链越界后无法离开）。
                  与 ProjectsPage 同款「至少一个入口」口径；与桌面共用 page 状态。 */}
              {users.length > 0 && (
                <Pagination size="small" current={displayPage} pageSize={pageSize} total={total} showSizeChanger={false}
                  onChange={(p, ps) => { setPage(p); setPageSize(parsePageSize(ps)); }}
                  style={{ alignSelf: 'flex-end' }} />
              )}
            </div>
          ) : (
          <Table
            rootClassName="cx-table-scroll"
            rowKey="id"
            columns={tableColumns}
            dataSource={users}
            // UI 打磨：loading 直传——此前恒 false，refetch 期间无任何反馈；
            // emptyText 首屏骨架保留（UI-08 语义不变）
            loading={isLoading}
            // P1-1：状态列 80→130（Switch+Tag 并排），scroll.x 成对 +50。
            // R17 task-68：操作列 240→250 修掉 fixed-end 5px 缝隙，scroll.x 同步 1070。
            // S3（R8）：紧凑四列（160+130+180+250=720）在 1024 内容宽内，无内部横滚。
            scroll={{ x: isNarrowTable ? 540 : isCompactTable ? 720 : 1070 }}
            pagination={error ? false : {
              current: displayPage,
              pageSize,
              total,
              showSizeChanger: true,
              showTotal: (totalCount) =>
                t('users.count', { count: totalCount }),
              onChange: (p, ps) => {
                setPage(p);
                // pageSize 与初始 state/URL 同步同一口径：antd 的 size changer
                // 只给合法值，但这里仍走 clamp，杜绝任何入口绕过 1..100。
                setPageSize(parsePageSize(ps));
              },
            }}
            locale={{
              // UI-08：首屏（无数据加载中）以骨架屏替代表格 Spin；读失败时
              // 由上方 StateError 说明，不再同时渲染「暂无用户」制造假空态。
              // 越界（有数据但当前页无行）单独文案：不能与「共 N 条」同屏矛盾。
              emptyText: error ? null : isLoading
                ? <PageSkeleton variant="table" rows={4} />
                : (debouncedSearch
                  ? t('users.empty.noMatch')
                  : outOfRange
                    ? t('users.empty.outOfRange', { count: total })
                    : t('users.empty.none')),
            }}
          />
          )}
        </div>
      </section>

      <Modal
        title={editing ? t('users.modal.edit') : t('users.modal.create')}
        open={createModalOpen}
        onOk={handleCreateSubmit}
        onCancel={() => {
          setCreateModalOpen(false);
          createForm.resetFields();
        }}
        confirmLoading={createMutation.isPending || updateMutation.isPending}
        okText={editing ? t('users.ok.save') : t('users.ok.create')}
        cancelText={t('users.cancel')}
        destroyOnHidden
      >
        <Form
          form={createForm}
          layout="vertical"
          style={{ marginTop: 16 }}
          autoComplete="off"
        >
          <Form.Item
            name="username"
            label={t('users.field.username')}
            rules={[
              { required: true, message: t('users.field.usernameRequired') },
              { min: 2, message: t('users.field.usernameMin') },
              // F-18（UIAUDIT P3-11）：镜像后端 CreateUserDto @MaxLength(128)
              // （entity DB-006 varchar(128)），超限不再提交后才吃裸 400。
              { max: 128, message: t('users.field.usernameMax') },
            ]}
          >
            <Input placeholder={t('users.field.usernamePlaceholder')} />
          </Form.Item>
          {!editing && (
            <>
              <Form.Item
                name="password"
                label={t('users.field.password')}
                // SECURITY §3.1：此前这里内联 `/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)
                // (?=.*[^a-zA-Z\d])/`——**比后端更严**（多要求小写字母），会拒绝
                // 后端本可接受的密码（如 ADMIN2026!）。现统一走 utils/passwordPolicy
                // 的单条合取正则（后端策略的语义镜像，由守卫逐字符核验）。
                rules={[
                  { required: true, message: t('users.field.passwordRequired') },
                  { min: PASSWORD_MIN_LENGTH, message: t('users.field.passwordMin') },
                  {
                    pattern: PASSWORD_POLICY_PATTERN,
                    message: t('users.field.passwordPattern'),
                  },
                ]}
              >
                <Input.Password
                  placeholder={t('users.field.passwordPlaceholder')}
                  autoComplete="new-password"
                />
              </Form.Item>
              {/* 实时强度 + 逐条规则清单（不合规时明确告知"提交会被后端拒绝"） */}
              <div style={{ marginTop: -16, marginBottom: 12 }}>
                <PasswordStrengthMeter
                  password={(formWatchedPassword as string | undefined) ?? ''}
                  idPrefix="pwd-create"
                />
              </div>
            </>
          )}
          <Form.Item
            name="email"
            label={t('users.field.email')}
            // P1-4（生产审查）：与后端契约对齐（admin-api users DTO）——
            // create-user.dto.ts 的 email 为 @IsEmail() 必填（此前新建态零校验，
            // 必填拦截只弹原始 400 toast）；update-user.dto.ts 是
            // PartialType(CreateUserDto)：选填，但填了必须格式合法。
            rules={
              editing
                ? [{ type: 'email', message: t('users.field.emailInvalid') }]
                : [
                    { required: true, message: t('users.field.emailRequired') },
                    { type: 'email', message: t('users.field.emailInvalid') },
                  ]
            }
          >
            {/* 新建态后端必填，「选填」占位符只在编辑态成立 */}
            <Input placeholder={editing ? t('users.field.emailPlaceholder') : undefined} type="email" />
          </Form.Item>
          <Form.Item
            name="role"
            label={t('users.field.role')}
            initialValue="user"
          >
            <Select>
              <Option value="user">{t('users.role.user')}</Option>
              <Option value="admin">{t('users.role.admin')}</Option>
            </Select>
          </Form.Item>
        </Form>
      </Modal>

      <ResetPasswordModal
        open={resetPwdModalOpen}
        user={resetPwdUser}
        form={resetPwdForm}
        password={(resetPwdWatchedPassword as string | undefined) ?? ''}
        loading={resetPwdMutation.isPending}
        onOk={handleResetPwdSubmit}
        onCancel={() => {
          setResetPwdModalOpen(false);
          resetPwdForm.resetFields();
        }}
      />

      <UserOffboardingModal
        user={offboardingUser}
        onClose={() => setOffboardingUser(null)}
      />
    </div>
  );
}
