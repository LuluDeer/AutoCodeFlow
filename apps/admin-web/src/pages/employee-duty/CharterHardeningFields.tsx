/**
 * 值守职责弹窗内的「巡检加固与零 Token 预检」表单区块。
 *
 * 独立拆出以控制 `CharterFormModal` 体积与分支密度；组件内唯一的 Select
 * 位于 `actionType` 之后，保持既有测试中 `selects[1]` 指向动作类型的 DOM 顺序。
 */
import { Form, Input, InputNumber, Select, Space, Switch } from 'antd';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import type { DutyPrecheckKind } from './types';

export type PrecheckKindChoice = 'none' | DutyPrecheckKind;

interface CharterHardeningFieldsProps {
  precheckKind: PrecheckKindChoice;
  consecutiveNoopRuns: number;
  isEdit: boolean;
}

function isValidHttpUrl(raw?: string): boolean {
  const text = raw?.trim();
  if (!text) return false;
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function CharterHardeningFields({
  precheckKind,
  consecutiveNoopRuns,
  isEdit,
}: CharterHardeningFieldsProps) {
  const copy = useDutyHardeningCopy();

  const precheckOptions: Array<{ value: PrecheckKindChoice; label: string }> = [
    { value: 'none', label: copy.formPrecheckNone },
    { value: 'http_health', label: copy.formPrecheckKinds.http_health },
    { value: 'backlog_threshold', label: copy.formPrecheckKinds.backlog_threshold },
  ];

  return (
    <div className="acf-duty-form-section" data-testid="duty-charter-hardening-section">
      <div className="acf-duty-form-section-title">{copy.formSectionTitle}</div>
      <Space orientation="horizontal" size="middle" wrap style={{ width: '100%' }}>
        <Form.Item
          label={copy.formMaxWorkItems}
          name="maxWorkItemsPerRound"
          tooltip={copy.formMaxWorkItemsTip}
          rules={[{ type: 'number', min: 0, max: 100 }]}
        >
          <InputNumber min={0} max={100} />
        </Form.Item>
        <Form.Item
          label={copy.formNoopThreshold}
          name="noopStepdownThreshold"
          tooltip={copy.formNoopThresholdTip}
          rules={[{ type: 'number', min: 0, max: 1000 }]}
        >
          <InputNumber min={0} max={1000} />
        </Form.Item>
      </Space>

      <Form.Item
        label={copy.formQuietReply}
        name="quietReplyEnabled"
        tooltip={copy.formQuietReplyTip}
        valuePropName="checked"
      >
        <Switch />
      </Form.Item>

      {isEdit && consecutiveNoopRuns > 0 && (
        <Form.Item
          label={copy.formResetNoop}
          name="resetNoopCounter"
          tooltip={copy.formResetNoopTip(consecutiveNoopRuns)}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
      )}

      <Form.Item
        label={copy.formPrecheckKind}
        name="precheckKind"
        tooltip={copy.formPrecheckKindTip}
      >
        <Select options={precheckOptions} data-testid="duty-precheck-kind-select" />
      </Form.Item>

      {precheckKind === 'http_health' && (
        <>
          <Form.Item
            label={copy.formPrecheckUrl}
            name="precheckUrl"
            rules={[
              {
                validator: (_rule, value: string | undefined) =>
                  isValidHttpUrl(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(copy.formPrecheckUrlInvalid)),
              },
            ]}
          >
            <Input maxLength={500} placeholder={copy.formPrecheckUrlPlaceholder} />
          </Form.Item>
          <Form.Item
            label={copy.formPrecheckTimeout}
            name="precheckTimeoutMs"
            rules={[{ type: 'number', min: 200, max: 15000 }]}
          >
            <InputNumber min={200} max={15000} step={100} />
          </Form.Item>
        </>
      )}

      {precheckKind === 'backlog_threshold' && (
        <Form.Item
          label={copy.formPrecheckMaxBacklog}
          name="precheckMaxBacklog"
          tooltip={copy.formPrecheckMaxBacklogTip}
          rules={[{ type: 'number', min: 0, max: 100000 }]}
        >
          <InputNumber min={0} max={100000} />
        </Form.Item>
      )}
    </div>
  );
}
