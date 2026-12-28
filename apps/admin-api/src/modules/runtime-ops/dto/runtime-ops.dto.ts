import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import {
  BANNER_ACTION_LABEL_MAX_LENGTH,
  BANNER_ACTION_URL_MAX_LENGTH,
  BANNER_AUDIENCES,
  BANNER_MESSAGE_MAX_LENGTH,
  BANNER_SEVERITIES,
  BANNER_STATUSES,
  BANNER_TITLE_MAX_LENGTH,
  EVENT_LOOP_STATUSES,
  STORAGE_BUCKET_IDS,
  STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS,
  type BannerAudience,
  type BannerSeverity,
  type BannerStatus,
  type EventLoopStatus,
  type StorageBucketId,
} from "../runtime-ops.types";

// ─── Banner Request DTOs ────────────────────────────────────────────────────

export class CreateWorkspaceBannerDto {
  @ApiProperty({
    description: "公告标题（自动清理控制字符与 HTML 标签，最长 120 字符）",
    example: "数据库例行维护通知",
    maxLength: BANNER_TITLE_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(BANNER_TITLE_MAX_LENGTH)
  title: string;

  @ApiProperty({
    description:
      "公告正文（支持纯文本与安全 Markdown 语法，自动剔除脚本和危险链接，最长 1000 字符）",
    example:
      "系统将于今晚 02:00–03:00 进行数据库维护，期间任务提交将短暂暂停。",
    maxLength: BANNER_MESSAGE_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(BANNER_MESSAGE_MAX_LENGTH)
  message: string;

  @ApiPropertyOptional({
    enum: [...BANNER_SEVERITIES],
    default: "info",
    description: "公告级别：info（普通通知）| warning（预警）| danger（紧急）",
  })
  @IsOptional()
  @IsIn(BANNER_SEVERITIES)
  severity?: BannerSeverity;

  @ApiPropertyOptional({
    enum: [...BANNER_AUDIENCES],
    default: "all",
    description: "受众角色：all（全员）| admin（仅管理员）| user（仅普通成员）",
  })
  @IsOptional()
  @IsIn(BANNER_AUDIENCES)
  audience?: BannerAudience;

  @ApiPropertyOptional({
    default: true,
    description: "是否允许终端用户自行关闭隐藏（每用户独立生效）",
  })
  @IsOptional()
  @IsBoolean()
  dismissible?: boolean;

  @ApiPropertyOptional({
    default: true,
    description: "是否立即启用（false 表示暂存草稿/手动停用）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效开始时间（ISO-8601）；省略或 null 表示立即生效",
    example: "2026-12-27T02:00:00.000Z",
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效结束时间（ISO-8601）；省略或 null 表示长期有效",
    example: "2026-12-27T03:00:00.000Z",
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "可选操作按钮文案（最长 48 字符）",
    example: "查看变更说明",
    maxLength: BANNER_ACTION_LABEL_MAX_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(BANNER_ACTION_LABEL_MAX_LENGTH)
  actionLabel?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "可选操作按钮链接（仅允许 http://、https:// 或站内 / 相对路径）",
    example: "/settings",
    maxLength: BANNER_ACTION_URL_MAX_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(BANNER_ACTION_URL_MAX_LENGTH)
  actionUrl?: string | null;
}

export class UpdateWorkspaceBannerDto {
  @ApiPropertyOptional({
    description: "公告标题（最长 120 字符）",
    maxLength: BANNER_TITLE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(BANNER_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    description: "公告正文（最长 1000 字符）",
    maxLength: BANNER_MESSAGE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(BANNER_MESSAGE_MAX_LENGTH)
  message?: string;

  @ApiPropertyOptional({
    enum: [...BANNER_SEVERITIES],
    description: "公告级别：info | warning | danger",
  })
  @IsOptional()
  @IsIn(BANNER_SEVERITIES)
  severity?: BannerSeverity;

  @ApiPropertyOptional({
    enum: [...BANNER_AUDIENCES],
    description: "受众角色：all | admin | user",
  })
  @IsOptional()
  @IsIn(BANNER_AUDIENCES)
  audience?: BannerAudience;

  @ApiPropertyOptional({ description: "是否允许用户关闭隐藏" })
  @IsOptional()
  @IsBoolean()
  dismissible?: boolean;

  @ApiPropertyOptional({ description: "是否启用该公告" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效开始时间（ISO-8601）；传 null 清除开始时间限制",
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效结束时间（ISO-8601）；传 null 清除结束时间限制",
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "可选操作按钮文案；传 null 清除",
    maxLength: BANNER_ACTION_LABEL_MAX_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(BANNER_ACTION_LABEL_MAX_LENGTH)
  actionLabel?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "可选操作按钮链接；传 null 清除",
    maxLength: BANNER_ACTION_URL_MAX_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(BANNER_ACTION_URL_MAX_LENGTH)
  actionUrl?: string | null;
}

// ─── Storage Cleanup Request DTO ────────────────────────────────────────────

export class StorageCleanupDto {
  @ApiPropertyOptional({
    type: [String],
    enum: [...STORAGE_BUCKET_IDS],
    description:
      "要清理的受控存储桶白名单；省略时对全部 4 个受控临时/缓存目录执行扫描或清理",
    example: ["agent-spill", "runtime-temp"],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @ArrayMaxSize(STORAGE_BUCKET_IDS.length)
  @IsIn(STORAGE_BUCKET_IDS, { each: true })
  buckets?: StorageBucketId[];

  @ApiPropertyOptional({
    default: STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
    minimum: STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS,
    maximum: STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
    description:
      "仅清理修改时间早于指定小时数的文件（最小 1 小时，最大 8760 小时，默认 24 小时）",
  })
  @IsOptional()
  @IsInt()
  @Min(STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS)
  @Max(STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS)
  olderThanHours?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      "演练模式：默认 true 仅预览待清理文件与可释放字节数，不删除磁盘文件；设为 false 时必须同时传入 confirm=true",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "二次确认闸门：当 dryRun=false 时必须显式传入 confirm=true 才会执行真实删除",
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

// ─── Response DTOs (Swagger Schema 完整覆盖) ─────────────────────────────────

export class WorkspaceBannerViewDto {
  @ApiProperty({ description: "公告唯一标识（UUID）" })
  id: string;

  @ApiProperty({ description: "公告标题" })
  title: string;

  @ApiProperty({ description: "净化后的公告正文" })
  message: string;

  @ApiProperty({ enum: [...BANNER_SEVERITIES], description: "公告级别" })
  severity: BannerSeverity;

  @ApiProperty({ enum: [...BANNER_AUDIENCES], description: "目标受众角色" })
  audience: BannerAudience;

  @ApiProperty({ description: "是否允许用户关闭隐藏" })
  dismissible: boolean;

  @ApiProperty({ description: "是否已启用" })
  enabled: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效开始时间（ISO-8601）",
  })
  startsAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "生效结束时间（ISO-8601）",
  })
  endsAt: string | null;

  @ApiPropertyOptional({ nullable: true, description: "可选操作按钮文案" })
  actionLabel: string | null;

  @ApiPropertyOptional({ nullable: true, description: "可选操作按钮链接" })
  actionUrl: string | null;

  @ApiProperty({ description: "创建时间（ISO-8601）" })
  createdAt: string;

  @ApiProperty({ description: "最近更新时间（ISO-8601）" })
  updatedAt: string;

  @ApiPropertyOptional({ nullable: true, description: "创建人用户名" })
  createdBy: string | null;

  @ApiPropertyOptional({ nullable: true, description: "最近更新人用户名" })
  updatedBy: string | null;

  @ApiProperty({
    enum: [...BANNER_STATUSES],
    description: "当前实时状态（active | scheduled | disabled | expired）",
  })
  status: BannerStatus;
}

export class DeleteWorkspaceBannerResultDto {
  @ApiProperty({ description: "删除结果标识", enum: [true] })
  deleted: true;

  @ApiProperty({ description: "被删除的公告 ID" })
  id: string;
}

export class EventLoopMemorySnapshotDto {
  @ApiProperty({ description: "V8 堆已用内存（MB）" })
  heapUsedMb: number;

  @ApiProperty({ description: "V8 堆总容量（MB）" })
  heapTotalMb: number;

  @ApiProperty({ description: "进程常驻集内存 RSS（MB）" })
  rssMb: number;

  @ApiProperty({ description: "外部缓冲占用内存（MB）" })
  externalMb: number;
}

export class EventLoopSnapshotDto {
  @ApiProperty({ description: "快照采集时间（ISO-8601）" })
  capturedAt: string;

  @ApiProperty({ description: "当前统计窗口起始时间（ISO-8601）" })
  windowStartedAt: string;

  @ApiProperty({
    enum: [...EVENT_LOOP_STATUSES],
    description: "事件循环健康状态（healthy | degraded | stalled）",
  })
  status: EventLoopStatus;

  @ApiProperty({ description: "事件循环采样器是否处于激活状态" })
  monitorActive: boolean;

  @ApiProperty({ description: "直方图采样分辨率（毫秒）", example: 20 })
  resolutionMs: number;

  @ApiProperty({ description: "降级预警阈值（毫秒）", example: 100 })
  degradedThresholdMs: number;

  @ApiProperty({ description: "卡顿告警阈值（毫秒）", example: 250 })
  stallThresholdMs: number;

  @ApiProperty({ description: "事件循环延迟 P50（毫秒）" })
  p50Ms: number;

  @ApiProperty({ description: "事件循环延迟 P95（毫秒）" })
  p95Ms: number;

  @ApiProperty({ description: "事件循环延迟 P99（毫秒）" })
  p99Ms: number;

  @ApiProperty({ description: "窗口内观测到的最大延迟（毫秒）" })
  maxMs: number;

  @ApiProperty({ description: "窗口内平均延迟（毫秒）" })
  meanMs: number;

  @ApiProperty({ description: "窗口内最小延迟（毫秒）" })
  minMs: number;

  @ApiProperty({ description: "直方图累计样本数" })
  sampleCount: number;

  @ApiProperty({ description: "窗口内累计卡顿次数（>250ms）" })
  stallCount: number;

  @ApiProperty({ description: "近 15 分钟滚动窗口内的卡顿次数（>250ms）" })
  recentStallCount: number;

  @ApiPropertyOptional({ nullable: true, description: "最近一次卡顿发生时间" })
  lastStallAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "最近一次卡顿延迟（毫秒）",
  })
  lastStallMs: number | null;

  @ApiProperty({ type: [String], description: "可读的卡顿/内存诊断告警列表" })
  warnings: string[];

  @ApiProperty({
    type: EventLoopMemorySnapshotDto,
    description: "进程内存快照",
  })
  memory: EventLoopMemorySnapshotDto;

  @ApiProperty({ description: "进程运行时长（秒）" })
  uptimeSec: number;

  @ApiProperty({ description: "Node.js 运行时版本" })
  nodeVersion: string;

  @ApiProperty({ description: "当前进程 PID" })
  pid: number;
}

export class StorageFootprintLimitsDto {
  @ApiProperty({ description: "单桶扫描最大目录深度", example: 4 })
  maxDepth: number;

  @ApiProperty({ description: "单桶扫描最大文件数上限", example: 5000 })
  maxFilesPerBucket: number;
}

export class StorageBucketFootprintDto {
  @ApiProperty({ enum: [...STORAGE_BUCKET_IDS], description: "存储桶唯一标识" })
  id: StorageBucketId;

  @ApiProperty({ description: "存储桶可读名称" })
  label: string;

  @ApiProperty({ description: "存储桶用途说明" })
  description: string;

  @ApiProperty({ description: "受控目录路径展示" })
  displayPath: string;

  @ApiProperty({ description: "目录当前是否存在" })
  exists: boolean;

  @ApiProperty({
    description: "目录是否通过 canonical realpath 根目录边界校验",
  })
  contained: boolean;

  @ApiProperty({ description: "统计到的常规文件数（跳过符号链接）" })
  fileCount: number;

  @ApiProperty({ description: "统计到的子目录数" })
  dirCount: number;

  @ApiProperty({ description: "占用总字节数" })
  totalBytes: number;

  @ApiPropertyOptional({ nullable: true, description: "最早文件的修改时间" })
  oldestFileAt: string | null;

  @ApiPropertyOptional({ nullable: true, description: "最新文件的修改时间" })
  newestFileAt: string | null;

  @ApiProperty({ description: "是否命中深度/文件数上限而截断" })
  truncated: boolean;

  @ApiProperty({ description: "扫描中跳过的符号链接数量" })
  skippedSymlinks: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "单项扫描受限或错误原因",
  })
  error: string | null;
}

export class StorageFootprintSnapshotDto {
  @ApiProperty({ description: "扫描完成时间（ISO-8601）" })
  scannedAt: string;

  @ApiProperty({ type: StorageFootprintLimitsDto, description: "扫描有界限制" })
  limits: StorageFootprintLimitsDto;

  @ApiProperty({ description: "全部受控目录累计占用字节数" })
  totalBytes: number;

  @ApiProperty({ description: "全部受控目录累计文件数" })
  totalFiles: number;

  @ApiProperty({
    type: [StorageBucketFootprintDto],
    description: "分桶存储占用明细",
  })
  buckets: StorageBucketFootprintDto[];
}

export class StorageCleanupBucketResultDto {
  @ApiProperty({ enum: [...STORAGE_BUCKET_IDS], description: "存储桶唯一标识" })
  id: StorageBucketId;

  @ApiProperty({ description: "存储桶可读名称" })
  label: string;

  @ApiProperty({ description: "是否为演练预览" })
  dryRun: boolean;

  @ApiProperty({ description: "目录是否存在" })
  exists: boolean;

  @ApiProperty({ description: "是否通过 canonical realpath 根目录边界校验" })
  contained: boolean;

  @ApiProperty({ description: "满足清理条件的候选文件数" })
  candidateFiles: number;

  @ApiProperty({ description: "满足清理条件的候选字节数" })
  candidateBytes: number;

  @ApiProperty({ description: "实际删除的文件数（dryRun=true 时恒为 0）" })
  deletedFiles: number;

  @ApiProperty({ description: "实际释放的字节数（dryRun=true 时恒为 0）" })
  reclaimedBytes: number;

  @ApiProperty({ description: "清理后顺带移除的空子目录数" })
  removedEmptyDirs: number;

  @ApiProperty({ description: "跳过的符号链接数" })
  skippedSymlinks: number;

  @ApiProperty({ description: "因修改时间未超过阈值而保留的新近文件数" })
  skippedRecentFiles: number;

  @ApiProperty({ description: "是否命中深度/文件数扫描上限" })
  truncated: boolean;

  @ApiProperty({
    type: [String],
    description: "清理过程中遇到的非致命告警/错误",
  })
  errors: string[];
}

export class StorageCleanupResultDto {
  @ApiProperty({ description: "执行时间戳（ISO-8601）" })
  executedAt: string;

  @ApiProperty({ description: "是否为演练预览模式" })
  dryRun: boolean;

  @ApiProperty({ description: "本次清理的文件龄期阈值（小时）" })
  olderThanHours: number;

  @ApiProperty({ description: "文件修改时间截止点（ISO-8601）" })
  cutoffIso: string;

  @ApiProperty({
    type: [String],
    enum: [...STORAGE_BUCKET_IDS],
    description: "本次请求处理的存储桶列表",
  })
  requestedBuckets: StorageBucketId[];

  @ApiProperty({ description: "累计命中候选文件数" })
  totalCandidateFiles: number;

  @ApiProperty({ description: "累计命中候选字节数" })
  totalCandidateBytes: number;

  @ApiProperty({ description: "累计实际删除文件数" })
  totalDeletedFiles: number;

  @ApiProperty({ description: "累计实际释放字节数" })
  totalReclaimedBytes: number;

  @ApiProperty({
    type: [StorageCleanupBucketResultDto],
    description: "分桶清理明细",
  })
  buckets: StorageCleanupBucketResultDto[];
}
