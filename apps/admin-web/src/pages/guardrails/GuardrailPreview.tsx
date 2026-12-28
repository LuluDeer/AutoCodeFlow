/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W7-3 / W10-1：护栏测试预览区。
 *
 * 「文本 / 结构化容器」双模式：
 *  - 文本模式：输入文本 + 方向（input / output）+ 可选落库命中，调用
 *    `POST /api/guardrails/evaluate` 展示整体结论、输出文本与命中规则。
 *  - 结构化模式：选择来源 kind + JSON 容器，调用
 *    `POST /api/guardrails/evaluate-structured` 展示动作、脱敏路径、脱敏后 JSON 与命中规则。
 */
import { useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Input,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { evaluateGuardrail, evaluateStructuredGuardrail } from '../../api/guardrails';
import { ACTION_COLORS, ACTION_LABEL_KEYS } from './labels';
import type {
  GuardrailAction,
  GuardrailEvaluateDirection,
  GuardrailEvaluateHit,
  GuardrailEvaluateResult,
  GuardrailStructuredEvaluatePayload,
  GuardrailStructuredEvaluateResult,
  GuardrailStructuredKind,
} from './types';

const DIRECTION_VALUES: GuardrailEvaluateDirection[] = ['input', 'output'];
const STRUCTURED_KIND_VALUES: GuardrailStructuredKind[] = [
  'env',
  'headers',
  'args',
  'dsn',
  'unknown',
];
const DEFAULT_STRUCTURED_RECORD = JSON.stringify(
  {
    API_KEY: 'sk-live-abc123',
    Authorization: 'Bearer xyz',
    DB_URL: 'postgres://u:pass@host:5432/db',
    NOTE: 'disk usage 82%',
  },
  null,
  2,
);

type PreviewMode = 'text' | 'structured';

export default function GuardrailPreview() {
  const { t } = useTranslation();

  const [mode, setMode] = useState<PreviewMode>('text');
  const [text, setText] = useState('');
  const [direction, setDirection] = useState<GuardrailEvaluateDirection>('input');
  const [persist, setPersist] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<GuardrailEvaluateResult | null>(null);

  const [kind, setKind] = useState<GuardrailStructuredKind>('env');
  const [recordJson, setRecordJson] = useState(DEFAULT_STRUCTURED_RECORD);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [structuredResult, setStructuredResult] =
    useState<GuardrailStructuredEvaluateResult | null>(null);

  const directionOptions = useMemo(
    () =>
      DIRECTION_VALUES.map((value) => ({
        value,
        label: t(value === 'input' ? 'guardrails.direction.input' : 'guardrails.direction.output'),
      })),
    [t],
  );

  const kindOptions = useMemo(
    () =>
      STRUCTURED_KIND_VALUES.map((value) => ({
        value,
        label: t(`guardrails.preview.structuredKind.${value}`),
      })),
    [t],
  );

  const modeOptions = useMemo<Array<{ value: PreviewMode; label: string }>>(
    () => [
      { value: 'text', label: t('guardrails.preview.mode.text') },
      { value: 'structured', label: t('guardrails.preview.mode.structured') },
    ],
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

  const renderResultHeader = (action: GuardrailEvaluateResult['action'], blocked: boolean) => (
    <Space wrap size="small">
      <Typography.Text strong>{t('guardrails.preview.actionLabel')}</Typography.Text>
      <Tag color={ACTION_COLORS[action]}>{t(ACTION_LABEL_KEYS[action])}</Tag>
      {blocked ? (
        <Tag color="red">{t('guardrails.preview.blockedBadge')}</Tag>
      ) : null}
    </Space>
  );

  const renderHits = (hits: GuardrailEvaluateHit[]) => (
    <div>
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Typography.Text strong>{t('guardrails.preview.hitsLabel')}</Typography.Text>
        {hits.length === 0 ? (
          <Typography.Text type="secondary">{t('guardrails.preview.noHits')}</Typography.Text>
        ) : (
          <Table<GuardrailEvaluateHit>
            rowKey={(record, index) =>
              `${record.policyId}-${record.ruleLabel}-${index ?? 0}`
            }
            columns={hitColumns}
            dataSource={hits}
            pagination={false}
            size="small"
            scroll={{ x: 720 }}
          />
        )}
      </Space>
    </div>
  );

  const handleEvaluateText = async () => {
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

  const handleEvaluateStructured = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(recordJson);
    } catch {
      setJsonError(t('guardrails.preview.recordInvalid'));
      setStructuredResult(null);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError(t('guardrails.preview.recordInvalid'));
      setStructuredResult(null);
      return;
    }
    setJsonError(null);
    setLoading(true);
    try {
      const body: GuardrailStructuredEvaluatePayload = {
        kind,
        record: parsed as Record<string, unknown>,
        direction,
      };
      const response = await evaluateStructuredGuardrail(body);
      setStructuredResult(response);
    } catch (error: unknown) {
      setStructuredResult(null);
      showApiError(error);
    } finally {
      setLoading(false);
    }
  };

  const handleEvaluate = () => {
    if (mode === 'structured') {
      void handleEvaluateStructured();
    } else {
      void handleEvaluateText();
    }
  };

  const handleReset = () => {
    setText('');
    setDirection('input');
    setPersist(false);
    setResult(null);
    setKind('env');
    setRecordJson(DEFAULT_STRUCTURED_RECORD);
    setJsonError(null);
    setStructuredResult(null);
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Segmented<PreviewMode>
        value={mode}
        onChange={setMode}
        options={modeOptions}
        aria-label={t('guardrails.tab.preview')}
        data-testid="guardrail-preview-mode"
      />

      {mode === 'text' ? (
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
      ) : (
        <>
          <div>
            <Typography.Text type="secondary">
              {t('guardrails.preview.structuredKind')}
            </Typography.Text>
            <div>
              <Select<GuardrailStructuredKind>
                value={kind}
                onChange={setKind}
                options={kindOptions}
                style={{ width: 220 }}
                aria-label={t('guardrails.preview.structuredKind')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">{t('guardrails.preview.record')}</Typography.Text>
            <Input.TextArea
              value={recordJson}
              onChange={(event) => {
                setRecordJson(event.target.value);
                if (jsonError) setJsonError(null);
              }}
              rows={8}
              placeholder={t('guardrails.preview.recordPlaceholder')}
              aria-label={t('guardrails.preview.record')}
            />
            {jsonError ? (
              <Alert
                type="error"
                showIcon
                title={jsonError}
                style={{ marginTop: 8 }}
              />
            ) : null}
          </div>
        </>
      )}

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
        {mode === 'text' ? (
          <Space size="small">
            <Switch
              checked={persist}
              onChange={setPersist}
              aria-label={t('guardrails.preview.persist')}
            />
            <Typography.Text>{t('guardrails.preview.persist')}</Typography.Text>
          </Space>
        ) : null}
        <Button
          type="primary"
          loading={loading}
          onClick={handleEvaluate}
          data-testid="guardrail-evaluate"
        >
          {t('guardrails.action.evaluate')}
        </Button>
        <Button onClick={handleReset}>{t('guardrails.action.reset')}</Button>
      </Space>

      <Typography.Text type="secondary">
        {mode === 'text'
          ? t('guardrails.preview.persistHint')
          : t('guardrails.preview.structuredHint')}
      </Typography.Text>

      {mode === 'text' && result ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {renderResultHeader(result.action, result.blocked)}
          <div>
            <Typography.Text strong>{t('guardrails.preview.outputLabel')}</Typography.Text>
            <Input.TextArea
              value={result.output}
              readOnly
              rows={6}
              aria-label={t('guardrails.preview.outputLabel')}
            />
          </div>
          {renderHits(result.hits)}
        </Space>
      ) : null}

      {mode === 'structured' && structuredResult ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {renderResultHeader(structuredResult.action, structuredResult.blocked)}
          <div>
            <Space wrap size="small" align="start">
              <Typography.Text strong>
                {t('guardrails.preview.redactedKeysLabel')}
              </Typography.Text>
              {structuredResult.redactedKeys.length === 0 ? (
                <Typography.Text type="secondary">
                  {t('guardrails.preview.noRedactedKeys')}
                </Typography.Text>
              ) : (
                structuredResult.redactedKeys.map((key) => <Tag key={key}>{key}</Tag>)
              )}
            </Space>
          </div>
          <div>
            <Typography.Text strong>{t('guardrails.preview.redactedLabel')}</Typography.Text>
            <Input.TextArea
              value={JSON.stringify(structuredResult.redacted, null, 2)}
              readOnly
              rows={8}
              aria-label={t('guardrails.preview.redactedLabel')}
            />
          </div>
          {renderHits(structuredResult.hits)}
        </Space>
      ) : null}
    </Space>
  );
}
