import type { CSSProperties, ReactNode } from 'react';
import { Button, Spin, Tag, Tooltip, Typography, theme } from 'antd';
import {
  BookOutlined,
  LinkOutlined,
  RobotOutlined,
  ScheduleOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  WORKBENCH_MENTION_MAX_REFERENCES,
  dedupeWorkbenchReferences,
  resolveWorkbenchMentions,
  type ResolvedWorkbenchMentionItem,
  type UnresolvedWorkbenchMention,
  type WorkbenchMentionKind,
  type WorkbenchMentionReference,
  type WorkbenchMentionsRequestConfig,
} from '../../api/workbenchMentions';

const { Text } = Typography;

export const MAX_WORKBENCH_REFERENCES = WORKBENCH_MENTION_MAX_REFERENCES;

const REFERENCED_CONTEXT_OPEN = '<referenced_context>';
const REFERENCED_CONTEXT_CLOSE = '</referenced_context>';
const MIN_BOUNDED_ENVELOPE_CHARS =
  REFERENCED_CONTEXT_OPEN.length + REFERENCED_CONTEXT_CLOSE.length + 24;

export interface WorkbenchReferenceChip extends WorkbenchMentionReference {
  label: string;
  subtitle?: string | null;
  badge?: string | null;
  insertToken?: string;
}

export interface ReferenceChipsBarProps {
  /** 当前草稿已挂载的业务实体引用（最多展示 5 条）。 */
  references: readonly WorkbenchReferenceChip[];
  /** 点击芯片叉号移除单条引用。 */
  onRemove: (ref: WorkbenchReferenceChip) => void;
  /** 可选：点击「清空」移除全部引用。 */
  onClear?: () => void;
  /** 可选：最大引用上限（默认 5，对齐后端 `@ArrayMaxSize(5)`）。 */
  maxCount?: number;
  /** 可选：禁用移除/清空交互（例如正在发送中）。 */
  disabled?: boolean;
  /** 可选：发送前正在调用 `/mentions/resolve` 装配上下文时的加载提示。 */
  resolving?: boolean;
  className?: string;
  style?: CSSProperties;
}

export interface ResolveReferencesIntoPromptOptions {
  /** 透传给 `POST /api/workbench/mentions/resolve` 的请求配置（如 `signal`）。 */
  requestConfig?: WorkbenchMentionsRequestConfig;
  /** `<referenced_context>` 与用户提问的拼装位置：默认 `'prepend'`（置于提问之前）。 */
  placement?: 'prepend' | 'append';
  /**
   * 可选总字符上限：若上游对 prompt 有硬预算（例如 4000 字），在绝不截断用户原文的前提下，
   * 对 `<referenced_context>` 内部内容执行保持 XML 闭合完整的有界裁剪。
   */
  maxTotalChars?: number;
  /**
   * 设为 `true`（默认）时，若解析接口网络异常则安全回落原提问并在 `error` 中如实返回错误，
   * 不阻断用户发消息；设为 `false` 则向外抛出异常。
   */
  gracefulFallback?: boolean;
}

export interface ResolveReferencesIntoPromptResult {
  /** 拼装完成、可直接提交给工作台会话接口的最终提问文本。 */
  prompt: string;
  /** 后端返回的 `<referenced_context>...</referenced_context>` 原始脱敏块（无解析项时为空串）。 */
  contextBlock: string;
  /** 成功解析的业务实体摘要列表。 */
  resolved: ResolvedWorkbenchMentionItem[];
  /** 未能解析的引用（不存在、无权限或查询失败）。 */
  unresolved: UnresolvedWorkbenchMention[];
  /** 本次是否实际把 `<referenced_context>` 拼装进 `prompt`。 */
  injected: boolean;
  /** 当 `gracefulFallback: true` 且请求失败时保留原始错误对象，否则为 `null`。 */
  error: unknown | null;
}

function isZhLanguage(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

function getChipKindVisual(
  kind: WorkbenchMentionKind,
  zh: boolean,
): {
  label: string;
  tagColor: string;
  icon: ReactNode;
} {
  switch (kind) {
    case 'task':
      return {
        label: zh ? '任务' : 'Task',
        tagColor: 'blue',
        icon: <ScheduleOutlined aria-hidden />,
      };
    case 'execution':
      return {
        label: zh ? '执行' : 'Run',
        tagColor: 'orange',
        icon: <ThunderboltOutlined aria-hidden />,
      };
    case 'kb':
      return {
        label: zh ? '知识库' : 'KB',
        tagColor: 'green',
        icon: <BookOutlined aria-hidden />,
      };
    case 'preset':
      return {
        label: zh ? '预设' : 'Preset',
        tagColor: 'purple',
        icon: <SlidersOutlined aria-hidden />,
      };
    case 'employee':
      return {
        label: zh ? '员工' : 'Employee',
        tagColor: 'cyan',
        icon: <RobotOutlined aria-hidden />,
      };
  }
}

function fitContextBlockToBudget(
  contextBlock: string,
  budget: number,
): string | null {
  if (contextBlock.length <= budget) return contextBlock;
  if (budget < MIN_BOUNDED_ENVELOPE_CHARS) return null;

  if (
    contextBlock.startsWith(REFERENCED_CONTEXT_OPEN) &&
    contextBlock.endsWith(REFERENCED_CONTEXT_CLOSE)
  ) {
    const inner = contextBlock
      .slice(
        REFERENCED_CONTEXT_OPEN.length,
        contextBlock.length - REFERENCED_CONTEXT_CLOSE.length,
      )
      .trim();
    const wrapperOverhead =
      REFERENCED_CONTEXT_OPEN.length + REFERENCED_CONTEXT_CLOSE.length + 4; // \n + … + \n
    const innerBudget = budget - wrapperOverhead;
    if (innerBudget <= 0) return null;
    const clippedInner = inner.slice(0, innerBudget).trimEnd();
    return `${REFERENCED_CONTEXT_OPEN}\n${clippedInner}…\n${REFERENCED_CONTEXT_CLOSE}`;
  }

  return `${contextBlock.slice(0, Math.max(0, budget - 1))}…`;
}

/**
 * 发送前辅助函数：调用 `POST /api/workbench/mentions/resolve` 获取安全脱敏的
 * `<referenced_context>` 摘要块，并精准拼装进用户提问中。
 */
// eslint-disable-next-line react-refresh/only-export-components
export async function resolveReferencesIntoPrompt(
  prompt: string,
  refs: readonly WorkbenchMentionReference[],
  options?: ResolveReferencesIntoPromptOptions,
): Promise<ResolveReferencesIntoPromptResult> {
  const deduped = dedupeWorkbenchReferences(refs, MAX_WORKBENCH_REFERENCES);
  if (deduped.length === 0) {
    return {
      prompt,
      contextBlock: '',
      resolved: [],
      unresolved: [],
      injected: false,
      error: null,
    };
  }

  // 防重复注入：若草稿已包含 `<referenced_context>`，保持原样返回
  if (prompt.includes(REFERENCED_CONTEXT_OPEN)) {
    return {
      prompt,
      contextBlock: '',
      resolved: [],
      unresolved: [],
      injected: false,
      error: null,
    };
  }

  const gracefulFallback = options?.gracefulFallback ?? true;

  try {
    const res = await resolveWorkbenchMentions(deduped, {
      skipGlobalToast: true,
      ...options?.requestConfig,
    });

    const rawBlock = res.contextBlock.trim();
    if (!rawBlock) {
      return {
        prompt,
        contextBlock: '',
        resolved: res.items,
        unresolved: res.unresolved,
        injected: false,
        error: null,
      };
    }

    const trimmedPrompt = prompt.trim();
    const placement = options?.placement ?? 'prepend';
    const maxTotalChars = options?.maxTotalChars;

    let effectiveBlock: string | null = rawBlock;
    if (
      typeof maxTotalChars === 'number' &&
      Number.isFinite(maxTotalChars) &&
      maxTotalChars > 0
    ) {
      const separatorLen = trimmedPrompt.length > 0 ? 2 : 0;
      const availableForBlock = maxTotalChars - trimmedPrompt.length - separatorLen;
      effectiveBlock = fitContextBlockToBudget(rawBlock, availableForBlock);
    }

    if (!effectiveBlock) {
      return {
        prompt,
        contextBlock: rawBlock,
        resolved: res.items,
        unresolved: res.unresolved,
        injected: false,
        error: null,
      };
    }

    let assembled: string;
    if (!trimmedPrompt) {
      assembled = effectiveBlock;
    } else if (placement === 'append') {
      assembled = `${prompt.trimEnd()}\n\n${effectiveBlock}`;
    } else {
      assembled = `${effectiveBlock}\n\n${prompt.trimStart()}`;
    }

    return {
      prompt: assembled,
      contextBlock: rawBlock,
      resolved: res.items,
      unresolved: res.unresolved,
      injected: true,
      error: null,
    };
  } catch (err: unknown) {
    if (!gracefulFallback) {
      throw err;
    }
    return {
      prompt,
      contextBlock: '',
      resolved: [],
      unresolved: deduped.map((ref) => ({
        kind: ref.kind,
        id: ref.id,
        reason: 'query_failed' as const,
      })),
      injected: false,
      error: err,
    };
  }
}

export default function ReferenceChipsBar({
  references,
  onRemove,
  onClear,
  maxCount = MAX_WORKBENCH_REFERENCES,
  disabled = false,
  resolving = false,
  className,
  style,
}: ReferenceChipsBarProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const zh = isZhLanguage(i18n.language);

  const visibleRefs = dedupeWorkbenchReferences(references, maxCount);
  if (visibleRefs.length === 0) return null;

  const atLimit = visibleRefs.length >= maxCount;

  return (
    <div
      role="region"
      aria-label={t('workbench.mentions.chipsAria', {
        defaultValue: zh ? '已挂载的业务实体引用' : 'Attached entity references',
      })}
      data-testid="workbench-reference-chips-bar"
      className={className}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '6px 8px',
        marginBottom: 6,
        borderRadius: token.borderRadiusSM,
        background: token.colorFillAlter,
        border: `1px solid ${token.colorBorderSecondary}`,
        ...style,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 11,
          color: atLimit ? token.colorWarningText : token.colorTextSecondary,
          fontVariantNumeric: 'tabular-nums',
          flexShrink: 0,
        }}
      >
        <LinkOutlined aria-hidden />
        <span>
          {t('workbench.mentions.chipsCounter', {
            count: visibleRefs.length,
            max: maxCount,
            defaultValue: zh
              ? '已引用 {{count}}/{{max}}'
              : 'Refs {{count}}/{{max}}',
          })}
        </span>
      </span>

      {visibleRefs.map((ref) => {
        const visual = getChipKindVisual(ref.kind, zh);
        const removeLabel = t('workbench.mentions.removeRef', {
          label: ref.label,
          defaultValue: zh
            ? `移除引用 ${ref.label}`
            : `Remove reference ${ref.label}`,
        });

        const tooltipContent = (
          <div style={{ maxWidth: 280 }}>
            <div style={{ fontWeight: 600, fontSize: 12 }}>
              {visual.label} · {ref.label}
            </div>
            {ref.insertToken ? (
              <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                <code>{ref.insertToken}</code>
              </div>
            ) : null}
            {ref.subtitle ? (
              <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                {ref.subtitle}
              </div>
            ) : null}
          </div>
        );

        return (
          <Tooltip key={`${ref.kind}:${ref.id}`} title={tooltipContent}>
            <Tag
              color={visual.tagColor}
              icon={visual.icon}
              closable={!disabled && !resolving}
              closeIcon={
                <span aria-label={removeLabel} title={removeLabel}>
                  ×
                </span>
              }
              onClose={(e) => {
                e.preventDefault();
                if (!disabled && !resolving) {
                  onRemove(ref);
                }
              }}
              data-testid={`reference-chip-${ref.kind}-${ref.id}`}
              style={{
                marginInlineEnd: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                maxWidth: 230,
                fontSize: 12,
                lineHeight: '20px',
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {ref.label}
              </span>
              {ref.badge ? (
                <span
                  style={{
                    fontSize: 10,
                    opacity: 0.8,
                    paddingInline: 4,
                    borderRadius: token.borderRadiusXS,
                    background: token.colorBgContainer,
                    flexShrink: 0,
                  }}
                >
                  {ref.badge}
                </span>
              ) : null}
            </Tag>
          </Tooltip>
        );
      })}

      {resolving ? (
        <span
          data-testid="workbench-reference-chips-resolving"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            marginInlineStart: 'auto',
            fontSize: 11,
            color: token.colorTextSecondary,
          }}
        >
          <Spin size="small" />
          <Text type="secondary" style={{ fontSize: 11 }}>
            {t('workbench.mentions.resolving', {
              defaultValue: zh ? '装配引用上下文…' : 'Resolving context…',
            })}
          </Text>
        </span>
      ) : onClear && visibleRefs.length > 1 && !disabled ? (
        <Button
          type="link"
          size="small"
          onClick={onClear}
          data-testid="workbench-reference-chips-clear"
          style={{
            marginInlineStart: 'auto',
            paddingInline: 4,
            height: 20,
            fontSize: 11,
          }}
        >
          {t('workbench.mentions.clearAll', {
            defaultValue: zh ? '清空' : 'Clear',
          })}
        </Button>
      ) : null}
    </div>
  );
}
