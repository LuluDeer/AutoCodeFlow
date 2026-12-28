import { Injectable } from "@nestjs/common";

import type { PtcDryRunDto, PtcDryRunResponseDto } from "./dto/ptc.dto";
import { buildPtcDryRunCatalogBindings } from "./ptc-dry-run-catalog.util";
import { runPtcSandboxScript } from "./ptc-sandbox.util";
import type {
  PtcReadOnlyToolBinding,
  PtcSandboxOptions,
  PtcSandboxResult,
} from "./ptc.types";

/**
 * Programmatic Tool Calling (PTC) Read-Only Sandboxed Batch Orchestrator.
 *
 * Exposes:
 *  - `executeReadOnlyBatchScript(...)`: reusable hardened `node:vm` batch runner
 *    ready for runtime `run_tool_script` tool wiring with live read-only tools.
 *  - `dryRun(...)`: zero-side-effect benchmark & validation endpoint backed by
 *    deterministic read-only catalog bindings.
 */
@Injectable()
export class AgentPtcService {
  /**
   * Returns deterministic, zero-side-effect read-only catalog tool bindings
   * exposed by `POST /agent/ptc/dry-run`.
   */
  getDryRunCatalogBindings(): readonly PtcReadOnlyToolBinding[] {
    return buildPtcDryRunCatalogBindings();
  }

  /**
   * Executes a caller-provided read-only JavaScript batch script inside the
   * hardened `node:vm` sandbox against caller-supplied tool bindings.
   *
   * Any binding with `tier !== "read"` (or registered as non-read / hardDisabled)
   * is strictly excluded and hard-rejected at runtime.
   */
  async executeReadOnlyBatchScript(
    script: string,
    bindings: readonly PtcReadOnlyToolBinding[],
    options: PtcSandboxOptions = {},
  ): Promise<PtcSandboxResult> {
    return runPtcSandboxScript(script, bindings, options);
  }

  /**
   * Runs a candidate batch script against the built-in read-only mock catalog
   * (`list_tasks`, `get_execution_summary`, `search_kb`, `get_fleet_clashes`)
   * with zero mutations and zero side effects.
   */
  async dryRun(dto: PtcDryRunDto): Promise<PtcDryRunResponseDto> {
    const catalog = this.getDryRunCatalogBindings();
    const catalogNames = catalog.map((b) => b.name);
    const availableTools = Array.isArray(dto.allowedTools)
      ? catalogNames.filter((name) => dto.allowedTools?.includes(name))
      : catalogNames;

    const result = await this.executeReadOnlyBatchScript(dto.script, catalog, {
      maxInnerCalls: dto.maxInnerCalls,
      timeoutMs: dto.timeoutMs,
      perCallTimeoutMs: dto.perCallTimeoutMs,
      maxOutputBytes: dto.maxOutputBytes,
      allowedTools: dto.allowedTools,
    });

    return {
      ...result,
      dryRunOnly: true,
      availableTools,
    };
  }
}
