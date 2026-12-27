import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Capability } from "../entities/capability.entity";
import { CapabilitySurfaceController } from "./capability-surface.controller";
import { CapabilitySurfaceService } from "./capability-surface.service";

/**
 * Self-contained module for Declared Capability Permission Surface inspection,
 * Upgrade Widening Consent Gate, and Static Code-Safety Scanner (zero DB migration).
 *
 * Can be imported directly in `AppModule` (or `CapabilityModule`).
 */
@Module({
  imports: [TypeOrmModule.forFeature([Capability])],
  controllers: [CapabilitySurfaceController],
  providers: [CapabilitySurfaceService],
  exports: [CapabilitySurfaceService],
})
export class CapabilitySurfaceModule {}
