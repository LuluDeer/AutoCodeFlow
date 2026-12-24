/**
 * W7-8 申请详情抽屉：表单值、审批 / 处理信息、时间线，以及按状态 / 角色收敛的动作。
 *
 * 动作按钮可见性只做体验层收敛；权限与状态迁移由后端强制（审批 / 驳回 / 开始
 * 仅 ADMIN；完成限 ADMIN 或当前处理人；取消限申请人本人）。
 */
import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Drawer,
  Input,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Timeline,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";

import StateError from "../../components/StateError";
import { message } from "../../utils/toast";
import { showApiError } from "../../utils/error";
import { formatDateTime } from "../../utils/timeFormat";
import {
  approveServiceRequest,
  cancelServiceRequest,
  fulfillServiceRequest,
  getServiceRequest,
  rejectServiceRequest,
  startServiceRequest,
} from "../../api/serviceRequests";
import {
  EVENT_ACTION_LABEL_KEYS,
  STATUS_COLORS,
  STATUS_LABEL_KEYS,
} from "./labels";
import type { ServiceRequestDetail, ServiceRequestTemplate } from "./types";

const { Text } = Typography;

type LoadState = "loading" | "ready" | "error";
type ActionKey = "approve" | "reject" | "start" | "fulfill" | "cancel";

const ACTION_SUCCESS_KEYS: Record<ActionKey, string> = {
  approve: "serviceRequests.detail.approveSuccess",
  reject: "serviceRequests.detail.rejectSuccess",
  start: "serviceRequests.detail.startSuccess",
  fulfill: "serviceRequests.detail.fulfillSuccess",
  cancel: "serviceRequests.detail.cancelSuccess",
};

interface RequestDetailDrawerProps {
  requestId: string | null;
  isAdmin: boolean;
  currentUserId: string | null;
  templates: ServiceRequestTemplate[];
  onClose: () => void;
  onChanged: () => void;
}

export default function RequestDetailDrawer({
  requestId,
  isAdmin,
  currentUserId,
  templates,
  onClose,
  onChanged,
}: RequestDetailDrawerProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<ServiceRequestDetail | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState("");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState<ActionKey | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!requestId) return;
      setState("loading");
      setError(null);
      try {
        const data = await getServiceRequest(requestId, signal);
        if (signal?.aborted) return;
        setDetail(data);
        setState("ready");
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState("error");
      }
    },
    [requestId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setNote("");
    setAssignee("");
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const runAction = async (action: ActionKey) => {
    if (!detail) return;
    setBusy(action);
    try {
      const payloadNote = note.trim() || null;
      if (action === "approve") {
        await approveServiceRequest(detail.id, { note: payloadNote });
      } else if (action === "reject") {
        await rejectServiceRequest(detail.id, { note: payloadNote });
      } else if (action === "start") {
        await startServiceRequest(detail.id, {
          assigneeUserId: assignee.trim() || null,
          note: payloadNote,
        });
      } else if (action === "fulfill") {
        await fulfillServiceRequest(detail.id, { note: payloadNote });
      } else {
        await cancelServiceRequest(detail.id);
      }
      message.success(t(ACTION_SUCCESS_KEYS[action]));
      setNote("");
      setAssignee("");
      await load();
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(null);
    }
  };

  const formatValue = (value: unknown): string => {
    if (value === null || value === undefined || value === "") {
      return t("serviceRequests.value.unset");
    }
    if (typeof value === "boolean") {
      return value
        ? t("serviceRequests.value.yes")
        : t("serviceRequests.value.no");
    }
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  };

  const fields =
    detail === null
      ? []
      : (templates.find((item) => item.id === detail.templateId)?.fields ?? []);

  return (
    <Drawer
      open={requestId !== null}
      onClose={onClose}
      title={t("serviceRequests.detail.title")}
      size={680}
      destroyOnHidden
      extra={
        detail ? (
          <Tag color={STATUS_COLORS[detail.status]}>
            {t(STATUS_LABEL_KEYS[detail.status])}
          </Tag>
        ) : null
      }
    >
      {state === "error" ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : state === "loading" || !detail ? (
        <div style={{ display: "flex", justifyContent: "center", padding: 32 }}>
          <Spin />
        </div>
      ) : (
        <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
          <Space orientation="vertical" size={4} style={{ width: "100%" }}>
            <Text strong>{detail.title}</Text>
            <Text type="secondary">
              {t("serviceRequests.detail.template")} {detail.templateName}
            </Text>
            <Text type="secondary">
              {t("serviceRequests.detail.requester")} {detail.requesterUserId}
            </Text>
            <Text type="secondary">
              {t("serviceRequests.detail.createdAt")}{" "}
              {formatDateTime(detail.createdAt)}
            </Text>
            {detail.approverUserId ? (
              <Text type="secondary">
                {t("serviceRequests.detail.approver")} {detail.approverUserId}
              </Text>
            ) : null}
            {detail.approvedAt ? (
              <Text type="secondary">
                {t("serviceRequests.detail.approvedAt")}{" "}
                {formatDateTime(detail.approvedAt)}
              </Text>
            ) : null}
            {detail.decisionNote ? (
              <Text type="secondary">
                {t("serviceRequests.detail.decisionNote")} {detail.decisionNote}
              </Text>
            ) : null}
            {detail.assigneeUserId ? (
              <Text type="secondary">
                {t("serviceRequests.detail.assignee")} {detail.assigneeUserId}
              </Text>
            ) : null}
            {detail.fulfilledAt ? (
              <Text type="secondary">
                {t("serviceRequests.detail.fulfilledAt")}{" "}
                {formatDateTime(detail.fulfilledAt)}
              </Text>
            ) : null}
            {detail.fulfillNote ? (
              <Text type="secondary">
                {t("serviceRequests.detail.fulfillNote")} {detail.fulfillNote}
              </Text>
            ) : null}
          </Space>

          <Space orientation="vertical" size={4} style={{ width: "100%" }}>
            <Text strong>{t("serviceRequests.detail.formData")}</Text>
            {fields.length > 0 ? (
              fields.map((field) => (
                <Space
                  key={field.key}
                  orientation="horizontal"
                  size="small"
                  wrap
                >
                  <Text type="secondary">{field.label}</Text>
                  <Text>{formatValue(detail.formData[field.key])}</Text>
                </Space>
              ))
            ) : Object.entries(detail.formData).length > 0 ? (
              Object.entries(detail.formData).map(([key, value]) => (
                <Space key={key} orientation="horizontal" size="small" wrap>
                  <Text type="secondary">{key}</Text>
                  <Text>{formatValue(value)}</Text>
                </Space>
              ))
            ) : (
              <Text type="secondary">{t("serviceRequests.value.unset")}</Text>
            )}
          </Space>

          {isAdmin && detail.status === "submitted" ? (
            <Space
              orientation="vertical"
              size="small"
              style={{ width: "100%" }}
            >
              <Text strong>{t("serviceRequests.detail.decision")}</Text>
              <Input.TextArea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("serviceRequests.detail.notePlaceholder")}
                aria-label={t("serviceRequests.detail.notePlaceholder")}
                maxLength={500}
              />
              <Space orientation="horizontal" size="small">
                <Button
                  type="primary"
                  loading={busy === "approve"}
                  onClick={() => void runAction("approve")}
                >
                  {t("serviceRequests.detail.approve")}
                </Button>
                <Button
                  danger
                  loading={busy === "reject"}
                  onClick={() => void runAction("reject")}
                >
                  {t("serviceRequests.detail.reject")}
                </Button>
              </Space>
            </Space>
          ) : null}

          {isAdmin && detail.status === "approved" ? (
            <Space
              orientation="vertical"
              size="small"
              style={{ width: "100%" }}
            >
              <Text strong>{t("serviceRequests.detail.startTitle")}</Text>
              <Input
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
                placeholder={t("serviceRequests.detail.assigneePlaceholder")}
                aria-label={t("serviceRequests.detail.assigneePlaceholder")}
                maxLength={64}
              />
              <Input.TextArea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("serviceRequests.detail.notePlaceholder")}
                aria-label={t("serviceRequests.detail.notePlaceholder")}
                maxLength={500}
              />
              <Button
                type="primary"
                loading={busy === "start"}
                onClick={() => void runAction("start")}
              >
                {t("serviceRequests.detail.start")}
              </Button>
            </Space>
          ) : null}

          {(isAdmin || detail.assigneeUserId === currentUserId) &&
          detail.status === "in_progress" ? (
            <Space
              orientation="vertical"
              size="small"
              style={{ width: "100%" }}
            >
              <Text strong>{t("serviceRequests.detail.fulfillTitle")}</Text>
              <Input.TextArea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("serviceRequests.detail.fulfillNotePlaceholder")}
                aria-label={t("serviceRequests.detail.fulfillNotePlaceholder")}
                maxLength={500}
              />
              <Button
                type="primary"
                loading={busy === "fulfill"}
                onClick={() => void runAction("fulfill")}
              >
                {t("serviceRequests.detail.fulfill")}
              </Button>
            </Space>
          ) : null}

          {detail.requesterUserId === currentUserId &&
          (detail.status === "submitted" || detail.status === "approved") ? (
            <Popconfirm
              title={t("serviceRequests.detail.cancelConfirm")}
              okText={t("serviceRequests.action.confirm")}
              cancelText={t("serviceRequests.action.cancel")}
              onConfirm={() => void runAction("cancel")}
            >
              <Button danger loading={busy === "cancel"}>
                {t("serviceRequests.detail.cancel")}
              </Button>
            </Popconfirm>
          ) : null}

          <Space orientation="vertical" size={4} style={{ width: "100%" }}>
            <Text strong>{t("serviceRequests.detail.timeline")}</Text>
            {detail.events.length === 0 ? (
              <Text type="secondary">
                {t("serviceRequests.detail.noEvents")}
              </Text>
            ) : (
              <Timeline
                items={detail.events.map((event) => ({
                  key: event.id,
                  children: (
                    <Space orientation="vertical" size={2}>
                      <Space orientation="horizontal" size="small" wrap>
                        <Tag>{t(EVENT_ACTION_LABEL_KEYS[event.action])}</Tag>
                        <Text type="secondary">
                          {t("serviceRequests.detail.actor")}{" "}
                          {event.actorUserId}
                        </Text>
                        <Text type="secondary">
                          {formatDateTime(event.createdAt)}
                        </Text>
                      </Space>
                      {event.note ? <Text>{event.note}</Text> : null}
                    </Space>
                  ),
                }))}
              />
            )}
          </Space>
        </Space>
      )}
    </Drawer>
  );
}
