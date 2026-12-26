import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Drawer,
  Segmented,
  Space,
  Tag,
  theme,
  Typography,
} from 'antd';
import { copyText } from '../../../utils/clipboard';
import { message } from '../../../utils/toast';
import { gatewayApi } from './api';
import { LLM_ALIAS_KEYS } from './constants';
import type { AliasMap } from './types';

const GATEWAY_KEY_PLACEHOLDER = 'acf_your_gateway_key';

/** 静态键名查找（避免动态 t() 触发 i18n 缺键守卫）。 */
function aliasLabel(t: (key: string) => string, key: string): string {
  if (key === 'fast') return t('llmGateway.alias.fast');
  if (key === 'balanced') return t('llmGateway.alias.balanced');
  return t('llmGateway.alias.reasoning');
}

/** Base URL = 当前站点 origin + 后端全局前缀 /api + 网关路由 /v1。 */
export function buildGatewayBaseUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/v1`;
}

export interface QuickConnectSnippets {
  node: string;
  python: string;
  curl: string;
  cli: string;
}

/**
 * Wave 42 GW-1：生成可直接复制的接入片段（纯函数，单测覆盖）。
 * 代码注释保持英文，避免片段本身混入界面文案。
 */
export function buildQuickConnectSnippets(opts: {
  baseUrl: string;
  model: string;
  aliases: readonly string[];
}): QuickConnectSnippets {
  const { baseUrl, model, aliases } = opts;
  const aliasList = aliases.join(' / ');
  return {
    node: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.OPENAI_API_KEY ?? "${GATEWAY_KEY_PLACEHOLDER}",
});

const completion = await client.chat.completions.create({
  model: "${model}", // aliases: ${aliasList}
  messages: [{ role: "user", content: "Hello" }],
});
console.log(completion.choices[0].message);`,
    python: `from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key="${GATEWAY_KEY_PLACEHOLDER}",
)

resp = client.chat.completions.create(
    model="${model}",  # aliases: ${aliasList}
    messages=[{"role": "user", "content": "Hello"}],
)
print(resp.choices[0].message)`,
    curl: `curl "${baseUrl}/chat/completions" \\
  -H "Authorization: Bearer ${GATEWAY_KEY_PLACEHOLDER}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "messages": [{"role": "user", "content": "Hello"}]
  }'

# embeddings
curl "${baseUrl}/embeddings" \\
  -H "Authorization: Bearer ${GATEWAY_KEY_PLACEHOLDER}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "text-embedding-3-small", "input": "Hello"}'`,
    cli: `export OPENAI_BASE_URL="${baseUrl}"
export OPENAI_API_KEY="${GATEWAY_KEY_PLACEHOLDER}"
# optional default model alias (${aliasList})
export OPENAI_MODEL="${model}"`,
  };
}

function SnippetBlock({
  title,
  code,
  copyLabel,
  copiedLabel,
  copyFailedLabel,
}: {
  title: string;
  code: string;
  copyLabel: string;
  copiedLabel: string;
  copyFailedLabel: string;
}) {
  const { token } = theme.useToken();
  const onCopy = async () => {
    const ok = await copyText(code);
    if (ok) message.success(copiedLabel);
    else message.error(copyFailedLabel);
  };
  return (
    <div>
      <Space
        align="center"
        style={{ width: '100%', justifyContent: 'space-between', marginBottom: 6 }}
      >
        <Typography.Text strong>{title}</Typography.Text>
        <Button
          size="small"
          aria-label={copyLabel}
          data-testid="quick-connect-copy"
          onClick={() => void onCopy()}
        >
          {copyLabel}
        </Button>
      </Space>
      <pre
        style={{
          margin: 0,
          padding: '12px 14px',
          borderRadius: token.borderRadiusLG,
          background: token.colorFillTertiary,
          border: `1px solid ${token.colorBorderSecondary}`,
          overflowX: 'auto',
          fontSize: 12,
          lineHeight: 1.6,
          fontFamily: token.fontFamilyCode,
        }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * Wave 42 GW-1：「快速接入」抽屉。
 * 展示当前 origin + /api/v1 的 Base URL，以及指向该网关的 OpenAI Node / Python
 * SDK、curl 与编码 CLI / IDE 环境变量片段，全部支持一键复制。
 */
export default function QuickConnectDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [aliases, setAliases] = useState<AliasMap>({});
  const [aliasKey, setAliasKey] = useState<string>('fast');
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    gatewayApi
      .listAliases()
      .then((map) => {
        if (cancelled) return;
        setAliases(map);
        setLoadFailed(false);
        const firstConfigured = LLM_ALIAS_KEYS.find((key) =>
          map[key]?.model?.trim(),
        );
        setAliasKey(firstConfigured ?? 'fast');
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const baseUrl = useMemo(
    () =>
      typeof window !== 'undefined' && window.location?.origin
        ? buildGatewayBaseUrl(window.location.origin)
        : '/api/v1',
    [],
  );

  const snippets = useMemo(
    () =>
      buildQuickConnectSnippets({
        baseUrl,
        model: aliasKey,
        aliases: LLM_ALIAS_KEYS,
      }),
    [baseUrl, aliasKey],
  );

  const copyLabel = t('llmGateway.quickConnect.copy');
  const copiedLabel = t('llmGateway.quickConnect.copied');
  const copyFailedLabel = t('llmGateway.quickConnect.copyFailed');

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('llmGateway.quickConnect.title')}
      width={640}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          {t('llmGateway.quickConnect.description')}
        </Typography.Paragraph>

        <Space wrap align="center" size={8}>
          <Typography.Text strong>
            {t('llmGateway.quickConnect.baseUrl')}
          </Typography.Text>
          <Typography.Text
            code
            copyable={{
              text: baseUrl,
              tooltips: [copyLabel, copiedLabel],
            }}
          >
            {baseUrl}
          </Typography.Text>
        </Space>

        <div>
          <Typography.Text strong>
            {t('llmGateway.quickConnect.modelAlias')}
          </Typography.Text>
          <div style={{ marginTop: 8 }}>
            <Segmented
              value={aliasKey}
              onChange={(value) => setAliasKey(String(value))}
              options={LLM_ALIAS_KEYS.map((key) => ({
                value: key,
                label: `${aliasLabel(t, key)} (${key})`,
              }))}
            />
          </div>
          <Space wrap size={6} style={{ marginTop: 8 }}>
            {LLM_ALIAS_KEYS.map((key) => {
              const target = aliases[key];
              const configured = Boolean(target?.model?.trim());
              return (
                <Tag key={key} color={configured ? 'blue' : 'default'}>
                  {configured
                    ? `${key} → ${target.providerId}/${target.model}`
                    : `${key} · ${t('llmGateway.quickConnect.aliasUnconfigured')}`}
                </Tag>
              );
            })}
          </Space>
          <Typography.Paragraph
            type="secondary"
            style={{ marginTop: 6, marginBottom: 0, fontSize: 12 }}
          >
            {t('llmGateway.quickConnect.modelAliasHint')}
          </Typography.Paragraph>
        </div>

        {loadFailed ? (
          <Alert
            type="warning"
            showIcon
            title={t('llmGateway.common.loadFailed')}
          />
        ) : null}

        <Typography.Paragraph
          type="secondary"
          style={{ marginBottom: 0, fontSize: 12 }}
        >
          {t('llmGateway.quickConnect.apiKeyHint')}
        </Typography.Paragraph>

        <SnippetBlock
          title={t('llmGateway.quickConnect.snippet.node')}
          code={snippets.node}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          copyFailedLabel={copyFailedLabel}
        />
        <SnippetBlock
          title={t('llmGateway.quickConnect.snippet.python')}
          code={snippets.python}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          copyFailedLabel={copyFailedLabel}
        />
        <SnippetBlock
          title={t('llmGateway.quickConnect.snippet.curl')}
          code={snippets.curl}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          copyFailedLabel={copyFailedLabel}
        />

        <Typography.Paragraph
          type="secondary"
          style={{ marginBottom: 0, fontSize: 12 }}
        >
          {t('llmGateway.quickConnect.cliHint')}
        </Typography.Paragraph>
        <SnippetBlock
          title={t('llmGateway.quickConnect.snippet.cli')}
          code={snippets.cli}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          copyFailedLabel={copyFailedLabel}
        />

        <Typography.Paragraph
          type="secondary"
          style={{ marginBottom: 0, fontSize: 12 }}
        >
          {t('llmGateway.quickConnect.embeddingNote')}
        </Typography.Paragraph>
      </Space>
    </Drawer>
  );
}