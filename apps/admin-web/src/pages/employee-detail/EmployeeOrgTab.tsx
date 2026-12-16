/**
 * 员工详情 · 组织（P3-A 只读视图）。
 *
 * 数据源：
 *   - `GET /api/employees/org-tree`：全量组织树（扁平节点 + roots）；
 *   - `GET /api/employees/:id/reports`：当前员工的直接下级。
 *
 * 结构：主管卡片 + 直接下级 Table + 全量组织树（antd Tree）。
 * 只读：不提供拖拽 / 内联编辑 / 新建关系；点击树节点跳转既有员工详情页。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Empty, Space, Table, Tag, Tree, Typography } from 'antd';
import type { TableProps, TreeDataNode } from 'antd';
import type { TFunction } from 'i18next';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  getEmployeeOrgTree,
  getEmployeeReports,
  type EmployeeOrgTree,
  type EmployeeOrgTreeNode,
  type EmployeeSummary,
} from '../../api/employees';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import { useRaceGuard } from '../../utils/raceGuard';
import '../../i18n';

const { Text } = Typography;

/** 级别 Tag 颜色：L2 主管用蓝色强调，L1 执行保持默认灰。 */
const GRADE_TONES: Record<EmployeeOrgTreeNode['grade'], string> = {
  L1: 'default',
  L2: 'blue',
};

/** 员工状态色复用既有列表口径（draft 默认 / published 绿 / archived 默认）。 */
const ORG_STATUS_TONES: Record<string, string> = {
  draft: 'default',
  published: 'green',
  archived: 'default',
};

/** 级别文案：逐分支字面量 t()，避免动态键（i18n 守卫静态可判）。 */
function orgGradeLabel(
  t: TFunction,
  grade: EmployeeOrgTreeNode['grade'],
): string {
  return grade === 'L2'
    ? t('empDetail.org.grade.L2')
    : t('empDetail.org.grade.L1');
}

/** 员工状态文案：逐分支字面量 t()。 */
function orgStatusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'draft':
      return t('empDetail.org.status.draft');
    case 'published':
      return t('empDetail.org.status.published');
    case 'archived':
      return t('empDetail.org.status.archived');
    default:
      return status;
  }
}

/** UUID 短码：首 8 + 末 4，完整值放 Tooltip。 */
function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/** 组织树节点标题：姓名 + 岗位 + 级别 + 状态 + 直接下级数。 */
function OrgNodeTitle({
  node,
  t,
}: {
  node: EmployeeOrgTreeNode;
  t: TFunction;
}) {
  return (
    <Space size={4} wrap data-testid="org-tree-node">
      <Text strong>{node.name}</Text>
      {node.title ? <Text type="secondary">{node.title}</Text> : null}
      <Tag color={GRADE_TONES[node.grade]}>{orgGradeLabel(t, node.grade)}</Tag>
      <Tag color={ORG_STATUS_TONES[node.status] ?? 'default'}>
        {orgStatusLabel(t, node.status)}
      </Tag>
      <Text type="secondary">
        {t('empDetail.org.nodeDirectReports', { count: node.directReportCount })}
      </Text>
    </Space>
  );
}

/**
 * 扁平节点 → antd TreeData：按 managerId 建父子关系，仅从 roots 出发，
 * 脏数据中的孤立/成环节点不会造成递归死循环。
 */
function buildTreeData(tree: EmployeeOrgTree, t: TFunction): TreeDataNode[] {
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  const children = new Map<string, EmployeeOrgTreeNode[]>();
  for (const node of tree.nodes) {
    if (!node.managerId || !byId.has(node.managerId)) continue;
    const siblings = children.get(node.managerId) ?? [];
    siblings.push(node);
    children.set(node.managerId, siblings);
  }

  const visited = new Set<string>();
  const toTreeData = (node: EmployeeOrgTreeNode): TreeDataNode => {
    visited.add(node.id);
    const kids = (children.get(node.id) ?? []).filter((kid) => !visited.has(kid.id));
    return {
      key: node.id,
      title: <OrgNodeTitle node={node} t={t} />,
      children: kids.map(toTreeData),
    };
  };

  return tree.roots
    .map((id) => byId.get(id))
    .filter((node): node is EmployeeOrgTreeNode => node !== undefined)
    .map(toTreeData);
}

export interface EmployeeOrgTabProps {
  /** 员工详情路由参数；用于直接下级查询与树节点高亮判断。 */
  employeeId: string;
  /**
   * 当前员工的主管 id：
   *   - `undefined` = 员工本体尚未加载（未知，不伪造「无主管」）；
   *   - `null` = 明确无主管。
   */
  managerId?: string | null;
}

/**
 * 组织面板：独立加载组织树与直接下级（Promise.all 一次进入 ready/error），
 * `EmployeeDetailPage` 只负责传 employeeId / managerId，不在此页根组件发请求。
 */
export default function EmployeeOrgTab({
  employeeId,
  managerId,
}: EmployeeOrgTabProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const raceGuard = useRaceGuard();

  const [tree, setTree] = useState<EmployeeOrgTree | null>(null);
  const [reports, setReports] = useState<EmployeeSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const [treeResult, reportsResult] = await Promise.all([
        getEmployeeOrgTree(),
        getEmployeeReports(employeeId),
      ]);
      if (!raceGuard.isLatest(seq)) return;
      setTree(treeResult);
      setReports(reportsResult ?? []);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  const nodeById = useMemo(
    () => new Map((tree?.nodes ?? []).map((node) => [node.id, node])),
    [tree],
  );
  const treeData = useMemo(
    () => (tree ? buildTreeData(tree, t) : []),
    [tree, t],
  );

  if (loadError !== null) {
    return (
      <StateError
        error={loadError}
        title={t('empDetail.org.loadFail')}
        onRetry={() => void load()}
      />
    );
  }

  if (tree === null || reports === null) {
    return <PageSkeleton variant="table" rows={6} />;
  }

  const supervisor = managerId ? nodeById.get(managerId) : undefined;

  const columns: TableProps<EmployeeSummary>['columns'] = [
    {
      title: t('empDetail.org.col.name'),
      dataIndex: 'name',
      key: 'name',
      width: 180,
      render: (value: string) => (
        <Text strong data-testid="org-report-name">
          {value}
        </Text>
      ),
    },
    {
      title: t('empDetail.org.col.title'),
      dataIndex: 'title',
      key: 'title',
      width: 180,
      render: (value: string | null | undefined) =>
        value ? value : <Text type="secondary">—</Text>,
    },
    {
      title: t('empDetail.org.col.grade'),
      dataIndex: 'grade',
      key: 'grade',
      width: 120,
      render: (value: EmployeeOrgTreeNode['grade']) => (
        <Tag color={GRADE_TONES[value]}>{orgGradeLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('empDetail.org.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (value: string) => (
        <Tag color={ORG_STATUS_TONES[value] ?? 'default'}>
          {orgStatusLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.org.col.directReportCount'),
      key: 'directReportCount',
      width: 120,
      render: (_: unknown, row: EmployeeSummary) =>
        nodeById.get(row.id)?.directReportCount ?? 0,
    },
  ];

  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-org">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Text type="secondary">{t('empDetail.org.desc')}</Text>
        <Button
          icon={<ReloadOutlined aria-hidden />}
          size="small"
          data-testid="org-refresh"
          loading={loading}
          onClick={() => void load()}
        >
          {t('empDetail.org.refresh')}
        </Button>
      </div>

      <Card
        size="small"
        title={t('empDetail.org.supervisor')}
        data-testid="org-supervisor-card"
      >
        {managerId === undefined ? (
          <Text type="secondary">—</Text>
        ) : managerId === null ? (
          <Text type="secondary" data-testid="org-no-supervisor">
            {t('empDetail.org.noSupervisor')}
          </Text>
        ) : supervisor ? (
          <Space size={8} wrap data-testid="org-supervisor">
            <Text strong>{supervisor.name}</Text>
            {supervisor.title ? (
              <Text type="secondary">{supervisor.title}</Text>
            ) : null}
            <Tag color={GRADE_TONES[supervisor.grade]}>
              {orgGradeLabel(t, supervisor.grade)}
            </Tag>
            <Tag color={ORG_STATUS_TONES[supervisor.status] ?? 'default'}>
              {orgStatusLabel(t, supervisor.status)}
            </Tag>
          </Space>
        ) : (
          <Text type="secondary">{shortId(managerId)}</Text>
        )}
      </Card>

      <Card variant="borderless" title={t('empDetail.org.directReports')}>
        {reports.length === 0 ? (
          <div data-testid="org-reports-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('empDetail.org.emptyReports')}
            />
          </div>
        ) : (
          <Table<EmployeeSummary>
            rowKey="id"
            size="middle"
            dataSource={reports}
            columns={columns}
            pagination={false}
            scroll={{ x: 720 }}
            data-testid="org-reports-table"
          />
        )}
      </Card>

      <Card variant="borderless" title={t('empDetail.org.tree')}>
        {treeData.length === 0 ? (
          <div data-testid="org-tree-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('empDetail.org.empty')}
            >
              <Button size="small" onClick={() => void load()}>
                {t('empDetail.org.refresh')}
              </Button>
            </Empty>
          </div>
        ) : (
          <Tree
            data-testid="org-tree"
            treeData={treeData}
            defaultExpandedKeys={tree.roots}
            showLine
            onSelect={(keys) => {
              const next = String(keys[0] ?? '');
              if (next && next !== employeeId) {
                nav(`/employees/${encodeURIComponent(next)}`);
              }
            }}
          />
        )}
      </Card>
    </div>
  );
}
