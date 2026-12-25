/**
 * C11（Wave 26）：「我的设备」多设备只读卡片（loader 外壳 + 展示体）。
 *
 * 只读：拉 `GET /api/nodes/mine`（经 `acfConsole.listMyNodes` 只读桥）与本机
 * `personalNode.getStatus()`（跨桥只露 nodeId 前 8 位），**同时**拉
 * `GET /api/executors/mine`（`acfConsole.listMyExecutors`）作能力旁路——node/mine
 * 不带能力清单，按 `node.executorId` 从执行器行 join 出来，远端设备才有能力可显示。
 * 三份数据交给纯函数 `buildMyDevicesView()` 生成视图后渲染。**没有任何写操作**：
 * 不解绑、不吊销、不远程控制、不改设备状态；唯一可点的控件是「重新读取」（只重发读请求）。
 *
 * 降级：executors/mine 通道缺失、抛错、坏形状都只让**能力 / 解释器 / 死信三列**退回
 * 「中台未回传」（各自 `missing`），设备列表照常渲染（读取失败 ≠ 没有能力、≠ 空池、
 * ≠ 0 条死信）。
 *
 * 桥在**调用时刻**从 `window.electronAPI` 动态读取：桥缺失 / 类型不是函数时
 * 走 `unavailable` 状态，返回 `null`/不抛错，不崩渲染层。loader 可注入
 * （`loader` prop），selftest 用内存替身驱动同一个 `loadMyDevices()`。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../../i18n';
import { Badge, Button, Card, StatusDot } from '../../ui';
import type { MyDeviceRowView, MyDevicesLocale, MyDevicesView } from '../my-devices-view';
import { buildMyDevicesView, createMyDevicesTexts } from '../my-devices-view';

const tx = createMyDevicesTexts(getRendererLocale());

/** 与 preload 的 `AcfConsoleResult` 同形的结构声明（不 import preload，见 renderer 契约）。 */
export interface MyDevicesResultLike {
  ok?: unknown;
  data?: unknown;
  error?: unknown;
}

/** 读桥替身：三个方法都可缺省（缺哪个就按「没有这条通道」处理）。 */
export interface MyDevicesLoader {
  listNodes?: () => Promise<unknown>;
  /** executors/mine：只用来给每行 join 能力清单；缺省或失败 → 能力列降级为未回传。 */
  listExecutors?: () => Promise<unknown>;
  getLocalStatus?: () => Promise<unknown>;
}

export type MyDevicesLoadState = 'ready' | 'unavailable' | 'malformed' | 'error';

export interface MyDevicesLoadResult {
  view: MyDevicesView | null;
  state: MyDevicesLoadState;
  /** 只读桥/中台返回的错误原文（仅展示，重试由用户触发）。 */
  error: string | null;
  /** 本次读取的实际时间（排障用）；没有发起读取时为 null。 */
  loadedAt: string | null;
}

export interface MyDevicesLoadOptions {
  now?: () => Date;
  locale?: MyDevicesLocale;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorTextOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message.trim() !== '' ? err.message : String(err ?? '');
}

/** 本机节点状态里的 nodeId（前 8 位前缀）；缺失/非字符串一律 null。 */
function localNodeIdOf(raw: unknown): string | null {
  if (!isRecord(raw) || raw.ok !== true || !isRecord(raw.data)) return null;
  return typeof raw.data.nodeId === 'string' ? raw.data.nodeId : null;
}

/** 缺桥/未登录都不得发请求：显式 `authenticated === false` 即门禁关闭。 */
export function shouldLoadDevices(input: {
  active: boolean;
  authenticated?: boolean;
}): boolean {
  if (!input.active) return false;
  return input.authenticated !== false;
}

/**
 * 从 `window.electronAPI` 动态读桥。缺桥 / 方法不是函数时返回 `null`，
 * 不用非空断言、不 catch 吞异常（异常由 loadMyDevices 统一转成 error 状态）。
 */
export function readBridgeLoader(): MyDevicesLoader | null {
  if (typeof window === 'undefined') return null;
  const api = window.electronAPI;
  const acf = api?.acfConsole;
  const personal = api?.personalNode;
  const listNodes =
    typeof acf?.listMyNodes === 'function' ? (): Promise<unknown> => acf.listMyNodes() : undefined;
  const listExecutors =
    typeof acf?.listMyExecutors === 'function'
      ? (): Promise<unknown> => acf.listMyExecutors()
      : undefined;
  const getLocalStatus =
    typeof personal?.getStatus === 'function'
      ? (): Promise<unknown> => personal.getStatus()
      : undefined;
  return listNodes || listExecutors || getLocalStatus
    ? { listNodes, listExecutors, getLocalStatus }
    : null;
}

/**
 * 发起能力旁路读取并**就地吞掉**失败：返回的 Promise 永不 reject（失败为 null），
 * 因此即使设备列表先失败提前返回，也不会留下 unhandled rejection。
 */
function startExecutorList(loader: MyDevicesLoader | null | undefined): Promise<unknown> | null {
  const listExecutors = loader?.listExecutors;
  if (typeof listExecutors !== 'function') return null;
  try {
    return Promise.resolve(listExecutors()).then(
      (value) => value,
      () => null,
    );
  } catch {
    return Promise.resolve(null); // 同步抛（替身直接 throw）同样只降级
  }
}

/** executors/mine 信封 → data；`ok:false` / 坏形状一律 null（能力列降级，不升级成 error）。 */
function executorDataOf(response: unknown): unknown {
  if (!isRecord(response) || response.ok !== true) return null;
  return response.data;
}

/**
 * 读取并构建视图（无 React，可独立测试/注入）。
 *
 * 状态语义：
 *  - `unavailable`：没有 `listMyNodes` 通道（桥缺失）——不能显示成「0 台设备」。
 *  - `error`：桥抛错，或中台信封 `ok:false`。
 *  - `malformed`：信封形状不合法，或 `nodes` 不是数组/数组包络（不给坏数据编状态）。
 *  - `ready`：`view` 非空；列表为空时 `view.state === 'empty'`。
 *
 * 本机状态的失败**不影响**列表读取：拿不到前缀只是不标本机（noticeKey 说明）。
 * executors/mine 的失败/缺失同样只影响能力列（退回 `missing` → 显示「未回传」），
 * 状态仍是 `ready`。
 */
export async function loadMyDevices(
  loader: MyDevicesLoader | null | undefined,
  options: MyDevicesLoadOptions = {},
): Promise<MyDevicesLoadResult> {
  const listNodes = loader?.listNodes;
  if (typeof listNodes !== 'function') {
    return { view: null, state: 'unavailable', error: null, loadedAt: null };
  }

  // 能力旁路与设备列表**同时**发起（并行），它不参与状态判定，只喂能力列。
  const executorsPromise = startExecutorList(loader);

  let response: unknown;
  try {
    response = await listNodes();
  } catch (err: unknown) {
    return { view: null, state: 'error', error: messageOf(err), loadedAt: null };
  }

  if (!isRecord(response) || (response.ok !== true && response.ok !== false)) {
    return { view: null, state: 'malformed', error: null, loadedAt: null };
  }
  if (response.ok === false) {
    return { view: null, state: 'error', error: errorTextOf(response.error), loadedAt: null };
  }

  let localNodeId: string | null = null;
  try {
    const status = await loader?.getLocalStatus?.();
    localNodeId = localNodeIdOf(status);
  } catch {
    /* 本机节点状态不可用：按未知处理（不标本机，不中断列表） */
  }

  const executors = executorsPromise === null ? null : executorDataOf(await executorsPromise);

  const now = options.now?.() ?? new Date();
  const view = buildMyDevicesView({
    nodes: response.data,
    executors,
    localNodeId,
    now,
    locale: options.locale ?? 'zh',
  });
  if (view === null) {
    return { view: null, state: 'malformed', error: null, loadedAt: now.toISOString() };
  }
  return { view, state: 'ready', error: null, loadedAt: now.toISOString() };
}

/** 心跳绝对时间（≥7 天）按本地化日期时间展示，其它情形用相对短语。 */
function heartbeatTextOf(device: MyDeviceRowView): string {
  if (device.lastHeartbeatKey === 'myDevices.heartbeat.absolute' && device.lastHeartbeatAt) {
    const ms = Date.parse(device.lastHeartbeatAt);
    if (Number.isFinite(ms)) {
      const stamp = formatLocaleDateTime(ms, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      return tx('myDevices.heartbeat.absolute', stamp);
    }
    return tx('myDevices.heartbeat.unknown');
  }
  if (device.lastHeartbeatCount === null) return tx(device.lastHeartbeatKey);
  return tx(device.lastHeartbeatKey, device.lastHeartbeatCount);
}

function capabilityCountTextOf(device: MyDeviceRowView): string | null {
  if (device.capabilities.snapshot === 'ready' && device.capabilityCount !== null) {
    return tx('myDevices.capability.count', device.capabilityCount);
  }
  if (device.capabilities.snapshot === 'empty') return tx('myDevices.capability.empty');
  return null; // missing：不写 0，避免把「没有数据」读成「没有能力」
}

/** 能力列（导出以便 selftest 直接断言人话标签/原始键，不必展开组件树）。 */
export function DeviceCapabilityCell({ device }: { device: MyDeviceRowView }): React.JSX.Element {
  const countText = capabilityCountTextOf(device);
  return (
    <div
      data-testid="my-device-capabilities"
      data-state={device.capabilities.snapshot}
      data-source={device.capabilitiesSource}
      className="space-y-1"
    >
      {countText ? (
        <p className="text-ui-caption text-fg-primary tabular-nums">{countText}</p>
      ) : (
        <p className="text-ui-caption text-fg-muted">{tx('myDevices.capability.missing')}</p>
      )}
      {device.capabilities.snapshot === 'ready' ? (
        <ul className="flex flex-wrap gap-1.5">
          {device.capabilities.known.map((item) => (
            <li key={item.key} data-key={item.key}>
              <Badge
                tone={item.recognized ? 'neutral' : 'warning'}
                size="sm"
                title={item.recognized ? item.key : tx('nodeCapability.capability.unknownHint')}
              >
                {tx(item.labelKey)}
                {item.count > 1 ? ` ×${item.count}` : ''}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {device.capabilities.rawKeys.length > 0 ? (
        <p
          data-testid="my-device-raw-keys"
          className="flex flex-wrap items-baseline gap-1 text-ui-xs text-fg-subtle"
        >
          <span>{tx('myDevices.capability.rawLabel')}</span>
          <code className="font-mono text-fg-secondary" title={tx('myDevices.capability.rawHint')}>
            {device.capabilities.rawKeys.join(', ')}
          </code>
        </p>
      ) : null}
    </div>
  );
}

/** 行内最多并列几个版本徽标；其余折叠成「还有 N 个」（池可能很大，卡片不该被撑开）。 */
const MAX_VISIBLE_INTERPRETERS = 3;

/**
 * 解释器列（导出以便 selftest 直接断言三态，不必展开组件树）。
 *
 * 三态**必须**各自可辨（塌成两态就退回「看不出来」）：
 *  - `missing` = 中台没回传 → 「未回传」，**绝不显示成「空池」**（不知道 ≠ 池是空的）；
 *  - `empty`   = 执行器明确上报空数组 → 「池内没有解释器」+ 警示色（真问题）；
 *  - `list`    = 版本清单，`available: false` 的项带「不可用」并转警示色。
 */
export function DeviceInterpretersCell({ device }: { device: MyDeviceRowView }): React.JSX.Element {
  const pool = device.interpreters;
  const countText =
    pool.snapshot === 'list'
      ? pool.unavailableCount > 0
        ? tx('myDevices.interpreters.countWithUnavailable', pool.total, pool.unavailableCount)
        : tx('myDevices.interpreters.count', pool.total)
      : null;
  const shown = pool.items.slice(0, MAX_VISIBLE_INTERPRETERS);
  const hidden = pool.items.length - shown.length;
  return (
    <div data-testid="my-device-interpreters" data-state={pool.snapshot} className="space-y-1">
      {pool.snapshot === 'list' ? (
        <>
          <p className="text-ui-caption text-fg-primary tabular-nums">{countText}</p>
          <ul className="flex flex-wrap gap-1.5">
            {shown.map((item) => {
              const unavailable = item.available === false;
              return (
                <li key={`${item.version}-${item.path ?? ''}`} data-version={item.version} data-available={unavailable ? 'false' : 'true'}>
                  <Badge
                    tone={unavailable ? 'warning' : 'neutral'}
                    size="sm"
                    title={
                      unavailable
                        ? tx('myDevices.interpreters.unavailableHint')
                        : item.path ?? tx('myDevices.interpreters.pathUnknown')
                    }
                  >
                    Python {item.version}
                    {unavailable ? ` · ${tx('myDevices.interpreters.unavailable')}` : ''}
                  </Badge>
                </li>
              );
            })}
            {hidden > 0 ? (
              <li data-testid="my-device-interpreters-more" className="text-ui-xs text-fg-subtle">
                {tx('myDevices.interpreters.more', hidden)}
              </li>
            ) : null}
          </ul>
        </>
      ) : pool.snapshot === 'empty' ? (
        <Badge data-testid="my-device-interpreters-empty" tone="warning" size="sm">
          {tx('myDevices.interpreters.empty')}
        </Badge>
      ) : (
        <p className="text-ui-caption text-fg-muted">{tx('myDevices.interpreters.missing')}</p>
      )}
      {pool.droppedCount > 0 ? (
        <p data-testid="my-device-interpreters-dropped" className="text-ui-xs text-fg-subtle">
          {tx('myDevices.interpreters.dropped', pool.droppedCount)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * 死信列：本机有多少条结果没送达（回调死信积压）。
 *
 * `0` / `>0` / 缺键三态各自可辨，**缺键不显示 0**；`>0` 才显形并配「执行器会自动对账，
 * 无需操作」——不提供重放入口（重放语义在对账循环里，客户端不该有第二个入口）。
 * 「本机」只在 `isLocal` 行上说，其他设备的行改用「该设备」，避免替别人的机器下结论。
 */
export function DeviceDeadLetterCell({ device }: { device: MyDeviceRowView }): React.JSX.Element {
  const letters = device.deadLetters;
  return (
    <div data-testid="my-device-dead-letters" data-state={letters.snapshot} className="space-y-1">
      {letters.snapshot === 'pending' ? (
        <>
          <p className="text-ui-caption text-warning tabular-nums">
            {tx(
              device.isLocal ? 'myDevices.deadLetter.pendingLocal' : 'myDevices.deadLetter.pending',
              letters.count ?? 0,
            )}
          </p>
          <p className="text-ui-xs text-fg-subtle">{tx('myDevices.deadLetter.hint')}</p>
        </>
      ) : letters.snapshot === 'zero' ? (
        <p className="text-ui-caption text-fg-secondary">{tx('myDevices.deadLetter.zero')}</p>
      ) : (
        <p className="text-ui-caption text-fg-muted">{tx('myDevices.deadLetter.missing')}</p>
      )}
    </div>
  );
}

export interface MyDevicesCardBodyProps {
  result: MyDevicesLoadResult | null;
  loading?: boolean;
  /** 只读刷新；缺省（未注入）时不显示按钮。 */
  onRetry?: (() => void) | null;
}

/** 纯展示体（无 hooks / 无 IO），selftest 可直接调用。 */
export function MyDevicesCardBody({
  result,
  loading = false,
  onRetry = null,
}: MyDevicesCardBodyProps): React.JSX.Element {
  const view = result?.view ?? null;
  const state = result?.state ?? null;
  const retryButton = onRetry ? (
    <Button
      variant="secondary"
      size="sm"
      data-testid="my-devices-retry"
      onClick={onRetry}
      title={tx('myDevices.retryHint')}
    >
      <RefreshCw aria-hidden="true" />
      {tx('myDevices.retry')}
    </Button>
  ) : null;

  let body: React.JSX.Element;
  if (state === 'unavailable') {
    body = (
      <p role="status" data-testid="my-devices-unavailable" className="text-ui-caption text-fg-muted">
        {tx('myDevices.unavailable')}
      </p>
    );
  } else if (state === 'error') {
    body = (
      <div className="space-y-2">
        <p
          role="alert"
          data-testid="my-devices-error"
          className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-caption text-fg-primary"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
          <span>{result?.error ?? tx('myDevices.malformed')}</span>
        </p>
        {retryButton}
      </div>
    );
  } else if (state === 'malformed') {
    body = (
      <div className="space-y-2">
        <p
          role="alert"
          data-testid="my-devices-malformed"
          className="rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2 text-ui-caption text-fg-secondary"
        >
          {tx('myDevices.malformed')}
        </p>
        {retryButton}
      </div>
    );
  } else if (view === null) {
    body = (
      <p role="status" data-testid="my-devices-loading" className="text-ui-caption text-fg-muted">
        {tx('myDevices.loading')}
      </p>
    );
  } else if (view.state === 'empty') {
    body = (
      <p role="status" data-testid="my-devices-empty" className="text-ui-caption text-fg-muted">
        {tx('myDevices.empty')}
      </p>
    );
  } else {
    body = (
      <div className="space-y-3">
        <p
          data-testid="my-devices-summary"
          className="text-ui-caption text-fg-muted tabular-nums"
        >
          {tx('myDevices.summary', view.total, view.onlineCount)}
        </p>
        {view.noticeKey ? (
          <p
            role="status"
            data-testid="my-devices-notice"
            className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2 text-ui-caption text-fg-secondary"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span>{tx(view.noticeKey)}</span>
          </p>
        ) : null}
        {/* 六列（设备/状态/能力/解释器/死信/心跳）在窄面板下会超出卡片宽度：
            外层卡片是 overflow-hidden（为圆角），所以这里给表格自己的横向滚动，
            否则新增的两列会被裁掉而不是可滚动查看。 */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-ui-caption">
            <thead>
              <tr className="text-ui-xs text-fg-subtle">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {tx('myDevices.col.device')}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {tx('myDevices.col.status')}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {tx('myDevices.col.capabilities')}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {tx('myDevices.col.interpreters')}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {tx('myDevices.col.deadLetter')}
                </th>
                <th scope="col" className="py-1.5 font-medium">
                  {tx('myDevices.col.heartbeat')}
                </th>
              </tr>
            </thead>
            <tbody>
              {view.devices.map((device) => (
                <tr
                  key={device.id}
                  data-testid="my-device-row"
                  data-device-id={device.id}
                  data-local={device.isLocal ? 'true' : 'false'}
                  data-status={device.status.token}
                  className="border-t border-border-subtle align-top"
                >
                  <td className="py-2 pr-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-fg-primary">{device.label}</span>
                      {device.isLocal ? (
                        <Badge data-testid="my-device-local" tone="accent" size="sm">
                          {tx('myDevices.local.badge')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-fg-subtle">
                      <code className="font-mono text-fg-secondary" title={device.id}>
                        {device.shortId}
                      </code>
                      <span>{tx(device.profileLabelKey)}</span>
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <div data-testid="my-device-status" data-state={device.status.token}>
                      <Badge
                        tone={device.status.tone}
                        size="sm"
                        className="gap-1.5"
                        title={tx(device.status.hintKey)}
                      >
                        <StatusDot tone={device.status.tone} pulse={device.status.online} />
                        <span>{tx(device.status.labelKey)}</span>
                      </Badge>
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <DeviceCapabilityCell device={device} />
                  </td>
                  <td className="py-2 pr-3">
                    <DeviceInterpretersCell device={device} />
                  </td>
                  <td className="py-2 pr-3">
                    <DeviceDeadLetterCell device={device} />
                  </td>
                  <td className="py-2">
                    <div
                      data-testid="my-device-heartbeat"
                      data-state={device.lastHeartbeatKey.replace('myDevices.heartbeat.', '')}
                      className="text-ui-caption text-fg-secondary tabular-nums"
                      title={device.lastHeartbeatAt ?? undefined}
                    >
                      {heartbeatTextOf(device)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-ui-xs text-fg-subtle">{tx('myDevices.retryHint')}</p>
      </div>
    );
  }

  return (
    <Card
      data-testid="my-devices-card"
      className="overflow-hidden"
      aria-busy={loading}
      aria-label={tx('myDevices.title')}
    >
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-3.5">
        <div className="min-w-0">
          <h3 className="text-ui-base font-semibold tracking-tight text-fg-primary">
            {tx('myDevices.title')}
          </h3>
          <p className="mt-0.5 text-ui-caption leading-relaxed text-fg-muted">
            {tx('myDevices.desc')}
          </p>
        </div>
        <Badge tone="neutral" size="sm" className="shrink-0">
          {tx('myDevices.readOnly')}
        </Badge>
      </div>
      <div className="space-y-3 p-5">{body}</div>
    </Card>
  );
}

export interface MyDevicesCardProps {
  /** 所在面板/页签是否活跃；false 时**不发请求**、渲染 null。 */
  active: boolean;
  /** 显式 false（未登录）同样不发请求；缺省视为已登录。 */
  authenticated?: boolean;
  /** selftest/宿主注入；缺省从 window.electronAPI 动态读取（缺桥走 unavailable）。 */
  loader?: MyDevicesLoader | null;
  /** 相对心跳的时钟注入（测试固定时间）。 */
  now?: () => Date;
}

export default function MyDevicesCard({
  active,
  authenticated = true,
  loader,
  now,
}: MyDevicesCardProps): React.JSX.Element | null {
  const [result, setResult] = useState<MyDevicesLoadResult | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const next = await loadMyDevices(loader ?? readBridgeLoader(), {
        now,
        locale: getRendererLocale(),
      });
      setResult(next);
    } finally {
      setLoading(false);
    }
  }, [loader, now]);

  useEffect(() => {
    if (!shouldLoadDevices({ active, authenticated })) return;
    void load();
  }, [active, authenticated, load]);

  if (!active) return null;

  return (
    <MyDevicesCardBody
      result={result}
      loading={loading}
      onRetry={shouldLoadDevices({ active, authenticated }) ? () => void load() : null}
    />
  );
}
