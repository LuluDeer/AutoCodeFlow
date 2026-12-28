import {
  CORE_NOTIFICATION_EVENT_TYPES,
  type NotificationEventCatalogItem,
  type NotificationTemplateChannel,
  type NotificationTemplateFormat,
  type NotificationTemplateSampleValue,
  type NotificationTemplateView,
} from '../../api/notificationTemplates';

export interface TemplateDraft {
  name: string;
  format: NotificationTemplateFormat;
  enabled: boolean;
  titleTemplate: string;
  bodyTemplate: string;
}

export interface ResolvedTemplateContext {
  /** Whether an exact persisted custom row exists for `(eventType, channel)`. */
  hasExactCustom: boolean;
  /** Exact saved row for `(eventType, channel)` if present (custom or builtin for `all`). */
  exactTemplate: NotificationTemplateView | null;
  /** Effective template currently governing `(eventType, channel)` (exact -> all -> first matching). */
  effectiveTemplate: NotificationTemplateView | null;
  /** Built-in reference template (`all` row with `titleTemplateEn`/`bodyTemplateEn`) if available. */
  allTemplate: NotificationTemplateView | null;
  /** True when `channel !== 'all'` and no exact custom row exists for that channel. */
  isInherited: boolean;
}

export interface EventListRow {
  eventType: string;
  isCore: boolean;
  catalog: NotificationEventCatalogItem | null;
  /** All templates belonging to this eventType across all channels. */
  templates: NotificationTemplateView[];
  /** Specific channels (excluding 'all') that have saved custom overrides. */
  customChannels: NotificationTemplateChannel[];
  /** Resolution for the currently active channel filter. */
  resolved: ResolvedTemplateContext;
}

export type SampleVariablesParseResult =
  | {
      ok: true;
      variables: Record<string, NotificationTemplateSampleValue>;
    }
  | {
      ok: false;
      reason: 'syntax' | 'not_object';
      errorMessage?: string;
    };

const CORE_EVENT_SET: ReadonlySet<string> = new Set(CORE_NOTIFICATION_EVENT_TYPES);

export function resolveTemplateForChannel(
  eventType: string,
  channel: NotificationTemplateChannel,
  items: readonly NotificationTemplateView[],
): ResolvedTemplateContext {
  const eventItems = items.filter((item) => item.eventType === eventType);
  const exact = eventItems.find((item) => item.channel === channel) ?? null;
  const allRow = eventItems.find((item) => item.channel === 'all') ?? null;

  const hasExactCustom = exact !== null && exact.source === 'custom';
  const effectiveTemplate = exact ?? allRow ?? eventItems[0] ?? null;
  const isInherited = channel !== 'all' && !hasExactCustom;

  return {
    hasExactCustom,
    exactTemplate: exact,
    effectiveTemplate,
    allTemplate: allRow,
    isInherited,
  };
}

export function buildEventListRows(
  items: readonly NotificationTemplateView[],
  eventCatalog: readonly NotificationEventCatalogItem[],
  activeChannel: NotificationTemplateChannel,
): EventListRow[] {
  const catalogMap = new Map<string, NotificationEventCatalogItem>();
  for (const entry of eventCatalog) {
    catalogMap.set(entry.eventType, entry);
  }

  const orderedEventTypes: string[] = [...CORE_NOTIFICATION_EVENT_TYPES];
  const seen = new Set<string>(orderedEventTypes);

  for (const entry of eventCatalog) {
    if (!seen.has(entry.eventType)) {
      orderedEventTypes.push(entry.eventType);
      seen.add(entry.eventType);
    }
  }
  for (const item of items) {
    if (!seen.has(item.eventType)) {
      orderedEventTypes.push(item.eventType);
      seen.add(item.eventType);
    }
  }

  return orderedEventTypes.map((eventType) => {
    const templates = items.filter((item) => item.eventType === eventType);
    const customChannels = templates
      .filter((item) => item.source === 'custom' && item.channel !== 'all')
      .map((item) => item.channel);
    return {
      eventType,
      isCore: CORE_EVENT_SET.has(eventType),
      catalog: catalogMap.get(eventType) ?? null,
      templates,
      customChannels,
      resolved: resolveTemplateForChannel(eventType, activeChannel, templates),
    };
  });
}

export function buildDraftFromContext(
  context: ResolvedTemplateContext,
  eventType: string,
  channel: NotificationTemplateChannel,
  channelDisplayName: string,
  catalog: NotificationEventCatalogItem | null,
  isZh: boolean,
): TemplateDraft {
  const base = context.effectiveTemplate;
  if (context.hasExactCustom && context.exactTemplate) {
    return {
      name: context.exactTemplate.name,
      format: context.exactTemplate.format,
      enabled: context.exactTemplate.enabled,
      titleTemplate: context.exactTemplate.titleTemplate,
      bodyTemplate: context.exactTemplate.bodyTemplate,
    };
  }

  // Inherited or built-in default
  const fallbackTitle =
    !isZh && base?.titleTemplateEn
      ? base.titleTemplateEn
      : (base?.titleTemplate ?? '');
  const fallbackBody =
    !isZh && base?.bodyTemplateEn
      ? base.bodyTemplateEn
      : (base?.bodyTemplate ?? '');
  const baseEventName = catalog
    ? isZh
      ? catalog.label
      : catalog.labelEn
    : eventType;
  const derivedName =
    channel === 'all'
      ? (base?.name ?? baseEventName)
      : `${baseEventName} · ${channelDisplayName}`;

  return {
    name: derivedName,
    format: base?.format ?? catalog?.defaultFormat ?? 'markdown',
    enabled: base ? base.enabled : true,
    titleTemplate: fallbackTitle,
    bodyTemplate: fallbackBody,
  };
}

export function isDraftDirty(
  draft: TemplateDraft,
  baseline: TemplateDraft,
): boolean {
  return (
    draft.name !== baseline.name ||
    draft.format !== baseline.format ||
    draft.enabled !== baseline.enabled ||
    draft.titleTemplate !== baseline.titleTemplate ||
    draft.bodyTemplate !== baseline.bodyTemplate
  );
}

export function buildDefaultSampleObject(
  catalog: NotificationEventCatalogItem | null | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!catalog) return result;
  for (const variable of catalog.variables) {
    result[variable.key] = variable.example;
  }
  return result;
}

export function formatSampleJson(
  obj: Record<string, NotificationTemplateSampleValue>,
): string {
  return JSON.stringify(obj, null, 2);
}

export function parseSampleVariablesJson(raw: string): SampleVariablesParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, variables: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: 'syntax', errorMessage: msg };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_object' };
  }

  const normalized: Record<string, NotificationTemplateSampleValue> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (
      val === null ||
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      normalized[key] = val;
    } else if (val !== undefined) {
      normalized[key] = JSON.stringify(val);
    }
  }
  return { ok: true, variables: normalized };
}

export function eventCategoryTagColor(eventType: string): string {
  if (eventType === 'task.failed') return 'red';
  if (eventType === 'task.succeeded') return 'green';
  if (eventType === 'approval.pending') return 'blue';
  if (eventType === 'approval.escalated') return 'volcano';
  if (eventType === 'employee.duty_missed') return 'orange';
  if (eventType === 'budget.threshold') return 'gold';
  if (eventType === 'executor.offline') return 'magenta';
  return 'default';
}

export function channelTagColor(channel: NotificationTemplateChannel): string {
  switch (channel) {
    case 'all':
      return 'blue';
    case 'email':
      return 'geekblue';
    case 'feishu':
      return 'cyan';
    case 'dingtalk':
      return 'processing';
    case 'wecom':
      return 'green';
    case 'slack':
      return 'purple';
    case 'webhook':
      return 'default';
  }
}
