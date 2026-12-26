import { Injectable, Module } from "@nestjs/common";

/**
 * 反证夹具：**导出可见性**的一组模块（与 import type 无关，验证判据二的严格性）。
 *
 *   HiddenInnerModule  提供 InnerService 但**不导出** ⇒ 外部注入不到（Nest 语义）
 *   LeakyConsumerModule  import 了它还要注入 InnerService ⇒ 必须被判红
 *   ExportedInnerModule 同样的 provider，但**导出**了 ⇒ 正面对照，必须放行
 *   HealthyConsumerModule  注入导出的 InnerService ⇒ 必须放行
 */

@Injectable()
export class InnerService {}

@Injectable()
export class NeedsInnerDep {
  constructor(readonly inner: InnerService) {}
}

@Module({ providers: [InnerService] })
export class HiddenInnerModule {}

@Module({ imports: [HiddenInnerModule], providers: [NeedsInnerDep] })
export class LeakyConsumerModule {}

@Module({ providers: [InnerService], exports: [InnerService] })
export class ExportedInnerModule {}

@Module({ imports: [ExportedInnerModule], providers: [NeedsInnerDep] })
export class HealthyConsumerModule {}
