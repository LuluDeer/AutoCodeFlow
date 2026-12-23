/**
 * D3 我的设备面板：登录账号下关联的执行器列表，带 source 标签、状态标签、
 * 「管理应用」入口（复用 requestTabSwitch，不新增 IPC）、direct 设备「申请关联」。
 */
import React, { useEffect, useRef, useState } from 'react';
import { AppWindow, Link2 } from 'lucide-react';
import { ipcErrorMessage } from '../../ipc-error';
import { getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import { Badge, Button } from '../../ui';
import * as api from '../api';
import type { DeviceView, AcfBindingStatusToken } from '../types';
import {
  bindingRequestToken,
  createDeviceTexts,
  deviceSourceToken,
  executorStatusToken,
  toMyDeviceViews,
} from '../view-model';
import { EmptyState, ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

const dt = createDeviceTexts(getRendererLocale());

export interface DevicePanelProps {
  items: DeviceView[];
  loading: boolean;
  error: string | null;
  rowBusy: string | null;
  rowErrors: Record<string, string | null>;
  onRefresh: () => void;
  onRequestBinding: (item: DeviceView) => void;
  onRetryRow: (key: string) => void;
}

function sourceLabel(source: DeviceView['source']): string {
  return dt(`device.source.${deviceSourceToken(source)}`);
}

function bindingLabel(status: AcfBindingStatusToken): string {
  return dt(`device.binding.${status}`);
}

/** 只有 direct 来源才给「申请关联」入口；已有 approval 的按阶段显示标签。 */
function bindingControl(
  item: DeviceView,
  busy: boolean,
  anyBusy: boolean,
  onRequestBinding: (item: DeviceView) => void,
): React.JSX.Element | null {
  if (item.source !== 'direct') return null;
  if (item.bindingStatus === 'granted') {
    return <Badge tone="success" size="sm">{bindingLabel('granted')}</Badge>;
  }
  if (item.bindingStatus === 'pending') {
    return <Badge tone="warning" size="sm">{bindingLabel('pending')}</Badge>;
  }
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs"
      disabled={anyBusy}
      loading={busy}
      onClick={() => onRequestBinding(item)}
    >
      {!busy && <Link2 className="size-3" />}
      <span>{busy ? t('acfConsole.loading') : dt('device.action.requestBinding')}</span>
    </Button>
  );
}

/** 纯展示层：从 props 取数据，便于 selftest / story 独立驱动。 */
export function DevicePanelView({
  items,
  loading,
  error,
  rowBusy,
  rowErrors,
  onRefresh,
  onRequestBinding,
  onRetryRow,
}: DevicePanelProps): React.JSX.Element {
  return (
    <SectionCard
      title={dt('device.title')}
      desc={dt('device.desc')}
      loading={loading}
      error={error}
      onRefresh={onRefresh}
      flush={items.length > 0}
    >
      {items.length === 0 ? (
        <EmptyState text={dt('device.empty')} />
      ) : (
        <ul className="divide-y divide-border-subtle">
          {items.map((item) => {
            const status = executorStatusToken(item.status);
            const key = `device:binding:${item.id}`;
            const busy = rowBusy === key;
            const anyBusy = Boolean(rowBusy);
            return (
              <li className="px-5 py-3.5 space-y-2 hover:bg-subtle/35 transition-colors" key={item.id}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-fg-primary tabular-nums">
                        {item.name || shortId(item.id)}
                      </span>
                      <Badge tone="info" size="sm">{sourceLabel(item.source)}</Badge>
                      <StatusBadge token={status} label={dt(`device.status.${status}`)} />
                      {item.bindingStatus !== 'none' && item.bindingStatus !== 'granted' ? (
                        <Badge tone="neutral" size="sm">{bindingLabel(item.bindingStatus)}</Badge>
                      ) : null}
                    </div>
                    <div className="text-xs font-mono text-fg-muted tabular-nums">
                      {item.address ? `${t('acfConsole.label.address')}: ${item.address}` : shortId(item.id)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Button type="button" variant="secondary" size="xs" onClick={() => requestTabSwitch('apps')}>
                      <AppWindow className="size-3" />
                      <span>{dt('device.action.manageApps')}</span>
                    </Button>
                    {bindingControl(item, busy, anyBusy, onRequestBinding)}
                  </div>
                </div>
                <ErrorBar message={rowErrors[key] ?? null} onRetry={() => onRetryRow(key)} />
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

export interface DevicePanelContainerProps {
  active: boolean;
  refreshToken: number;
}

export default function DevicePanel({
  active,
  refreshToken,
}: DevicePanelContainerProps): React.JSX.Element {
  const [items, setItems] = useState<DeviceView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string | null>>({});
  const bindingStatesRef = useRef<Record<string, { key: string; status: AcfBindingStatusToken }>>({});
  const rowBusyRef = useRef<string | null>(null);
  const retryRef = useRef<Record<string, () => void>>({});

  async function loadDevices(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const raw = await api.listMyExecutors();
      setItems(toMyDeviceViews(raw, dt('device.error'), bindingStatesRef.current));
    } catch (err) {
      setError(ipcErrorMessage(err) || dt('device.error'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    void loadDevices();
  }, [active, refreshToken]);

  async function submitBinding(device: DeviceView): Promise<void> {
    const key = `device:binding:${device.id}`;
    if (rowBusyRef.current) return;
    rowBusyRef.current = key;
    setRowBusy(key);
    setRowErrors((prev) => ({ ...prev, [key]: null }));
    retryRef.current[key] = () => { void submitBinding(device); };
    try {
      const raw = await api.requestBinding({ executorId: device.id });
      const status = bindingRequestToken(raw);
      const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const approvalKey = typeof obj.approvalKey === 'string' ? obj.approvalKey : '';
      const nextStates = {
        ...bindingStatesRef.current,
        [device.id]: { key: approvalKey, status },
      };
      bindingStatesRef.current = nextStates;
      delete retryRef.current[key];
      await loadDevices();
    } catch (err) {
      setRowErrors((prev) => ({ ...prev, [key]: ipcErrorMessage(err) || dt('device.error') }));
    } finally {
      rowBusyRef.current = null;
      setRowBusy(null);
    }
  }

  return (
    <DevicePanelView
      items={items}
      loading={loading}
      error={error}
      rowBusy={rowBusy}
      rowErrors={rowErrors}
      onRefresh={() => { void loadDevices(); }}
      onRequestBinding={(item) => { void submitBinding(item); }}
      onRetryRow={(key) => { retryRef.current[key]?.(); }}
    />
  );
}
