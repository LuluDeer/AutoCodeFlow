/** R16 待我处理面板 exports（供集成方挂载）。 */
export { NeedsYouPanel, default } from './NeedsYouPanel';
export type {
  NeedsYouDecisionResult,
  NeedsYouDecideResult,
  NeedsYouPanelProps,
} from './NeedsYouPanel';
export * from './needs-you-model';
export * from './needs-you-aggregate';
export * from './needs-you-seen-store';
export { useAggregatedNeedsYouItems } from './use-needs-you-aggregation';
export type { UseAggregatedNeedsYouItemsInput } from './use-needs-you-aggregation';
export { NEEDS_YOU_POLL_INTERVAL_MS } from './use-needs-you-aggregation';
export { decideNeedsYouViaBridge } from './needs-you-bridge';
export type { NeedsYouBridgeResult } from './needs-you-bridge';
export { needsYouT } from './texts-needs-you';
export type { NeedsYouTextKey } from './texts-needs-you';
