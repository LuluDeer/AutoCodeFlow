/**
 * D22 上下文配额轻提示（W2 起为对话流内一行，不再是顶部横幅）。
 * 阈值触发：quotaBannerOf 既有口径 >=80% warning、>=95% danger（见 quota-banner.ts），
 * 低于阈值或数据未知整块不渲染；本地 dismiss 仅存活于本次挂载会话，不持久化。
 */
import React, { useState } from 'react';
import { compactQuotaTokens, quotaBannerOf } from '../quota-banner';
import { quotaBannerT } from '../quota-banner-texts';

export interface QuotaBannerProps {
  usageTotal: number | null;
  contextWindow?: number | null;
  /** 可选关闭按钮；只改本次挂载的本地状态，不写存储、不新增 IPC。 */
  dismissible?: boolean;
}

export default function QuotaBanner({
  usageTotal,
  contextWindow = null,
  dismissible = false,
}: QuotaBannerProps): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState(false);
  const view = quotaBannerOf({ usageTotal, contextWindow });
  if (!view.visible || dismissed) return null;

  const percent = Math.round(view.ratio * 100);
  const used = compactQuotaTokens(view.used);
  const limit = compactQuotaTokens(view.limit);
  const toneClass = view.tone === 'danger' ? 'text-danger' : 'text-warning';

  return (
    <div
      className={`wb-quota-banner inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-ui-xs tabular-nums ${toneClass}`}
      data-testid="wb-quota-banner"
      role="status"
      aria-label={quotaBannerT('quotaBanner.aria')}
    >
      <span className="font-medium" data-testid="wb-quota-banner-label">
        {quotaBannerT('quotaBanner.label')}
      </span>
      <span data-testid="wb-quota-banner-text">
        {quotaBannerT('quotaBanner.usage', percent, used, limit)}
      </span>
      {dismissible ? (
        <button
          type="button"
          className="ml-auto px-1 leading-none opacity-70 hover:opacity-100 cursor-pointer"
          data-testid="wb-quota-banner-dismiss"
          aria-label={quotaBannerT('quotaBanner.dismiss')}
          onClick={() => setDismissed(true)}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
