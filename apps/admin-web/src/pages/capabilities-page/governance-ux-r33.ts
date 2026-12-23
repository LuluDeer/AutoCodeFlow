/**
 * R33 · 能力治理 UX 的纯函数：移交前后值差异 + 启停确认里的「现有来源」展示。
 *
 * 口径（lead R33 裁决）：启停资格只由后端 PATCH /capabilities/:id 的现有校验
 * 决定——builtin/folder 等合法来源仍可启停。前端**不**复制 source-policy 的
 * 白名单/正则，也不设 marketplace-only 的启停资格 gate（R34 已删除未接线的旧 gate）；
 * 这里只陈述 DTO 已有的 source 数据，不声称「后端资格」。
 */
import type { Capability } from '../../api/capabilities';
import { optionLabel, sourceOptions, type Translate } from './options';

export type TransferField = 'owner' | 'backer';
export type TransferDiffStatus = 'missing' | 'same' | 'changed';

export interface TransferDiffRow {
  field: TransferField;
  /** 当前落库值（null = 未设置）。 */
  current: string | null;
  /** 提交时会发送的 trim 后新值（'' = 尚未填写，双签必填会挡住提交）。 */
  next: string;
  status: TransferDiffStatus;
}

export interface TransferDraft {
  owner: string;
  backer: string;
}

/**
 * 移交前后值对比：current 来自列表行，next 是输入框的 trim 后值。
 * 空草稿 = missing（必填未填，不会「清空」原值）；与当前值相同 = same。
 */
export function buildTransferDiff(
  target: Pick<Capability, 'owner' | 'backer'> | null,
  draft: TransferDraft,
): TransferDiffRow[] {
  return (['owner', 'backer'] as const).map((field) => {
    const current = target?.[field] ?? null;
    const next = (field === 'owner' ? draft.owner : draft.backer).trim();
    const status: TransferDiffStatus =
      next.length === 0
        ? 'missing'
        : next === (current ?? '').trim()
          ? 'same'
          : 'changed';
    return { field, current, next, status };
  });
}

/** 双签必填：两项都有 trim 后非空新值才可提交（与后端 TransferCapabilityDto 同口径）。 */
export function isTransferDraftComplete(rows: readonly TransferDiffRow[]): boolean {
  return rows.every((row) => row.status !== 'missing');
}

/** 启停确认里的「现有来源」——只陈述数据，不声称是后端资格。 */
export function capabilitySourceSummary(
  t: Translate,
  source: Capability['source'] | null | undefined,
): string {
  if (!source || typeof source.type !== 'string' || source.type.length === 0) {
    return t('capabilities.source.unknown');
  }
  const label = optionLabel(sourceOptions(t), source.type);
  const ref = typeof source.ref === 'string' ? source.ref.trim() : '';
  return ref ? `${label} · ${ref}` : label;
}
