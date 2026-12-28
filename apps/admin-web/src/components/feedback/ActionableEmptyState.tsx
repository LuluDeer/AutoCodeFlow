import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRightOutlined } from '@ant-design/icons';
import { StateBlock, type StateSize, type StateTone } from './StateBlock';
import '../../styles/ux-skeleton-empty.css';

export interface ActionableEmptyStarter {
  key: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  testId?: string;
  ariaLabel?: string;
}

export interface ActionableEmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** 起步卡片区的小标题（同时关联为 group 的 aria-labelledby） */
  startersLabel?: ReactNode;
  /** 2–3 张可点击起步引导卡 */
  starters: ActionableEmptyStarter[];
  actions?: ReactNode;
  extra?: ReactNode;
  tone?: StateTone;
  size?: StateSize;
  dataKind?: string;
  testId?: string;
  className?: string;
}

function handleStarterKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  starter: ActionableEmptyStarter,
) {
  if (starter.disabled || starter.loading || event.repeat) return;
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    event.preventDefault();
    starter.onClick();
  }
}

/**
 * UX-OPT-7 空态一键起步引导组件：
 * 基于 StateBlock 统一状态语义与留白，扩展 2–3 张可键盘操作的起步卡片，
 * 复用全站 `.acf-motion-card-lift` 与 `.acf-motion-stagger` 动效原语。
 */
export default function ActionableEmptyState({
  icon,
  title,
  description,
  startersLabel,
  starters,
  actions,
  extra,
  tone = 'neutral',
  size = 'md',
  dataKind = 'zero',
  testId,
  className,
}: ActionableEmptyStateProps) {
  const labelId = useId();
  const cols = starters.length <= 1 ? '1' : starters.length === 2 ? '2' : '3';

  return (
    <div data-testid={testId ?? 'actionable-empty-state'}>
      <StateBlock
        icon={icon != null ? <span className="acf-actionable-empty__icon">{icon}</span> : undefined}
        title={title}
        description={description}
        actions={actions}
        extra={extra}
        tone={tone}
        size={size}
        dataKind={dataKind}
        className={['acf-actionable-empty', className].filter(Boolean).join(' ')}
      >
        {starters.length > 0 ? (
          <>
            {startersLabel != null ? (
              <div id={labelId} className="acf-actionable-empty__guide">
                {startersLabel}
              </div>
            ) : null}
            <div
              className="acf-empty-starters acf-motion-stagger"
              data-cols={cols}
              role="group"
              aria-labelledby={startersLabel != null ? labelId : undefined}
            >
              {starters.map((starter) => {
                const inactive = Boolean(starter.disabled || starter.loading);
                return (
                  <button
                    key={starter.key}
                    type="button"
                    className="acf-empty-starter acf-motion-card-lift acf-motion-focus-ring"
                    data-testid={starter.testId}
                    aria-label={starter.ariaLabel}
                    aria-busy={starter.loading || undefined}
                    disabled={inactive}
                    onClick={() => {
                      if (!inactive) starter.onClick();
                    }}
                    onKeyDown={(event) => handleStarterKeyDown(event, starter)}
                  >
                    <div className="acf-empty-starter__top">
                      {starter.icon != null ? (
                        <span className="acf-empty-starter__icon" aria-hidden="true">
                          {starter.icon}
                        </span>
                      ) : (
                        <span aria-hidden="true" />
                      )}
                      <span className="acf-empty-starter__trail" aria-hidden="true">
                        {starter.badge != null ? (
                          <span className="acf-empty-starter__badge">{starter.badge}</span>
                        ) : null}
                        <span className="acf-empty-starter__arrow">
                          <ArrowRightOutlined />
                        </span>
                      </span>
                    </div>
                    <span className="acf-empty-starter__title">{starter.title}</span>
                    {starter.description != null ? (
                      <span className="acf-empty-starter__desc">{starter.description}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </StateBlock>
    </div>
  );
}
