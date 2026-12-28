/**
 * 可复用的代码块正文视图：支持软换行切换、>18 行默认折叠与底部渐隐遮罩。
 */
import { DownOutlined } from '@ant-design/icons';
import { CODE_FOLD_VISIBLE_LINES } from './code-block-helpers';
import { useMarkdownI18n } from './markdown-i18n';

export interface CodeTextPanelProps {
  text: string;
  lineCount: number;
  wrapped: boolean;
  folded: boolean;
  onExpand?: () => void;
}

export default function CodeTextPanel({
  text,
  lineCount,
  wrapped,
  folded,
  onExpand,
}: CodeTextPanelProps) {
  const { mt } = useMarkdownI18n();
  const hiddenLines = Math.max(0, lineCount - CODE_FOLD_VISIBLE_LINES);

  return (
    <>
      <div
        className={`acf-md-code-body${folded ? ' acf-md-code-body--folded' : ''}`}
        data-testid="markdown-code-body"
      >
        <pre
          data-testid="markdown-code-pre"
          className={`acf-md-code-pre ${wrapped ? 'acf-md-code-pre--wrap' : 'acf-md-code-pre--nowrap'}`}
        >
          <code>{text}</code>
        </pre>
        {folded && <div className="acf-md-code-fade" aria-hidden="true" />}
      </div>
      {folded && onExpand && (
        <button
          type="button"
          className="acf-md-expand-bar"
          data-testid="markdown-code-expand-bar"
          onClick={onExpand}
        >
          <DownOutlined style={{ fontSize: 11 }} />
          <span>
            {hiddenLines > 0
              ? mt('markdown.code.expandMoreLines', { count: hiddenLines })
              : mt('markdown.code.expandAll')}
          </span>
        </button>
      )}
    </>
  );
}
