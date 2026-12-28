/**
 * R40-W2：员工周期汇总（日报 / 周报）页面局部窄契约（与后端 `employee-digest` 模块逐字段对齐）。
 *
 * 时间字段后端返回 ISO 字符串，前端按 string | null 处理；成功率无样本时后端给 null，
 * 前端不自行推算为 0%。后端端点基址 `/api/employee-digests`：
 * - `GET    /employee-digests`                       分页列表（employeeId/periodType/page/pageSize）
 * - `GET    /employee-digests/accessible-employees`   当前用户可访问员工
 * - `POST   /employee-digests/generate`               手动生成（同周期幂等更新）
 * - `GET    /employee-digests/:id`                    汇总详情
 * - `GET    /employee-digests/subscriptions/list`      订阅计划列表
 * - `POST   /employee-digests/subscriptions`          新建订阅
 * - `PATCH  /employee-digests/subscriptions/:id`       更新订阅
 * - `DELETE /employee-digests/subscriptions/:id`       删除订阅
 */

/** 周期类型：日报 / 周报。 */
export type DigestPeriodType = 'daily' | 'weekly';

/** 触发来源：订阅定时扫描 / 手动立即生成。 */
export type DigestTriggerSource = 'cron' | 'manual';

/** 生成状态：ready 已生成；failed 生成失败。 */
export type DigestStatus = 'ready' | 'failed';

/** 汇总结构化指标。 */
export interface DigestMetrics {
  createdCount: number;
  completedCount: number;
  failedCount: number;
  activeCount: number;
  /** 成功率 0-100；无样本为 null。 */
  successRate: number | null;
  proactiveReportCount: number;
  urgentReportCount: number;
  highlightTitles: string[];
  blockerSummaries: string[];
}

/** 汇总行 / 详情。 */
export interface Digest {
  id: string;
  employeeId: string;
  periodType: DigestPeriodType;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  triggerSource: DigestTriggerSource;
  status: DigestStatus;
  contentMarkdown: string | null;
  metrics: DigestMetrics | null;
  generatedBy: string;
  deliveredAt: string | null;
  error: string | null;
  createdAt: string;
}

/** 汇总分页信封。 */
export interface DigestPage {
  data: Digest[];
  total: number;
  page: number;
  pageSize: number;
}

/** 当前用户可访问的员工（选择器用）。 */
export interface AccessibleEmployee {
  id: string;
  name: string;
  title: string | null;
}

/** 订阅计划。 */
export interface Subscription {
  id: string;
  employeeId: string;
  periodType: DigestPeriodType;
  enabled: boolean;
  hour: number;
  minute: number;
  weekday: number;
  timezone: string;
  notifyEnabled: boolean;
  createdByUserId: number | null;
  lastDeliveredPeriodLabel: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 订阅计划列表信封。 */
export interface SubscriptionList {
  data: Subscription[];
}

/** 汇总列表查询参数。 */
export interface DigestListParams {
  employeeId?: string;
  periodType?: DigestPeriodType;
  page: number;
  pageSize: number;
}

/** POST /generate 请求体。 */
export interface GenerateDigestBody {
  employeeId: string;
  periodType: DigestPeriodType;
  periodLabel?: string;
}

/** POST /subscriptions 请求体。 */
export interface CreateSubscriptionBody {
  employeeId: string;
  periodType: DigestPeriodType;
  hour?: number;
  minute?: number;
  weekday?: number;
  timezone?: string;
  notifyEnabled?: boolean;
}

/** PATCH /subscriptions/:id 请求体。 */
export interface UpdateSubscriptionBody {
  enabled?: boolean;
  hour?: number;
  minute?: number;
  weekday?: number;
  notifyEnabled?: boolean;
}
