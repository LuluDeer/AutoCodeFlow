/**
 * LocalWorkbench 的展示子组件抽取：连接中台弹出层、配置失效横幅。
 * 保持 testid 与交互契约不变，仅为把主组件函数体压到体量上限以内。
 */
import React from 'react';
import { X } from 'lucide-react';
import ConnectionPanel from '../local-agent/components/ConnectionPanel';
import { lt } from '../local-agent/texts';
import { t } from '../local-agent/components/shared';
import { Button } from '../ui';

export function ConfigInvalidBanner(): React.JSX.Element {
  return (
    <div
      className="shrink-0 border-b border-warning/35 bg-warning-soft/45 px-4 py-2 text-xs font-medium text-warning"
      data-testid="wb-config-changed"
      role="alert"
    >
      <strong>{lt('localWb4.config.changedTitle')}</strong>
    </div>
  );
}

export interface ConnectionPopoverProps {
  open: boolean;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  regionId: string;
}

export function ConnectionPopover({
  open,
  popoverRef,
  onClose,
  onKeyDown,
  regionId,
}: ConnectionPopoverProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/20"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={popoverRef}
        id={regionId}
        className="fixed right-4 top-14 z-50 max-h-[calc(100vh-5rem)] w-[400px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-border-default bg-elevated p-4 shadow-lg focus:outline-none"
        role="region"
        aria-label={lt('localWb4.connection.expand')}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="mb-3 flex items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
          <strong className="text-xs font-semibold text-fg-primary">{lt('localWb4.connection.expand')}</strong>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t('localWb.action.dismiss')} onClick={onClose}>
            <X className="size-3.5" />
          </Button>
        </div>
        <ConnectionPanel />
      </div>
    </>
  );
}
