import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../../project/entities/project-member.entity";
import { SopRecipeTemplate } from "./entities/sop-recipe-template.entity";
import { SopRecipesController } from "./sop-recipes.controller";
import { SopRecipesService } from "./sop-recipes.service";

/**
 * Composable Operational Pipeline Recipes & Parameterized Templates module.
 *
 * Dependency boundaries:
 *  - Registers `SopRecipeTemplate` and `ProjectMember` directly via
 *    `TypeOrmModule.forFeature` to avoid circular module imports;
 *  - Global `@Global()` `AuditService` is injected as `@Optional()`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([SopRecipeTemplate, ProjectMember])],
  controllers: [SopRecipesController],
  providers: [SopRecipesService],
  exports: [SopRecipesService],
})
export class SopRecipesModule {}
