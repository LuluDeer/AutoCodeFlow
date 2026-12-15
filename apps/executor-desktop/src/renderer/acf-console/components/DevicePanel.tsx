/**
 * D3 我的设备面板：登录账号下关联的执行器列表，带 source 标签、状态标签、
 * 「管理应用」入口（复用 requestTabSwitch，不新增 IPC）、direct 设备「申请关联」。
 *
 * 空态/错误态/loading 完整；原位错误 + 重试键由父页面给出的 rowErrors/onRetryRow 提供。
 * 文案走 view-model.ts 内联 zh/en 表（lead 统一 i18n 前不依赖 workbench-texts）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import { getRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import * as api from '../api';
import type { DeviceView, AcfBindingStatusToken } from '../types';
import {
  bindingRequestToken,
  createDeviceTexts,
  deviceSourceToken,
  executorStatusToken,
  toMyDeviceViews,
} from '../view-model';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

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
    return <span className="acfc-badge acfc-badge--granted">{bindingLabel('granted')}</span>;
  }
  if (item.bindingStatus === 'pending') {
    return <span className="acfc-badge acfc-badge--pending">{bindingLabel('pending')}</span>;
  }
  return (
    <button
      type="button"
      className="acfc-btn"
      // 全局忙锁：任一正在提交时，其余行的入口一并禁用，避免点击被静默丢弃。
      disabled={anyBusy}
      onClick={() => onRequestBinding(item)}
    >
      {busy ? t('acfConsole.loading') : dt('device.action.requestBinding')}
    </button>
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
    >
      {items.length === 0 ? (
        <p className="acfc-empty" role="status">{dt('device.empty')}</p>
      ) : (
        <ul className="acfc-list">
          {items.map((item) => {
            const status = executorStatusToken(item.status);
            const key = `device:binding:${item.id}`;
            const busy = rowBusy === key;
            const anyBusy = Boolean(rowBusy);
            return (
              <li className="acfc-row acfc-row-compact acfc-device-row" key={item.id}>
                <div className="acfc-row-main">
                  <div className="acfc-row-title">
                    <strong>{item.name || shortId(item.id)}</strong>
                    <span className="acfc-badge acfc-badge--source">{sourceLabel(item.source)}</span>
                    <StatusBadge token={status} label={dt(`device.status.${status}`)} />
                    {item.bindingStatus !== 'none' && item.bindingStatus !== 'granted' ? (
                      <span className="acfc-badge">{bindingLabel(item.bindingStatus)}</span>
                    ) : null}
                  </div>
                  <div className="acfc-meta">
                    {item.address ? `${t('acfConsole.label.address')}: ${item.address}` : shortId(item.id)}
                  </div>
                </div>
                <div className="acfc-row-actions">
                  <button type="button" className="acfc-btn" onClick={() => requestTabSwitch('apps')}>
                    {dt('device.action.manageApps')}
                  </button>
                  {bindingControl(item, busy, anyBusy, onRequestBinding)}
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

/**
 * 连接态包装：自取 listMyExecutors / requestBinding，持有 loading/error/busy/重试，
 * 让 AcfConsole 主函数只需一处挂载（避开 290 行硬闸）。refreshToken 变化时重拉，
 * 供 ConsoleHeader 的注册成功回调触发刷新。
 */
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
    // refreshToken 变化即重拉（注册成功回调）；bindingStates 不入依赖，避免自激循环。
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
      // 直连请求返回 {approvalKey,status}；归一后写回本机状态并重拉列表。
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
