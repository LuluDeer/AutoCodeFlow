import { Tag, Tooltip, theme } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ComposerToken } from './composer-tokens';

export interface CommandTokenChipsProps {
  tokens: readonly ComposerToken[];
  onRemove: (tokenId: string) => void;
  disabled?: boolean;
}

/**
 * R16 · 命令片段原子 chip 条（Wave 60 交互切片 4）。
 * 仅渲染 slash 片段类命令 token；@提及 的 chip 仍由 ReferenceChipsBar 统一渲染，
 * 两处共用同一份 token 集合，避免重复芯片。
 */
export default function CommandTokenChips({
  tokens,
  onRemove,
  disabled = false,
}: CommandTokenChipsProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const commands = tokens.filter((item) => item.kind === 'command');
  if (commands.length === 0) return null;
  return (
    <div
      role="region"
      aria-label={t('workbench.composer.tokens.commandBarAria')}
      data-testid="workbench-command-token-bar"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '6px 12px 0',
      }}
    >
      {commands.map((item) => {
        const removeLabel = t('workbench.composer.tokens.removeCommand', {
          label: item.label,
        });
        return (
          <Tooltip key={item.id} title={item.label}>
            <Tag
              color="geekblue"
              closable={!disabled}
              closeIcon={
                <span aria-label={removeLabel} title={removeLabel}>
                  ×
                </span>
              }
              onClose={(e) => {
                e.preventDefault();
                if (!disabled) onRemove(item.id);
              }}
              data-testid={`composer-command-token-${item.snippetId ?? item.commandId ?? item.id}`}
              style={{
                marginInlineEnd: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                maxWidth: 230,
                fontSize: 12,
                lineHeight: '20px',
                borderRadius: token.borderRadiusSM,
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.label}
              </span>
            </Tag>
          </Tooltip>
        );
      })}
    </div>
  );
}
