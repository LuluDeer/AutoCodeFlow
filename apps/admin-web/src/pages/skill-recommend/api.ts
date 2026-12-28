/**
 * 团队技能推荐 / 升级提醒 API。
 *
 * 后端来源：admin-api `SkillRecommendController`（`@Controller("skill-recommend")`，
 * 全局前缀 `/api`；JWT 当前用户，推荐与可升级列表均按当前用户归属过滤）。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message`），页面 catch 用 `showApiError` / `getErrMsg` 归一。
 */
import { client } from '../../api/client';

/** 推荐理由码闭包（与后端 `REASON_CODES` 对齐）。 */
export type ReasonCode = 'team_used_not_installed' | 'highly_rated' | 'team_popular';

/** 团队推荐条目（与后端 `RecommendationItemDto` 一一对应）。 */
export interface RecommendationItem {
  id: string;
  key: string;
  label: string;
  kind: string;
  version: string;
  reasonCode: ReasonCode;
  /** 团队内均分，评价数不足为 null。 */
  ratingAvg: number | null;
  reviewCount: number;
  teamInstallCount: number;
  teamFavoriteCount: number;
}

/** 推荐列表信封（SQL 层分页）。 */
export interface RecommendationList {
  data: RecommendationItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 可升级条目（与后端 `UpgradeItemDto` 一一对应）。 */
export interface UpgradeItem {
  capabilityId: string;
  capabilityKey: string;
  label: string;
  installedVersion: string;
  latestVersion: string;
}

/** 手动触发升级检查结果（与后端 `CheckUpgradesResultDto` 一一对应）。 */
export interface CheckUpgradesResult {
  /** 本次扫描到的可升级技能数。 */
  checked: number;
  /** 去重后本次新投递提醒数。 */
  notified: number;
}

/** GET /api/skill-recommend/recommendations?page&pageSize —— 当前用户视角团队推荐。 */
export function listRecommendations(params?: {
  page?: number;
  pageSize?: number;
}): Promise<RecommendationList> {
  return client.get('/skill-recommend/recommendations', { params });
}

/** GET /api/skill-recommend/upgrades —— 我已安装但有新版本的技能列表（只读，不投递）。 */
export function listUpgrades(): Promise<UpgradeItem[]> {
  return client.get('/skill-recommend/upgrades');
}

/** POST /api/skill-recommend/upgrades/check —— 立即检查并向订阅者投递升级提醒（去重）。 */
export function checkUpgrades(): Promise<CheckUpgradesResult> {
  return client.post('/skill-recommend/upgrades/check', {});
}
