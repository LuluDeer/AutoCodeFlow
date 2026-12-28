import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateSopRecipeDto,
  DeleteSopRecipeResponseDto,
  DryRunSopRecipeDto,
  InstantiateSopRecipeDraftDto,
  ListSopRecipesQueryDto,
  SopRecipeDryRunResponseDto,
  SopRecipeInstantiateDraftResponseDto,
  SopRecipeListResponseDto,
  SopRecipeViewDto,
  UpdateSopRecipeDto,
} from "./dto/sop-recipes.dto";
import { SopRecipesService } from "./sop-recipes.service";

/**
 * Composable Operational Pipeline Recipes & Parameterized Templates controller.
 *
 * Security & routing invariants:
 *  - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`
 *    (strictly NO `@WriteGuard` mixing, aligned with `route-authz-matrix.spec.ts`
 *    and `write-guard-coverage.spec.ts`);
 *  - Built-in recipes are read-only (`PATCH`/`DELETE` return 403);
 *  - `POST :idOrSlug/dry-run` is strictly zero-write and returns 200 OK;
 *  - `POST :idOrSlug/instantiate-draft` materializes an SOP-ready draft payload
 *    without directly mutating `sops` and audits `sop_recipe.instantiate`.
 */
@ApiTags("sop-recipes")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("sop-recipes")
export class SopRecipesController {
  constructor(private readonly recipesService: SopRecipesService) {}

  @Get()
  @ApiOperation({
    summary: "List built-in and visible custom operational pipeline recipes",
    description:
      "Returns the 4 bundled enterprise recipes merged with visible DB-backed custom recipes, filtered by category, projectId, source, or keyword q.",
  })
  @ApiOkResponse({ type: SopRecipeListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid query parameters" })
  @ApiForbiddenResponse({
    description: "Caller is not a member of the requested projectId",
  })
  listRecipes(
    @Query() query: ListSopRecipesQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeListResponseDto> {
    return this.recipesService.listRecipes(query ?? {}, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Create a custom operational pipeline recipe template",
    description:
      "Creates a parameterized multi-step recipe template. Enforces project editor/admin membership for non-ADMIN callers when projectId is set and audits sop_recipe.create.",
  })
  @ApiCreatedResponse({ type: SopRecipeViewDto })
  @ApiBadRequestResponse({
    description: "Invalid recipe schema, steps, or cyclic dependencies",
  })
  @ApiForbiddenResponse({
    description: "Caller lacks write membership on the target project",
  })
  @ApiConflictResponse({
    description: "Recipe slug already exists or collides with a built-in slug",
  })
  createRecipe(
    @Body() dto: CreateSopRecipeDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeViewDto> {
    return this.recipesService.createRecipe(dto, user);
  }

  @Post(":idOrSlug/dry-run")
  @HttpCode(HttpStatus.OK)
  @ApiParam({
    name: "idOrSlug",
    description: "Built-in recipe slug/UUID or custom recipe UUID/slug",
  })
  @ApiOperation({
    summary:
      "Zero-write parameter validation, rendered step graph & risk gate preview",
    description:
      "Validates typed parameters, performs ReDoS-free single-pass {{param}} substitution, analyzes high-risk steps and approval gates, and returns a materialized SOP preview with payloadSha256 and zero DB writes.",
  })
  @ApiOkResponse({ type: SopRecipeDryRunResponseDto })
  @ApiNotFoundResponse({ description: "Recipe not found or not visible" })
  dryRunRecipe(
    @Param("idOrSlug") idOrSlug: string,
    @Body() dto: DryRunSopRecipeDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeDryRunResponseDto> {
    return this.recipesService.dryRunRecipe(idOrSlug, dto ?? {}, user);
  }

  @Post(":idOrSlug/instantiate-draft")
  @HttpCode(HttpStatus.OK)
  @ApiParam({
    name: "idOrSlug",
    description: "Built-in recipe slug/UUID or custom recipe UUID/slug",
  })
  @ApiOperation({
    summary: "Materialize a ready-to-save SOP draft payload from a recipe",
    description:
      "Validates parameters, builds a ready-to-save SOP draft payload (compatible with POST /sop), optionally increments usage_count for DB-backed recipes, and audits sop_recipe.instantiate.",
  })
  @ApiOkResponse({ type: SopRecipeInstantiateDraftResponseDto })
  @ApiBadRequestResponse({
    description:
      "Parameter validation failed or invalid slugOverride/applicationId",
  })
  @ApiNotFoundResponse({ description: "Recipe not found or not visible" })
  instantiateDraft(
    @Param("idOrSlug") idOrSlug: string,
    @Body() dto: InstantiateSopRecipeDraftDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeInstantiateDraftResponseDto> {
    return this.recipesService.instantiateDraft(idOrSlug, dto ?? {}, user);
  }

  @Get(":idOrSlug")
  @ApiParam({
    name: "idOrSlug",
    description: "Built-in recipe slug/UUID or custom recipe UUID/slug",
  })
  @ApiOperation({
    summary: "Get a single operational pipeline recipe by UUID or slug",
  })
  @ApiOkResponse({ type: SopRecipeViewDto })
  @ApiNotFoundResponse({ description: "Recipe not found or not visible" })
  getRecipe(
    @Param("idOrSlug") idOrSlug: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeViewDto> {
    return this.recipesService.getRecipe(idOrSlug, user);
  }

  @Patch(":id")
  @ApiParam({ name: "id", description: "Custom recipe template UUID" })
  @ApiOperation({
    summary: "Update a custom recipe template (increments version)",
    description:
      "Allows global ADMIN, recipe owner, or project editor/admin to update a custom recipe. Built-in recipes are rejected with 403. Audits sop_recipe.update.",
  })
  @ApiOkResponse({ type: SopRecipeViewDto })
  @ApiBadRequestResponse({ description: "Invalid UUID or recipe schema" })
  @ApiForbiddenResponse({
    description: "Built-in recipe cannot be edited or caller lacks permission",
  })
  @ApiNotFoundResponse({ description: "Recipe not found" })
  updateRecipe(
    @Param("id") id: string,
    @Body() dto: UpdateSopRecipeDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopRecipeViewDto> {
    return this.recipesService.updateRecipe(id, dto ?? {}, user);
  }

  @Delete(":id")
  @ApiParam({ name: "id", description: "Custom recipe template UUID" })
  @ApiOperation({
    summary: "Delete a custom recipe template",
    description:
      "Allows global ADMIN or recipe owner to delete a custom recipe. Built-in recipes are rejected with 403. Audits sop_recipe.delete.",
  })
  @ApiOkResponse({ type: DeleteSopRecipeResponseDto })
  @ApiBadRequestResponse({ description: "Invalid UUID" })
  @ApiForbiddenResponse({
    description: "Built-in recipe cannot be deleted or caller is not the owner",
  })
  @ApiNotFoundResponse({ description: "Recipe not found" })
  deleteRecipe(
    @Param("id") id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteSopRecipeResponseDto> {
    return this.recipesService.deleteRecipe(id, user);
  }
}
