/**
 * 企业级维护窗口与发布冻结日历页面（对接 `/api/maintenance-windows` 全部 9 个接口）。
 *
 * 页面结构：
 *  1. Live Status Strip（`GET /maintenance-windows/active`）：实时脉冲状态胶囊 + 预计解除时刻；
 *  2. Tab 1：可视化冻结日历与定时任务碰撞时间轴（`GET /maintenance-windows/calendar`）；
 *  3. Tab 2：维护窗口规则管理表（列表筛选 + 启停 Switch + 编辑 + 删除 + 影响预估抽屉）；
 *  4. 新建/编辑弹窗内置保存前干跑冲突预演（`POST /maintenance-windows/conflict-preview`）。
 */
import './maintenance-windows.css';
import { useCallback, useMemo, useState } from 'react';
import { Button, Space, Tabs, Tag } from 'antd';
import {
  CalendarOutlined,
  PlusOutlined,
  ReloadOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import FreezeCalendarTab from './FreezeCalendarTab';
import ImpactPreviewDrawer from './ImpactPreviewDrawer';
import LiveStatusStrip from './LiveStatusStrip';
import WindowFormModal from './WindowFormModal';
import WindowsManagementTab from './WindowsManagementTab';
import type { MaintenanceWindowItem } from './types';
import {
  DEFAULT_WINDOWS_FILTERS,
  useMaintenanceWindowsData,
} from './useMaintenanceWindowsData';

export function MaintenanceWindowsPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [activeTab, setActiveTab] = useState<'calendar' | 'windows'>('calendar');
  const [formOpen, setFormOpen] = useState(false);
  const [editingWindow, setEditingWindow] =
    useState<MaintenanceWindowItem | null>(null);
  const [impactWindowId, setImpactWindowId] = useState<string | null>(null);
  const [impactInitialWindow, setImpactInitialWindow] =
    useState<MaintenanceWindowItem | null>(null);

  const data = useMaintenanceWindowsData(bi);

  const handleInspectImpactById = useCallback(
    (windowId: string) => {
      const matched = data.items.find((w) => w.id === windowId) ?? null;
      setImpactInitialWindow(matched);
      setImpactWindowId(windowId);
    },
    [data.items],
  );

  const handleOpenImpact = useCallback((item: MaintenanceWindowItem) => {
    setImpactInitialWindow(item);
    setImpactWindowId(item.id);
  }, []);

  const handleOpenCreate = useCallback(() => {
    setEditingWindow(null);
    setFormOpen(true);
  }, []);

  const handleOpenEdit = useCallback((item: MaintenanceWindowItem) => {
    setEditingWindow(item);
    setFormOpen(true);
  }, []);

  const tabItems = useMemo(
    () => [
      {
        key: 'calendar',
        label: (
          <Space size={6}>
            <CalendarOutlined />
            <span>{bi('冻结日历与碰撞时间轴', 'Freeze Calendar & Collisions')}</span>
            {(data.calendarData?.summary.collidingTaskCount ?? 0) > 0 && (
              <Tag color="volcano" style={{ margin: 0 }}>
                {data.calendarData?.summary.collidingTaskCount}
              </Tag>
            )}
          </Space>
        ),
        children: (
          <FreezeCalendarTab
            calendar={data.calendarData}
            loading={data.calendarLoading}
            error={data.calendarError}
            rangeDays={data.rangeDays}
            onRangeDaysChange={data.setRangeDays}
            projectId={data.calendarProjectId}
            onProjectIdChange={data.setCalendarProjectId}
            includeDisabled={data.includeDisabled}
            onIncludeDisabledChange={data.setIncludeDisabled}
            onRefresh={() => void data.loadCalendar()}
            onInspectImpactById={handleInspectImpactById}
            projects={data.projects}
            projectsMap={data.projectsMap}
            bi={bi}
          />
        ),
      },
      {
        key: 'windows',
        label: (
          <Space size={6}>
            <UnorderedListOutlined />
            <span>{bi('维护窗口规则管理', 'Maintenance Windows')}</span>
            <Tag style={{ margin: 0 }}>{data.total}</Tag>
          </Space>
        ),
        children: (
          <WindowsManagementTab
            items={data.items}
            total={data.total}
            loading={data.listLoading}
            error={data.listError}
            filters={data.filters}
            onFiltersChange={(patch) =>
              data.setFilters((prev) => ({ ...prev, ...patch }))
            }
            onResetFilters={() => data.setFilters(DEFAULT_WINDOWS_FILTERS)}
            onRefresh={() => void data.loadWindows()}
            onCreate={handleOpenCreate}
            onEdit={handleOpenEdit}
            onDelete={data.handleDeleteWindow}
            onToggleEnabled={data.handleToggleEnabled}
            onOpenImpact={handleOpenImpact}
            projects={data.projects}
            projectsMap={data.projectsMap}
            isAdmin={isAdmin}
            bi={bi}
          />
        ),
      },
    ],
    [
      bi,
      data,
      handleInspectImpactById,
      handleOpenCreate,
      handleOpenEdit,
      handleOpenImpact,
      isAdmin,
    ],
  );

  return (
    <PageCanvas testId="maintenance-windows-page">
      <PageHeader
        title={bi(
          '维护窗口与发布冻结日历',
          'Maintenance Windows & Freeze Calendar',
        )}
        description={bi(
          '统一规划全局及项目级变更冻结窗口，实时感知生效策略，并在落库前干跑预演与 Cron / FixedRate 定时任务的碰撞影响。',
          'Plan global and project-scoped change freeze windows, monitor live enforcement posture, and dry-run scheduled task collisions before saving.',
        )}
        extra={
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={
                data.activeLoading || data.calendarLoading || data.listLoading
              }
              onClick={data.refreshAll}
            >
              {bi('全部刷新', 'Refresh All')}
            </Button>
            {isAdmin && (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={handleOpenCreate}
                data-testid="mw-header-create-btn"
              >
                {bi('新建维护窗口', 'New Maintenance Window')}
              </Button>
            )}
          </Space>
        }
      />

      <LiveStatusStrip
        evaluation={data.activeEval}
        loading={data.activeLoading}
        error={data.activeError}
        onRefresh={() => void data.loadActiveStatus()}
        bi={bi}
      />

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'calendar' | 'windows')}
        items={tabItems}
      />

      <WindowFormModal
        open={formOpen}
        editing={editingWindow}
        projects={data.projects}
        projectsMap={data.projectsMap}
        onClose={() => setFormOpen(false)}
        onSaved={data.refreshAll}
        bi={bi}
      />

      <ImpactPreviewDrawer
        open={impactWindowId !== null}
        windowId={impactWindowId}
        initialWindow={impactInitialWindow}
        onClose={() => {
          setImpactWindowId(null);
          setImpactInitialWindow(null);
        }}
        projectsMap={data.projectsMap}
        bi={bi}
      />
    </PageCanvas>
  );
}

export default MaintenanceWindowsPage;
