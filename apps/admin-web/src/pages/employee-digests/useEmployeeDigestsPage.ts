/**
 * R40-W2：页面级状态与数据编排 Hook。
 * 汇总 / 订阅两个 Tab 的列表加载、筛选、分页、手动生成、订阅增删改与详情抽屉
 * 状态全部收口在这里，组件本体只做 JSX 编排，避免页面函数体继续膨胀。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  AccessibleEmployee,
  Digest,
  DigestListParams,
  DigestPeriodType,
  Subscription,
} from './types';
import { employeeDigestsApi } from './api';
import { showApiError } from '../../utils/error';
import { message as toast } from '../../utils/toast';
import type { DigestListState } from './DigestListPanel';

export interface DigestFormValues {
  employeeId: string;
  periodType: DigestPeriodType;
  periodLabel?: string;
}

export interface SubFormValues {
  employeeId: string;
  periodType: DigestPeriodType;
  time: import('dayjs').Dayjs | null;
  weekday: number;
  notifyEnabled: boolean;
  enabled: boolean;
}

const DEFAULT_PAGE_SIZE = 20;

export function useEmployeeDigestsPage() {
  const { t } = useTranslation();

  const [activeTab, setActiveTab] = useState<'digests' | 'subscriptions'>(
    'digests',
  );

  const [employees, setEmployees] = useState<AccessibleEmployee[]>([]);
  const [list, setList] = useState<DigestListState>({ status: 'loading' });
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [periodFilter, setPeriodFilter] = useState<DigestPeriodType | ''>('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(DEFAULT_PAGE_SIZE);

  const [detail, setDetail] = useState<Digest | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [savingGenerate, setSavingGenerate] = useState(false);

  const [subs, setSubs] = useState<Subscription[]>([]);
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsError, setSubsError] = useState<string | null>(null);

  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<Subscription | null>(null);
  const [savingSub, setSavingSub] = useState(false);

  const employeeName = useMemo(() => {
    const map = new Map(employees.map((e) => [e.id, e.name]));
    return (id: string) => map.get(id) ?? id;
  }, [employees]);

  const loadEmployees = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await employeeDigestsApi.listAccessibleEmployees(signal);
      setEmployees(data);
    } catch (err) {
      showApiError(err);
    }
  }, []);

  const loadDigests = useCallback(
    async (targetPage: number, signal?: AbortSignal) => {
      setList({ status: 'loading' });
      const params: DigestListParams = {
        employeeId: employeeFilter || undefined,
        periodType: periodFilter || undefined,
        page: targetPage,
        pageSize,
      };
      try {
        const result = await employeeDigestsApi.list(params, signal);
        setList({ status: 'ready', items: result.data, total: result.total });
      } catch (err) {
        setList({
          status: 'error',
          message: t('employeeDigests.state.loadFailed'),
        });
        showApiError(err);
      }
    },
    [employeeFilter, periodFilter, pageSize, t],
  );

  const loadSubs = useCallback(
    async (signal?: AbortSignal) => {
      setSubsLoading(true);
      setSubsError(null);
      try {
        const result = await employeeDigestsApi.listSubscriptions(signal);
        setSubs(result.data);
      } catch (err) {
        setSubsError(t('employeeDigests.state.loadFailed'));
        showApiError(err);
      } finally {
        setSubsLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadEmployees(controller.signal);
    return () => controller.abort();
  }, [loadEmployees]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDigests(page, controller.signal);
    return () => controller.abort();
  }, [loadDigests, page]);

  useEffect(() => {
    if (activeTab !== 'subscriptions') return;
    const controller = new AbortController();
    void loadSubs(controller.signal);
    return () => controller.abort();
  }, [activeTab, loadSubs]);

  const openDetail = useCallback(async (id: string) => {
    try {
      const row = await employeeDigestsApi.get(id);
      setDetail(row);
      setDetailOpen(true);
    } catch (err) {
      showApiError(err);
    }
  }, []);

  // ── 手动生成 ──────────────────────────────────────────────────────────────

  const handleGenerate = useCallback(
    async (values: DigestFormValues) => {
      setSavingGenerate(true);
      try {
        const row = await employeeDigestsApi.generate({
          employeeId: values.employeeId,
          periodType: values.periodType,
          periodLabel: values.periodLabel || undefined,
        });
        setGenerateOpen(false);
        toast.success(t('employeeDigests.generate.success'));
        await loadDigests(page);
        setDetail(row);
        setDetailOpen(true);
      } catch (err) {
        showApiError(err);
      } finally {
        setSavingGenerate(false);
      }
    },
    [loadDigests, page, t],
  );

  // ── 订阅计划 ──────────────────────────────────────────────────────────────

  const openSubModal = useCallback((sub: Subscription | null) => {
    setEditingSub(sub);
    setSubModalOpen(true);
  }, []);

  const handleSaveSub = useCallback(
    async (values: SubFormValues) => {
      setSavingSub(true);
      try {
        const hour =
          values.time?.hour() ?? (values.periodType === 'weekly' ? 17 : 18);
        const minute = values.time?.minute() ?? 0;
        const body = {
          employeeId: values.employeeId,
          periodType: values.periodType,
          hour,
          minute,
          weekday: values.weekday,
          notifyEnabled: values.notifyEnabled,
          enabled: values.enabled,
        };
        if (editingSub) {
          await employeeDigestsApi.updateSubscription(editingSub.id, body);
        } else {
          await employeeDigestsApi.createSubscription(body);
        }
        setSubModalOpen(false);
        setEditingSub(null);
        toast.success(t('employeeDigests.subscription.saved'));
        await loadSubs();
      } catch (err) {
        showApiError(err);
      } finally {
        setSavingSub(false);
      }
    },
    [editingSub, loadSubs, t],
  );

  const toggleSubEnabled = useCallback(
    async (sub: Subscription, next: boolean) => {
      try {
        await employeeDigestsApi.updateSubscription(sub.id, { enabled: next });
        await loadSubs();
      } catch (err) {
        showApiError(err);
      }
    },
    [loadSubs],
  );

  const toggleSubNotify = useCallback(
    async (sub: Subscription, next: boolean) => {
      try {
        await employeeDigestsApi.updateSubscription(sub.id, {
          notifyEnabled: next,
        });
        await loadSubs();
      } catch (err) {
        showApiError(err);
      }
    },
    [loadSubs],
  );

  const removeSub = useCallback(
    async (sub: Subscription) => {
      try {
        await employeeDigestsApi.removeSubscription(sub.id);
        toast.success(t('employeeDigests.subscription.deleted'));
        await loadSubs();
      } catch (err) {
        showApiError(err);
      }
    },
    [loadSubs, t],
  );

  const copyMarkdown = useCallback(async () => {
    if (!detail?.contentMarkdown) return;
    try {
      await navigator.clipboard.writeText(detail.contentMarkdown);
      toast.success(t('employeeDigests.action.copySuccess'));
    } catch {
      toast.error(t('employeeDigests.action.copyFail'));
    }
  }, [detail, t]);

  const downloadMarkdown = useCallback(() => {
    if (!detail?.contentMarkdown) return;
    const blob = new Blob([detail.contentMarkdown], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.periodLabel}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }, [detail]);

  const setEmployeeFilterAndReset = useCallback((id: string) => {
    setEmployeeFilter(id);
    setPage(1);
  }, []);

  const setPeriodFilterAndReset = useCallback((type: DigestPeriodType | '') => {
    setPeriodFilter(type);
    setPage(1);
  }, []);

  return {
    // 汇总列表
    employees,
    list,
    employeeFilter,
    periodFilter,
    page,
    pageSize,
    onEmployeeFilter: setEmployeeFilterAndReset,
    onPeriodFilter: setPeriodFilterAndReset,
    onReloadDigests: () => loadDigests(page),
    onPageChange: (next: number) => setPage(next),
    onGenerate: () => setGenerateOpen(true),
    onOpenDetail: openDetail,
    // 详情抽屉
    detail,
    detailOpen,
    onCloseDetail: () => setDetailOpen(false),
    onCopy: copyMarkdown,
    onDownload: downloadMarkdown,
    // 手动生成 Modal
    generateOpen,
    savingGenerate,
    onCloseGenerate: () => setGenerateOpen(false),
    onSubmitGenerate: handleGenerate,
    // 订阅列表
    subs,
    subsLoading,
    subsError,
    employeeName,
    onRetrySubs: () => loadSubs(),
    // 订阅 Modal
    subModalOpen,
    editingSub,
    savingSub,
    onOpenSubModal: openSubModal,
    onCloseSubModal: () => {
      setSubModalOpen(false);
      setEditingSub(null);
    },
    onSubmitSub: handleSaveSub,
    onToggleNotify: toggleSubNotify,
    onToggleEnabled: toggleSubEnabled,
    onRemoveSub: removeSub,
    // Tabs
    activeTab,
    onActiveTabChange: (key: string) =>
      setActiveTab(key as 'digests' | 'subscriptions'),
  };
}
