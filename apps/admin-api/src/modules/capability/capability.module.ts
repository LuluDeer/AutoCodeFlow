import { Logger, Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";
import { NotificationModule } from "../notification/notification.module";
import { NotificationService } from "../notification/notification.service";
import { Capability } from "./entities/capability.entity";
import { CapabilityVersion } from "./entities/capability-version.entity";
import { CapabilityService } from "./capability.service";
import { CapabilityController } from "./capability.controller";
import { CapabilityVersionService } from "./capability-version.service";
import { CapabilityVersionController } from "./capability-version.controller";
import { CapabilitySecurityScanService } from "./capability-security-scan.service";
import { CapabilitySecurityScanController } from "./capability-security-scan.controller";
import { CapabilityGenerationRegistry } from "./capability-generation.registry";
import { ExternalAgentBypassWriteService } from "./external-agent-bypass.service";
import { ReachabilityProbeService } from "./reachability-probe.service";
import { safeHttpProbe } from "./reachability-probe.adapter";
import { SlaAlertConsumer } from "./sla-alert.consumer";
import { SlaNotificationSink } from "./sla-alert.sink";
import { InProcessCapabilityService } from "./inprocess-gate.service";

/**
 * ADR-040 / P1：Capability 注册表模块。
 *
 * 依赖单向：只 import TypeOrmModule（本表 repo）与 AuditModule（写面落证），
 * 不反向被其它业务模块依赖。AuditService 在 service 内 @Optional，缺审计模块时
 * fail-open（单测内存替身无需装配审计）。
 *
 * N23：registry provider 持有 generation swap 状态机；DomainEventModule 是 @Global，
 * bus 在 registry 内 @Optional 注入。生命周期钩子只做订阅/退订，不改 resolve 契约。
 *
 * N1/N9（第 66 轮）：bypass 写 service（外部 agent 配置原子改写）与 reachability
 * probe service（SSRF 校验式安全探测，默认适配器只校验不发包）注册为 provider。
 * CapabilityService 第 4 参 @Optional 注入 probe，缺席时 resolve/dump 降级字段缺席、
 * 主链逐字不变。
 */
@Module({
  imports: [
    // R39 / P0-2：forFeature 带上版本表（发布物不可变 + 版本历史 + 回滚的仓储）。
    TypeOrmModule.forFeature([Capability, CapabilityVersion]),
    AuditModule,
    NotificationModule,
  ],
  controllers: [
    CapabilityController,
    CapabilityVersionController,
    CapabilitySecurityScanController,
  ],
  providers: [
    CapabilityService,
    // R39 / P0-2：发布/撤下/回滚三个写动作与版本历史读面。
    CapabilityVersionService,
    // Wave 19 / w19-skill-scan：内容安全扫描读面与 run-on-demand 重扫。
    CapabilitySecurityScanService,
    CapabilityGenerationRegistry,
    ExternalAgentBypassWriteService,
    {
      provide: ReachabilityProbeService,
      useFactory: () => new ReachabilityProbeService(safeHttpProbe),
    },
    // N24：进程内能力网关（判据复用 inprocess-gate.ts 纯函数）。
    InProcessCapabilityService,
    // N22/ADR-044：SLA 告警 consumer + 中台固定渠道 sink（无配置时 fail-closed 不发包）。
    // policy 的 managedChannels 由 consume() 调用方注入，不在 DI 里硬编码。
    {
      provide: SlaNotificationSink,
      inject: [NotificationService],
      useFactory: (notification: NotificationService) =>
        new SlaNotificationSink(notification),
    },
    {
      provide: SlaAlertConsumer,
      inject: [AuditService],
      useFactory: (audit: AuditService) =>
        new SlaAlertConsumer(audit, new Logger("SlaAlertConsumer")),
    },
  ],
  exports: [CapabilityService],
})
export class CapabilityModule implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly generation: CapabilityGenerationRegistry) {}

  onModuleInit(): void {
    this.generation.subscribe();
  }

  onModuleDestroy(): void {
    this.generation.unsubscribe();
  }
}
