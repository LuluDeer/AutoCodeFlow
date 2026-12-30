/**
 * 站内通知中心 v1 · 顶栏通知铃（任务书 §2.2 B-2）。
 *
 * 与历史 `components/NotificationBell.tsx`（纯导航→/inbox）的区别：本铃是**用户收件箱**
 * 入口——Badge 显示未读、点开 Dropdown 拉最近 10 条、单条/全部已读都调后端 API；
 * ADMIN 在面板底部保留「打开待办收件箱」直达 /inbox（lead 裁决，不丢总入口）。
 *
 * 权限：未登录（store 无 token）不发起任何请求；行归属由后端 user_id 过滤保证，
 * 前端不做本地过滤（他人通知根本不会出现在响应里）。
 *
 * 交互边界：铃/列表项/已读按钮只操作本组件状态，不触发 MainLayout 导航；
 * 唯一导航是 ADMIN 显式点击「打开待办收件箱」。
 *
 * 结构：纯展示（Row/Panel）与纯格式化（titleOfKind/formatTime/subjectOf）拆到模块级，
 * 主组件只留状态机与 API 编排（check:size-caps 函数体 ≤300 行）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Dropdown, Spin } from "antd";
import { BellOutlined } from "@ant-design/icons";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { formatDateTime } from "../../utils/timeFormat";
import { markItemRead, selectRenderableItems, NOTIFICATION_SOURCE_USER } from "./notification-center";

import {
  getUnreadCount,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type UserNotificationItemDto,
} from "../../api/userNotifications";
import { useAuthStore } from "../../store/auth";
import "../../i18n";

type ListState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; items: UserNotificationItemDto[] }
  | { status: "error" };

/** kind → 本地化标题：全部用静态 t(key)，让 i18n 缺键守卫能静态解析。 */
function titleOfKind(kind: string, t: TFunction): string {
  switch (kind) {
    case "employee.grant.request.approved":
      return t("shell.notification.kind.employee_grant_request_approved");
    case "employee.grant.request.rejected":
      return t("shell.notification.kind.employee_grant_request_rejected");
    case "employee.memory.promotion.approved":
      return t("shell.notification.kind.employee_memory_promotion_approved");
    case "employee.memory.promotion.rejected":
      return t("shell.notification.kind.employee_memory_promotion_rejected");
    case "agent.approval.pending":
      return t("shell.notification.kind.agent_approval_pending");
    case "employee.grant.request.pending":
      return t("shell.notification.kind.employee_grant_request_pending");
    case "approval.escalation":
      return t("shell.notification.kind.approval_escalation");
    case "agent.session.assigned":
      return t("shell.notification.kind.agent_session_assigned");
    case "employee.duty.missed":
      return t("shell.notification.kind.employee_duty_missed");
    case "oncall.alert.unmatched_digest":
      return t("shell.notification.kind.oncall_alert_unmatched_digest");
    case "access_review.campaign.overdue":
      return t("shell.notification.kind.access_review_campaign_overdue");
    default:
      return t("shell.notification.kind.unknown");
  }
}

function formatTime(iso: string): string {
  return formatDateTime(iso);
}

/** payload 只含机器字段；employeeName 缺席时安全回落 employeeId。 */
function subjectOf(item: UserNotificationItemDto): string {
  const payload = item.payload as unknown as
    Record<string, unknown> | null | undefined;
  const name = payload?.employeeName;
  if (typeof name === "string" && name.trim()) return name;
  const id = payload?.employeeId;
  return typeof id === "string" && id.trim() ? id : "";
}

interface RowProps {
  item: UserNotificationItemDto;
  t: TFunction;
  busy: boolean;
  onMarkOne: (item: UserNotificationItemDto) => void;
}

function NotificationRow({ item, t, busy, onMarkOne }: RowProps) {
  const read = Boolean(item.readAt);
  return (
    <div
      data-testid="notification-item"
      data-notification-id={item.id}
      role="button"
      tabIndex={0}
      aria-label={`${titleOfKind(item.kind, t)} ${subjectOf(item)}`}
      style={{
        padding: "10px 12px",
        borderBottom: "1px solid var(--ant-color-border-secondary, #f5f5f5)",
        cursor: read ? "default" : "pointer",
        opacity: read ? 0.62 : 1,
      }}
      onClick={() => onMarkOne(item)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onMarkOne(item);
        }
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span
          data-testid="notification-item-title"
          style={{ fontSize: 13, fontWeight: read ? 400 : 600 }}
        >
          {titleOfKind(item.kind, t)}
        </span>
        <time
          data-testid="notification-item-time"
          style={{ fontSize: 11, whiteSpace: "nowrap", opacity: 0.7 }}
        >
          {formatTime(item.createdAt)}
        </time>
      </div>
      <div
        data-testid="notification-item-subject"
        style={{ fontSize: 12, marginTop: 4 }}
      >
        {subjectOf(item)}
      </div>
      {read ? (
        <span
          data-testid="notification-item-read"
          style={{ fontSize: 11, opacity: 0.6 }}
        >
          {t("shell.notification.read")}
        </span>
      ) : (
        <button
          type="button"
          data-testid="notification-mark-read"
          disabled={busy}
          style={{
            marginTop: 6,
            padding: 0,
            border: "none",
            background: "transparent",
            fontSize: 11,
            cursor: "pointer",
            color: "var(--ant-color-primary, #1677ff)",
          }}
          onClick={(e) => {
            e.stopPropagation();
            onMarkOne(item);
          }}
        >
          {t("shell.notification.markRead")}
        </button>
      )}
    </div>
  );
}

interface PanelProps {
  listState: ListState;
  t: TFunction;
  busy: boolean;
  hasUnread: boolean;
  isAdmin: boolean;
  onMarkOne: (item: UserNotificationItemDto) => void;
  onMarkAll: () => void;
  onRetry: () => void;
  onOpenInbox: () => void;
}

function NotificationPanel({
  listState,
  t,
  busy,
  hasUnread,
  isAdmin,
  onMarkOne,
  onMarkAll,
  onRetry,
  onOpenInbox,
}: PanelProps) {
  return (
    <div
      data-testid="notification-dropdown"
      role="dialog"
      aria-label={t("shell.notification.title")}
      style={{
        width: 340,
        maxWidth: "calc(100vw - 32px)",
        background: "var(--ant-color-bg-elevated, #fff)",
        border: "1px solid var(--ant-color-border-secondary, #f0f0f0)",
        borderRadius: 10,
        boxShadow: "var(--shadow-md, 0 6px 16px rgba(0,0,0,.08))",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "10px 12px",
          borderBottom: "1px solid var(--ant-color-border-secondary, #f0f0f0)",
        }}
      >
        <strong style={{ fontSize: 13 }}>
          {t("shell.notification.title")}
        </strong>
        <Button
          type="link"
          size="small"
          data-testid="notification-mark-all-read"
          disabled={busy || !hasUnread}
          onClick={(e) => {
            e.stopPropagation();
            onMarkAll();
          }}
        >
          {t("shell.notification.markAllRead")}
        </Button>
      </div>

      <div style={{ maxHeight: 360, overflowY: "auto" }}>
        {listState.status === "loading" && (
          <div
            data-testid="notification-loading"
            role="status"
            style={{ padding: 20, textAlign: "center", fontSize: 12 }}
          >
            <Spin size="small" /> {t("shell.notification.loading")}
          </div>
        )}
        {listState.status === "error" && (
          <div
            data-testid="notification-error"
            role="alert"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "14px 12px",
              fontSize: 12,
            }}
          >
            <span>{t("shell.notification.loadFailed")}</span>
            <Button
              size="small"
              data-testid="notification-retry"
              onClick={(e) => {
                e.stopPropagation();
                onRetry();
              }}
            >
              {t("shell.notification.retry")}
            </Button>
          </div>
        )}
        {listState.status === "ready" && listState.items.length === 0 && (
          <div
            data-testid="notification-empty"
            style={{
              padding: 24,
              textAlign: "center",
              fontSize: 12,
              opacity: 0.7,
            }}
          >
            {t("shell.notification.empty")}
          </div>
        )}
        {listState.status === "ready" &&
          listState.items.map((item) => (
            <NotificationRow
              key={item.id}
              item={item}
              t={t}
              busy={busy}
              onMarkOne={onMarkOne}
            />
          ))}
      </div>

      {isAdmin && (
        <div
          style={{
            padding: "8px 12px",
            borderTop: "1px solid var(--ant-color-border-secondary, #f0f0f0)",
          }}
        >
          <button
            type="button"
            data-testid="notification-open-inbox"
            style={{
              padding: 0,
              border: "none",
              background: "transparent",
              fontSize: 12,
              cursor: "pointer",
              color: "var(--ant-color-primary, #1677ff)",
            }}
            onClick={(e) => {
              e.stopPropagation();
              onOpenInbox();
            }}
          >
            {t("shell.notification.openInbox")}
          </button>
        </div>
      )}
    </div>
  );
}

export default function NotificationBell() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === "admin";

  const [open, setOpen] = useState(false);
  // null = 未知（首次尚未取到 / 读取失败且无上次已知值）；number = 已知计数（含 0）。
  const [unread, setUnread] = useState<number | null>(null);
  const [listState, setListState] = useState<ListState>({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /** 读失败保留上次已知计数；若从未取到则维持 null（铃上显示 unknown，不谎报 0）。 */
  const refreshUnread = useCallback(async () => {
    if (!token) {
      setUnread(0);
      return;
    }
    try {
      const res = await getUnreadCount();
      if (aliveRef.current)
        setUnread(Math.max(0, Number(res?.count ?? 0) || 0));
    } catch {
      /* 计数读失败：保留上次值，铃仍可点开重试 */
    }
  }, [token]);

  const loadList = useCallback(async () => {
    if (!token) {
      setListState({ status: "ready", items: [] });
      return;
    }
    setListState({ status: "loading" });
    try {
      const res = await listUserNotifications({ page: 1, pageSize: 10 });
      const items = Array.isArray(res?.data) ? res.data : [];
      if (aliveRef.current) setListState({ status: "ready", items });
    } catch {
      if (aliveRef.current) setListState({ status: "error" });
    }
  }, [token]);

  // 挂载即取未读数（Badge 在铃上常驻）；列表只在打开时拉，避免顶栏无谓请求。
  useEffect(() => {
    void refreshUnread();
  }, [refreshUnread]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      void refreshUnread();
      void loadList();
    }
  };

  const markOne = useCallback(
    async (item: UserNotificationItemDto) => {
      if (item.readAt || busy || !token) return;
      setBusy(true);
      try {
        const updated = await markNotificationRead(item.id);
        if (aliveRef.current) {
          setUnread((u) => (u === null ? null : Math.max(0, u - 1)));
          setListState((prev) =>
            prev.status === "ready"
              ? {
                  status: "ready",
                  items: prev.items.map((n) =>
                    n.id === item.id
                      ? markItemRead(n, updated, new Date().toISOString())
                      : n,
                  ),
                }
              : prev,
          );
        }
      } catch {
        /* 单条已读失败：保留未读，用户可再次点击重试 */
      } finally {
        if (aliveRef.current) setBusy(false);
      }
      await refreshUnread();
    },
    [busy, token, refreshUnread],
  );

  const markAll = useCallback(async () => {
    if (busy || !token) return;
    setBusy(true);
    try {
      await markAllNotificationsRead();
      if (aliveRef.current) {
        setUnread(0);
        setListState((prev) =>
          prev.status === "ready"
            ? {
                status: "ready",
                items: prev.items.map((n) =>
                  markItemRead(n, null, new Date().toISOString()),
                ),
              }
            : prev,
        );
      }
    } catch {
      /* 全部已读失败：保留未读与列表，可再次点击重试 */
    } finally {
      if (aliveRef.current) setBusy(false);
    }
    await refreshUnread();
  }, [busy, token, refreshUnread]);

  const hasUnread =
    (unread ?? 0) > 0 ||
    (listState.status === "ready" && listState.items.some((n) => !n.readAt));

  const readableSources =
    listState.status === "ready"
      ? new Set<string>([NOTIFICATION_SOURCE_USER])
      : new Set<string>();
  const visibleListState =
    listState.status === "ready"
      ? {
          status: "ready" as const,
          items: selectRenderableItems(listState.items, readableSources),
        }
      : listState;

  const handleOpenInbox = () => {
    setOpen(false);
    nav("/inbox");
  };

  return (
    <Dropdown
      open={open}
      onOpenChange={handleOpenChange}
      trigger={["click"]}
      placement="bottomRight"
      popupRender={() => (
        <NotificationPanel
          listState={visibleListState}
          t={t}
          busy={busy}
          hasUnread={hasUnread}
          isAdmin={isAdmin}
          onMarkOne={(item) => void markOne(item)}
          onMarkAll={() => void markAll()}
          onRetry={() => void loadList()}
          onOpenInbox={handleOpenInbox}
        />
      )}
    >
      <button
        type="button"
        className="acf-header-icon-btn"
        data-testid="notify-bell"
        aria-label={t("nav.notify.aria")}
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          width: 32,
          height: 32,
          minWidth: 32,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 0,
          border: "none",
          borderRadius: 8,
          background: "transparent",
          cursor: "pointer",
          fontSize: 16,
          color: "var(--acf-color-text-secondary)",
        }}
      >
        <span
          data-testid="notification-bell"
          style={{ display: "inline-flex" }}
        >
          {unread === null ? (
            <span
              data-testid="notification-unread-unknown"
              title={`? · ${t("shell.notification.retry")}`}
              aria-label={`? · ${t("shell.notification.retry")}`}
              role="img"
              style={{ display: "inline-flex" }}
            >
              <Badge count="?" size="small" color="default">
                <BellOutlined style={{ fontSize: 16 }} />
              </Badge>
            </span>
          ) : unread > 0 ? (
            <Badge
              count={unread}
              size="small"
              data-testid="notification-unread-badge"
            >
              <BellOutlined style={{ fontSize: 16 }} />
            </Badge>
          ) : (
            <BellOutlined style={{ fontSize: 16 }} />
          )}
        </span>
      </button>
    </Dropdown>
  );
}
