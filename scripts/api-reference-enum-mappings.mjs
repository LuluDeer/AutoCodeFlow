/**
 * 形态 D：手写字面量数组 ↔ 源码 enum 的**人工确认映射表**（纯数据，无判据逻辑）。
 *
 * 为什么不是运行时按值域自动发现：
 *   ① 字面量数组是手写第二事实源。源码加值后数组不跟（反证 3 正是此形态），此时
 *      旧数组不再等于源码值域 —— 任何「值相等才建立映射」的自动发现都会在漂移
 *      发生的那一刻失配，把错误静默降级成「未覆盖」（假绿）。
 *   ② 反过来按子集/属性名自动匹配，会把 `UpgradeAllSkippedItemDto.status`
 *      （只列 pending/deploying/upgrading 三个**在途**状态）这类刻意子集误判成
 *      漂移（假红）。本仓这类故意子集至少有 3 处。
 *   所以只收「审计时人工确认值域与语义都对应、且全仓唯一」的配对；每条都写明依据，
 *   未登记的数组不参与硬校验（宁可不覆盖，也不假红/假绿）。唯一匹配口径 =
 *   同一业务模块 + 属性名有命名线索（property 去符号后是 enum 名去符号后的子串）+
 *   值集合完全相同；多个 enum 同值域或跨模块同名值域一律不登记（进未覆盖清单）。
 *
 * `valueSource: "keys-lowercase"`：数字枚举的 PG label = 成员名小写
 * （TaskPriority 1..4 ↔ low/normal/high/critical；与 check-enum-drift.mjs 的
 * TS_TO_PG.TaskPriority 同款口径，见 task.entity.ts normalizeTaskPriority 注释）。
 */
export const LITERAL_ENUM_MAPPINGS = [
  {
    schema: "AppDeploymentResponseDto",
    property: "status",
    enum: "DeploymentStatus",
    why: "app_deployment.entity.ts 的 DeploymentStatus 六值全集；property 名 status 与描述「app_deployments 行响应形态」指向同一列，本模块无第二个同值域 enum",
  },
  {
    schema: "AppReleaseRowDto",
    property: "deploymentStatus",
    enum: "DeploymentStatus",
    why: "属性注释逐字写「最近一次部署状态（pending/deploying/running/stopped/failed/upgrading）」，值域与 DeploymentStatus 完全相同",
  },
  {
    schema: "AppDeploymentResponseDto",
    property: "rolloutState",
    enum: "RolloutState",
    why: "属性描述「金丝雀发布阶段（DEP-02）」+ 五值 pending/probing/promoted/failed/rolled_back = RolloutState 全集（DEP-02 灰度批次状态）",
  },
  {
    schema: "AppDeploymentResponseDto",
    property: "triggerType",
    enum: "DeploymentTriggerType",
    why: "属性描述「触发语义（FEAT-20 持久化列）」+ 四值 manual/upgrade/rollback/approval = DeploymentTriggerType 全集（FEAT-20 迁移 1790000000004）",
  },
  {
    schema: "AppDeploymentEventRowDto",
    property: "triggerType",
    enum: "DeploymentTriggerType",
    why: "属性描述逐字点名「动作语义（DeploymentTriggerType）」且四值与实体 enum 相同",
  },
  {
    schema: "ExecutorResponseDto",
    property: "status",
    enum: "ExecutorStatus",
    why: "executor.entity.ts 的 ExecutorStatus（online/offline）；property status 对应实体 status 列，本模块唯一同值域 enum",
  },
  {
    schema: "ExecutorPickerItemDto",
    property: "status",
    enum: "ExecutorStatus",
    why: "轻量选择项 DTO 的 status 仍是执行器行状态，两值与 ExecutorStatus 相同（同属 executor 模块）",
  },
  {
    schema: "ExecutorResponseDto",
    property: "offlineReason",
    enum: "ExecutorOfflineReason",
    why: "属性描述「离线原因（在线时为 null）」+ manual/stale_timeout = ExecutorOfflineReason 全集（P1-24）",
  },
  {
    schema: "ExecutorResponseDto",
    property: "type",
    enum: "ExecutorType",
    why: "property type 对应 executor.entity.ts 的 type 列（executor_type_enum: python/node/universal）；executor-package 模块的同值域 type 是**另一个** enum（ExecutorPackageType），已因模块不同被排除",
  },
  {
    schema: "AppDeploymentResponseDto",
    property: "runMode",
    enum: "RunMode",
    why: "属性 enum 三值 once/daemon/scheduled = RunMode 全集；对应 app_deployments.runMode 列",
  },
  {
    schema: "AppReleaseRowDto",
    property: "runMode",
    enum: "RunMode",
    why: "属性注释「执行模式 once/daemon/scheduled（app_deployments.runMode）」与 RunMode 全集相同",
  },
  {
    schema: "AppDeploymentEventRowDto",
    property: "eventType",
    enum: "AppDeploymentEventType",
    why: "属性 enum 九值 deploy_created…stuck_failed = AppDeploymentEventType 全集（部署事件流动作类型）",
  },
  {
    schema: "TaskResponseDto",
    property: "codeSource",
    enum: "TaskCodeSource",
    why: "DTO 写 `enum: [Object.values(TaskCodeSource), null]` 直引（openapi 为嵌套数组）；属性名 codeSource 与 TaskCodeSource 命名线索一致",
  },
  {
    schema: "UserResponseDto",
    property: "role",
    enum: "UserRole",
    why: "属性 enum admin/user = UserRole 全集（用户响应角色，同属 users 模块）",
  },
  {
    schema: "TaskResponseDto",
    property: "priority",
    enum: "TaskPriority",
    valueSource: "keys-lowercase",
    why: "属性描述「以 PG 枚举标签的形态存储（并返回）；写入时会把数字输入归一化」+ low/normal/high/critical = TaskPriority 成员名小写（1..4）",
  },
];
