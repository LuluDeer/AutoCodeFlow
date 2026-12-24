/**
 * W6-6 渲染预览弹窗：按后端返回的 variables 生成输入框 → POST /:id/render。
 *
 * 缺变量时后端返回 400 PROMPT_LIBRARY_MISSING_VARIABLES 且 params.missing
 * 列出全部缺失项；这里就地呈现（而不是只弹一条 toast）——用户要看到「到底缺
 * 哪几个」。复制成功后调用 /:id/use 让使用计数原子 +1。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import {
  incrementPromptTemplateUsage,
  renderPromptTemplate,
} from '../../api/prompt-library';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { PromptTemplateView } from './types';

interface RenderPreviewModalProps {
  open: boolean;
  template: PromptTemplateView | null;
  onClose: () => void;
  /** 使用计数自增后回调（页面据此刷新列表计数）。 */
  onUsed: (usageCount: number) => void;
}

/** 从错误里取出缺失变量清单（非该错误码时返回空数组）。 */
function readMissingVariables(err: unknown): string[] {
  const e = err as {
    errorCode?: unknown;
    params?: { missing?: unknown };
  } | null;
  if (!e || e.errorCode !== 'PROMPT_LIBRARY_MISSING_VARIABLES') return [];
  const missing = e.params?.missing;
  return Array.isArray(missing)
    ? missing.filter((name): name is string => typeof name === 'string')
    : [];
}

export default function RenderPreviewModal({
  open,
  template,
  onClose,
  onUsed,
}: RenderPreviewModalProps) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValues({});
    setResult(null);
    setMissing([]);
  }, [open, template?.id]);

  const handleRender = async () => {
    if (!template) return;
    setLoading(true);
    setMissing([]);
    try {
      const rendered = await renderPromptTemplate(template.id, values);
      setResult(rendered.text);
    } catch (err) {
      const missingNames = readMissingVariables(err);
      if (missingNames.length > 0) {
        setMissing(missingNames);
        setResult(null);
      } else {
        showApiError(err);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!template || result === null) return;
    const ok = await copyText(result);
    if (!ok) {
      message.error(t('promptLibrary.render.copyFailed'));
      return;
    }
    message.success(t('promptLibrary.render.copied'));
    try {
      const used = await incrementPromptTemplateUsage(template.id);
      onUsed(used.usageCount);
    } catch {
      // 计数失败不阻断「已复制」这一用户目标；不额外弹错盖掉成功提示。
    }
  };

  return (
    <Modal
      title={t('promptLibrary.render.title')}
      open={open}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('promptLibrary.render.close')}</Button>
          <Button onClick={() => void handleRender()} loading={loading} data-testid="prompt-template-render">
            {t('promptLibrary.render.submit')}
          </Button>
          <Button
            type="primary"
            disabled={result === null}
            onClick={() => void handleCopy()}
          >
            {t('promptLibrary.render.copy')}
          </Button>
        </Space>
      }
      width={640}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">{t('promptLibrary.render.hint')}</Typography.Text>

        {missing.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            title={t('promptLibrary.render.missing', { list: missing.join(', ') })}
          />
        ) : null}

        {(template?.variables ?? []).map((name) => (
          <div key={name}>
            <Typography.Text strong>{'{{' + name + '}}'}</Typography.Text>
            <Input
              style={{ marginTop: 4 }}
              value={values[name] ?? ''}
              status={missing.includes(name) ? 'error' : undefined}
              placeholder={t('promptLibrary.render.placeholder', { name })}
              onChange={(e) =>
                setValues((prev) => ({ ...prev, [name]: e.target.value }))
              }
            />
          </div>
        ))}

        {result !== null ? (
          <div>
            <Typography.Text strong>{t('promptLibrary.render.result')}</Typography.Text>
            <Input.TextArea
              style={{ marginTop: 4 }}
              value={result}
              readOnly
              autoSize={{ minRows: 6, maxRows: 16 }}
            />
          </div>
        ) : null}
      </Space>
    </Modal>
  );
}
