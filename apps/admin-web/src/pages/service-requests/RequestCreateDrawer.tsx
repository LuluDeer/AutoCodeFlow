/**
 * W7-8 发起申请抽屉：选择启用模板 → 填标题 → 按模板 fields 动态渲染表单。
 *
 * 表单值全部受控；提交前做与后端同口径的必填轻校验，最终由
 * `SERVICE_REQUEST_INVALID_FORM` 兜底（带字段 key 与原因）。模板停用 / 删除
 * 导致提交失败时由 showApiError 提示。
 */
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import dayjs from "dayjs";
import { useTranslation } from "react-i18next";

import StateError from "../../components/StateError";
import { message } from "../../utils/toast";
import { showApiError } from "../../utils/error";
import {
  createServiceRequest,
  listServiceRequestTemplates,
} from "../../api/serviceRequests";
import type { ServiceRequestField, ServiceRequestTemplate } from "./types";

const { Text } = Typography;

interface RequestCreateDrawerProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export default function RequestCreateDrawer({
  open,
  onClose,
  onCreated,
}: RequestCreateDrawerProps) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<ServiceRequestTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);

  const loadTemplates = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listServiceRequestTemplates({}, signal);
      if (signal?.aborted) return;
      setTemplates(data.items);
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setTemplateId(undefined);
    setTitle("");
    setValues({});
    void loadTemplates(controller.signal);
    return () => controller.abort();
  }, [open, loadTemplates]);

  const selectedTemplate =
    templates.find((template) => template.id === templateId) ?? null;

  const selectTemplate = (id: string | undefined) => {
    setTemplateId(id);
    const template = templates.find((item) => item.id === id) ?? null;
    const next: Record<string, unknown> = {};
    for (const field of template?.fields ?? []) {
      if (field.type === "checkbox") next[field.key] = false;
      else if (field.type === "number") next[field.key] = null;
      else next[field.key] = "";
    }
    setValues(next);
  };

  const setValue = (key: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const renderFieldInput = (field: ServiceRequestField) => {
    const raw = values[field.key];
    switch (field.type) {
      case "textarea":
        return (
          <Input.TextArea
            rows={3}
            value={typeof raw === "string" ? raw : ""}
            onChange={(e) => setValue(field.key, e.target.value)}
            placeholder={field.placeholder ?? undefined}
            aria-label={field.label}
          />
        );
      case "number":
        return (
          <InputNumber
            value={typeof raw === "number" ? raw : null}
            onChange={(value) => setValue(field.key, value ?? null)}
            placeholder={field.placeholder ?? undefined}
            aria-label={field.label}
            style={{ width: "100%" }}
          />
        );
      case "select":
        return (
          <Select
            value={typeof raw === "string" && raw ? raw : undefined}
            onChange={(value) => setValue(field.key, value ?? "")}
            options={field.options.map((option) => ({
              value: option,
              label: option,
            }))}
            placeholder={field.placeholder ?? undefined}
            aria-label={field.label}
            allowClear={!field.required}
            style={{ width: "100%" }}
          />
        );
      case "date":
        return (
          <DatePicker
            value={typeof raw === "string" && raw ? dayjs(raw) : null}
            onChange={(value) =>
              setValue(field.key, value ? value.format("YYYY-MM-DD") : "")
            }
            placeholder={field.placeholder ?? undefined}
            aria-label={field.label}
            style={{ width: "100%" }}
          />
        );
      case "text":
      default:
        return (
          <Input
            value={typeof raw === "string" ? raw : ""}
            onChange={(e) => setValue(field.key, e.target.value)}
            placeholder={field.placeholder ?? undefined}
            aria-label={field.label}
          />
        );
    }
  };

  const submit = async () => {
    if (!templateId || !selectedTemplate) {
      message.warning(t("serviceRequests.create.templateRequired"));
      return;
    }
    if (!title.trim()) {
      message.warning(t("serviceRequests.create.titleRequired"));
      return;
    }

    for (const field of selectedTemplate.fields) {
      const raw = values[field.key];
      if (!field.required) continue;
      const missing =
        field.type === "checkbox"
          ? raw !== true
          : field.type === "number"
            ? typeof raw !== "number" || !Number.isFinite(raw)
            : typeof raw !== "string" || raw.trim() === "";
      if (missing) {
        message.warning(
          t("serviceRequests.create.requiredField", { field: field.label }),
        );
        return;
      }
    }

    const formData: Record<string, unknown> = {};
    for (const field of selectedTemplate.fields) {
      const raw = values[field.key];
      if (field.type === "checkbox") {
        formData[field.key] = raw === true;
      } else if (field.type === "number") {
        formData[field.key] =
          typeof raw === "number" && Number.isFinite(raw) ? raw : null;
      } else {
        formData[field.key] =
          typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
      }
    }

    setSubmitting(true);
    try {
      await createServiceRequest({
        templateId,
        title: title.trim(),
        formData,
      });
      message.success(t("serviceRequests.create.success"));
      onCreated();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t("serviceRequests.create.title")}
      size={640}
      destroyOnHidden
      extra={
        <Space orientation="horizontal" size="small">
          <Button onClick={onClose}>
            {t("serviceRequests.action.cancel")}
          </Button>
          <Button
            type="primary"
            loading={submitting}
            disabled={!selectedTemplate}
            onClick={() => void submit()}
          >
            {t("serviceRequests.action.submit")}
          </Button>
        </Space>
      }
    >
      {loading ? (
        <div style={{ display: "flex", justifyContent: "center", padding: 32 }}>
          <Spin />
        </div>
      ) : loadError ? (
        <StateError error={loadError} onRetry={() => void loadTemplates()} />
      ) : templates.length === 0 ? (
        <Alert
          type="info"
          showIcon
          title={t("serviceRequests.create.noTemplates")}
        />
      ) : (
        <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
          <Space orientation="vertical" size={4} style={{ width: "100%" }}>
            <Text>{t("serviceRequests.create.template")}</Text>
            <Select
              value={templateId}
              onChange={selectTemplate}
              placeholder={t("serviceRequests.create.templatePlaceholder")}
              aria-label={t("serviceRequests.create.template")}
              style={{ width: "100%" }}
              options={templates.map((template) => ({
                value: template.id,
                label: template.category
                  ? template.name + " · " + template.category
                  : template.name,
              }))}
            />
          </Space>

          {selectedTemplate ? (
            <>
              <Space orientation="vertical" size={4} style={{ width: "100%" }}>
                <Text>{t("serviceRequests.create.titleLabel")}</Text>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("serviceRequests.create.titlePlaceholder")}
                  aria-label={t("serviceRequests.create.titleLabel")}
                  maxLength={200}
                />
              </Space>

              {selectedTemplate.fields.map((field) => (
                <Space
                  key={field.key}
                  orientation="vertical"
                  size={4}
                  style={{ width: "100%" }}
                >
                  {field.type === "checkbox" ? (
                    <Space orientation="horizontal" size="small">
                      <Checkbox
                        checked={values[field.key] === true}
                        onChange={(e) => setValue(field.key, e.target.checked)}
                      >
                        {field.label}
                      </Checkbox>
                      {field.required ? (
                        <Tag color="red">
                          {t("serviceRequests.form.required")}
                        </Tag>
                      ) : null}
                    </Space>
                  ) : (
                    <>
                      <Space orientation="horizontal" size="small">
                        <Text>{field.label}</Text>
                        {field.required ? (
                          <Tag color="red">
                            {t("serviceRequests.form.required")}
                          </Tag>
                        ) : null}
                      </Space>
                      {renderFieldInput(field)}
                    </>
                  )}
                </Space>
              ))}
            </>
          ) : null}
        </Space>
      )}
    </Drawer>
  );
}
