import { Repository } from "typeorm";
import { AppDeployment } from "./entities/app-deployment.entity";
import { ApplicationVersion } from "./entities/application-version.entity";
import { ApplicationShare } from "./entities/application-share.entity";
import { ExecutorService } from "../executor/executor.service";
import { AuditService } from "../audit/audit.service";
import { NotificationService } from "../notification/notification.service";
import { ExecutorBindingService } from "../executor/executor-binding.service";

/**
 * R88-B3: ApplicationService 的 7 个 @Optional 协作者聚合对象。
 * 逐项语义与旧的位置参数表等价（缺席 ⇒ 该字段 null/undefined ⇒ 既有降级路径）。
 */
export interface ApplicationServiceOptionalDeps {
  deploymentRepo: Repository<AppDeployment> | null | undefined;
  executorService: ExecutorService | null | undefined;
  audit: AuditService | null | undefined;
  versionRepo: Repository<ApplicationVersion> | null | undefined;
  notificationService: NotificationService | null | undefined;
  bindings: ExecutorBindingService | null | undefined;
  shareRepo: Repository<ApplicationShare> | null | undefined;
}

/** DI 令牌：ApplicationModule 用 useFactory 把这 7 个可选协作者聚成上面的对象。 */
export const APPLICATION_SERVICE_OPTIONAL_DEPS = Symbol(
  "APPLICATION_SERVICE_OPTIONAL_DEPS",
);
