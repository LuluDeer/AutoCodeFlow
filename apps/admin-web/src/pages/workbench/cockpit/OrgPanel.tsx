import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button, Empty, Input, Select, Space, Tag, Tree, Typography, theme,
} from 'antd';
import type { TreeDataNode, TreeProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getEmployeeOrgTree, type EmployeeOrgTreeNode } from '../../../api/employees';
import { useRaceGuard } from '../../../utils/raceGuard';
import PanelFrame from './PanelFrame';
import { orgGradeLabel, orgStatusColor, orgStatusLabel } from './utils';

const { Text } = Typography;
const STORAGE_KEY = 'workbench.cockpit.org.expanded';
const GRADE_OPTIONS = ['all', 'L1', 'L2'];
const STATUS_OPTIONS = ['all', 'draft', 'published', 'archived'];

function readExpandedKeys(): string[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

export interface OrgPanelProps {
  grade: string;
  status: string;
  query: string;
  refreshKey: number;
  onGradeChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  onQueryChange: (value: string) => void;
}

/** 组织树只读面板：默认展开 2 层，客户端过滤，不拖拽。 */
export default function OrgPanel({
  grade, status, query, refreshKey, onGradeChange, onStatusChange, onQueryChange,
}: OrgPanelProps) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { token } = theme.useToken();
  const guard = useRaceGuard();

  const [nodes, setNodes] = useState<EmployeeOrgTreeNode[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(() => readExpandedKeys());

  const load = useCallback(async () => {
    const seq = guard.next();
    setLoading(true);
    try {
      const tree = await getEmployeeOrgTree();
      if (!guard.isLatest(seq)) return;
      setNodes(tree.nodes ?? []);
      setExpandedKeys((prev) => {
        const firstLevel = new Set(
          (tree.nodes ?? []).filter((node) => !node.managerId).map((node) => node.id),
        );
        const secondLevel = new Set(
          (tree.nodes ?? []).filter((node) => node.managerId && firstLevel.has(node.managerId)).map((node) => node.id),
        );
        const next = [...new Set([...prev, ...firstLevel, ...secondLevel])];
        try { window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* 存储不可用不影响本次树 */ }
        return next;
      });
      setError(null);
      setStale(false);
    } catch (err: unknown) {
      if (!guard.isLatest(seq)) return;
      setStale((nodes?.length ?? 0) > 0);
      setError(err);
    } finally {
      if (guard.isLatest(seq)) setLoading(false);
    }
  }, [guard, nodes?.length]);

  useEffect(() => { void load(); }, [refreshKey, load]);

  const { treeData, visibleCount } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = (nodes ?? []).filter((node) => {
      if (grade !== 'all' && node.grade !== grade) return false;
      if (status !== 'all' && node.status !== status) return false;
      if (!needle) return true;
      return `${node.name} ${node.title ?? ''}`.toLowerCase().includes(needle);
    });
    const byId = new Map((nodes ?? []).map((node) => [node.id, node]));
    const visibleIds = new Set(matched.map((node) => node.id));
    // 命中子节点时保留祖先链，避免节点被筛选后从树中消失。
    for (const node of matched) {
      let manager = node.managerId ? byId.get(node.managerId) : undefined;
      while (manager) {
        visibleIds.add(manager.id);
        manager = manager.managerId ? byId.get(manager.managerId) : undefined;
      }
    }
    const children = new Map<string, EmployeeOrgTreeNode[]>();
    for (const node of nodes ?? []) {
      if (!node.managerId || !visibleIds.has(node.managerId)) continue;
      const siblings = children.get(node.managerId) ?? [];
      siblings.push(node);
      children.set(node.managerId, siblings);
    }
    const visited = new Set<string>();
    const toNode = (node: EmployeeOrgTreeNode): TreeDataNode => {
      visited.add(node.id);
      const kids = (children.get(node.id) ?? [])
        .filter((kid) => !visited.has(kid.id) && visibleIds.has(kid.id))
        .map(toNode);
      return {
        key: node.id,
        title: (
          <Space size={8} wrap data-testid="cockpit-org-node">
            <Text strong>{node.name}</Text>
            {node.title ? <Text type="secondary">{node.title}</Text> : null}
            <Tag>{orgGradeLabel(t, node.grade)}</Tag>
            <Tag color={orgStatusColor(node.status)}>{orgStatusLabel(t, node.status)}</Tag>
            <Text type="secondary">
              {t('workbench.cockpit.org.directReports', { count: node.directReportCount })}
            </Text>
          </Space>
        ),
        children: kids.length > 0 ? kids : undefined,
      };
    };
    const roots = (nodes ?? []).filter((node) => !node.managerId || !byId.has(node.managerId));
    const treeData = roots
      .filter((node) => visibleIds.has(node.id))
      .map(toNode);
    return { treeData, visibleCount: matched.length };
  }, [grade, nodes, query, status, t]);

  const onExpand: TreeProps['onExpand'] = (keys) => {
    const next = keys.map(String);
    setExpandedKeys(next);
    try { window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* 同上 */ }
  };

  const refreshLabel = (
    <Space size={8} wrap style={{ width: '100%' }}>
      <Select
        style={{ minWidth: 110 }}
        aria-label={t('workbench.cockpit.filter.grade')}
        data-testid="cockpit-org-grade"
        value={grade}
        options={GRADE_OPTIONS.map((value) => ({
          value,
          label: value === 'all' ? t('workbench.filter.all') : orgGradeLabel(t, value),
        }))}
        onChange={onGradeChange}
      />
      <Select
        style={{ minWidth: 130 }}
        aria-label={t('workbench.cockpit.filter.status')}
        data-testid="cockpit-org-status"
        value={status}
        options={STATUS_OPTIONS.map((value) => ({
          value,
          label: value === 'all' ? t('workbench.filter.all') : orgStatusLabel(t, value),
        }))}
        onChange={onStatusChange}
      />
      <Input
        allowClear
        style={{ maxWidth: 220 }}
        placeholder={t('workbench.cockpit.filter.name')}
        aria-label={t('workbench.cockpit.filter.name')}
        data-testid="cockpit-org-name"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <Button
        aria-label={t('workbench.cockpit.refresh')}
        icon={<ReloadOutlined aria-hidden />}
        data-testid="cockpit-org-refresh"
        loading={loading}
        onClick={() => void load()}
      />
    </Space>
  );

  return (
    <div data-testid="cockpit-org">
      <PanelFrame
        testId="cockpit-org-frame"
        error={error}
        staleError={stale}
        loading={loading}
        rows={treeData.length}
        skeletonRows={6}
        onRetry={() => void load()}
        onDismissStale={() => setStale(false)}
        refreshLabel={refreshLabel}
      >
        {treeData.length === 0 ? (
          <div style={{ padding: token.padding }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={visibleCount === 0 && nodes && nodes.length > 0
                ? t('workbench.cockpit.empty.filtered')
                : t('workbench.cockpit.org.empty')}
            >
              <Space wrap>
                <Button onClick={() => { onGradeChange('all'); onStatusChange('all'); onQueryChange(''); }}>
                  {t('workbench.session.clearFilters')}
                </Button>
                <Button onClick={() => nav('/employees')}>
                  {t('workbench.cockpit.action.employeeList')}
                </Button>
              </Space>
            </Empty>
          </div>
        ) : (
          <Tree
            data-testid="cockpit-org-tree"
            treeData={treeData}
            expandedKeys={expandedKeys}
            onExpand={onExpand}
            showLine
            draggable={false}
            onSelect={(keys) => {
              const id = String(keys[0] ?? '');
              if (id) nav(`/employees/${encodeURIComponent(id)}`);
            }}
          />
        )}
      </PanelFrame>
    </div>
  );
}
