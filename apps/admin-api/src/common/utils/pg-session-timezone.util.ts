/**
 * PG **会话时区**与进程时区的对齐（R12 · task-47：naive `timestamp` 的写入口径）。
 *
 * ## 缺陷（真 PG 实测，不是推演）
 *
 * 本仓 56 个 `timestamp WITHOUT time zone` 列（`information_schema` 实测）上并存
 * **两种互不相同的写入口径**，而它们共用同一列类型 ⇒ 同一瞬间写进两列，读回
 * 相差**整整一个时区偏移**：
 *
 *   | 口径 | 谁写 | 落库的字面量 |
 *   |---|---|---|
 *   | A 会话墙钟 | `DEFAULT now()` / `CURRENT_TIMESTAMP` / 裸 SQL `now()` | 会话时区的墙钟 |
 *   | B 进程墙钟 | pg 驱动的参数绑定（`new Date()`） | **进程时区**的墙钟 |
 *
 * 实测（本机 Asia/Shanghai，会话 UTC，库 `autoflow_test`）：
 * `tasks."lastTriggerTime"`（B）− `task_executions."createdAt"`（A）=
 * **+28,800,004 ms**。`TZ=UTC` 的机器上该差值恒为 0 ⇒ **缺陷在 CI 与生产镜像里
 * 完全隐形**（`node:24-alpine` 不带 TZ ⇒ 生产是 UTC），只在非 UTC 主机上显形。
 *
 * ## 为什么修在**连接**上，而不是逐个改写入点
 *
 * 危害不是「有人用了 `new Date()`」，而是**两种口径并存**。31 张表的 `createdAt`
 * 走 `DEFAULT now()`、7 个列走 `Date` 绑定（`lastHeartbeat` / `startTime` /
 * `endTime` / `lastTriggerTime` / `expiresAt` / `deployedAt` / `executedAt`），
 * 逐个改成 DB 端 `now()` 要动 30+ 处、且新增一行就可能再写错一次。
 * 把**会话时区钉成进程时区**只需一个连接参数：A 与 B 从此产出同一个墙钟。
 *
 * ⚠️ **为什么不钉成 UTC**（真 PG 实测过的替代方案，被否）：钉 UTC 后
 * `MetricsService` 的 `setHours(0,0,0,0)`（日界）与 `date_trunc('day', <naive 列>)`
 * 会**同时偏移**——实测一条 01:00（本地）的执行行在 `date_trunc` 下被分到**前一天**，
 * 而「今日报表」的本地零点谓词命中 **0 行**（正确应 1 行）。钉成进程时区则是
 * 「让库跟着应用走」，零业务语义变化；29 个 `@Cron` 的「服务端默认时区」也照旧。
 *
 * ## 为什么这条 util 要能被单测覆盖（可注入 tz）
 *
 * `Intl.DateTimeFormat().resolvedOptions().timeZone` 在 **jest 进程里被缓存**：
 * 测试中改 `process.env.TZ` 不会再影响它（实测：jest 内先读一次后，改成 UTC
 * 仍返回 Asia/Shanghai）。所以判据拆成「纯拼串」+「读进程时区」两半，
 * 前者可被确定性单测覆盖，后者由真 PG e2e 覆盖。
 */

/** `extra.options` 里 PG 会话参数的拼接结果（`undefined` = 不注入）。 */
export const PG_SESSION_TIMEZONE_OPTION_PREFIX = "-c TimeZone=";

/** IANA 形态校验：`Area/Location`、`UTC`、`Etc/GMT-8` 等；拒绝裸偏移与空串。 */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

/**
 * 进程当前生效的 IANA 时区名（`Asia/Shanghai` / `UTC` / …）。
 *
 * 用 `Intl` 而不是 `getTimezoneOffset()`：后者只有偏移量，夏令时切换前后同一
 * 年会给两个不同的值，而 PG 的 `TimeZone` 要的是**规则名**才能正确处理历史/
 * 未来时刻。`process.env.TZ` 被显式设置时 `Intl` 会跟随它（实测）。
 */
export function resolveProcessTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz !== "string" || tz.trim() === "") return undefined;
    return tz.trim();
  } catch {
    // 极简镜像（无 full-icu / 无 tzdata）会抛；不因此阻断启动。
    return undefined;
  }
}

/**
 * 纯拼串：把 `-c TimeZone=<tz>` 合进既有的 pg `options` 串。
 *
 * @param existingOptions 调用方已设的 `extra.options`（可空）
 * @param tz              目标会话时区；`undefined`/非法形态 ⇒ 原样返回既有值
 * @returns 合并后的 options；两者都为空时返回 `undefined`
 */
export function composePgSessionTimezoneOption(
  existingOptions: string | undefined,
  tz: string | undefined,
): string | undefined {
  const existing =
    typeof existingOptions === "string" && existingOptions.trim() !== ""
      ? existingOptions.trim()
      : undefined;
  if (!tz || !IANA_SHAPE.test(tz)) return existing;
  const pin = `${PG_SESSION_TIMEZONE_OPTION_PREFIX}${tz}`;
  if (!existing) return pin;
  // 幂等：调用方自己已经钉了 TimeZone ⇒ 尊重它，不叠加第二条（PG 以后者为准，
  // 叠加会让「到底哪个生效」变成靠顺序猜）。
  if (/(^|\s)-c\s+TimeZone=/.test(existing)) return existing;
  return `${existing} ${pin}`;
}

/**
 * 生产入口：读进程时区后拼串。两条 DataSource 构造路径
 * （`config/configuration.ts` 的 Nest 池 + `data-source.ts` 的 CLI 池）共用本函数，
 * 判据只有一份。
 */
export function buildPgSessionTimezoneOption(
  existingOptions?: string,
): string | undefined {
  return composePgSessionTimezoneOption(
    existingOptions,
    resolveProcessTimeZone(),
  );
}
