/**
 * 维护窗口页面数据加载与写操作编排 Hook（隔离三路 AbortController 拉取与并发刷新逻辑）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  deleteMaintenanceWindow,
  getActiveMaintenanceWindow,
  getMaintenanceCalendar,
  listMaintenanceWindows,
  updateMaintenanceWindow,
  type CalendarRangePresetDays,
} from '../../api/maintenanceWindows';
import { projectsApi } from '../../api/projects';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { WindowsTableFilters } from './WindowsManagementTab';
import type {
  ActiveWindowEvaluation,
  BiFn,
  MaintenanceCalendarResponse,
  MaintenanceWindowItem,
  ProjectSelectOption,
} from './types';

const MS_PER_DAY = 86_400_000;

export const DEFAULT_WINDOWS_FILTERS: WindowsTableFilters = {
  search: '',
  mode: undefined,
  scheduleType: undefined,
  enabled: undefined,
  projectId: undefined,
  page: 1,
  pageSize: 50,
};

export function useMaintenanceWindowsData(bi: BiFn) {
  const [projects, setProjects] = useState<ProjectSelectOption[]>([]);

  const [activeEval, setActiveEval] = useState<ActiveWindowEvaluation | null>(
    null,
  );
  const [activeLoading, setActiveLoading] = useState(false);
  const [activeError, setActiveError] = useState<unknown>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  const [rangeDays, setRangeDays] = useState<CalendarRangePresetDays>(14);
  const [calendarProjectId, setCalendarProjectId] = useState<
    string | undefined
  >(undefined);
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [calendarData, setCalendarData] =
    useState<MaintenanceCalendarResponse | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState<unknown>(null);
  const calendarAbortRef = useRef<AbortController | null>(null);

  const [filters, setFilters] = useState<WindowsTableFilters>(
    DEFAULT_WINDOWS_FILTERS,
  );
  const [items, setItems] = useState<MaintenanceWindowItem[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const listAbortRef = useRef<AbortController | null>(null);

  const projectsMap = useMemo(() => {
    const map = new Map<string, ProjectSelectOption>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  useEffect(() => {
    const ctrl = new AbortController();
    projectsApi
      .list(ctrl.signal)
      .then((rows) => {
        if (!ctrl.signal.aborted && Array.isArray(rows)) {
          setProjects(rows.map((r) => ({ id: r.id, name: r.name })));
        }
      })
      .catch(() => {
        /* 静默降级为 UUID 展示 */
      });
    return () => ctrl.abort();
  }, []);

  const loadActiveStatus = useCallback(async () => {
    activeAbortRef.current?.abort();
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setActiveLoading(true);
    setActiveError(null);
    try {
      const res = await getActiveMaintenanceWindow(
        { projectId: calendarProjectId },
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) setActiveEval(res);
    } catch (err: unknown) {
      if (!ctrl.signal.aborted) setActiveError(err);
    } finally {
      if (!ctrl.signal.aborted) setActiveLoading(false);
    }
  }, [calendarProjectId]);

  const loadCalendar = useCallback(async () => {
    calendarAbortRef.current?.abort();
    const ctrl = new AbortController();
    calendarAbortRef.current = ctrl;
    setCalendarLoading(true);
    setCalendarError(null);
    const now = Date.now();
    try {
      const res = await getMaintenanceCalendar(
        {
          start: new Date(now).toISOString(),
          end: new Date(now + rangeDays * MS_PER_DAY).toISOString(),
          projectId: calendarProjectId,
          includeDisabled,
        },
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) setCalendarData(res);
    } catch (err: unknown) {
      if (!ctrl.signal.aborted) setCalendarError(err);
    } finally {
      if (!ctrl.signal.aborted) setCalendarLoading(false);
    }
  }, [rangeDays, calendarProjectId, includeDisabled]);

  const loadWindows = useCallback(async () => {
    listAbortRef.current?.abort();
    const ctrl = new AbortController();
    listAbortRef.current = ctrl;
    setListLoading(true);
    setListError(null);
    try {
      const res = await listMaintenanceWindows(
        {
          projectId: filters.projectId,
          mode: filters.mode,
          scheduleType: filters.scheduleType,
          enabled: filters.enabled,
          search: filters.search,
          page: filters.page,
          pageSize: filters.pageSize,
        },
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) {
        setItems(res.items);
        setTotal(res.total);
      }
    } catch (err: unknown) {
      if (!ctrl.signal.aborted) setListError(err);
    } finally {
      if (!ctrl.signal.aborted) setListLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void loadActiveStatus();
    return () => activeAbortRef.current?.abort();
  }, [loadActiveStatus]);

  useEffect(() => {
    void loadCalendar();
    return () => calendarAbortRef.current?.abort();
  }, [loadCalendar]);

  useEffect(() => {
    void loadWindows();
    return () => listAbortRef.current?.abort();
  }, [loadWindows]);

  const refreshAll = useCallback(() => {
    void loadActiveStatus();
    void loadCalendar();
    void loadWindows();
  }, [loadActiveStatus, loadCalendar, loadWindows]);

  const handleToggleEnabled = useCallback(
    async (item: MaintenanceWindowItem, nextEnabled: boolean) => {
      try {
        await updateMaintenanceWindow(item.id, { enabled: nextEnabled });
        message.success(
          nextEnabled
            ? bi(`已启用「${item.name}」`, `Enabled "${item.name}"`)
            : bi(`已停用「${item.name}」`, `Disabled "${item.name}"`),
        );
        refreshAll();
      } catch (err: unknown) {
        showApiError(err);
        void loadWindows();
      }
    },
    [bi, loadWindows, refreshAll],
  );

  const handleDeleteWindow = useCallback(
    async (item: MaintenanceWindowItem) => {
      try {
        await deleteMaintenanceWindow(item.id);
        message.success(
          bi(`已删除维护窗口「${item.name}」`, `Deleted "${item.name}"`),
        );
        refreshAll();
      } catch (err: unknown) {
        showApiError(err);
      }
    },
    [bi, refreshAll],
  );

  return {
    projects,
    projectsMap,
    activeEval,
    activeLoading,
    activeError,
    loadActiveStatus,
    rangeDays,
    setRangeDays,
    calendarProjectId,
    setCalendarProjectId,
    includeDisabled,
    setIncludeDisabled,
    calendarData,
    calendarLoading,
    calendarError,
    loadCalendar,
    filters,
    setFilters,
    items,
    total,
    listLoading,
    listError,
    loadWindows,
    refreshAll,
    handleToggleEnabled,
    handleDeleteWindow,
  };
}
