/**
 * W7-8 模板新建 / 编辑抽屉（ADMIN）。
 *
 * 字段动态行：key / label / type / required / options（仅 select）/ placeholder。
 * 前端做轻校验（名称非空、key/label 必填、key 不重复、select 至少一个选项），
 * 与后端 `SERVICE_REQUEST_INVALID_TEMPLATE` 同口径；最终仍由后端校验兜底。
 */
import { useEffect, useState } from "react";
import {
  Button,
  Drawer,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
} from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { useTranslation } from "react-i18next";

import { message } from "../../utils/toast";
import { showApiError } from "../../utils/error";
import {
  createServiceRequestTemplate,
  updateServiceRequestTemplate,
} from "../../api/serviceRequests";
import { FIELD_TYPE_LABEL_KEYS, SERVICE_REQUEST_FIELD_TYPES } from "./labels";
import type {
  ServiceRequestFieldInput,
  ServiceRequestFieldType,
  ServiceRequestTemplate,
} from "./types";

interface TemplateEditorDrawerProps {
  open: boolean;
  initial: ServiceRequestTemplate | null;
  onClose: () => void;
  onSaved: () => void;
}

interface FieldDraft {
  key: string;
  label: string;
  type: ServiceRequestFieldType;
  required: boolean;
  optionsText: string;
  placeholder: string;
}

const emptyField = (): FieldDraft => ({
  key: "",
  label: "",
  type: "text",
  required: false,
  optionsText: "",
  placeholder: "",
});

const splitOptions = (text: string): string[] =>
  text
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);

export default function TemplateEditorDrawer({
  open,
  initial,
  onClose,
  onSaved,
}: TemplateEditorDrawerProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [icon, setIcon] = useState("");
  const [slaHours, setSlaHours] = useState<number | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [fields, setFields] = useState<FieldDraft[]>([emptyField()]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setDescription(initial.description ?? "");
      setCategory(initial.category ?? "");
      setIcon(initial.icon ?? "");
      setSlaHours(initial.slaHours);
      setEnabled(initial.enabled);
      setFields(
        initial.fields.length > 0
          ? initial.fields.map((field) => ({
              key: field.key,
              label: field.label,
              type: field.type,
              required: field.required,
              optionsText: field.options.join(", "),
              placeholder: field.placeholder ?? "",
            }))
          : [emptyField()],
      );
    } else {
      setName("");
      setDescription("");
      setCategory("");
      setIcon("");
      setSlaHours(null);
      setEnabled(true);
      setFields([emptyField()]);
    }
  }, [open, initial]);

  const patchField = (index: number, patch: Partial<FieldDraft>) => {
    setFields((prev) =>
      prev.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    );
  };

  const submit = async () => {
    if (!name.trim()) {
      message.warning(t("serviceRequests.templates.form.nameRequired"));
      return;
    }

    const activeRows = fields.filter(
      (field) => field.key.trim() !== "" || field.label.trim() !== "",
    );
    if (activeRows.some((field) => !field.key.trim() || !field.label.trim())) {
      message.warning(t("serviceRequests.templates.form.fieldsRequired"));
      return;
    }

    const seen = new Set<string>();
    for (const field of activeRows) {
      const key = field.key.trim();
      if (seen.has(key)) {
        message.warning(
          t("serviceRequests.templates.form.duplicateKey", { key }),
        );
        return;
      }
      seen.add(key);
      if (
        field.type === "select" &&
        splitOptions(field.optionsText).length === 0
      ) {
        message.warning(
          t("serviceRequests.templates.form.optionsRequired", {
            field: field.label.trim() || key,
          }),
        );
        return;
      }
    }

    const normalizedFields: ServiceRequestFieldInput[] = activeRows.map(
      (field) => {
        const input: ServiceRequestFieldInput = {
          key: field.key.trim(),
          label: field.label.trim(),
          type: field.type,
          required: field.required,
        };
        if (field.type === "select") {
          input.options = splitOptions(field.optionsText);
        }
        const placeholder = field.placeholder.trim();
        if (placeholder) input.placeholder = placeholder;
        return input;
      },
    );

    const body = {
      name: name.trim(),
      description: description.trim() || null,
      category: category.trim() || null,
      icon: icon.trim() || null,
      enabled,
      slaHours,
      fields: normalizedFields,
    };

    setSubmitting(true);
    try {
      if (initial) {
        await updateServiceRequestTemplate(initial.id, body);
      } else {
        await createServiceRequestTemplate(body);
      }
      message.success(t("serviceRequests.templates.saved"));
      onSaved();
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
      title={
        initial
          ? t("serviceRequests.templates.editTitle")
          : t("serviceRequests.templates.createTitle")
      }
      size={860}
      destroyOnHidden
      extra={
        <Space orientation="horizontal" size="small">
          <Button onClick={onClose}>
            {t("serviceRequests.action.cancel")}
          </Button>
          <Button
            type="primary"
            loading={submitting}
            onClick={() => void submit()}
          >
            {t("serviceRequests.action.save")}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        <Space orientation="vertical" size={4} style={{ width: "100%" }}>
          <span>{t("serviceRequests.templates.form.name")}</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("serviceRequests.templates.form.name")}
            aria-label={t("serviceRequests.templates.form.name")}
            maxLength={160}
          />
        </Space>
        <Space orientation="vertical" size={4} style={{ width: "100%" }}>
          <span>{t("serviceRequests.templates.form.description")}</span>
          <Input.TextArea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("serviceRequests.templates.form.description")}
            aria-label={t("serviceRequests.templates.form.description")}
            maxLength={5000}
          />
        </Space>
        <Space orientation="horizontal" size="middle" wrap>
          <Space orientation="vertical" size={4}>
            <span>{t("serviceRequests.templates.form.category")}</span>
            <Input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder={t("serviceRequests.templates.form.category")}
              aria-label={t("serviceRequests.templates.form.category")}
              style={{ width: 200 }}
              maxLength={64}
            />
          </Space>
          <Space orientation="vertical" size={4}>
            <span>{t("serviceRequests.templates.form.icon")}</span>
            <Input
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              placeholder={t("serviceRequests.templates.form.icon")}
              aria-label={t("serviceRequests.templates.form.icon")}
              style={{ width: 200 }}
              maxLength={64}
            />
          </Space>
          <Space orientation="vertical" size={4}>
            <span>{t("serviceRequests.templates.form.slaHours")}</span>
            <InputNumber
              value={slaHours}
              onChange={(value) => setSlaHours(value ?? null)}
              placeholder={t("serviceRequests.templates.form.slaHours")}
              aria-label={t("serviceRequests.templates.form.slaHours")}
              min={1}
              max={8760}
              style={{ width: 160 }}
            />
          </Space>
          <Space
            orientation="horizontal"
            size="small"
            style={{ paddingTop: 22 }}
          >
            <span>{t("serviceRequests.templates.form.enabled")}</span>
            <Switch checked={enabled} onChange={setEnabled} />
          </Space>
        </Space>

        <Space orientation="vertical" size="small" style={{ width: "100%" }}>
          <strong>{t("serviceRequests.templates.form.fields")}</strong>
          {fields.map((field, index) => (
            <Space
              key={index}
              orientation="vertical"
              size="small"
              style={{ width: "100%", paddingBottom: 12 }}
            >
              <Space orientation="horizontal" size="small" wrap>
                <Input
                  value={field.key}
                  onChange={(e) => patchField(index, { key: e.target.value })}
                  placeholder={t("serviceRequests.templates.form.fieldKey")}
                  aria-label={t("serviceRequests.templates.form.fieldKey")}
                  style={{ width: 150 }}
                  maxLength={64}
                />
                <Input
                  value={field.label}
                  onChange={(e) => patchField(index, { label: e.target.value })}
                  placeholder={t("serviceRequests.templates.form.fieldLabel")}
                  aria-label={t("serviceRequests.templates.form.fieldLabel")}
                  style={{ width: 210 }}
                  maxLength={120}
                />
                <Select<ServiceRequestFieldType>
                  value={field.type}
                  onChange={(value) => patchField(index, { type: value })}
                  aria-label={t("serviceRequests.templates.form.fieldType")}
                  style={{ width: 140 }}
                  options={SERVICE_REQUEST_FIELD_TYPES.map((value) => ({
                    value,
                    label: t(FIELD_TYPE_LABEL_KEYS[value]),
                  }))}
                />
                <Space orientation="horizontal" size="small">
                  <span>
                    {t("serviceRequests.templates.form.fieldRequired")}
                  </span>
                  <Switch
                    checked={field.required}
                    onChange={(checked) =>
                      patchField(index, { required: checked })
                    }
                  />
                </Space>
                <Button
                  danger
                  size="small"
                  icon={<DeleteOutlined />}
                  aria-label={t("serviceRequests.action.removeField")}
                  onClick={() =>
                    setFields((prev) => prev.filter((_, i) => i !== index))
                  }
                />
              </Space>
              <Space orientation="horizontal" size="small" wrap>
                <Input
                  value={field.placeholder}
                  onChange={(e) =>
                    patchField(index, { placeholder: e.target.value })
                  }
                  placeholder={t(
                    "serviceRequests.templates.form.fieldPlaceholder",
                  )}
                  aria-label={t(
                    "serviceRequests.templates.form.fieldPlaceholder",
                  )}
                  style={{ width: 300 }}
                  maxLength={200}
                />
                {field.type === "select" ? (
                  <Input
                    value={field.optionsText}
                    onChange={(e) =>
                      patchField(index, { optionsText: e.target.value })
                    }
                    placeholder={t(
                      "serviceRequests.templates.form.fieldOptions",
                    )}
                    aria-label={t(
                      "serviceRequests.templates.form.fieldOptions",
                    )}
                    style={{ width: 380 }}
                  />
                ) : null}
              </Space>
            </Space>
          ))}
          <Button
            type="dashed"
            icon={<PlusOutlined />}
            onClick={() => setFields((prev) => [...prev, emptyField()])}
          >
            {t("serviceRequests.action.addField")}
          </Button>
        </Space>
      </Space>
    </Drawer>
  );
}
