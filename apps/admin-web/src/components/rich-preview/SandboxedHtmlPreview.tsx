/**
 * 严格沙箱隔离的 HTML / SVG 报表预览器：
 *  - 使用 `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={...} />`；
 *  - 严禁添加 `allow-same-origin`，防止产物脚本读取主站 Cookie / localStorage / Token；
 *  - 提供「预览 / 源码」双视图切换与一键复制源码。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Segmented, Space, Tag, Tooltip, theme } from 'antd';
import {
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  EyeOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { useRichPreviewI18n } from './rich-preview-i18n';

export type HtmlPreviewMode = 'preview' | 'source';

export interface SandboxedHtmlPreviewProps {
  /** HTML 或 SVG 文档源码 */
  content: string;
  /** 可选标题（用于 iframe accessible title） */
  title?: string;
  /** 是否为裸 SVG 文本（自动包裹成居中画布 HTML，同样在严格沙箱内渲染） */
  isSvg?: boolean;
  /** 初始视图模式（默认 'preview'） */
  defaultMode?: HtmlPreviewMode;
  /** 预览区域高度（默认 460） */
  height?: number;
}

function buildSrcDoc(
  content: string,
  isSvg: boolean,
  bgColor: string,
  textColor: string,
): string {
  if (!isSvg) return content;
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<style>',
    `html,body{margin:0;padding:16px;min-height:100vh;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:${bgColor};color:${textColor};}`,
    'svg{max-width:100%;height:auto;}',
    '</style></head><body>',
    content,
    '</body></html>',
  ].join('');
}

export default function SandboxedHtmlPreview({
  content,
  title,
  isSvg = false,
  defaultMode = 'preview',
  height = 460,
}: SandboxedHtmlPreviewProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [mode, setMode] = useState<HtmlPreviewMode>(defaultMode);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const srcDoc = useMemo(
    () => buildSrcDoc(content, isSvg, token.colorBgContainer, token.colorText),
    [content, isSvg, token.colorBgContainer, token.colorText],
  );

  const handleCopy = async () => {
    const ok = await copyText(content);
    if (ok) {
      setCopied(true);
      message.success(rt('richPreview.copied'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  if (!content.trim()) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={rt('richPreview.htmlEmpty')}
      />
    );
  }

  return (
    <div
      data-testid="sandboxed-html-preview"
      data-preview-mode={mode}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 8,
        overflow: 'hidden',
        background: token.colorBgContainer,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          padding: '6px 12px',
          background: token.colorFillQuaternary,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={8}>
          <Segmented
            size="small"
            value={mode}
            onChange={(val) => setMode(val as HtmlPreviewMode)}
            options={[
              {
                label: (
                  <Space size={4}>
                    <EyeOutlined />
                    <span>{rt('richPreview.htmlPreview')}</span>
                  </Space>
                ),
                value: 'preview',
              },
              {
                label: (
                  <Space size={4}>
                    <CodeOutlined />
                    <span>{rt('richPreview.htmlSource')}</span>
                  </Space>
                ),
                value: 'source',
              },
            ]}
          />
          <Tooltip title={rt('richPreview.htmlSandboxTip')}>
            <Tag
              icon={<SafetyCertificateOutlined />}
              color="blue"
              style={{ marginInlineEnd: 0 }}
            >
              {rt('richPreview.htmlSandboxBadge')}
            </Tag>
          </Tooltip>
        </Space>

        <Button
          size="small"
          type="text"
          data-testid="html-copy-source-btn"
          icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
          onClick={() => void handleCopy()}
        >
          {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
        </Button>
      </div>

      {mode === 'preview' ? (
        <iframe
          data-testid="sandboxed-html-iframe"
          title={title ?? rt('richPreview.htmlPreview')}
          // 强制隔离：仅允许沙箱内脚本渲染交互报表，绝不附加 allow-same-origin
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          style={{
            display: 'block',
            width: '100%',
            height,
            border: 0,
            backgroundColor: token.colorBgContainer,
          }}
        />
      ) : (
        <pre
          data-testid="sandboxed-html-source"
          style={{
            margin: 0,
            padding: 12,
            height,
            overflow: 'auto',
            fontFamily: FONT_STACKS.mono,
            fontSize: 12,
            lineHeight: 1.55,
            background: token.colorBgContainer,
            color: token.colorText,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          <code>{content}</code>
        </pre>
      )}
    </div>
  );
}
