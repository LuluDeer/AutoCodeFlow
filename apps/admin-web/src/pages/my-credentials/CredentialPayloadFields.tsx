/**
 * R40-S6：新建 / 轮换弹窗共用的「凭据明文字段」受控表单块。
 *
 * 受控字段按凭据形态预填（见 helpers.KIND_PAYLOAD_FIELDS）；折叠面板里是高级 JSON
 * 编辑，提交时由 helpers.mergePayload 合并，JSON 同名覆盖受控值。
 *
 * 纪律：明文只在本次表单与请求体里出现，提交后页面不保留、不回显任何 secret 值。
 */
import { useTranslation } from 'react-i18next';
import { Collapse, Form, Input, Select } from 'antd';
import { KIND_PAYLOAD_FIELDS, type CredentialKind } from './helpers';

/** 受控字段的展示元数据：label 词条键 + 输入类型。 */
const FIELD_META: Record<
  string,
  { labelKey: string; type: 'text' | 'password'; optional?: boolean }
> = {
  username: { labelKey: 'myCredentials.fieldUsername', type: 'text' },
  password: { labelKey: 'myCredentials.fieldPassword', type: 'password' },
  key: { labelKey: 'myCredentials.fieldKey', type: 'text' },
  header: {
    labelKey: 'myCredentials.fieldHeader',
    type: 'text',
    optional: true,
  },
  refreshToken: {
    labelKey: 'myCredentials.fieldRefreshToken',
    type: 'password',
  },
};

interface CredentialPayloadFieldsProps {
  kind: CredentialKind;
}

/** 明文字段 + 高级 JSON 折叠面板。 */
export function CredentialPayloadFields({
  kind,
}: CredentialPayloadFieldsProps) {
  const { t } = useTranslation();
  const fields = KIND_PAYLOAD_FIELDS[kind];

  return (
    <>
      {fields.map((fieldKey) => {
        const meta = FIELD_META[fieldKey] ?? {
          labelKey: 'myCredentials.fieldGeneric',
          type: 'text' as const,
        };
        const required = !meta.optional;
        return (
          <Form.Item
            key={fieldKey}
            name={`payload_${fieldKey}`}
            label={t(meta.labelKey)}
            rules={
              required
                ? [
                    {
                      required: true,
                      message: t('myCredentials.fieldRequired'),
                    },
                  ]
                : []
            }
          >
            {meta.type === 'password' ? (
              <Input.Password
                autoComplete="new-password"
                placeholder={t('myCredentials.secretPlaceholder')}
              />
            ) : (
              <Input placeholder={t('myCredentials.textPlaceholder')} />
            )}
          </Form.Item>
        );
      })}

      <Collapse
        ghost
        size="small"
        items={[
          {
            key: 'advanced',
            label: t('myCredentials.advancedJson'),
            children: (
              <>
                <div style={{ marginBottom: 8 }}>
                  {t('myCredentials.advancedJsonHint')}
                </div>
                <Form.Item name="payloadJson" noStyle>
                  <Input.TextArea
                    rows={5}
                    spellCheck={false}
                    placeholder={t('myCredentials.advancedJsonPlaceholder')}
                  />
                </Form.Item>
              </>
            ),
          },
        ]}
      />
    </>
  );
}

/** Select 占位复用：提供方范围多选 tags。 */
export function ScopeTagsSelect({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <Form.Item name={name} label={t('myCredentials.fieldScopes')}>
      <Select
        mode="tags"
        tokenSeparators={[',', ' ']}
        placeholder={t('myCredentials.scopesPlaceholder')}
        allowClear
      />
    </Form.Item>
  );
}
