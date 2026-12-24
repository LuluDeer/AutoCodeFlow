/**
 * W7-3：护栏测试预览区。
 *
 * 输入文本 + 方向（input / output）+ 可选落库命中，调用
 * `POST /api/guardrails/evaluate` 展示整体结论、输出文本与命中规则。
 */
import { useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Button, Input, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { evaluateGuardrail } from '../../api/guardrails';
import { ACTION_COLORS, ACTION_LABEL_KEYS } from './labels';
import type {
  GuardrailAction,
  GuardrailEvaluateDirection,
  GuardrailEvaluateHit,
  GuardrailEvaluateResult,
} from './types';

const DIRECTION_VALUES: GuardrailEvaluateDirection[] = ['input', 'output'];

export default function GuardrailPreview() {
  const { t } = useTranslation();

  const [text, setText] = useState('');
  const [direction, setDirection] = useState<GuardrailEvaluateDirection>('input');
  const [persist, setPersist] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<GuardrailEvaluateResult | null>(null);

  const directionOptions = useMemo(
    () =>
      DIRECTION_VALUES.map((value) => ({
        value,
        label: t(value === 'input' ? 'guardrails.direction.input' : 'guardrails.direction.output'),
      })),
    [t],
  );

  const hitColumns = useMemo<ColumnsType<GuardrailEvaluateHit>>(
    () => [
      {
        title: t('guardrails.column.policyName'),
        dataIndex: 'policyName',
        ellipsis: true,
      },
      {
        title: t('guardrails.column.action'),
        dataIndex: 'action',
        width: 110,
        render: (value: GuardrailAction) => (
          <Tag color={ACTION_COLORS[value]}>{t(ACTION_LABEL_KEYS[value])}</Tag>
        ),
      },
      {
        title: t('guardrails.column.ruleLabel'),
        dataIndex: 'ruleLabel',
        width: 170,
        ellipsis: true,
      },
      {
        title: t('guardrails.column.excerpt'),
        dataIndex: 'excerpt',
        ellipsis: true,
      },
    ],
    [t],
  );

  const handleEvaluate = async () => {
    setLoading(true);
    try {
      const response = await evaluateGuardrail({ text, direction, persist });
      setResult(response);
    } catch (error: unknown) {
      setResult(null);
      showApiError(error);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = () => {
    setText('');
    setDirection('input');
    setPersist(false);
    setResult(null);
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div>
        <Typography.Text type="secondary">{t('guardrails.preview.text')}</Typography.Text>
        <Input.TextArea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={8}
          maxLength={20000}
          showCount
          placeholder={t('guardrails.preview.textPlaceholder')}
          aria-label={t('guardrails.preview.text')}
        />
      </div>

      <Space wrap size="middle" align="end">
        <div>
          <Typography.Text type="secondary">{t('guardrails.preview.direction')}</Typography.Text>
          <div>
            <Select<GuardrailEvaluateDirection>
              value={direction}
              onChange={setDirection}
              options={directionOptions}
              style={{ width: 160 }}
              aria-label={t('guardrails.preview.direction')}
            />
          </div>
        </div>
        <Space size="small">
          <Switch
            checked={persist}
            onChange={setPersist}
            aria-label={t('guardrails.preview.persist')}
          />
          <Typography.Text>{t('guardrails.preview.persist')}</Typography.Text>
        </Space>
        <Button
          type="primary"
          loading={loading}
          onClick={() => void handleEvaluate()}
          data-testid="guardrail-evaluate"
        >
          {t('guardrails.action.evaluate')}
        </Button>
        <Button onClick={handleReset}>{t('guardrails.action.reset')}</Button>
      </Space>

      <Typography.Text type="secondary">{t('guardrails.preview.persistHint')}</Typography.Text>

      {result ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap size="small">
            <Typography.Text strong>{t('guardrails.preview.actionLabel')}</Typography.Text>
            <Tag color={ACTION_COLORS[result.action]}>
              {t(ACTION_LABEL_KEYS[result.action])}
            </Tag>
            {result.blocked ? (
              <Tag color="red">{t('guardrails.preview.blockedBadge')}</Tag>
            ) : null}
          </Space>

          <div>
            <Typography.Text strong>{t('guardrails.preview.outputLabel')}</Typography.Text>
            <Input.TextArea
              value={result.output}
              readOnly
              rows={6}
              aria-label={t('guardrails.preview.outputLabel')}
            />
          </div>

          <div>
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              <Typography.Text strong>{t('guardrails.preview.hitsLabel')}</Typography.Text>
              {result.hits.length === 0 ? (
                <Typography.Text type="secondary">{t('guardrails.preview.noHits')}</Typography.Text>
              ) : (
                <Table<GuardrailEvaluateHit>
                  rowKey={(record, index) =>
                    `${record.policyId}-${record.ruleLabel}-${index ?? 0}`
                  }
                  columns={hitColumns}
                  dataSource={result.hits}
                  pagination={false}
                  size="small"
                  scroll={{ x: 720 }}
                />
              )}
            </Space>
          </div>
        </Space>
      ) : null}
    </Space>
  );
}
