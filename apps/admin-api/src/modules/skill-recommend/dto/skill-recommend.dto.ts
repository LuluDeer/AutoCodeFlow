/** 推荐理由码闭包（W3-6）。 */
export const REASON_CODES = [
  "team_used_not_installed",
  "highly_rated",
  "team_popular",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** 推荐列表条目读模型。 */
export interface RecommendationItemDto {
  id: string;
  key: string;
  label: string;
  kind: string;
  version: string;
  reasonCode: ReasonCode;
  /** 团队内均分（评价数不足时为 null）。 */
  ratingAvg: number | null;
  reviewCount: number;
  teamInstallCount: number;
  teamFavoriteCount: number;
}

/** 推荐列表响应信封。 */
export interface RecommendationListDto {
  data: RecommendationItemDto[];
  total: number;
  page: number;
  pageSize: number;
}

/** 可升级条目读模型。 */
export interface UpgradeItemDto {
  capabilityId: string;
  capabilityKey: string;
  label: string;
  installedVersion: string;
  latestVersion: string;
}

/** 手动触发升级检查结果。 */
export interface CheckUpgradesResultDto {
  /** 本次扫描到的可升级技能数。 */
  checked: number;
  /** 本次新投递提醒数（去重后）。 */
  notified: number;
}
