import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EvidencePack } from "./entities/evidence-pack.entity";
import { EvidencePacksController } from "./evidence-packs.controller";
import { EvidencePacksService } from "./evidence-packs.service";

/**
 * W44-14（r78 K5）：企业合规与离职交接证据包归档导出模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块 `evidence_packs` 实体；
 *  - 跨表只读聚合经由 `@InjectDataSource()` 参数化 SQL 容错执行，不引入业务模块依赖环。
 */
@Module({
  imports: [TypeOrmModule.forFeature([EvidencePack])],
  controllers: [EvidencePacksController],
  providers: [EvidencePacksService],
  exports: [EvidencePacksService],
})
export class EvidencePacksModule {}
