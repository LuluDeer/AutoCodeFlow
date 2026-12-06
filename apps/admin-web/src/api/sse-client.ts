/**
 * F-08（DEEP_REVIEW 0ef3bbe）：统一 SSE 客户端工厂。
 *
 * 此前全站存在三套近乎逐字重复的 SSE 实现：
 *  - hooks/useMetricsStream.ts（默认 message 帧 → 写 queryClient 缓存）
 *  - hooks/useExecutionsStream.ts（具名事件帧 → invalidate 列表）
 *  - pages/ExecutionDetailPage.tsx（日志流，onmessage + done/error 具名帧）
 * 三者各自维护「连接 / 退避重连 / 畸形帧忽略 / 卸载清理」逻辑，退避函数两份
 * 逐字重复。本工厂把连接生命周期收敛为单一点：
 *  - token 注入仍由调用方经 buildSseUrl 完成（F-05 安全取舍在 api/sse.ts 记录）；
 *  - 本工厂只负责：建连、onopen 重置退避、断线退避重建（指数退避封顶）、
 *    具名/默认帧分发、页面隐藏时停流 / 回前台重连（WEB-3）、close 时关流 +
 *    清定时器 + 摘除可见性监听。
 * 消费方只写「事件语义」（onMessage / events / onStatus），不再各自实现重连。
 *
 * NETOPT-DEBT：另维护一份模块级连接状态注册表（statusKey → 状态），供
 * queries.ts 的函数式 refetchInterval 实现「SSE live 停轮询、断流恢复 30s
 * 兜底」——见下方注册表段注记。
 */

import { buildSseUrl, fetchSseTicket } from './sse';
import { message as antMessage } from '../utils/toast';
import i18n from '../i18n';

export type SseClientStatus = 'connecting' | 'live' | 'reconnecting';


// ── 连接状态注册表（NETOPT-DEBT：SSE 条件轮询的事实源）────────────────────
// 此前 queries.ts 的 30s 兜底轮询无条件恒转：SSE 活跃时全是空转请求。注册表
// 按 statusKey（调用方传入，约定用流路径）记录每条流的生命周期状态，供
// queries.ts 的函数式 refetchInterval 判断「流活着（live）就不轮询」。
// 设计要点：
//  - 键由使用方显式传入（CreateSseClientOptions.statusKey）；未传（旧调用方/
//    EventSource 不可用降级）一律不登记——getSSEStatus 返回 undefined，消费方
//    视为「无流可用」保持轮询（向后兼容，行为不变）；
//  - close() 即删键（组件卸载清理登记，防泄漏）；断线走 'reconnecting'，
//    不删键——轮询与退避重连并行，正是断流兜底想要的语义；
//  - 注册表只反映「当前是否存在活跃连接生命周期」，不保存历史终态，因此
//    无需 idle/disconnected 两值（缺省即代表两者）。
const sseStatusRegistry = new Map<string, SseClientStatus>();

type SseStatusListener = (s: SseClientStatus) => void;
const sseStatusListeners = new Map<string, Set<SseStatusListener>>();

/** 读取某条流（statusKey）当前状态；未登记（旧调用方）返回 undefined。 */
export function getSSEStatus(key: string): SseClientStatus | undefined {
  return sseStatusRegistry.get(key);
}

/**
 * 订阅某条流的状态变化；返回退订函数（幂等）。
 * 供需要响应式联动的地方使用（如把状态变化接到 refetch 触发面）。
 */
export function onSSEStatusChange(
  key: string,
  listener: SseStatusListener,
): () => void {
  let set = sseStatusListeners.get(key);
  if (!set) {
    set = new Set();
    sseStatusListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = sseStatusListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) sseStatusListeners.delete(key);
  };
}

/** 预定义 statusKey：hooks 传键、queries.ts 消费同键，防两处字符串漂移。 */
export const SSE_STATUS_KEYS = {
  /** GET /metrics/stream（useMetricsStream，Dashboard 汇总快照） */
  metricsStream: 'metrics/stream',
  /** GET /executions/stream（useExecutionsStream，执行终态事件） */
  executionsStream: 'executions/stream',
} as const;

/**
 * 重连退避节奏：3s 起步，每次翻倍，封顶 30s。
 * 全站唯一一份（F-08）；旧导出 reconnectBackoffMs / executionsReconnectBackoffMs
 * 以别名 re-export 保留既有测试锚定。
 */
export function sseReconnectBackoffMs(
  attempt: number,
  base = 3_000,
  cap = 30_000,
): number {
  const ms = base * 2 ** Math.max(0, attempt);
  return Math.min(ms, cap);
}

/**
 * 换票失败的错误分类：只有携带 HTTP 401/403 响应码的才是确定性认证失败，
 * 必须停止重连——否则会话失效期间会按 3→6→…→30s 反复打换票/refresh 接口。
 *
 * 只认 axios 错误体上的 `response.status`（数字）。测试桩/自定义 fetchTicket
 * 抛出的普通 `Error('401')` 没有该字段，仍按瞬时故障退避重试（既有契约不变）。
 */
function isAuthFailure(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return status === 401 || status === 403;
}

export interface CreateSseClientOptions {
  /** SSE 基地址（不含尾斜杠），与 axios client 同源 */
  baseUrl: string;
  /**
   * SSE 路径，如 /metrics/stream。
   * LOG-HARDEN-01：支持函数形态——每次建连（含重连）现场求值，
   * 让日志流能按"当前已收最大行号"动态决定续传位置。
   */
  path: string | (() => string);
  /**
   * LOG-HARDEN-01：每次建连动态求值的 query 参数（如断线续传的 fromLine）。
   * 由工厂统一拼到 ticket 之前，避免调用方在 path 里手拼出
   * `?fromLine=N?ticket=...` 这种坏 URL。不传时行为与旧版逐字一致。
   */
  query?: Record<string, string | number> | (() => Record<string, string | number>);
  /**
   * 换票函数（可注入，测试桩用）。默认走 `POST /auth/sse-ticket`：
   * A5 之后 access token 不再进 URL，建流前现换一枚 30s 的专用票据。
   */
  fetchTicket?: () => Promise<string>;
  /** 默认 message 帧回调 */
  onMessage?: (e: MessageEvent) => void;
  /** 具名 SSE 事件帧（如 done / execution.completed） */
  events?: Record<string, (e: MessageEvent) => void>;
  /** 连接状态回调（connecting/live/reconnecting） */
  onStatus?: (s: SseClientStatus) => void;
  /**
   * 状态注册表键（如 '/metrics/stream'）。传入后本客户端的生命周期状态会
   * 登记（getSSEStatus 可查、close 时移除）；不传则不登记（旧调用方行为
   * 不变）。键常量用 SSE_STATUS_KEYS。
   */
  statusKey?: string;
  /** 断线是否自动退避重连，默认 true；false 时断线即停（交由轮询兜底） */
  reconnect?: boolean;
  /** 退避起步 ms（默认 3000） */
  base?: number;
  /** 退避上限 ms（默认 30000） */
  cap?: number;
}

export interface SseClient {
  /** 关闭连接并停止后续重连（幂等） */
  close: () => void;
}

/**
 * 创建一个自管理的 SSE 客户端。返回 close() 供调用方在 effect cleanup 中释放。
 * 浏览器环境无 EventSource（jsdom/旧浏览器）时静默降级为 no-op。
 */
export function createSseClient(options: CreateSseClientOptions): SseClient {
  const {
    baseUrl,
    path,
    fetchTicket = fetchSseTicket,
    onMessage,
    events,
    onStatus,
    statusKey,
    reconnect = true,
    base,
    cap,
    query,
  } = options;

  // 状态登记统一出口：注册表 + 订阅者 + 调用方回调三同步。
  // EventSource 不可用（jsdom/旧浏览器）的降级路径不经过它——SSE 根本没建，
  // 不得登记任何状态（轮询兜底必须保持，见注册表设计注记）。
  const setStatus = (s: SseClientStatus) => {
    if (statusKey) {
      sseStatusRegistry.set(statusKey, s);
      const listeners = sseStatusListeners.get(statusKey);
      if (listeners) {
        for (const l of [...listeners]) l(s);
      }
    }
    onStatus?.(s);
  };

  if (typeof EventSource === 'undefined') {
    onStatus?.('connecting');
    return { close() {} };
  }

  let closed = false;
  let es: EventSource | null = null;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * WEB-3（第 3 轮 web-ux 审计）：标签页被隐藏后**主动停流**的标志位。
   *
   * 与 `closed` 分开：`closed` 是终态（组件卸载，永不恢复）；`paused` 是
   * 可逆的中途态（切回前台要重新建流）。隐藏期间不允许任何建流路径生效
   * （换票中的 connect 落地、退避定时器、onerror 兜底），否则又是后台重连。
   *
   * R139 / P2-3：**初始可见性也算**。此前 `paused` 恒初始化成 `false`、末尾又
   * 无条件 `void connect()`，于是「页面一出生就在后台标签」这一半场景
   * （Ctrl+点击 / 中键新标签 / 恢复上次会话 / 详情链接「在新标签页打开」）
   * 照样建流；更糟的是**从未发生过** visible→hidden 的转换，下面
   * `onVisibilityChange` 的暂停分支永远不会触发 ⇒ 流在后台常驻，断线后还在
   * 后台退避重连，白占默认 32 个 stream 槽位（超限返回真 503）。
   * 现在：隐藏态挂载不建流，首连交给 visible 那一拍。
   */
  const startsHidden =
    typeof document !== 'undefined' && document.visibilityState === 'hidden';
  let paused = startsHidden;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  /** 换票失败或断线后的统一退避重试（A5：换票是一次网络请求，可能失败）。 */
  const scheduleReconnect = (authFailure = false) => {
    if (closed || paused) return;
    if (!reconnect) {
      setStatus('reconnecting');
      return;
    }
    if (authFailure) {
      // 认证失败是确定性故障：停掉工厂自管的退避重连，不再反复打换票/refresh。
      // 保留 'reconnecting' 状态——queries.ts 的 sseFallbackRefetchInterval 只在
      // 'live' 停轮询，其余态自动恢复 30s 兜底（可见性不变）；reconnect:false
      // 的自管消费方也照旧收到该信号自行接管恢复。
      setStatus('reconnecting');
      return;
    }
    const delay = sseReconnectBackoffMs(attempt, base, cap);
    attempt += 1;
    setStatus('reconnecting');
    clearTimer();
    timer = setTimeout(() => void connect(), delay);
  };

  /**
   * W3（遗留 E3）：换票失败已是「页面级提示一次」的节奏开关。
   *
   * 换票失败会按退避反复重试（3s→6s→…→30s），若每次都提示，后端故障时就是
   * 分钟级的重复打扰；恢复 live 后重置，下一轮故障仍能第一时间被看见。
   */
  let ticketErrorNotified = false;

  const connect = async () => {
    if (closed || paused) return;
    setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

    // A5：每次建流（含重连）都现换一枚 30s 票据——票据短效，不能复用旧值。
    let ticket: string;
    try {
      ticket = await fetchTicket();
    } catch (err: unknown) {
      // 换票失败：网络抖动 / 后端未就绪 ⇒ 退避重连；HTTP 401/403 ⇒ 认证失败，
      // 确定性故障，停止重连（否则会话失效期间反复刷换票/refresh 接口）。
      // W3：只提示**首次**失败（换票请求已跳过全局 toast，见 fetchTicketSilently）。
      if (!ticketErrorNotified && !closed && !paused) {
        ticketErrorNotified = true;
        antMessage.error(i18n.t('sse.ticketFailed'), 4);
      }
      scheduleReconnect(isAuthFailure(err));
      return;
    }
    // 换票期间被 close（组件卸载）/ 被隐藏（后台标签）→ 丢弃票据，不再建流。
    if (closed || paused) return;

    // LOG-HARDEN-01：path / query 每次建连现场求值。日志流重连时 fromLine
    // 必须取自最新已收行号——无论重连由工厂自管还是调用方重建，这里都覆盖到。
    const resolvedPath = typeof path === 'function' ? path() : path;
    const queryValues = typeof query === 'function' ? query() : query;
    const queryEntries = queryValues ? Object.entries(queryValues) : [];
    if (queryEntries.length > 0) {
      const qs = new URLSearchParams();
      for (const [k, v] of queryEntries) qs.set(k, String(v));
      if (ticket) qs.set('ticket', ticket);
      es = new EventSource(`${buildSseUrl(baseUrl, resolvedPath)}?${qs.toString()}`);
    } else {
      // 无动态 query：走原路径，URL 拼接/编码与既有测试逐字一致。
      es = new EventSource(buildSseUrl(baseUrl, resolvedPath, ticket));
    }

    es.onopen = () => {
      attempt = 0;
      // W3：恢复 live 即重置提示开关——下一次故障需要重新被看见。
      ticketErrorNotified = false;
      setStatus('live');
    };

    if (onMessage) {
      es.onmessage = onMessage;
    }
    if (events) {
      for (const [name, handler] of Object.entries(events)) {
        es.addEventListener(name, handler);
      }
    }

    es.onerror = () => {
      es?.close();
      es = null;
      scheduleReconnect();
    };
  };

  // ── WEB-3（第 3 轮 web-ux 审计）：Page Visibility 暂停/恢复 ──────────────
  // 症状：全站轮询都守「页面隐藏即暂停」（TanStack refetchIntervalInBackground
  // 默认 false），但三条 SSE 流（metrics / executions / logs）从不看
  // document.visibilityState——Dashboard / 执行器列表 / 执行记录页留在后台标签
  // 时，服务端每 3s 照跑一拍（getSummary 自身 ≈ 6 条聚合查询，整拍 8–10 条），
  // 并占满默认 32 个 stream 槽位（超限返回真 503，把看板用户挡在门外）。
  //
  // 取舍（两条都别做错）：
  //  ① hidden 时**不走 scheduleReconnect**——那会在后台每 30s 重建一次连接，
  //     等于把"少跑聚合查询"换成了"持续重连"，比现状更糟；这里是断流 + 清表；
  //  ② visible 时**立即重连并 attempt = 0**——隐藏不是失败，不该继承退避
  //     （否则从后台切回来还要多等一个 3s/6s/… 的窗口）。
  const onVisibilityChange = () => {
    if (closed) return;
    if (document.visibilityState === 'hidden') {
      if (paused) return;
      paused = true;
      clearTimer(); // 退避定时器若在跑，一并停掉（后台不许重连）
      es?.close();
      es = null;
      return;
    }
    // visible（以及任何非 hidden 的取值，如 'prerender' 之外的 'visible'）：
    // 只有真正暂停过才重连，避免每次 visibilitychange 都多建一条连接。
    if (paused) {
      paused = false;
      attempt = 0;
      // ── H-6（本轮 web-hardening）：visible 路径必须遵守 reconnect 契约 ──────
      //
      // 缺陷：`reconnect:false` 的语义判据只写在 scheduleReconnect 里
      // （`if (!reconnect) { setStatus('reconnecting'); return; }`），而本处
      // **直接调 connect()**、完全不经过 scheduleReconnect ⇒ 调用方明确声明的
      // 「断线即停（交由轮询兜底）」在可见性恢复路径上**形同虚设**：
      // 标签页切回前台时工厂会静默复活一条流。
      //
      // 后果（ExecutionLogSection，`reconnect:false` + 自管重连预算 +
      // 8s 轮询兜底）：工厂静默重连 ⇒ 组件侧状态机（retryCount / gaveUp /
      // streamDisconnected）毫不知情 ⇒ **日志流与轮询兜底同时在跑**，
      // 同一条数据两个新鲜度来源（状态机不同步）。
      //
      // 修法：visible 路径同样尊重 reconnect 语义。reconnect:false 时**不代为
      // 重建**，只报告 'reconnecting'——把「要不要重建」的决策权交还调用方
      // （自管重连预算的一侧正是靠这个信号接管恢复）。
      //
      // reconnect:true 的消费方（useMetricsStream / useExecutionsStream）
      // 行为**完全不变**：仍是 visible 即立即重连且 attempt 归零。
      if (!reconnect) {
        setStatus('reconnecting');
        return;
      }
      void connect();
    }
  };

  // node 侧（vitest node 环境 / SSR 探针）没有 document：直接跳过监听。
  const canListen = typeof document !== 'undefined' && !!document.addEventListener;
  if (canListen) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  // 后台标签页里挂载（`startsHidden`）⇒ **不建流**：首连交给
  // `onVisibilityChange` 的 visible 分支（那里 attempt=0 后 connect）。
  // 若照旧无条件建流，由于没有任何 visible→hidden 转换，暂停分支永不触发，
  // 流就会在后台常驻（P2-3 的缺陷本体）。
  if (!paused) void connect();

  return {
    close() {
      closed = true;
      clearTimer();
      es?.close();
      es = null;
      // 监听摘除（防泄漏）：不摘会让已卸载的客户端继续响应 visibilitychange，
      // 且同一页面反复挂载/卸载会累积监听器（每个 client 一个）。
      if (canListen) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      // 组件卸载清理登记（防泄漏）：注册表删键 → getSSEStatus 回 undefined，
      // 消费方（queries.ts 函数式 refetchInterval）自动恢复 30s 轮询兜底。
      if (statusKey) {
        sseStatusRegistry.delete(statusKey);
      }
    },
  };
}
