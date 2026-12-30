/**
 * R32 · 项目成员抽屉（自 ProjectsPage 抽出，仅为满足体量棘轮；行为口径不变）。
 *
 * 本轮新增：
 *   · 移除成员改为 Popconfirm 二次确认（标题/描述含成员名，okButtonProps danger）；
 *     确认才发 DELETE；同步 Set 锁逐行防连点，onSettled 释放。
 *   · 管理员可在行内 Select 直接改角色（走既有 PATCH updateMember），逐行 busy 防重。
 *   · 当前登录用户自己的行加「这是你自己」提示，移除确认文案如实说明。
 *
 * 失败语义：removeMutation / updateMutation 的 onError 保留 getErrMsg toast；
 * 后端 409 PROJECT_LAST_ADMIN 经 getErrMsg 的 err.<CODE> 词条（或服务端 message 回落）
 * 展示。Popconfirm 的 onConfirm 返回一个吞掉 reject 的 Promise（onError 已 toast），
 * 因此失败后气泡按 antd 行为关闭，错误 toast 可见，再点「移除」即可重试。
 */
import { useRef } from 'react';
import {
  Button, Drawer, Form, Select, Space, Table, Tag, Tooltip, Typography,
  message as antdMessage,
  type TableProps,
} from 'antd';
import { DeleteOutlined, UserAddOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  projectsApi,
  type ProjectMemberRow,
  type ProjectRole,
  type ProjectViewRow,
} from '../../api/projects';
import { queryKeys } from '../../api/queries';
import { usersApi } from '../../api/users';
import { useAuthStore } from '../../store/auth';
import { getErrMsg } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import StateError from '../../components/StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { RoleTag } from './roles';
import { roleLabel, type TFn } from './role-label';

const ROLE_OPTIONS: ProjectRole[] = ['viewer', 'editor', 'admin'];

interface MembersDrawerProps {
  project: ProjectViewRow | null;
  isAdmin: boolean;
  onClose: () => void;
}

/** 成员名：有 username 用名字，否则如实退回 #ID（不编造）。 */
const memberName = (row: ProjectMemberRow): string =>
  typeof row.username === 'string' && row.username.length > 0
    ? row.username
    : `#${row.userId}`;


/** 成员表格列定义（自 MembersDrawer 抽出，避免主函数超过体量阈值）。 */
interface MemberColumnsDeps {
  t: TFn;
  isAdmin: boolean;
  currentUserId: number | undefined;
  removePending: boolean;
  removeUserId: number | undefined;
  updatePending: boolean;
  updateUserId: number | undefined;
  onRemove: (userId: number) => Promise<void>;
  onRoleChange: (userId: number, role: ProjectRole) => void;
}
function memberColumns(deps: MemberColumnsDeps): NonNullable<TableProps<ProjectMemberRow>['columns']> {
  const { t, isAdmin, currentUserId, removePending, removeUserId, updatePending, updateUserId, onRemove, onRoleChange } = deps;
  return [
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
                const selfTag = isAdmin && row.userId === currentUserId ? (
                  <Tag color="blue">{t('projects.members.selfTag')}</Tag>
                ) : null;
                if (hasName) {
                  return (
                    <Space size={4} wrap={false}>
                      <Tooltip title={`#${row.userId}${row.email ? ` · ${row.email}` : ''}`}>
                        <Typography.Text strong>{row.username}</Typography.Text>
                      </Tooltip>
                      {row.userActive === false && (
                        <Tag color="default">{t('projects.members.userDisabled')}</Tag>
                      )}
                      {selfTag}
                    </Space>
                  );
                }
                return (
                  <Space size={4} wrap={false}>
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
                    {selfTag}
                  </Space>
                );
              },
            },
            {
              title: t('projects.members.role'),
              dataIndex: 'role',
              key: 'role',
              render: (v: ProjectRole, row: ProjectMemberRow) => {
                if (!isAdmin) return <RoleTag role={v} t={t} />;
                const busy = updatePending && updateUserId === row.userId;
                return (
                  <Select
                    size="small"
                    style={{ minWidth: 120 }}
                    value={v}
                    aria-label={t('projects.members.roleEditAria', { name: memberName(row) })}
                    loading={busy}
                    disabled={busy}
                    options={ROLE_OPTIONS.map((r) => ({ value: r, label: roleLabel(r, t) }))}
                    onChange={(role: ProjectRole) => onRoleChange(row.userId, role)}
                  />
                );
              },
            },
            ...(isAdmin
              ? [
                  {
                    title: t('projects.col.actions'),
                    key: 'actions',
                    render: (_: unknown, row: ProjectMemberRow) => {
                      const busy = removePending && removeUserId === row.userId;
                      return (
                        <Button
                          danger
                          size="small"
                          icon={<DeleteOutlined aria-hidden />}
                          loading={busy}
                          disabled={busy}
                          onClick={(event) => {
                            void dangerPopconfirm({
                              title: t('projects.members.removeConfirmTitle', { name: memberName(row) }),
                              description:
                                row.userId === currentUserId
                                  ? t('projects.members.removeConfirmSelf')
                                  : t('projects.members.removeConfirmBody'),
                              okText: t('projects.members.remove'),
                              cancelText: t('common.cancel'),
                              okButtonProps: { loading: busy },
                              event,
                            }).then((confirmed) => {
                              if (confirmed) onRemove(row.userId);
                            });
                          }}
                        >
                          {t('projects.members.remove')}
                        </Button>
                      );
                    },
                  },
                ]
              : []),
  ];
}

export default function MembersDrawer({ project, isAdmin, onClose }: MembersDrawerProps) {
  const { t } = useTranslation();
  // UI-09 第三轮：成员抽屉窄屏满宽（桌面保留 size="large" 的 736px）
  const isMobile = useIsMobile();
  // A11Y-DRAWER-01：抽屉焦点管理（开→聚焦首个可交互元素；关→归还触发按钮）
  const drawerA11y = useDrawerA11y();
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?.id);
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
  // R32：逐行同步锁（Set）防连点——state 批处理挡不住同帧连点；onSettled 释放。
  const removeLockRef = useRef<Set<number>>(new Set());
  const handleRemove = async (userId: number) => {
    if (removeLockRef.current.has(userId)) return;
    removeLockRef.current.add(userId);
    try {
      await removeMutation.mutateAsync(userId);
    } catch {
      // onError 已 toast；吞掉避免 Popconfirm 的 ActionButton 收到未处理 rejection。
    } finally {
      removeLockRef.current.delete(userId);
    }
  };
  const updateMutation = useMutation({
    mutationFn: (dto: { userId: number; role: ProjectRole }) =>
      projectsApi.updateMember(project!.id, dto.userId, dto.role),
    onSuccess: () => {
      messageApi.success(t('projects.members.roleOk'));
      invalidate();
    },
    onError: (e) => messageApi.error(getErrMsg(e)),
  });
  const updateLockRef = useRef<Set<number>>(new Set());
  const handleRoleChange = (userId: number, role: ProjectRole) => {
    if (updateLockRef.current.has(userId)) return;
    updateLockRef.current.add(userId);
    updateMutation.mutate({ userId, role }, {
      onSettled: () => { updateLockRef.current.delete(userId); },
    });
  };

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
          columns={memberColumns({
            t, isAdmin, currentUserId,
            removePending: removeMutation.isPending,
            removeUserId: removeMutation.variables,
            updatePending: updateMutation.isPending,
            updateUserId: updateMutation.variables?.userId,
            onRemove: handleRemove,
            onRoleChange: handleRoleChange,
          })}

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
              options={ROLE_OPTIONS.map((r) => ({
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
