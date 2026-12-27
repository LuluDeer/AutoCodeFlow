// ALLOW: Wave 44–58 功能与测试集中本文件（RunPresetsPanel@L39 函数体 321 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * W4-3：运行预设面板（默认导出）。
 *
 * 绑定目标（`targetKind` + `targetId` 传入）时只操作该目标；未传入时面板内
 * 选择 SOP / 任务模板。功能：从目标带出参数模式、保存私有 / 团队预设、团队 /
 * 我的列表、触发真实工单 / 任务并回显新创建标识。
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Select, Space, Spin, Tag, Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { sopsApi } from '../../api/sops';
import { taskTemplatesApi } from '../../api/task-templates';
import { useAuthStore } from '../../store/auth';
import { useRaceGuard } from '../../utils/raceGuard';
import { runPresetsApi } from './api';
import PresetFormModal from './PresetFormModal';
import RunConfirmModal from './RunConfirmModal';
import ScheduleManager from './ScheduleManager';
import { showApiError } from '../../utils/error';
import type { PresetParamSchema, PresetTargetKind, RunPreset, RunPresetRunResult } from './types';

interface RunPresetsPanelProps {
  /** 绑定目标类型（可选；与 targetId 同时传入则锁定目标）。 */
  targetKind?: PresetTargetKind;
  /** 绑定目标主键（可选）。 */
  targetId?: string;
  /** 紧凑模式（预留：嵌入窄卡片时压缩间距）。 */
  compact?: boolean;
}

interface TargetOption {
  label: string;
  value: string;
}

const TARGET_KIND_OPTIONS: PresetTargetKind[] = ['sop', 'task_template'];

export default function RunPresetsPanel({ targetKind, targetId, compact }: RunPresetsPanelProps) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const currentUser = useAuthStore((s) => s.user);
  const targetsGuard = useRaceGuard();
  const listGuard = useRaceGuard();

  const boundKind = targetKind;
  const boundTargetId = targetId;
  const [kind, setKind] = useState<PresetTargetKind>(boundKind ?? 'sop');
  const [selectedTargetId, setSelectedTargetId] = useState<string>(boundTargetId ?? '');
  const [targetOptions, setTargetOptions] = useState<TargetOption[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);

  const [draftSchema, setDraftSchema] = useState<PresetParamSchema[]>([]);
  const [presets, setPresets] = useState<RunPreset[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [activeTab, setActiveTab] = useState<'team' | 'mine'>('team');

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editing, setEditing] = useState<RunPreset | null>(null);
  const [runModalOpen, setRunModalOpen] = useState(false);
  const [running, setRunning] = useState<RunPreset | null>(null);
  const [runResult, setRunResult] = useState<RunPresetRunResult | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [schedulePreset, setSchedulePreset] = useState<RunPreset | null>(null);

  const effectiveTargetKind = boundKind ?? kind;
  const effectiveTargetId = boundTargetId ?? selectedTargetId;

  const loadTargets = useCallback(async () => {
    if (boundKind) return;
    const seq = targetsGuard.next();
    setLoadingTargets(true);
    try {
      if (kind === 'sop') {
        const res = await sopsApi.list({ pageSize: 100 });
        if (!targetsGuard.isLatest(seq)) return;
        setTargetOptions(res.items.map((sop) => ({ label: sop.title, value: sop.id })));
      } else {
        const tpls = await taskTemplatesApi.list();
        if (!targetsGuard.isLatest(seq)) return;
        setTargetOptions(tpls.map((tpl) => ({ label: tpl.name, value: tpl.id })));
      }
    } catch (err) {
      if (!targetsGuard.isLatest(seq)) return;
      showApiError(err);
    } finally {
      if (targetsGuard.isLatest(seq)) {
        setLoadingTargets(false);
      }
    }
  }, [kind, boundKind, targetsGuard]);

  const loadList = useCallback(async () => {
    const seq = listGuard.next();
    setLoadingList(true);
    try {
      const res = await runPresetsApi.list({
        targetKind: effectiveTargetKind,
        targetId: effectiveTargetId || undefined,
      });
      if (!listGuard.isLatest(seq)) return;
      setPresets(res.items);
    } catch (err) {
      if (!listGuard.isLatest(seq)) return;
      showApiError(err);
    } finally {
      if (listGuard.isLatest(seq)) {
        setLoadingList(false);
      }
    }
  }, [effectiveTargetKind, effectiveTargetId, listGuard]);

  useEffect(() => {
    void loadTargets();
  }, [loadTargets]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const rawPresetIdParam = searchParams.get('presetId');
  const deepLinkPresetId = rawPresetIdParam?.trim() ?? '';
  const deepLinkRun =
    searchParams.get('run') === '1' || searchParams.get('run') === 'true';

  useEffect(() => {
    const clearPresetParams = () => {
      setSearchParams(
        (prev) => {
          if (!prev.has('presetId') && !prev.has('run')) return prev;
          const next = new URLSearchParams(prev);
          next.delete('presetId');
          next.delete('run');
          return next;
        },
        { replace: true },
      );
    };

    if (rawPresetIdParam !== null && !deepLinkPresetId) {
      clearPresetParams();
      return;
    }
    if (!deepLinkPresetId) return;

    let cancelled = false;
    runPresetsApi
      .get(encodeURIComponent(deepLinkPresetId))
      .then((preset) => {
        if (cancelled) return;
        if (!boundKind) {
          setKind(preset.targetKind);
        }
        if (!boundTargetId) {
          setSelectedTargetId(preset.targetId);
        }
        setActiveTab(preset.visibility === 'team' ? 'team' : 'mine');
        if (deepLinkRun) {
          setRunning(preset);
          setRunModalOpen(true);
        }
        clearPresetParams();
      })
      .catch((err) => {
        if (cancelled) return;
        showApiError(err);
        clearPresetParams();
      });

    return () => {
      cancelled = true;
    };
  }, [
    rawPresetIdParam,
    deepLinkPresetId,
    deepLinkRun,
    boundKind,
    boundTargetId,
    setSearchParams,
  ]);

  const handleFetchSchema = async () => {
    if (!effectiveTargetId) return;
    try {
      const res = await runPresetsApi.schemaTemplate(effectiveTargetKind, effectiveTargetId);
      setDraftSchema(res.paramsSchema);
      setRunResult(null);
    } catch (err) {
      showApiError(err);
    }
  };

  const openCreateModal = () => {
    setEditing(null);
    setFormModalOpen(true);
  };

  const openEditModal = (preset: RunPreset) => {
    setEditing(preset);
    setFormModalOpen(true);
  };

  const handleDelete = async (preset: RunPreset) => {
    try {
      await runPresetsApi.remove(preset.id);
      await loadList();
    } catch (err) {
      showApiError(err);
    }
  };

  const handleRunConfirm = async (payload: { executorId?: string; name?: string }) => {
    if (!running) return;
    try {
      const result = await runPresetsApi.runById(running.id, payload);
      setRunResult(result);
      await loadList();
    } catch (err) {
      showApiError(err);
    }
  };

  const openSchedule = (preset: RunPreset) => {
    setSchedulePreset(preset);
    setScheduleOpen(true);
  };

  const visiblePresets = presets.filter((preset) =>
    activeTab === 'team' ? preset.visibility === 'team' : preset.ownerUserId === currentUser?.id,
  );

  const targetKindLabel = (preset: RunPreset) =>
    preset.targetKind === 'sop' ? t('runPresets.targetKind.sop') : t('runPresets.targetKind.taskTemplate');

  return (
    <Card title={t('runPresets.panel.title')} size={compact ? 'small' : 'medium'}>
      <Space orientation="vertical" style={{ width: '100%' }}>
        {!boundKind && (
          <Space wrap>
            <Select
              value={kind}
              style={{ width: 160 }}
              onChange={(value: PresetTargetKind) => {
                setKind(value);
                setSelectedTargetId('');
              }}
              options={TARGET_KIND_OPTIONS.map((k) => ({
                label: t(k === 'sop' ? 'runPresets.targetKind.sop' : 'runPresets.targetKind.taskTemplate'),
                value: k,
              }))}
            />
            <Select
              value={selectedTargetId || undefined}
              style={{ width: 280 }}
              loading={loadingTargets}
              placeholder={t('runPresets.target.selectPlaceholder')}
              onChange={(value) => setSelectedTargetId(value ?? '')}
              options={targetOptions}
              allowClear
              showSearch
              optionFilterProp="label"
            />
          </Space>
        )}

        <Space wrap>
          <Button onClick={handleFetchSchema} disabled={!effectiveTargetId}>
            {t('runPresets.panel.fetchSchema')}
          </Button>
          <Button type="primary" onClick={openCreateModal} disabled={!effectiveTargetId}>
            {t('runPresets.panel.savePreset')}
          </Button>
        </Space>

        {runResult && (
          <Alert
            type="success"
            showIcon
            title={t('runPresets.run.success', { id: runResult.id })}
            description={
              runResult.kind === 'task' ? (
                <Link to={`/tasks/${runResult.id}/edit`}>{t('runPresets.run.openTask')}</Link>
              ) : undefined
            }
          />
        )}

        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as 'team' | 'mine')}
          items={[
            { key: 'team', label: t('runPresets.tab.team') },
            { key: 'mine', label: t('runPresets.tab.mine') },
          ]}
        />

        <Spin spinning={loadingList}>
          {visiblePresets.length === 0 ? (
            <Empty description={t('runPresets.list.empty')} />
          ) : (
            <Space orientation="vertical" style={{ width: '100%' }}>
              {visiblePresets.map((preset) => {
                const isOwner = preset.ownerUserId === currentUser?.id;
                return (
                  <Space key={preset.id} wrap align="center">
                    <Tag color={preset.visibility === 'team' ? 'green' : 'default'}>
                      {t(preset.visibility === 'team' ? 'runPresets.visibility.team' : 'runPresets.visibility.private')}
                    </Tag>
                    <strong>{preset.name}</strong>
                    <span>{targetKindLabel(preset)}</span>
                    <Space>
                      <Button size="small" onClick={() => { setRunning(preset); setRunModalOpen(true); }}>
                        {t('runPresets.list.runButton')}
                      </Button>
                      <Button size="small" onClick={() => openSchedule(preset)}>
                        {t('runPresets.list.scheduleButton')}
                      </Button>
                      {isOwner && (
                        <Button size="small" onClick={() => openEditModal(preset)}>
                          {t('runPresets.common.edit')}
                        </Button>
                      )}
                      {isOwner && (
                        <Button size="small" danger onClick={() => handleDelete(preset)}>
                          {t('runPresets.common.delete')}
                        </Button>
                      )}
                    </Space>
                  </Space>
                );
              })}
            </Space>
          )}
        </Spin>
      </Space>

      <PresetFormModal
        open={formModalOpen}
        targetKind={effectiveTargetKind}
        targetId={effectiveTargetId}
        initial={editing}
        draftSchema={draftSchema}
        onClose={() => setFormModalOpen(false)}
        onSubmitted={() => void loadList()}
      />
      <RunConfirmModal
        open={runModalOpen}
        preset={running}
        onClose={() => setRunModalOpen(false)}
        onConfirm={handleRunConfirm}
      />
      <ScheduleManager
        open={scheduleOpen}
        preset={schedulePreset}
        onClose={() => setScheduleOpen(false)}
      />
    </Card>
  );
}
