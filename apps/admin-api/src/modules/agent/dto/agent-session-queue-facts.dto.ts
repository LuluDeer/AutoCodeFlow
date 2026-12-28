import { ApiProperty } from "@nestjs/swagger";

/**
 * C10（Wave 32）：`GET /agent/sessions/:id/queue` 的响应契约。
 *
 * 与三个**全局**队列读端点（backlogged / queue-stall / queue-idle）刻意的分工：
 * 那三个回答「系统里有多少活/卡在哪一类型」，本端点只回答**这一个会话**
 * 「现在还有没有任务会把它跑起来」。六个字段各有方向，注释里逐条写明，
 * 因为把其中任何一个读成布尔就都会制造假事实（R188–R201 的主导缺陷类）。
 */
export class AgentSessionQueueFactsResponseDto {
  @ApiProperty({
    description:
      "该会话是否还有一个可能被 worker 消费的 job（active/waiting/delayed；覆盖首跑 job 与 resume/补跑 job 两种形态）。" +
      "⚠️ 租约判据的 fail-safe 方向是「读不到 ⇒ true」⇒ 本字段为 true **不保证**真有 job，" +
      "必须结合 degraded 读（degraded=false 才可作为事实）。",
  })
  hasLiveJob: boolean;

  @ApiProperty({
    nullable: true,
    description:
      "初始 job（jobId = 会话 id）的原始 BullMQ 状态；null = 队列里没有这个 id 的 job。" +
      "⚠️ 不能单独拿它判积压：resume/补跑 job 的 id 由 BullMQ 生成，只有 hasLiveJob 覆盖那些形态。" +
      "degraded=true 时本字段为 null 表示「读不到」，不是「没有 job」。",
  })
  jobState: string | null;

  @ApiProperty({
    description:
      "会话是 pending 且 hasLiveJob=false ⇒ 没有任何任务会再消费它（需要重新入队）。" +
      "非 pending 会话恒 false（waiting_input 等审批、running 在跑，本来就不该有待消费的 job）。",
  })
  backlogged: boolean;

  @ApiProperty({
    nullable: true,
    enum: ["paused", "no-worker", "idle-stuck"],
    description:
      "全局结构性成因；null = 不停摆/不空转，**或**本次读数不可信（degraded=true 时一律 null ⇒ 客户端显示「未知」）。" +
      "paused=队列被暂停；no-worker=没有 worker 注册；idle-stuck=worker 在册却不再消费。三者处置不同。",
  })
  stalledReason: string | null;

  @ApiProperty({
    description:
      "本次读数不完整（观测读失败 / 判据服务缺席）⇒ 客户端必须显示「未知」，既不敢报也不敢说正常。",
  })
  degraded: boolean;

  @ApiProperty({
    description:
      "workers 是否读到了。false ⇒ 「workers === 0」**不是事实**（只是回落值），不能据此断言「没人消费」。",
  })
  workersKnown: boolean;
}
