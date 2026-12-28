// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2872 > 900、evaluateHardBoundary@L1265 函数体 394 行 > 300、@Injectable PolicyExplainService 构造器 9 个位置参数 > 8）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "crypto";
import { isIP } from "node:net";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { DataSource } from "typeorm";

import { isLoopbackHostname } from "../../common/utils/address-category.util";
import {
  classifyAddressRisk,
  isMetadataAddress,
} from "../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  AgentBoundaryService,
  DEFAULT_APPROVAL_POLICY,
  EXECUTABLE_SOURCE_KEYS,
  type ApprovalPolicy,
  type BoundaryVerdict,
} from "../agent/boundary/agent-boundary.service";
import {
  evaluateEmployeeApprovalPolicy,
  extractSessionPolicyContext,
  isUuidShape,
  resolveEffectiveToolPolicy,
  type EffectiveToolPolicyDecision,
  type EmployeeApprovalPolicyEvaluationResult,
  type ToolPolicyHardConstraint,
} from "../agent/boundary/employee-approval-policy.util";
import { AgentDurableApprovalsService } from "../agent/durable-approvals/agent-durable-approvals.service";
import {
  buildDurableApprovalPattern,
  isDurableApprovalPatternError,
} from "../agent/durable-approvals/durable-approval-pattern.util";
import type { DurableApprovalScopeType } from "../agent/durable-approvals/entities/agent-durable-approval.entity";
import type {
  AgentSession,
  AgentSessionKind,
} from "../agent/entities/agent-session.entity";
import { AgentKillSwitchService } from "../agent/kill-switch/agent-kill-switch.service";
import { computeApprovalPolicyFingerprint } from "../agent/runtime/agent-approvals.service";
import {
  AgentToolPermissionService,
  type ToolPermissionEvaluateResult,
} from "../agent/tool-permission/agent-tool-permission.service";
import {
  ruleContentFromArgs,
  type ToolPermissionEvaluationResult,
  type ToolPermissionRuleLike,
} from "../agent/tool-permission/tool-permission.util";
import {
  AGENT_TOOL_BY_NAME,
  toolsForSessionKind,
  type AgentToolSpec,
} from "../agent/tools/tool-registry";
import { ExecutorNetworkPolicyService } from "../executors/network-policy/executor-network-policy.service";
import { GuardrailsService } from "../guardrails/guardrails.service";
import { SandboxPolicyService } from "../sandbox-policy/sandbox-policy.service";
import type {
  PolicyDecidingLayer,
  PolicyExplainRequestDto,
  PolicyExplainResolvedContextDto,
  PolicyExplainResponseDto,
  PolicyExplainVerdict,
  PolicyFileAccessMode,
  PolicyFixItHintDto,
  PolicyLayerCatalogItemDto,
  PolicyLayerCatalogResponseDto,
  PolicyLayerKey,
  PolicyLayerTraceItemDto,
} from "./dto/policy-explain.dto";

/**
 * 不可被任何 allow 规则或审批绕过的破坏性命令模式表。
 * 与运行时边界防线对齐，覆盖根路径递归删除、磁盘擦写、叉弹、远程管道执行与停机指令。
 */
const DESTRUCTIVE_COMMAND_PATTERNS: ReadonlyArray<{
  code: string;
  re: RegExp;
  label: string;
}> = [
  {
    code: "destructive_rm_root",
    re: /(?:^|[;&|\s])rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--force\s+|--recursive\s+|--no-preserve-root\s+)*(?:--no-preserve-root\b|(?:\/(?:\*|\s|$)|~(?:\/\*|\/|\s|$)|\$HOME(?:\/\*|\/|\s|$)))/i,
    label: "不可逆根路径或宿主目录递归删除（rm -rf / 或 --no-preserve-root）",
  },
  {
    code: "destructive_disk_wipe",
    re: /(?:^|[;&|\s])(?:mkfs(?:\.[a-z0-9]+)?|wipefs|shred\s+.*\/dev\/|dd\s+[^;&|]*\bof=\/dev\/(?:sd|nvme|vd|hd|xvd|disk|mmcblk))/i,
    label: "块设备格式化或原始磁盘覆写（mkfs / wipefs / dd of=/dev/*）",
  },
  {
    code: "destructive_fork_bomb",
    re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    label: "Fork Bomb 资源耗尽攻击模式",
  },
  {
    code: "destructive_chmod_root",
    re: /(?:^|[;&|\s])(?:chmod|chown)\s+(?:-[a-zA-Z]*R[a-zA-Z]*\s+|--recursive\s+)[^;&|]*\s+\/(?:\s|$)/i,
    label: "根目录递归权限或属主破坏（chmod/chown -R ... /）",
  },
  {
    code: "destructive_remote_pipe_exec",
    re: /(?:^|[;&|\s])(?:curl|wget)\b[^;&|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|ash|python\d*|perl|ruby)\b/i,
    label: "远端脚本直接管道执行（curl/wget | sh）",
  },
  {
    code: "destructive_system_power",
    re: /(?:^|[;&|\s])(?:sudo\s+)?(?:shutdown|reboot|poweroff|halt|init\s+[06])\b/i,
    label: "宿主机关机/重启破坏性系统指令",
  },
];

const DANGEROUS_PATH_PATTERNS: ReadonlyArray<{
  code: string;
  re: RegExp;
  label: string;
}> = [
  {
    code: "path_traversal",
    re: /(?:^|[\\/])\.\.(?:[\\/]|$)/,
    label: "路径穿越片段（..）",
  },
  {
    code: "sensitive_system_path",
    re: /^(?:\/etc(?:\/|$)|\/proc(?:\/|$)|\/sys(?:\/|$)|\/root(?:\/|$)|\/dev(?:\/|$)|~[\\/])/,
    label: "敏感系统目录或宿主目录展开（/etc /proc /sys /root /dev ~/）",
  },
  {
    code: "path_control_char",
    re: /[\0\r\n]/,
    label: "路径包含空字节或换行控制字符",
  },
];

const WRAPPER_CMD_TOKENS = new Set([
  "sudo",
  "env",
  "nohup",
  "command",
  "exec",
  "time",
  "nice",
]);

const UNMATCHED_TOOL_PERMISSION: ToolPermissionEvaluationResult = {
  matched: false,
  effect: null,
  behavior: "default",
  ruleId: null,
  ruleName: null,
  matchedScopeType: null,
  matchedPriority: null,
  reason: "未命中任何已启用的工具权限规则，按默认流程处理",
};

const UNMATCHED_EMPLOYEE_POLICY: EmployeeApprovalPolicyEvaluationResult = {
  matched: false,
  effect: null,
  source: null,
  matchedKey: null,
  ruleName: null,
  reason: "员工版本未配置审批策略，按默认流程处理",
};

interface LoadedSessionRow {
  id: string;
  kind: string;
  parentSessionId: string | null;
  contextJson: Record<string, unknown> | null;
  scopeJson: Record<string, unknown> | null;
}

interface LoadedMcpServerRow {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  allowPrivateNetwork: boolean;
  status: string;
  toolsCache: Array<{ name?: string; readOnlyHint?: boolean }> | null;
}

interface LoadedEmployeePolicy {
  employeeVersionId: string | null;
  approvalPolicy: Record<string, unknown> | null;
}

interface ResolvedExplainContext {
  sessionId: string | null;
  sessionFound: boolean;
  sessionKind: AgentSessionKind;
  isSubagent: boolean;
  sessionScopeJson: Record<string, unknown> | null;
  sessionRules: ToolPermissionRuleLike[];
  inlineApprovalPolicy: Record<string, unknown> | null;
  employeeId: string | null;
  employeeVersionId: string | null;
  employeeApprovalPolicyRaw: Record<string, unknown> | null;
  projectId: string | null;
  capabilityId: string | null;
  executorId: string | null;
  rawToolName: string | null;
  effectiveToolName: string | null;
  isBridgedMcpTool: boolean;
  toolSpec: AgentToolSpec | null;
  mcpServerId: string | null;
  mcpServer: LoadedMcpServerRow | null;
  command: string | null;
  filePath: string | null;
  fileAccessMode: PolicyFileAccessMode;
  targetHost: string | null;
  targetHostDerivedFromMcp: boolean;
  sampleOutputText: string | null;
  guardrailDirection: "input" | "output";
  evalArgs: Record<string, unknown> | null;
  ruleContent: string | null;
}

interface ParsedHostTarget {
  raw: string;
  hostname: string;
  port: string | null;
  hostWithPort: string;
}

interface BoundaryLayerEvalOutput {
  trace: PolicyLayerTraceItemDto;
  verdict: BoundaryVerdict | null;
  hardConstraint: ToolPolicyHardConstraint | null;
  approvalPolicy: ApprovalPolicy;
  executableSourceGate: boolean;
  hints: PolicyFixItHintDto[];
}

interface ToolPermissionLayerEvalOutput {
  trace: PolicyLayerTraceItemDto;
  decision: EffectiveToolPolicyDecision | null;
  hints: PolicyFixItHintDto[];
}

interface DurableApprovalRow {
  id: string;
  scope_type: DurableApprovalScopeType;
  scope_id: string;
  tool_name: string;
  pattern_preview: string;
  policy_fingerprint: string | null;
  max_uses: number;
  used_count: number;
  expires_at: string | Date;
  reason: string | null;
}

interface DurableApprovalLayerEvalOutput {
  trace: PolicyLayerTraceItemDto;
  satisfiedApproval: boolean;
  hints: PolicyFixItHintDto[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function trimOrNull(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeEvidenceText(
  raw: string | null | undefined,
  maxLen = 240,
): string | null {
  if (!raw) return null;
  return sanitizeSecrets(raw, { maxLength: maxLen });
}

function normalizePosixPath(raw: string): string {
  const posix = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  return posix.length > 1 && posix.endsWith("/")
    ? posix.replace(/\/+$/, "")
    : posix;
}

function isPathWithinPrefix(targetPath: string, prefix: string): boolean {
  const normTarget = normalizePosixPath(targetPath);
  const normPrefix = normalizePosixPath(prefix);
  if (normPrefix === "/") return normTarget.startsWith("/");
  return normTarget === normPrefix || normTarget.startsWith(`${normPrefix}/`);
}

function inferFileAccessMode(
  explicit: PolicyFileAccessMode | undefined,
  toolName: string | null,
  toolSpec: AgentToolSpec | null,
): PolicyFileAccessMode {
  if (explicit === "read" || explicit === "write") return explicit;
  if (
    toolSpec &&
    (toolSpec.tier === "write" || toolSpec.tier === "dangerous")
  ) {
    return "write";
  }
  if (
    toolName &&
    /(?:write|edit|patch|create|update|delete|remove|rm|save|upload|publish|deploy|exec|run)/i.test(
      toolName,
    )
  ) {
    return "write";
  }
  return "read";
}

function parseHostTarget(raw: string): ParsedHostTarget | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let hostname = "";
  let port: string | null = null;

  const tryParseUrl = (candidate: string): URL | null => {
    try {
      return new URL(candidate);
    } catch {
      return null;
    }
  };

  const url =
    /^https?:\/\//i.test(trimmed) || trimmed.includes("://")
      ? tryParseUrl(trimmed)
      : tryParseUrl(`https://${trimmed}`);

  if (url && url.hostname) {
    hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    port = url.port || null;
  } else {
    const noPath = trimmed.split("/")[0] ?? trimmed;
    const stripped = noPath.replace(/^\[|\]$/g, "").toLowerCase();
    const colonCount = (stripped.match(/:/g) ?? []).length;
    if (colonCount === 1) {
      const idx = stripped.lastIndexOf(":");
      hostname = stripped.slice(0, idx);
      port = stripped.slice(idx + 1) || null;
    } else {
      hostname = stripped;
    }
  }

  if (!hostname) return null;
  const hostWithPort = port ? `${hostname}:${port}` : hostname;
  return { raw: trimmed, hostname, port, hostWithPort };
}

function matchesSandboxHostEntry(
  target: ParsedHostTarget,
  allowEntry: string,
): boolean {
  const entry = allowEntry.trim().toLowerCase();
  if (!entry) return false;

  if (entry.startsWith("*.")) {
    const rest = entry.slice(2);
    const colonIdx = rest.lastIndexOf(":");
    const domain = colonIdx > 0 ? rest.slice(0, colonIdx) : rest;
    const entryPort = colonIdx > 0 ? rest.slice(colonIdx + 1) : null;
    if (entryPort && target.port !== entryPort) return false;
    return (
      target.hostname.endsWith(`.${domain}`) &&
      target.hostname.length > domain.length + 1
    );
  }

  const colonCount = (entry.match(/:/g) ?? []).length;
  if (colonCount === 1) {
    return target.hostWithPort === entry;
  }
  return target.hostname === entry;
}

function matchesNoProxy(hostname: string, noProxy: string | null): boolean {
  if (!noProxy) return false;
  const host = hostname.toLowerCase();
  const entries = noProxy
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === "*") return true;
    const cleanEntry = entry.includes(":")
      ? entry.slice(0, entry.lastIndexOf(":"))
      : entry;
    if (cleanEntry.startsWith(".")) {
      const bare = cleanEntry.slice(1);
      if (host === bare || host.endsWith(cleanEntry)) return true;
    } else if (host === cleanEntry || host.endsWith(`.${cleanEntry}`)) {
      return true;
    }
  }
  return false;
}

function extractCommandSegments(command: string): string[] {
  return command
    .split(/(?:&&|\|\||[;|\n])+/)
    .map((seg) => seg.trim())
    .filter(Boolean);
}

function stripLeadingEnvAndWrappers(segment: string): {
  cleaned: string;
  primaryToken: string;
  basename: string;
} {
  const tokens = segment.split(/\s+/).filter(Boolean);
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1;
      continue;
    }
    const base = tok.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
    if (WRAPPER_CMD_TOKENS.has(base) && idx + 1 < tokens.length) {
      idx += 1;
      // 跳过紧跟 wrapper 的短选项（如 env -i / sudo -u root）
      while (idx < tokens.length && tokens[idx].startsWith("-")) {
        idx += 1;
      }
      continue;
    }
    break;
  }
  const rest = tokens.slice(idx);
  const primaryToken = (rest[0] ?? "").toLowerCase();
  const basename =
    primaryToken.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  return {
    cleaned: rest.join(" ").toLowerCase(),
    primaryToken,
    basename,
  };
}

function findSandboxDeniedCommandMatch(
  command: string,
  deniedCommands: readonly string[],
): string | null {
  if (!command.trim() || deniedCommands.length === 0) return null;
  const segments = extractCommandSegments(command);
  for (const seg of segments) {
    const { cleaned, primaryToken, basename } = stripLeadingEnvAndWrappers(seg);
    const rawSegLower = seg.toLowerCase();
    for (const rawDenied of deniedCommands) {
      const denied = rawDenied.trim().toLowerCase();
      if (!denied) continue;
      if (
        denied === primaryToken || // constant-time-exempt: 比对命令首词（命令白名单解析），非凭据
        denied === basename ||
        cleaned === denied ||
        cleaned.startsWith(`${denied} `) ||
        rawSegLower === denied ||
        rawSegLower.startsWith(`${denied} `)
      ) {
        return rawDenied;
      }
    }
  }
  return null;
}

function buildBoundaryDryRunArgs(
  spec: AgentToolSpec | null,
  explicitArgs: Record<string, unknown> | null,
): { args: Record<string, unknown> | null; synthesized: boolean } {
  if (explicitArgs !== null) {
    return { args: explicitArgs, synthesized: false };
  }
  if (!spec || !isPlainRecord(spec.parameters)) {
    return { args: null, synthesized: false };
  }
  const required = Array.isArray(spec.parameters.required)
    ? (spec.parameters.required as unknown[]).filter(
        (k): k is string => typeof k === "string",
      )
    : [];
  if (required.length === 0) {
    return { args: null, synthesized: false };
  }
  const properties = isPlainRecord(spec.parameters.properties)
    ? spec.parameters.properties
    : {};
  const placeholder: Record<string, unknown> = {};
  for (const key of required) {
    const prop = isPlainRecord(properties[key]) ? properties[key] : {};
    const propType = prop.type;
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      placeholder[key] = prop.enum[0];
    } else if (propType === "number" || propType === "integer") {
      placeholder[key] = 1;
    } else if (propType === "boolean") {
      placeholder[key] = false;
    } else if (propType === "array") {
      placeholder[key] = [];
    } else if (propType === "object") {
      placeholder[key] = {};
    } else if (prop.format === "uuid") {
      placeholder[key] = "00000000-0000-0000-0000-000000000000";
    } else {
      placeholder[key] = "dry-run-placeholder";
    }
  }
  return { args: placeholder, synthesized: true };
}

function detectExecutableSourceInArgs(
  spec: AgentToolSpec | null,
  args: Record<string, unknown> | null,
): boolean {
  if (!spec?.executableSourceFields?.length || !args) return false;
  for (const field of spec.executableSourceFields) {
    const val = args[field];
    if (!isPlainRecord(val)) continue;
    for (const key of Object.keys(val)) {
      if (EXECUTABLE_SOURCE_KEYS.has(key)) return true;
    }
  }
  return false;
}

function deriveHardConstraint(
  verdict: BoundaryVerdict,
  args: Record<string, unknown> | null,
): ToolPolicyHardConstraint | null {
  if (verdict.kind === "DENY") {
    return verdict.reason === "needs_approval"
      ? "dangerous_disabled"
      : verdict.reason;
  }
  if (verdict.kind === "ALLOW") return null;
  if (verdict.approvalCause === "write_policy") return null;
  if (verdict.approvalCause) return verdict.approvalCause;
  if (verdict.spec.tier === "dangerous") return "dangerous";
  if (detectExecutableSourceInArgs(verdict.spec, args)) {
    return "executable_source";
  }
  if (verdict.spec.approvalRequired) return "approval_required";
  return null;
}

/**
 * 统一多层策略溯源诊断服务（Policy Explain）。
 *
 * 100% 只读、零写副作用、零数据库迁移、零循环依赖：
 *  - 所有治理服务均通过 `@Optional()` + `ModuleRef.get(..., { strict: false })` 惰性解析；
 *  - 严格按运行时 7 层优先级顺序逐层独立评估并汇总最终裁决与修复指引；
 *  - 不触发真实工具执行、不写入审计/命中表、不消费持久化审批票据、不污染真实会话熔断计数。
 */
@Injectable()
export class PolicyExplainService {
  private readonly logger = new Logger(PolicyExplainService.name);

  constructor(
    @Optional() private readonly moduleRef: ModuleRef | null = null,
    @Optional() private readonly dataSource: DataSource | null = null,
    @Optional()
    private readonly killSwitch: AgentKillSwitchService | null = null,
    @Optional()
    private readonly agentBoundary: AgentBoundaryService | null = null,
    @Optional()
    private readonly toolPermissions: AgentToolPermissionService | null = null,
    @Optional()
    private readonly sandboxPolicy: SandboxPolicyService | null = null,
    @Optional()
    private readonly executorNetworkPolicy: ExecutorNetworkPolicyService | null = null,
    @Optional() private readonly guardrails: GuardrailsService | null = null,
    @Optional()
    private readonly durableApprovals: AgentDurableApprovalsService | null = null,
  ) {}

  /** 返回按运行时优先级排列的 7 层治理防线目录与冲突裁决说明。 */
  getLayerCatalog(): PolicyLayerCatalogResponseDto {
    const layers: PolicyLayerCatalogItemDto[] = [
      {
        precedence: 1,
        layerKey: "kill_switch",
        name: "全局 / 项目熔断开关（Kill-Switch）",
        serviceName: "AgentKillSwitchService",
        overrideBehavior: "不可覆盖（拉闸时立即阻断全部运行时执行）",
        description:
          "最高优先级紧急止损闸。检查全局及目标项目是否处于拉闸暂停态；一旦拉闸，后续所有工具、审批与持久化票据均不放行。",
        evaluatesInputs: ["projectId", "sessionId"],
        adminRoute: "/settings",
        serviceAvailable: Boolean(
          this.resolveService(this.killSwitch, AgentKillSwitchService),
        ),
      },
      {
        precedence: 2,
        layerKey: "hard_boundary",
        name: "硬安全边界与破坏性命令防护（Hard Boundary）",
        serviceName: "AgentBoundaryService",
        overrideBehavior:
          "硬拒绝不可覆盖；仅 write_policy 写审批闸可由第 3 层显式 allow 放宽",
        description:
          "校验不可逆破坏性命令/路径穿越/云元数据 SSRF、工具白名单、会话类型允许集、硬禁用工具、参数注入扫描、资源作用域、危险工具开关与可执行代码源闸门。",
        evaluatesInputs: [
          "sessionId",
          "sessionKind",
          "toolName",
          "mcpServerId",
          "command",
          "filePath",
          "targetHost",
          "toolArgs",
        ],
        adminRoute: "/settings",
        serviceAvailable: Boolean(
          this.resolveService(this.agentBoundary, AgentBoundaryService),
        ),
      },
      {
        precedence: 3,
        layerKey: "tool_permission",
        name: "工具权限规则与员工版本审批策略（Tool Permission & Employee Policy）",
        serviceName: "AgentToolPermissionService",
        overrideBehavior:
          "deny > ask > allow；可收紧或放宽默认写审批，但绝不绕过第 2 层硬约束",
        description:
          "按 session > employee > project > global 作用域优先级评估工具权限规则表与员工版本 approvalPolicy，并复用统一裁决组合器输出最终工具策略。",
        evaluatesInputs: [
          "sessionId",
          "employeeId",
          "projectId",
          "toolName",
          "mcpServerId",
          "command",
          "filePath",
          "toolArgs",
        ],
        adminRoute: "/settings",
        serviceAvailable: Boolean(
          this.resolveService(this.toolPermissions, AgentToolPermissionService),
        ),
      },
      {
        precedence: 4,
        layerKey: "sandbox_policy",
        name: "沙箱安全策略有效交集（Sandbox Policy Ceiling）",
        serviceName: "SandboxPolicyService",
        overrideBehavior:
          "多作用域取最严格交集（capability/employee/project/global），命中拒绝即阻断",
        description:
          "解析 global/project/employee/capability 四级沙箱策略的最严格交集，校验命令黑名单、读写目录白名单与出站网络模式/主机白名单天花板。",
        evaluatesInputs: [
          "projectId",
          "employeeId",
          "capabilityId",
          "command",
          "filePath",
          "fileAccessMode",
          "targetHost",
        ],
        adminRoute: "/sandbox-policies",
        serviceAvailable: Boolean(
          this.resolveService(this.sandboxPolicy, SandboxPolicyService),
        ),
      },
      {
        precedence: 5,
        layerKey: "executor_network_policy",
        name: "执行器出网策略（Executor Network Policy）",
        serviceName: "ExecutorNetworkPolicyService",
        overrideBehavior:
          "执行器级覆写全局基线；私网禁行与主机白名单命中拒绝即阻断",
        description:
          "校验全局基线与指定执行器的出网策略，检查私网/回环/云元数据阻断（denyPrivateNetwork）、主机白名单（allowHosts）以及代理与 NO_PROXY 路由姿态。",
        evaluatesInputs: ["executorId", "targetHost", "mcpServerId"],
        adminRoute: "/executor-network-policies",
        serviceAvailable: Boolean(
          this.resolveService(
            this.executorNetworkPolicy,
            ExecutorNetworkPolicyService,
          ),
        ),
      },
      {
        precedence: 6,
        layerKey: "content_guardrails",
        name: "内容护栏扫描（Content Guardrails）",
        serviceName: "GuardrailsService",
        overrideBehavior: "block 阻断；redact 自动脱敏放行；flag 标记放行",
        description:
          "对提供的样本输出/输入文本执行零落库只读护栏评估，检测敏感凭据、PII、自定义正则与关键词规则命中情况。",
        evaluatesInputs: ["sampleOutputText", "guardrailDirection"],
        adminRoute: "/guardrails",
        serviceAvailable: Boolean(
          this.resolveService(this.guardrails, GuardrailsService),
        ),
      },
      {
        precedence: 7,
        layerKey: "durable_approval",
        name: "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
        serviceName: "AgentDurableApprovalsService",
        overrideBehavior:
          "仅可满足 require_approval（人工审批）；绝不覆盖 deny、硬边界或代码源闸门",
        description:
          "以纯只读方式校验是否存在与当前策略指纹一致、未撤销、未过期且有余量的持久化审批票据（session → employee → project），并识别策略指纹漂移或子代理跨会话限制。",
        evaluatesInputs: [
          "sessionId",
          "employeeId",
          "projectId",
          "toolName",
          "command",
          "filePath",
          "toolArgs",
        ],
        adminRoute: "/agent-grants",
        serviceAvailable: Boolean(
          this.resolveService(
            this.durableApprovals,
            AgentDurableApprovalsService,
          ) || this.dataSource,
        ),
      },
    ];

    return {
      totalLayers: layers.length,
      layers,
      precedenceRules: [
        "优先级按 1 → 7 严格生效：第 1 层 Kill-Switch 至第 6 层内容护栏中任意一层返回 deny，即最终判定为 deny，且以最先（优先级最高）触发 deny 的层作为 decidingLayer。",
        "第 2 层硬边界（工具白名单、硬禁用、破坏性命令、参数注入、作用域越界、危险工具禁用、自动化可执行代码源）绝不可被第 3 层工具权限规则或第 7 层持久化票据绕过。",
        "第 3 层工具权限规则与员工版本审批策略仅可覆盖第 2 层的默认写审批闸（write_policy），同时可将允许类工具升级为 ask 或 deny。",
        "第 4 层沙箱策略在 global / project / employee / capability 间取最严格交集；第 5 层执行器出网策略按执行器覆写全局基线。",
        "第 7 层持久化审批票据（allow-always）仅在无任何层 deny 且策略指纹一致时满足 require_approval；子代理与危险类工具禁止消费跨会话（employee / project）票据。",
        "全诊断接口 100% 只读：无论哪一层拦截，均会完整输出 7 层轨迹与全部可操作修复建议，且绝不写入数据库或消费任何审批次数。",
      ],
    };
  }

  /**
   * 100% 只读、零副作用地贯穿全部 7 层治理防线，输出统一策略溯源诊断报告。
   */
  async explain(
    dto: PolicyExplainRequestDto = {},
  ): Promise<PolicyExplainResponseDto> {
    const evaluatedAt = new Date().toISOString();
    const ctx = await this.resolveContext(dto);

    // 1. Kill-Switch
    const layer1 = await this.evaluateKillSwitch(ctx);
    // 2. Hard Boundary + Destructive Pattern Check
    const layer2 = this.evaluateHardBoundary(ctx);
    // 3. Tool Permission + Employee Approval Policy
    const layer3 = await this.evaluateToolPermission(ctx, layer2);
    // 4. Sandbox Policy Effective Intersection
    const layer4 = await this.evaluateSandboxPolicy(ctx);
    // 5. Executor Network Policy
    const layer5 = await this.evaluateExecutorNetworkPolicy(ctx);
    // 6. Content Guardrails
    const layer6 = await this.evaluateContentGuardrails(ctx);

    const preApprovalNeedsHuman =
      layer1.trace.verdict !== "deny" &&
      layer2.trace.verdict !== "deny" &&
      layer3.trace.verdict !== "deny" &&
      layer4.trace.verdict !== "deny" &&
      layer5.trace.verdict !== "deny" &&
      layer6.trace.verdict !== "deny" &&
      this.doesToolRequireApproval(layer2, layer3);

    // 7. Durable Approvals / Allow-Always Posture (100% read-only)
    const layer7 = await this.evaluateDurableApproval(
      ctx,
      layer2,
      preApprovalNeedsHuman,
    );

    const trace: PolicyLayerTraceItemDto[] = [
      layer1.trace,
      layer2.trace,
      layer3.trace,
      layer4.trace,
      layer5.trace,
      layer6.trace,
      layer7.trace,
    ];

    const { effectiveVerdict, decidingLayer, summary } =
      this.synthesizeFinalVerdict(trace, layer2, layer3, layer7);

    // 标记决定层
    for (const item of trace) {
      item.decided = item.layerKey === decidingLayer;
    }

    const fixItHints = this.deduplicateFixItHints([
      ...layer1.hints,
      ...layer2.hints,
      ...layer3.hints,
      ...layer4.hints,
      ...layer5.hints,
      ...layer6.hints,
      ...layer7.hints,
    ]);

    const resolvedContext: PolicyExplainResolvedContextDto = {
      sessionId: ctx.sessionId,
      sessionFound: ctx.sessionFound,
      sessionKind: ctx.sessionKind,
      isSubagent: ctx.isSubagent,
      employeeId: ctx.employeeId,
      employeeVersionId: ctx.employeeVersionId,
      projectId: ctx.projectId,
      capabilityId: ctx.capabilityId,
      executorId: ctx.executorId,
      toolName: ctx.rawToolName,
      effectiveToolName: ctx.effectiveToolName,
      toolTier: ctx.toolSpec?.tier ?? null,
      mcpServerId: ctx.mcpServerId,
      mcpServerName: ctx.mcpServer?.name ?? null,
      targetHost: ctx.targetHost,
    };

    return {
      effectiveVerdict,
      decidingLayer,
      summary,
      trace,
      fixItHints,
      resolvedContext,
      evaluatedAt,
    };
  }

  // ── 私有：DI 安全惰性解析（零循环依赖） ────────────────────────────

  private resolveService<T>(
    direct: T | null,
    token: new (...args: never[]) => T,
  ): T | null {
    if (direct) return direct;
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  // ── 私有：只读上下文解析 ──────────────────────────────────────────────

  private async resolveContext(
    dto: PolicyExplainRequestDto,
  ): Promise<ResolvedExplainContext> {
    const sessionId = trimOrNull(dto.sessionId);
    const inputEmployeeId = trimOrNull(dto.employeeId);
    const inputProjectId = trimOrNull(dto.projectId);
    const capabilityId = trimOrNull(dto.capabilityId);
    const executorId = trimOrNull(dto.executorId);
    const rawToolName = trimOrNull(dto.toolName);
    const mcpServerId = trimOrNull(dto.mcpServerId);
    const command = trimOrNull(dto.command);
    const filePath = trimOrNull(dto.filePath);
    const inputTargetHost = trimOrNull(dto.targetHost);
    const sampleOutputText =
      typeof dto.sampleOutputText === "string" &&
      dto.sampleOutputText.length > 0
        ? dto.sampleOutputText
        : null;
    const guardrailDirection =
      dto.guardrailDirection === "input" ? "input" : "output";

    const [sessionRow, mcpServer] = await Promise.all([
      sessionId ? this.loadSessionReadOnly(sessionId) : Promise.resolve(null),
      mcpServerId
        ? this.loadMcpServerReadOnly(mcpServerId)
        : Promise.resolve(null),
    ]);

    const sessionPolicyCtx = sessionRow
      ? extractSessionPolicyContext({
          id: sessionRow.id,
          kind: sessionRow.kind as AgentSessionKind,
          contextJson: sessionRow.contextJson,
          scopeJson: sessionRow.scopeJson,
        })
      : null;

    const employeeId = inputEmployeeId ?? sessionPolicyCtx?.employeeId ?? null;
    const projectId = inputProjectId ?? sessionPolicyCtx?.projectId ?? null;
    const sessionKind: AgentSessionKind =
      dto.sessionKind ??
      (sessionRow?.kind as AgentSessionKind | undefined) ??
      (employeeId ? "employee_run" : "chat");
    const isSubagent = Boolean(sessionRow?.parentSessionId);

    // 决定是否桥接为 call_mcp_tool
    let effectiveToolName = rawToolName;
    let isBridgedMcpTool = false;
    if (rawToolName && !AGENT_TOOL_BY_NAME.has(rawToolName) && mcpServerId) {
      const cachedHasTool =
        Array.isArray(mcpServer?.toolsCache) &&
        mcpServer.toolsCache.some(
          (t: { name?: string } | null | undefined) => t?.name === rawToolName,
        );
      if (cachedHasTool || mcpServer !== null) {
        effectiveToolName = "call_mcp_tool";
        isBridgedMcpTool = true;
      }
    }

    const toolSpec = effectiveToolName
      ? (AGENT_TOOL_BY_NAME.get(effectiveToolName) ?? null)
      : null;

    // 派生 targetHost（若未显式提供但加载到了 MCP Server URL）
    let targetHost = inputTargetHost;
    let targetHostDerivedFromMcp = false;
    if (!targetHost && mcpServer?.url) {
      const parsed = parseHostTarget(mcpServer.url);
      if (parsed) {
        targetHost = parsed.hostWithPort;
        targetHostDerivedFromMcp = true;
      }
    }

    // 加载员工版本 approvalPolicy（纯只读）
    let employeeVersionId = sessionPolicyCtx?.employeeVersionId ?? null;
    let employeeApprovalPolicyRaw =
      sessionPolicyCtx?.inlineApprovalPolicy ?? null;
    if (
      (!employeeApprovalPolicyRaw ||
        Object.keys(employeeApprovalPolicyRaw).length === 0) &&
      (employeeId ||
        employeeVersionId ||
        (sessionRow && isUuidShape(sessionRow.id)))
    ) {
      const loaded = await this.loadEmployeeApprovalPolicyReadOnly({
        sessionId: sessionRow?.id ?? sessionId,
        sessionKind,
        employeeId,
        employeeVersionId,
      });
      if (loaded) {
        employeeVersionId = loaded.employeeVersionId ?? employeeVersionId;
        if (loaded.approvalPolicy) {
          employeeApprovalPolicyRaw = loaded.approvalPolicy;
        }
      }
    }

    // 构造只读模拟工具参数：只放真实 toolArgs 与 call_mcp_tool 的合法字段（serverId / toolName），
    // 绝不把跨层诊断字段（command / filePath / targetHost）硬塞进无关工具的 args，避免
    // AgentBoundaryService.validateParams（forbidNonWhitelisted）误报未知参数。
    const evalArgsObj: Record<string, unknown> = isPlainRecord(dto.toolArgs)
      ? { ...dto.toolArgs }
      : {};
    if (mcpServerId !== null && effectiveToolName === "call_mcp_tool") {
      if (evalArgsObj.serverId === undefined) {
        evalArgsObj.serverId = mcpServerId;
      }
      if (
        isBridgedMcpTool &&
        rawToolName &&
        evalArgsObj.toolName === undefined
      ) {
        evalArgsObj.toolName = rawToolName;
      }
    }
    const evalArgs = Object.keys(evalArgsObj).length > 0 ? evalArgsObj : null;

    const ruleContent =
      command ??
      filePath ??
      targetHost ??
      (evalArgs ? ruleContentFromArgs(evalArgs) : null);

    return {
      sessionId,
      sessionFound: sessionRow !== null,
      sessionKind,
      isSubagent,
      sessionScopeJson: sessionRow?.scopeJson ?? null,
      sessionRules: sessionPolicyCtx?.sessionRules ?? [],
      inlineApprovalPolicy: sessionPolicyCtx?.inlineApprovalPolicy ?? null,
      employeeId,
      employeeVersionId,
      employeeApprovalPolicyRaw,
      projectId,
      capabilityId,
      executorId,
      rawToolName,
      effectiveToolName,
      isBridgedMcpTool,
      toolSpec,
      mcpServerId,
      mcpServer,
      command,
      filePath,
      fileAccessMode: inferFileAccessMode(
        dto.fileAccessMode,
        rawToolName,
        toolSpec,
      ),
      targetHost,
      targetHostDerivedFromMcp,
      sampleOutputText,
      guardrailDirection,
      evalArgs,
      ruleContent,
    };
  }

  private async loadSessionReadOnly(
    sessionId: string,
  ): Promise<LoadedSessionRow | null> {
    if (!this.dataSource || !isUuidShape(sessionId)) return null;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "id", "kind", "parentSessionId", "contextJson", "scopeJson" ` +
          `FROM "agent_sessions" WHERE "id" = $1 LIMIT 1`,
        [sessionId],
      )) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows) || rows.length === 0) return null;
      const row = rows[0];
      return {
        id: String(row.id),
        kind: typeof row.kind === "string" ? row.kind : "chat",
        parentSessionId:
          typeof row.parentSessionId === "string" ? row.parentSessionId : null,
        contextJson: isPlainRecord(row.contextJson) ? row.contextJson : null,
        scopeJson: isPlainRecord(row.scopeJson) ? row.scopeJson : null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `policy_explain loadSessionReadOnly skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async loadMcpServerReadOnly(
    mcpServerId: string,
  ): Promise<LoadedMcpServerRow | null> {
    if (!this.dataSource || !isUuidShape(mcpServerId)) return null;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "id", "name", "url", "enabled", "allowPrivateNetwork", "status", "toolsCache" ` +
          `FROM "mcp_client_servers" WHERE "id" = $1 LIMIT 1`,
        [mcpServerId],
      )) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows) || rows.length === 0) return null;
      const row = rows[0];
      return {
        id: String(row.id),
        name: typeof row.name === "string" ? row.name : mcpServerId,
        url: typeof row.url === "string" ? row.url : "",
        enabled: row.enabled !== false,
        allowPrivateNetwork: row.allowPrivateNetwork === true,
        status: typeof row.status === "string" ? row.status : "unknown",
        toolsCache: Array.isArray(row.toolsCache)
          ? (row.toolsCache as Array<{
              name?: string;
              readOnlyHint?: boolean;
            }>)
          : null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `policy_explain loadMcpServerReadOnly skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async loadEmployeeApprovalPolicyReadOnly(query: {
    sessionId: string | null;
    sessionKind: string;
    employeeId: string | null;
    employeeVersionId: string | null;
  }): Promise<LoadedEmployeePolicy | null> {
    if (!this.dataSource) return null;
    try {
      if (isUuidShape(query.employeeVersionId)) {
        const rows = (await this.dataSource.query(
          `SELECT "id", "approval_policy" AS "approvalPolicy" FROM "employee_version" WHERE "id" = $1 LIMIT 1`,
          [query.employeeVersionId],
        )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
        if (rows.length > 0) {
          return {
            employeeVersionId: rows[0].id ?? query.employeeVersionId,
            approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
              ? rows[0].approvalPolicy
              : null,
          };
        }
      }

      if (
        (query.sessionKind === "employee_run" ||
          query.sessionKind === "employee_chat") &&
        isUuidShape(query.sessionId)
      ) {
        const rows = (await this.dataSource.query(
          `SELECT v."id", v."approval_policy" AS "approvalPolicy" ` +
            `FROM "agent_thread" t ` +
            `JOIN "employee_version" v ON v."id" = t."employee_version_id" ` +
            `WHERE t."session_id" = $1 LIMIT 1`,
          [query.sessionId],
        )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
        if (rows.length > 0) {
          return {
            employeeVersionId: rows[0].id ?? null,
            approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
              ? rows[0].approvalPolicy
              : null,
          };
        }
      }

      if (isUuidShape(query.employeeId)) {
        const rows = (await this.dataSource.query(
          `SELECT v."id", v."approval_policy" AS "approvalPolicy" ` +
            `FROM "employee" e ` +
            `JOIN "employee_version" v ON v."id" = e."current_version_id" ` +
            `WHERE e."id" = $1 LIMIT 1`,
          [query.employeeId],
        )) as Array<{ id?: string; approvalPolicy?: Record<string, unknown> }>;
        if (rows.length > 0) {
          return {
            employeeVersionId: rows[0].id ?? null,
            approvalPolicy: isPlainRecord(rows[0].approvalPolicy)
              ? rows[0].approvalPolicy
              : null,
          };
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `policy_explain loadEmployeeApprovalPolicyReadOnly skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return null;
  }

  // ── Layer 1: Kill-Switch ──────────────────────────────────────────────

  private async evaluateKillSwitch(ctx: ResolvedExplainContext): Promise<{
    trace: PolicyLayerTraceItemDto;
    hints: PolicyFixItHintDto[];
  }> {
    const svc = this.resolveService(this.killSwitch, AgentKillSwitchService);
    if (!svc) {
      return {
        trace: {
          layerKey: "kill_switch",
          precedence: 1,
          layerName: "全局 / 项目熔断开关（Kill-Switch）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason:
            "AgentKillSwitchService 未在当前容器中装配，跳过熔断状态读取。",
          matchedRule: null,
          evidence: { projectId: ctx.projectId, available: false },
          fixItRoute: "/settings",
        },
        hints: [],
      };
    }

    try {
      const result = await svc.checkRuntimeAllowed(ctx.projectId);
      if (!result.allowed) {
        const scopeLabel = result.scope ?? "global";
        const reasonDetail = sanitizeEvidenceText(result.reason, 300);
        return {
          trace: {
            layerKey: "kill_switch",
            precedence: 1,
            layerName: "全局 / 项目熔断开关（Kill-Switch）",
            verdict: "deny",
            applicable: true,
            decided: false,
            reason: `运行时熔断开关已触发（作用域：${scopeLabel}）${reasonDetail ? `：${reasonDetail}` : ""}。所有 Agent 与定时运行均被阻断。`,
            matchedRule: scopeLabel,
            evidence: {
              allowed: false,
              scope: scopeLabel,
              reason: reasonDetail,
              pausedAt: result.pausedAt ?? null,
              projectId: ctx.projectId,
            },
            fixItRoute: "/settings",
          },
          hints: [
            {
              label: "解除运行熔断开关（Kill-Switch）",
              route: "/settings",
              detail: `当前「${scopeLabel}」熔断开关处于暂停状态，请在系统设置或顶部紧急停止面板中核对原因后恢复运行。`,
              layerKey: "kill_switch",
            },
          ],
        };
      }

      return {
        trace: {
          layerKey: "kill_switch",
          precedence: 1,
          layerName: "全局 / 项目熔断开关（Kill-Switch）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason: ctx.projectId
            ? `全局与项目（${ctx.projectId}）熔断开关均未拉闸，允许继续评估。`
            : "全局熔断开关未拉闸，允许继续评估。",
          matchedRule: null,
          evidence: {
            allowed: true,
            checkedGlobal: true,
            checkedProjectId: ctx.projectId,
          },
          fixItRoute: null,
        },
        hints: [],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        trace: {
          layerKey: "kill_switch",
          precedence: 1,
          layerName: "全局 / 项目熔断开关（Kill-Switch）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: `读取熔断开关状态异常：${sanitizeEvidenceText(msg, 200)}`,
          matchedRule: null,
          evidence: { error: sanitizeEvidenceText(msg, 200) },
          fixItRoute: "/settings",
        },
        hints: [],
      };
    }
  }

  // ── Layer 2: Hard Boundary & Non-Overridable Destructive Check ────────

  private evaluateHardBoundary(
    ctx: ResolvedExplainContext,
  ): BoundaryLayerEvalOutput {
    const boundary = this.resolveService(
      this.agentBoundary,
      AgentBoundaryService,
    );
    const approvalPolicy: ApprovalPolicy = boundary
      ? boundary.resolveApprovalPolicy()
      : { ...DEFAULT_APPROVAL_POLICY };
    const executableSourceGate = boundary
      ? boundary.resolveExecutableSourceGate()
      : true;

    const baseEvidence: Record<string, unknown> = {
      sessionKind: ctx.sessionKind,
      toolName: ctx.rawToolName,
      effectiveToolName: ctx.effectiveToolName,
      toolTier: ctx.toolSpec?.tier ?? null,
      approvalPolicy,
      executableSourceGate,
      boundaryServiceAvailable: Boolean(boundary),
      scopeSimulated: !ctx.sessionFound,
    };

    const hasAnyInput = Boolean(
      ctx.rawToolName ||
      ctx.command ||
      ctx.filePath ||
      ctx.targetHost ||
      ctx.mcpServerId,
    );
    if (!hasAnyInput) {
      return {
        trace: {
          layerKey: "hard_boundary",
          precedence: 2,
          layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
          verdict: "skipped",
          applicable: false,
          decided: false,
          reason:
            "未提供 toolName / command / filePath / targetHost / mcpServerId，仅返回当前全局边界配置快照。",
          matchedRule: null,
          evidence: baseEvidence,
          fixItRoute: null,
        },
        verdict: null,
        hardConstraint: null,
        approvalPolicy,
        executableSourceGate,
        hints: [],
      };
    }

    // 2a. 不可覆盖的破坏性命令检查
    if (ctx.command) {
      for (const pat of DESTRUCTIVE_COMMAND_PATTERNS) {
        if (pat.re.test(ctx.command)) {
          return {
            trace: {
              layerKey: "hard_boundary",
              precedence: 2,
              layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
              verdict: "deny",
              applicable: true,
              decided: false,
              reason: `命中不可覆盖破坏性命令红线（${pat.label}），任何工具权限规则或审批均无法放行。`,
              matchedRule: pat.code,
              evidence: {
                ...baseEvidence,
                hardRuleCode: pat.code,
                hardRuleLabel: pat.label,
                nonOverridable: true,
                commandPreview: sanitizeEvidenceText(ctx.command, 160),
              },
              fixItRoute: "/settings",
            },
            verdict: {
              kind: "DENY",
              reason: "invalid_params",
              message: `命中不可覆盖破坏性命令红线：${pat.label}`,
            },
            hardConstraint: "invalid_params",
            approvalPolicy,
            executableSourceGate,
            hints: [
              {
                label: "移除破坏性命令模式",
                route: "/settings",
                detail: `命令触发不可覆盖安全红线（${pat.label}）。请改用限定目录、非破坏性命令或受控任务模板。`,
                layerKey: "hard_boundary",
              },
            ],
          };
        }
      }
    }

    // 2b. 不可覆盖的危险路径检查
    if (ctx.filePath) {
      for (const pat of DANGEROUS_PATH_PATTERNS) {
        if (pat.re.test(ctx.filePath)) {
          return {
            trace: {
              layerKey: "hard_boundary",
              precedence: 2,
              layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
              verdict: "deny",
              applicable: true,
              decided: false,
              reason: `文件路径命中硬边界拒绝模式（${pat.label}），禁止越界访问系统路径或执行目录穿越。`,
              matchedRule: pat.code,
              evidence: {
                ...baseEvidence,
                hardRuleCode: pat.code,
                hardRuleLabel: pat.label,
                nonOverridable: true,
                filePath: sanitizeEvidenceText(ctx.filePath, 200),
              },
              fixItRoute: "/sandbox-policies",
            },
            verdict: {
              kind: "DENY",
              reason: "invalid_params",
              message: `文件路径命中硬边界拒绝模式：${pat.label}`,
            },
            hardConstraint: "invalid_params",
            approvalPolicy,
            executableSourceGate,
            hints: [
              {
                label: "收敛目标文件路径至受控工作区",
                route: "/sandbox-policies",
                detail: `路径「${sanitizeEvidenceText(ctx.filePath, 120)}」触发「${pat.label}」硬边界拦截，请改用工作区内的规范相对/绝对路径。`,
                layerKey: "hard_boundary",
              },
            ],
          };
        }
      }
    }

    // 2c. 不可覆盖的云元数据 SSRF 检查
    if (ctx.targetHost) {
      const parsedHost = parseHostTarget(ctx.targetHost);
      if (parsedHost && isMetadataAddress(parsedHost.hostname)) {
        return {
          trace: {
            layerKey: "hard_boundary",
            precedence: 2,
            layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
            verdict: "deny",
            applicable: true,
            decided: false,
            reason: `目标主机「${parsedHost.hostname}」属于云元数据恒拒地址（SSRF 硬红线），任何策略开关均不可放行。`,
            matchedRule: "cloud_metadata_ssrf",
            evidence: {
              ...baseEvidence,
              hardRuleCode: "cloud_metadata_ssrf",
              hostname: parsedHost.hostname,
              nonOverridable: true,
            },
            fixItRoute: "/executor-network-policies",
          },
          verdict: {
            kind: "DENY",
            reason: "invalid_params",
            message: `云元数据地址 ${parsedHost.hostname} 属于不可覆盖 SSRF 硬红线`,
          },
          hardConstraint: "invalid_params",
          approvalPolicy,
          executableSourceGate,
          hints: [
            {
              label: "检查目标主机地址（云元数据恒拒）",
              route: "/executor-network-policies",
              detail: `云元数据地址（${parsedHost.hostname}）受全局 SSRF 恒拒保护，无法通过白名单解锁，请核查目标服务配置。`,
              layerKey: "hard_boundary",
            },
          ],
        };
      }
    }

    // 2d. 外部 MCP 服务器已停用检查
    if (ctx.mcpServer && !ctx.mcpServer.enabled) {
      return {
        trace: {
          layerKey: "hard_boundary",
          precedence: 2,
          layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
          verdict: "deny",
          applicable: true,
          decided: false,
          reason: `外部 MCP 服务器「${ctx.mcpServer.name}」（${ctx.mcpServer.id}）当前处于停用状态（enabled=false），桥接工具调用将被阻断。`,
          matchedRule: "mcp_server_disabled",
          evidence: {
            ...baseEvidence,
            mcpServerId: ctx.mcpServer.id,
            mcpServerName: ctx.mcpServer.name,
            mcpServerEnabled: false,
            mcpServerStatus: ctx.mcpServer.status,
          },
          fixItRoute: "/mcp-servers",
        },
        verdict: {
          kind: "DENY",
          reason: "hard_disabled",
          message: `外部 MCP 服务器「${ctx.mcpServer.name}」已停用`,
        },
        hardConstraint: "hard_disabled",
        approvalPolicy,
        executableSourceGate,
        hints: [
          {
            label: "启用或检查外部 MCP 服务器",
            route: "/mcp-servers",
            detail: `MCP 服务器「${ctx.mcpServer.name}」当前已停用，请在 MCP 服务器管理页启用并确认连接健康。`,
            layerKey: "hard_boundary",
          },
        ],
      };
    }

    // 2e. 工具级 AgentBoundaryService 真实 7 道闸检查（使用独立合成 probeSessionId，绝不触碰真实会话熔断表）
    if (!ctx.effectiveToolName) {
      return {
        trace: {
          layerKey: "hard_boundary",
          precedence: 2,
          layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason:
            "命令、路径与主机均未触发不可覆盖硬边界红线（未指定 toolName，跳过工具级七道闸）。",
          matchedRule: null,
          evidence: baseEvidence,
          fixItRoute: null,
        },
        verdict: null,
        hardConstraint: null,
        approvalPolicy,
        executableSourceGate,
        hints: [],
      };
    }

    const probeSessionId = `policy-explain:${randomUUID()}`;
    const syntheticSession = {
      id: probeSessionId,
      kind: ctx.sessionKind,
      scopeJson: ctx.sessionFound
        ? (ctx.sessionScopeJson ?? {})
        : { unrestricted: true },
      contextJson: null,
    } as unknown as AgentSession;

    const dryRunArgs = buildBoundaryDryRunArgs(ctx.toolSpec, ctx.evalArgs);

    let boundaryVerdict: BoundaryVerdict;
    if (boundary) {
      try {
        boundaryVerdict = boundary.check(
          syntheticSession,
          ctx.effectiveToolName,
          dryRunArgs.args,
          0,
          null,
        );
      } finally {
        // 仅清理合成探针 ID，零副作用
        boundary.clearSession(probeSessionId);
      }
    } else {
      boundaryVerdict = this.fallbackBoundaryCheck(
        ctx.effectiveToolName,
        ctx.sessionKind,
        approvalPolicy,
      );
    }

    const hardConstraint = deriveHardConstraint(
      boundaryVerdict,
      dryRunArgs.args,
    );

    if (boundaryVerdict.kind === "DENY") {
      const hint = this.buildBoundaryDenyHint(
        boundaryVerdict.reason,
        ctx,
        boundaryVerdict.message,
      );
      return {
        trace: {
          layerKey: "hard_boundary",
          precedence: 2,
          layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
          verdict: "deny",
          applicable: true,
          decided: false,
          reason: boundaryVerdict.message,
          matchedRule: hardConstraint ?? boundaryVerdict.reason,
          evidence: {
            ...baseEvidence,
            boundaryKind: "DENY",
            denyReason: boundaryVerdict.reason,
            hardConstraint,
            argsPlaceholderSynthesized: dryRunArgs.synthesized,
            isBridgedMcpTool: ctx.isBridgedMcpTool,
          },
          fixItRoute: hint.route,
        },
        verdict: boundaryVerdict,
        hardConstraint,
        approvalPolicy,
        executableSourceGate,
        hints: [hint],
      };
    }

    if (boundaryVerdict.kind === "NEED_APPROVAL") {
      const canLayer3Override = hardConstraint === null;
      const hint: PolicyFixItHintDto =
        boundaryVerdict.approvalCause === "write_policy"
          ? {
              label: "在工具权限策略中放宽默认写审批（或签发持久化审批）",
              route: "/settings",
              detail:
                "当前全局写审批策略（writeRequiresApproval=true）要求审批；可在系统设置的工具权限规则中显式配置 allow，或在授权管理签发持久化票据。",
              layerKey: "hard_boundary",
            }
          : {
              label: "通过审批中心人工放行（不可由 allow 规则绕过）",
              route: "/approval-center",
              detail: `${boundaryVerdict.message} 该审批闸属于受保护硬约束（${hardConstraint ?? boundaryVerdict.approvalCause ?? "approval_required"}），需人工审批${hardConstraint === "executable_source" ? "（且不可使用持久化票据）" : ""}。`,
              layerKey: "hard_boundary",
            };

      return {
        trace: {
          layerKey: "hard_boundary",
          precedence: 2,
          layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
          verdict: "require_approval",
          applicable: true,
          decided: false,
          reason: boundaryVerdict.message,
          matchedRule:
            hardConstraint ?? boundaryVerdict.approvalCause ?? "need_approval",
          evidence: {
            ...baseEvidence,
            boundaryKind: "NEED_APPROVAL",
            approvalCause: boundaryVerdict.approvalCause ?? null,
            hardConstraint,
            overridableByToolPermissionAllow: canLayer3Override,
            argsPlaceholderSynthesized: dryRunArgs.synthesized,
            isBridgedMcpTool: ctx.isBridgedMcpTool,
          },
          fixItRoute: hint.route,
        },
        verdict: boundaryVerdict,
        hardConstraint,
        approvalPolicy,
        executableSourceGate,
        hints: [hint],
      };
    }

    return {
      trace: {
        layerKey: "hard_boundary",
        precedence: 2,
        layerName: "硬安全边界与破坏性命令防护（Hard Boundary）",
        verdict: "allow",
        applicable: true,
        decided: false,
        reason: `工具 ${ctx.effectiveToolName}（tier=${boundaryVerdict.spec.tier}）通过硬边界七道闸与破坏性模式校验。`,
        matchedRule: null,
        evidence: {
          ...baseEvidence,
          boundaryKind: "ALLOW",
          hardConstraint: null,
          argsPlaceholderSynthesized: dryRunArgs.synthesized,
          isBridgedMcpTool: ctx.isBridgedMcpTool,
        },
        fixItRoute: null,
      },
      verdict: boundaryVerdict,
      hardConstraint: null,
      approvalPolicy,
      executableSourceGate,
      hints: [],
    };
  }

  private fallbackBoundaryCheck(
    toolName: string,
    sessionKind: AgentSessionKind,
    policy: ApprovalPolicy,
  ): BoundaryVerdict {
    const spec = AGENT_TOOL_BY_NAME.get(toolName);
    if (!spec) {
      return {
        kind: "DENY",
        reason: "not_in_toolset",
        message: `未知工具 ${toolName}——不在 Agent 工具集内。`,
      };
    }
    const allowed = toolsForSessionKind(sessionKind);
    if (allowed !== null && !allowed.includes(toolName)) {
      return {
        kind: "DENY",
        reason: "not_in_toolset",
        message: `工具 ${toolName} 不在会话类型「${sessionKind}」的可用集合内。`,
      };
    }
    if (spec.hardDisabled) {
      return {
        kind: "DENY",
        reason: "hard_disabled",
        message: `${toolName} 硬禁用，不允许由 Agent 执行。`,
      };
    }
    if (spec.tier === "dangerous") {
      if (!policy.allowDangerous) {
        return {
          kind: "DENY",
          reason: "needs_approval",
          message: `危险类工具 ${toolName} 当前未启用（agent.policy.allowDangerous=false）。`,
        };
      }
      if (policy.dangerousRequiresApproval) {
        return {
          kind: "NEED_APPROVAL",
          spec,
          message: `危险类工具 ${toolName} 需要人工审批。`,
          approvalCause: "dangerous",
        };
      }
    }
    if (spec.approvalRequired) {
      return {
        kind: "NEED_APPROVAL",
        spec,
        message: `工具 ${toolName} 默认需要人工审批。`,
        approvalCause: "approval_required",
      };
    }
    if (spec.tier === "write" && policy.writeRequiresApproval) {
      return {
        kind: "NEED_APPROVAL",
        spec,
        message: `写类工具 ${toolName} 需要人工审批（agent.policy.writeRequiresApproval=true）。`,
        approvalCause: "write_policy",
      };
    }
    return { kind: "ALLOW", spec };
  }

  private buildBoundaryDenyHint(
    reason: string,
    ctx: ResolvedExplainContext,
    message: string,
  ): PolicyFixItHintDto {
    switch (reason) {
      case "needs_approval":
        return {
          label: "调整全局危险工具开关（allowDangerous）",
          route: "/settings",
          detail:
            "当前全局策略禁用了 dangerous 级工具（agent.policy.allowDangerous=false），需管理员在系统设置中显式开启后方可进入审批流。",
          layerKey: "hard_boundary",
        };
      case "out_of_scope":
        return {
          label: "检查会话资源作用域授权（Agent Sessions）",
          route: "/agent-sessions",
          detail: `${message} 请核对会话 scopeJson 是否包含目标资源 ID，并在调用参数中显式传递资源 ID。`,
          layerKey: "hard_boundary",
        };
      case "not_in_toolset":
        return {
          label: "确认工具名称或切换会话类型",
          route: ctx.mcpServerId ? "/mcp-servers" : "/agent-sessions",
          detail: `${message} 请确认工具已注册（或 MCP 服务器工具缓存已刷新）且当前会话类型「${ctx.sessionKind}」允许该工具。`,
          layerKey: "hard_boundary",
        };
      case "hard_disabled":
        return {
          label: "改由人工在审批中心操作（硬禁用红线）",
          route: "/approval-center",
          detail:
            "该工具属于硬禁用红线（禁止 Agent 自审批），必须由人工管理员在审批中心执行。",
          layerKey: "hard_boundary",
        };
      default:
        return {
          label: "核查工具参数与边界策略配置",
          route: "/settings",
          detail: message,
          layerKey: "hard_boundary",
        };
    }
  }

  // ── Layer 3: Tool Permission Policy & Employee Approval Policy ────────

  private async evaluateToolPermission(
    ctx: ResolvedExplainContext,
    layer2: BoundaryLayerEvalOutput,
  ): Promise<ToolPermissionLayerEvalOutput> {
    if (!ctx.rawToolName) {
      return {
        trace: {
          layerKey: "tool_permission",
          precedence: 3,
          layerName:
            "工具权限规则与员工版本审批策略（Tool Permission & Employee Policy）",
          verdict: "skipped",
          applicable: false,
          decided: false,
          reason: "未提供 toolName，跳过工具权限规则与员工审批策略评估。",
          matchedRule: null,
          evidence: {},
          fixItRoute: null,
        },
        decision: null,
        hints: [],
      };
    }

    const svc = this.resolveService(
      this.toolPermissions,
      AgentToolPermissionService,
    );

    let toolPermResult: ToolPermissionEvaluateResult | null = null;
    let serviceError: string | null = null;

    if (svc) {
      try {
        toolPermResult = await svc.evaluateFor({
          toolName: ctx.rawToolName,
          args: ctx.evalArgs,
          ruleContent: ctx.ruleContent,
          projectId: ctx.projectId,
          employeeId: ctx.employeeId,
          sessionId: ctx.sessionId,
          sessionRules: ctx.sessionRules,
        });
        // 若为外部 MCP 桥接工具且按远端工具名未命中，补充检查 call_mcp_tool 规则
        if (
          !toolPermResult.matched &&
          ctx.isBridgedMcpTool &&
          ctx.effectiveToolName &&
          ctx.effectiveToolName !== ctx.rawToolName
        ) {
          const bridgeResult = await svc.evaluateFor({
            toolName: ctx.effectiveToolName,
            args: ctx.evalArgs,
            ruleContent: ctx.ruleContent,
            projectId: ctx.projectId,
            employeeId: ctx.employeeId,
            sessionId: ctx.sessionId,
            sessionRules: ctx.sessionRules,
          });
          if (bridgeResult.matched) {
            toolPermResult = bridgeResult;
          }
        }
      } catch (err: unknown) {
        serviceError = err instanceof Error ? err.message : String(err);
      }
    }

    const effectiveToolPerm: ToolPermissionEvaluationResult =
      toolPermResult ?? UNMATCHED_TOOL_PERMISSION;

    const empEval: EmployeeApprovalPolicyEvaluationResult =
      ctx.employeeApprovalPolicyRaw
        ? evaluateEmployeeApprovalPolicy(ctx.employeeApprovalPolicyRaw, {
            toolName: ctx.rawToolName,
            toolTier: ctx.toolSpec?.tier ?? null,
            resourceKind: ctx.toolSpec?.resourceKind ?? null,
            args: ctx.evalArgs,
            ruleContent: ctx.ruleContent,
          })
        : UNMATCHED_EMPLOYEE_POLICY;

    const boundaryDefaultEffect =
      layer2.verdict?.kind === "DENY"
        ? "deny"
        : layer2.verdict?.kind === "NEED_APPROVAL"
          ? "ask"
          : "allow";

    const decision = resolveEffectiveToolPolicy({
      toolName: ctx.rawToolName,
      boundaryDefaultEffect,
      hardConstraint: layer2.hardConstraint,
      boundaryReason:
        layer2.verdict && layer2.verdict.kind !== "ALLOW"
          ? layer2.verdict.message
          : null,
      toolPermission: effectiveToolPerm,
      employeeApprovalPolicy: empEval,
      employeeVersionId: ctx.employeeVersionId,
    });

    const evidence: Record<string, unknown> = {
      toolPermissionServiceAvailable: Boolean(svc),
      serviceError: sanitizeEvidenceText(serviceError, 200),
      toolPermissionMatched: effectiveToolPerm.matched,
      toolPermissionEffect: effectiveToolPerm.effect,
      toolPermissionRuleId: effectiveToolPerm.ruleId,
      toolPermissionRuleName: effectiveToolPerm.ruleName,
      toolPermissionScopeType: effectiveToolPerm.matchedScopeType,
      toolPermissionPriority: effectiveToolPerm.matchedPriority,
      effectiveRulesCount: toolPermResult?.effectiveRules.length ?? 0,
      employeeId: ctx.employeeId,
      employeeVersionId: ctx.employeeVersionId,
      employeePolicyMatched: empEval.matched,
      employeePolicyEffect: empEval.effect,
      employeePolicySource: empEval.source,
      employeePolicyKey: empEval.matchedKey,
      employeePolicyRuleName: empEval.ruleName,
      combinedDecidedBy: decision.decidedBy,
      combinedFinalEffect: decision.finalEffect,
      overrodeBoundaryApproval: decision.overrodeBoundaryApproval,
    };

    if (!svc && !ctx.employeeApprovalPolicyRaw) {
      return {
        trace: {
          layerKey: "tool_permission",
          precedence: 3,
          layerName:
            "工具权限规则与员工版本审批策略（Tool Permission & Employee Policy）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason:
            "AgentToolPermissionService 未装配且未加载到员工版本审批策略，跳过本层规则匹配。",
          matchedRule: null,
          evidence,
          fixItRoute: "/settings",
        },
        decision,
        hints: [],
      };
    }

    // 本层独立判定（即使第 2 层已 deny，仍真实反映本层规则配置命中结果，方便排障）
    let layerVerdict: PolicyLayerTraceItemDto["verdict"] = "allow";
    let matchedRule: string | null = null;
    let reason =
      "未命中显式拒绝或审批规则，工具权限与员工审批策略均未额外收紧。";
    let fixItRoute: string | null = null;
    const hints: PolicyFixItHintDto[] = [];

    if (effectiveToolPerm.matched && effectiveToolPerm.effect === "deny") {
      layerVerdict = "deny";
      matchedRule = effectiveToolPerm.ruleName ?? effectiveToolPerm.ruleId;
      reason = `命中工具权限拒绝规则「${matchedRule ?? "-"}」：${effectiveToolPerm.reason}`;
      fixItRoute = "/settings";
      hints.push({
        label: "修改或禁用工具权限拒绝规则",
        route: "/settings",
        detail: `规则「${matchedRule ?? "-"}」（作用域：${effectiveToolPerm.matchedScopeType ?? "global"}）显式拒绝了工具 ${ctx.rawToolName}，请在系统设置 → 工具权限策略中调整。`,
        layerKey: "tool_permission",
      });
    } else if (empEval.matched && empEval.effect === "deny") {
      layerVerdict = "deny";
      matchedRule = empEval.ruleName ?? empEval.matchedKey;
      reason = `命中数字员工版本拒绝策略「${matchedRule ?? "-"}」：${empEval.reason}`;
      fixItRoute = ctx.employeeId
        ? `/employees/${ctx.employeeId}`
        : "/employees";
      hints.push({
        label: "调整数字员工版本审批策略（approvalPolicy）",
        route: fixItRoute,
        detail: `员工版本${ctx.employeeVersionId ? `（${ctx.employeeVersionId}）` : ""}的 approvalPolicy 显式拒绝了工具 ${ctx.rawToolName}。`,
        layerKey: "tool_permission",
      });
    } else if (
      effectiveToolPerm.matched &&
      effectiveToolPerm.effect === "ask"
    ) {
      layerVerdict = "require_approval";
      matchedRule = effectiveToolPerm.ruleName ?? effectiveToolPerm.ruleId;
      reason = `命中工具权限审批规则「${matchedRule ?? "-"}」：${effectiveToolPerm.reason}`;
      fixItRoute = "/settings";
      hints.push({
        label: "调整工具权限审批规则或签发持久化票据",
        route: "/settings",
        detail: `工具权限规则「${matchedRule ?? "-"}」要求对 ${ctx.rawToolName} 进行人工审批；如需自动放行请修改规则或在授权管理页签发持久化票据。`,
        layerKey: "tool_permission",
      });
    } else if (empEval.matched && empEval.effect === "ask") {
      layerVerdict = "require_approval";
      matchedRule = empEval.ruleName ?? empEval.matchedKey;
      reason = `命中数字员工版本审批策略「${matchedRule ?? "-"}」：${empEval.reason}`;
      fixItRoute = ctx.employeeId
        ? `/employees/${ctx.employeeId}`
        : "/employees";
      hints.push({
        label: "调整数字员工版本审批策略",
        route: fixItRoute,
        detail: `员工版本审批策略「${matchedRule ?? "-"}」要求人工审批 ${ctx.rawToolName}。`,
        layerKey: "tool_permission",
      });
    } else if (
      (effectiveToolPerm.matched && effectiveToolPerm.effect === "allow") ||
      (empEval.matched && empEval.effect === "allow")
    ) {
      const viaRule =
        effectiveToolPerm.matched && effectiveToolPerm.effect === "allow";
      matchedRule = viaRule
        ? (effectiveToolPerm.ruleName ?? effectiveToolPerm.ruleId)
        : (empEval.ruleName ?? empEval.matchedKey);
      if (decision.overrodeBoundaryApproval) {
        reason = `命中允许策略「${matchedRule ?? "-"}」，已覆盖第 2 层默认写审批闸放行。`;
      } else if (
        layer2.verdict?.kind === "NEED_APPROVAL" &&
        layer2.hardConstraint !== null
      ) {
        reason = `虽命中允许策略「${matchedRule ?? "-"}」，但无法绕过第 2 层受保护硬约束（${layer2.hardConstraint}）。`;
      } else {
        reason = `命中${viaRule ? "工具权限规则" : "员工版本审批策略"}「${matchedRule ?? "-"}」（allow），允许放行。`;
      }
    }

    return {
      trace: {
        layerKey: "tool_permission",
        precedence: 3,
        layerName:
          "工具权限规则与员工版本审批策略（Tool Permission & Employee Policy）",
        verdict: layerVerdict,
        applicable: true,
        decided: false,
        reason,
        matchedRule,
        evidence,
        fixItRoute,
      },
      decision,
      hints,
    };
  }

  // ── Layer 4: Sandbox Policy Effective Intersection ────────────────────

  private async evaluateSandboxPolicy(ctx: ResolvedExplainContext): Promise<{
    trace: PolicyLayerTraceItemDto;
    hints: PolicyFixItHintDto[];
  }> {
    const svc = this.resolveService(this.sandboxPolicy, SandboxPolicyService);
    if (!svc) {
      return {
        trace: {
          layerKey: "sandbox_policy",
          precedence: 4,
          layerName: "沙箱安全策略有效交集（Sandbox Policy Ceiling）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: "SandboxPolicyService 未在当前容器中装配，跳过沙箱交集评估。",
          matchedRule: null,
          evidence: { available: false },
          fixItRoute: "/sandbox-policies",
        },
        hints: [],
      };
    }

    try {
      const effective = await svc.resolveEffectivePolicy({
        projectId: isUuidShape(ctx.projectId) ? ctx.projectId : null,
        employeeId: isUuidShape(ctx.employeeId) ? ctx.employeeId : null,
        capabilityId: isUuidShape(ctx.capabilityId) ? ctx.capabilityId : null,
      });

      const violations: Array<{
        dimension: "command" | "filesystem" | "network";
        code: string;
        detail: string;
      }> = [];

      if (effective.mode !== "disabled") {
        // 4a. 命令黑名单检查
        if (ctx.command) {
          const deniedCmd = findSandboxDeniedCommandMatch(
            ctx.command,
            effective.deniedCommands,
          );
          if (deniedCmd) {
            violations.push({
              dimension: "command",
              code: "sandbox_denied_command",
              detail: `命令命中沙箱拒绝命令列表项「${deniedCmd}」`,
            });
          }
        }

        // 4b. 文件路径读写白名单检查
        if (ctx.filePath) {
          const normPath = normalizePosixPath(ctx.filePath);
          if (ctx.fileAccessMode === "write") {
            if (effective.allowedWritePaths.length > 0) {
              const allowed = effective.allowedWritePaths.some((p) =>
                isPathWithinPrefix(normPath, p),
              );
              if (!allowed) {
                violations.push({
                  dimension: "filesystem",
                  code: "sandbox_write_path_not_allowed",
                  detail: `写入路径「${normPath}」不在生效沙箱写白名单（${effective.allowedWritePaths.join(", ")}）内`,
                });
              }
            } else if (effective.mode === "strict_confined") {
              violations.push({
                dimension: "filesystem",
                code: "sandbox_strict_confined_no_write_paths",
                detail: `生效沙箱模式为 strict_confined 且 allowedWritePaths 为空，禁止写入路径「${normPath}」`,
              });
            }
          } else {
            const readPool =
              effective.allowedReadPaths.length > 0
                ? [
                    ...effective.allowedReadPaths,
                    ...effective.allowedWritePaths,
                  ]
                : [];
            if (readPool.length > 0) {
              const allowed = readPool.some((p) =>
                isPathWithinPrefix(normPath, p),
              );
              if (!allowed) {
                violations.push({
                  dimension: "filesystem",
                  code: "sandbox_read_path_not_allowed",
                  detail: `读取路径「${normPath}」不在生效沙箱读白名单（${effective.allowedReadPaths.join(", ")}）内`,
                });
              }
            } else if (effective.mode === "strict_confined") {
              violations.push({
                dimension: "filesystem",
                code: "sandbox_strict_confined_no_read_paths",
                detail: `生效沙箱模式为 strict_confined 且 allowedReadPaths 为空，禁止读取路径「${normPath}」`,
              });
            }
          }
        }

        // 4c. 出站网络模式与主机白名单检查
        if (ctx.targetHost) {
          const parsedHost = parseHostTarget(ctx.targetHost);
          if (effective.networkMode === "none") {
            violations.push({
              dimension: "network",
              code: "sandbox_network_disabled",
              detail: `生效沙箱网络模式为 none，禁止访问外部主机「${parsedHost?.hostWithPort ?? ctx.targetHost}」`,
            });
          } else if (effective.networkMode === "allowlist") {
            const allowed =
              parsedHost !== null &&
              effective.allowedHosts.some((entry) =>
                matchesSandboxHostEntry(parsedHost, entry),
              );
            if (!allowed) {
              violations.push({
                dimension: "network",
                code: "sandbox_host_not_in_allowlist",
                detail: `目标主机「${parsedHost?.hostWithPort ?? ctx.targetHost}」不在生效沙箱出站白名单（${effective.allowedHosts.length > 0 ? effective.allowedHosts.join(", ") : "空"}）内`,
              });
            }
          }
        }
      }

      const evidence: Record<string, unknown> = {
        mode: effective.mode,
        networkMode: effective.networkMode,
        failClosedWhenUnavailable: effective.failClosedWhenUnavailable,
        hasMatchedPolicy: effective.hasMatchedPolicy,
        primaryPolicyId: effective.primaryPolicyId,
        matchedScopes: effective.matchedScopes,
        appliedPolicies: effective.appliedPolicies.map((p) => ({
          id: p.id,
          name: p.name,
          scopeType: p.scopeType,
          scopeId: p.scopeId,
          mode: p.mode,
          networkMode: p.networkMode,
        })),
        fileAccessMode: ctx.filePath ? ctx.fileAccessMode : null,
        deniedCommandsCount: effective.deniedCommands.length,
        allowedReadPathsCount: effective.allowedReadPaths.length,
        allowedWritePathsCount: effective.allowedWritePaths.length,
        allowedHostsCount: effective.allowedHosts.length,
        snapshotHash: effective.snapshotHash,
        violations,
      };

      if (violations.length > 0) {
        const first = violations[0];
        return {
          trace: {
            layerKey: "sandbox_policy",
            precedence: 4,
            layerName: "沙箱安全策略有效交集（Sandbox Policy Ceiling）",
            verdict: "deny",
            applicable: true,
            decided: false,
            reason: violations.map((v) => v.detail).join("；"),
            matchedRule: effective.primaryPolicyId
              ? `${first.code}@${effective.primaryPolicyId}`
              : first.code,
            evidence,
            fixItRoute: "/sandbox-policies",
          },
          hints: [
            {
              label: "调整沙箱安全策略",
              route: "/sandbox-policies",
              detail: `${violations.map((v) => v.detail).join("；")}。沙箱策略按 global/project/employee/capability 取最严格交集，请检查相关作用域策略。`,
              layerKey: "sandbox_policy",
            },
          ],
        };
      }

      const checkedTargets = [
        ctx.command ? "命令" : null,
        ctx.filePath ? `路径(${ctx.fileAccessMode})` : null,
        ctx.targetHost ? "出站主机" : null,
      ].filter(Boolean);

      return {
        trace: {
          layerKey: "sandbox_policy",
          precedence: 4,
          layerName: "沙箱安全策略有效交集（Sandbox Policy Ceiling）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason:
            checkedTargets.length > 0
              ? `已通过生效沙箱交集校验（mode=${effective.mode}, networkMode=${effective.networkMode}，校验维度：${checkedTargets.join("/")}）。`
              : `已解析生效沙箱姿态（mode=${effective.mode}, networkMode=${effective.networkMode}，命中策略数：${effective.appliedPolicies.length}）。`,
          matchedRule: effective.primaryPolicyId,
          evidence,
          fixItRoute: null,
        },
        hints: [],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        trace: {
          layerKey: "sandbox_policy",
          precedence: 4,
          layerName: "沙箱安全策略有效交集（Sandbox Policy Ceiling）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: `解析沙箱策略失败：${sanitizeEvidenceText(msg, 200)}`,
          matchedRule: null,
          evidence: { error: sanitizeEvidenceText(msg, 200) },
          fixItRoute: "/sandbox-policies",
        },
        hints: [],
      };
    }
  }

  // ── Layer 5: Executor Network Policy ──────────────────────────────────

  private async evaluateExecutorNetworkPolicy(
    ctx: ResolvedExplainContext,
  ): Promise<{
    trace: PolicyLayerTraceItemDto;
    hints: PolicyFixItHintDto[];
  }> {
    const svc = this.resolveService(
      this.executorNetworkPolicy,
      ExecutorNetworkPolicyService,
    );
    if (!svc) {
      return {
        trace: {
          layerKey: "executor_network_policy",
          precedence: 5,
          layerName: "执行器出网策略（Executor Network Policy）",
          verdict: "unavailable",
          applicable: Boolean(ctx.targetHost || ctx.executorId),
          decided: false,
          reason:
            "ExecutorNetworkPolicyService 未在当前容器中装配，跳过执行器出网策略评估。",
          matchedRule: null,
          evidence: { available: false },
          fixItRoute: "/executor-network-policies",
        },
        hints: [],
      };
    }

    try {
      const effective = await svc.effective(ctx.executorId ?? undefined);
      const parsedHost = ctx.targetHost
        ? parseHostTarget(ctx.targetHost)
        : null;
      const bypassesProxy = parsedHost
        ? matchesNoProxy(parsedHost.hostname, effective.noProxy)
        : false;

      // 绝不透出完整 caCert（服务层已脱敏为占位符，此处仅输出布尔态）
      const evidence: Record<string, unknown> = {
        executorId: effective.executorId,
        source: effective.source,
        enabled: effective.enabled,
        denyPrivateNetwork: effective.denyPrivateNetwork,
        allowHosts: effective.allowHosts,
        proxyConfigured: Boolean(effective.proxyUrl),
        proxyUrl: effective.proxyUrl,
        noProxy: effective.noProxy,
        caCertConfigured: effective.caCertConfigured,
        targetHost: parsedHost?.hostWithPort ?? ctx.targetHost,
        targetHostDerivedFromMcp: ctx.targetHostDerivedFromMcp,
        bypassesProxy: parsedHost ? bypassesProxy : null,
      };

      if (!effective.enabled) {
        return {
          trace: {
            layerKey: "executor_network_policy",
            precedence: 5,
            layerName: "执行器出网策略（Executor Network Policy）",
            verdict: "allow",
            applicable: Boolean(ctx.targetHost || ctx.executorId),
            decided: false,
            reason: `执行器出网策略已停用（source=${effective.source}, enabled=false），不对目标主机施加出网限制。`,
            matchedRule: `${effective.source}:disabled`,
            evidence,
            fixItRoute: null,
          },
          hints: [],
        };
      }

      if (!ctx.targetHost || !parsedHost) {
        return {
          trace: {
            layerKey: "executor_network_policy",
            precedence: 5,
            layerName: "执行器出网策略（Executor Network Policy）",
            verdict: "allow",
            applicable: Boolean(ctx.executorId),
            decided: false,
            reason: `未提供 targetHost，已返回当前生效出网姿态（source=${effective.source}, denyPrivateNetwork=${String(effective.denyPrivateNetwork)}, allowHosts=${effective.allowHosts.length} 条）。`,
            matchedRule: effective.source,
            evidence,
            fixItRoute: null,
          },
          hints: [],
        };
      }

      const hostname = parsedHost.hostname;

      // 5a. 云元数据 / 私网 / 回环检查
      if (isMetadataAddress(hostname)) {
        return {
          trace: {
            layerKey: "executor_network_policy",
            precedence: 5,
            layerName: "执行器出网策略（Executor Network Policy）",
            verdict: "deny",
            applicable: true,
            decided: false,
            reason: `目标主机「${hostname}」命中云元数据地址恒拒规则，禁止执行器出网访问。`,
            matchedRule: "metadata_address_denied",
            evidence: { ...evidence, addressRisk: "metadata" },
            fixItRoute: "/executor-network-policies",
          },
          hints: [
            {
              label: "核查执行器出网目标（云元数据恒拒）",
              route: "/executor-network-policies",
              detail: `主机「${hostname}」为云元数据地址，执行器出网策略恒拒。`,
              layerKey: "executor_network_policy",
            },
          ],
        };
      }

      if (effective.denyPrivateNetwork) {
        let privateRisk: string | null = null;
        if (isLoopbackHostname(hostname)) {
          privateRisk = "loopback";
        } else if (isIP(hostname) !== 0) {
          const risk = classifyAddressRisk(hostname);
          if (risk !== "public") {
            privateRisk = risk ?? "private";
          }
        } else if (
          hostname.endsWith(".local") ||
          hostname.endsWith(".internal")
        ) {
          privateRisk = "private-hostname";
        }

        if (privateRisk) {
          return {
            trace: {
              layerKey: "executor_network_policy",
              precedence: 5,
              layerName: "执行器出网策略（Executor Network Policy）",
              verdict: "deny",
              applicable: true,
              decided: false,
              reason: `目标主机「${hostname}」属于内网/回环段（${privateRisk}），已被执行器出网策略（source=${effective.source}, denyPrivateNetwork=true）阻断。`,
              matchedRule: `deny_private_network:${privateRisk}`,
              evidence: { ...evidence, addressRisk: privateRisk },
              fixItRoute: "/executor-network-policies",
            },
            hints: [
              {
                label: "调整执行器出网私网策略",
                route: "/executor-network-policies",
                detail: `当前生效策略（source=${effective.source}）开启了 denyPrivateNetwork，阻断了对内网/回环主机「${hostname}」的访问；如属可信内网地址，请为目标执行器配置专用覆写策略。`,
                layerKey: "executor_network_policy",
              },
            ],
          };
        }
      }

      // 5b. 出网主机白名单检查
      if (effective.allowHosts.length > 0) {
        const matched = effective.allowHosts.includes(hostname);
        if (!matched) {
          return {
            trace: {
              layerKey: "executor_network_policy",
              precedence: 5,
              layerName: "执行器出网策略（Executor Network Policy）",
              verdict: "deny",
              applicable: true,
              decided: false,
              reason: `目标主机「${hostname}」不在执行器出网白名单（source=${effective.source}，共 ${effective.allowHosts.length} 条）内。`,
              matchedRule: `${effective.source}:allow_hosts_miss`,
              evidence: { ...evidence, matchedAllowHost: false },
              fixItRoute: "/executor-network-policies",
            },
            hints: [
              {
                label: "将目标主机加入执行器出网白名单",
                route: "/executor-network-policies",
                detail: `请在执行器出网策略（${effective.executorId ? `执行器 ${effective.executorId}` : "全局基线"}）的 allowHosts 中添加主机名「${hostname}」。`,
                layerKey: "executor_network_policy",
              },
            ],
          };
        }
      }

      const routeHint = effective.proxyUrl
        ? bypassesProxy
          ? "直连（命中 NO_PROXY）"
          : `经代理 ${effective.proxyUrl}`
        : "直连（未配置代理）";

      return {
        trace: {
          layerKey: "executor_network_policy",
          precedence: 5,
          layerName: "执行器出网策略（Executor Network Policy）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason: `目标主机「${hostname}」通过执行器出网策略校验（source=${effective.source}，出口方式：${routeHint}）。`,
          matchedRule: effective.source,
          evidence: {
            ...evidence,
            matchedAllowHost: effective.allowHosts.length > 0 ? true : null,
            egressPath: routeHint,
          },
          fixItRoute: null,
        },
        hints: [],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        trace: {
          layerKey: "executor_network_policy",
          precedence: 5,
          layerName: "执行器出网策略（Executor Network Policy）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: `读取执行器出网策略失败：${sanitizeEvidenceText(msg, 200)}`,
          matchedRule: null,
          evidence: { error: sanitizeEvidenceText(msg, 200) },
          fixItRoute: "/executor-network-policies",
        },
        hints: [],
      };
    }
  }

  // ── Layer 6: Content Guardrails ───────────────────────────────────────

  private async evaluateContentGuardrails(
    ctx: ResolvedExplainContext,
  ): Promise<{
    trace: PolicyLayerTraceItemDto;
    hints: PolicyFixItHintDto[];
  }> {
    if (!ctx.sampleOutputText) {
      return {
        trace: {
          layerKey: "content_guardrails",
          precedence: 6,
          layerName: "内容护栏扫描（Content Guardrails）",
          verdict: "skipped",
          applicable: false,
          decided: false,
          reason: "未提供 sampleOutputText，跳过内容护栏评估。",
          matchedRule: null,
          evidence: { direction: ctx.guardrailDirection },
          fixItRoute: null,
        },
        hints: [],
      };
    }

    const svc = this.resolveService(this.guardrails, GuardrailsService);
    if (!svc) {
      return {
        trace: {
          layerKey: "content_guardrails",
          precedence: 6,
          layerName: "内容护栏扫描（Content Guardrails）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: "GuardrailsService 未在当前容器中装配，跳过内容护栏评估。",
          matchedRule: null,
          evidence: { available: false, direction: ctx.guardrailDirection },
          fixItRoute: "/guardrails",
        },
        hints: [],
      };
    }

    try {
      // evaluateText 100% 纯只读（不写 guardrail_hits，不写 audit_logs）
      const result = await svc.evaluateText(
        ctx.guardrailDirection,
        ctx.sampleOutputText,
      );

      // hits 中的 excerpt 已由 GuardrailsService 全量等长脱敏，绝不回显原始文本
      const sanitizedHits = result.hits.slice(0, 20).map((hit) => ({
        policyId: hit.policyId,
        policyName: hit.policyName,
        action: hit.action,
        ruleLabel: hit.ruleLabel,
        excerpt: hit.excerpt,
      }));

      const evidence: Record<string, unknown> = {
        direction: ctx.guardrailDirection,
        guardrailAction: result.action,
        blocked: result.blocked,
        hitCount: result.hits.length,
        hits: sanitizedHits,
      };

      if (result.blocked || result.action === "block") {
        const blockingPolicies = [
          ...new Set(
            result.hits
              .filter((h) => h.action === "block")
              .map((h) => h.policyName),
          ),
        ];
        const matchedRule =
          blockingPolicies[0] ??
          result.hits[0]?.policyName ??
          "guardrail_block";
        return {
          trace: {
            layerKey: "content_guardrails",
            precedence: 6,
            layerName: "内容护栏扫描（Content Guardrails）",
            verdict: "deny",
            applicable: true,
            decided: false,
            reason: `内容护栏阻断了本次${ctx.guardrailDirection === "input" ? "输入" : "输出"}文本（命中阻断策略：${blockingPolicies.join("、") || matchedRule}，共 ${result.hits.length} 处命中）。`,
            matchedRule,
            evidence,
            fixItRoute: "/guardrails",
          },
          hints: [
            {
              label: "检查或调整内容护栏阻断策略",
              route: "/guardrails",
              detail: `样本内容触发内容护栏阻断策略「${blockingPolicies.join("、") || matchedRule}」。请确认是否误报，或按需将策略动作调整为 redact / flag。`,
              layerKey: "content_guardrails",
            },
          ],
        };
      }

      if (result.action === "redact") {
        const names = [...new Set(result.hits.map((h) => h.policyName))];
        return {
          trace: {
            layerKey: "content_guardrails",
            precedence: 6,
            layerName: "内容护栏扫描（Content Guardrails）",
            verdict: "allow",
            applicable: true,
            decided: false,
            reason: `内容护栏命中脱敏策略（${names.join("、")}，共 ${result.hits.length} 处），允许放行但敏感片段将在外发前自动脱敏。`,
            matchedRule: names[0] ?? "guardrail_redact",
            evidence,
            fixItRoute: "/guardrails",
          },
          hints: [],
        };
      }

      if (result.action === "flag") {
        const names = [...new Set(result.hits.map((h) => h.policyName))];
        return {
          trace: {
            layerKey: "content_guardrails",
            precedence: 6,
            layerName: "内容护栏扫描（Content Guardrails）",
            verdict: "allow",
            applicable: true,
            decided: false,
            reason: `内容护栏命中告警标记策略（${names.join("、")}，共 ${result.hits.length} 处），允许放行并将记录护栏命中审计。`,
            matchedRule: names[0] ?? "guardrail_flag",
            evidence,
            fixItRoute: "/guardrails",
          },
          hints: [],
        };
      }

      return {
        trace: {
          layerKey: "content_guardrails",
          precedence: 6,
          layerName: "内容护栏扫描（Content Guardrails）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason: "样本内容未命中任何已启用的内容护栏策略。",
          matchedRule: null,
          evidence,
          fixItRoute: null,
        },
        hints: [],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        trace: {
          layerKey: "content_guardrails",
          precedence: 6,
          layerName: "内容护栏扫描（Content Guardrails）",
          verdict: "unavailable",
          applicable: true,
          decided: false,
          reason: `内容护栏评估失败：${sanitizeEvidenceText(msg, 200)}`,
          matchedRule: null,
          evidence: { error: sanitizeEvidenceText(msg, 200) },
          fixItRoute: "/guardrails",
        },
        hints: [],
      };
    }
  }

  // ── Layer 7: Durable Approval / Allow-Always Posture (100% Read-Only) ─

  private async evaluateDurableApproval(
    ctx: ResolvedExplainContext,
    layer2: BoundaryLayerEvalOutput,
    needsApprovalBeforeLayer7: boolean,
  ): Promise<DurableApprovalLayerEvalOutput> {
    if (!ctx.effectiveToolName) {
      return {
        trace: {
          layerKey: "durable_approval",
          precedence: 7,
          layerName:
            "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
          verdict: "skipped",
          applicable: false,
          decided: false,
          reason: "未提供 toolName，跳过持久化审批票据评估。",
          matchedRule: null,
          evidence: {},
          fixItRoute: null,
        },
        satisfiedApproval: false,
        hints: [],
      };
    }

    const boundaryAvailable = Boolean(
      this.resolveService(this.agentBoundary, AgentBoundaryService),
    );
    const currentPolicyFingerprint = boundaryAvailable
      ? computeApprovalPolicyFingerprint({
          writeRequiresApproval: layer2.approvalPolicy.writeRequiresApproval,
          dangerousRequiresApproval:
            layer2.approvalPolicy.dangerousRequiresApproval,
          allowDangerous: layer2.approvalPolicy.allowDangerous,
          executableSourceGate: layer2.executableSourceGate,
        })
      : null;

    const pattern = buildDurableApprovalPattern(
      ctx.effectiveToolName,
      ctx.evalArgs,
    );

    const isDangerous = ctx.toolSpec?.tier === "dangerous";
    const isExecutableSourceHardGate =
      layer2.hardConstraint === "executable_source";

    // 若参数本身不安全（shell 注入/包装/代码源键等），禁止匹配持久化票据
    if (isDurableApprovalPatternError(pattern)) {
      const hints: PolicyFixItHintDto[] = needsApprovalBeforeLayer7
        ? [
            {
              label: "前往审批中心单次人工审批",
              route: "/approval-center",
              detail: `本次调用不满足持久化放行模式安全约束（${pattern.reason}），需走单次人工审批。`,
              layerKey: "durable_approval",
            },
          ]
        : [];
      return {
        trace: {
          layerKey: "durable_approval",
          precedence: 7,
          layerName:
            "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
          verdict: needsApprovalBeforeLayer7 ? "require_approval" : "allow",
          applicable: true,
          decided: false,
          reason: needsApprovalBeforeLayer7
            ? `无法通过持久化审批票据自动放行：${pattern.reason}。需人工单次审批。`
            : `当前无需人工审批（注：该参数形态不适用于持久化放行模式：${pattern.reason}）。`,
          matchedRule: pattern.code,
          evidence: {
            eligibleForDurableApproval: false,
            ineligibleCode: pattern.code,
            ineligibleReason: pattern.reason,
            currentPolicyFingerprint,
            needsApprovalBeforeLayer7,
          },
          fixItRoute: needsApprovalBeforeLayer7 ? "/approval-center" : null,
        },
        satisfiedApproval: false,
        hints,
      };
    }

    // 构造只读候选作用域链（与 AgentDurableApprovalsService.tryConsumeMatch 完全对齐）
    const candidateScopes: Array<{
      scopeType: DurableApprovalScopeType;
      scopeId: string;
    }> = [];
    if (isUuidShape(ctx.sessionId)) {
      candidateScopes.push({ scopeType: "session", scopeId: ctx.sessionId });
    }
    const crossSessionBlockedReason = ctx.isSubagent
      ? "subagent_cross_session_blocked"
      : isDangerous
        ? "dangerous_cross_session_blocked"
        : null;
    if (!crossSessionBlockedReason) {
      if (isUuidShape(ctx.employeeId)) {
        candidateScopes.push({
          scopeType: "employee",
          scopeId: ctx.employeeId,
        });
      }
      if (isUuidShape(ctx.projectId)) {
        candidateScopes.push({
          scopeType: "project",
          scopeId: ctx.projectId,
        });
      }
    }

    // 纯只读 SELECT 查询 agent_durable_approvals（绝不 UPDATE used_count，绝不写审计）
    let activeMatch: DurableApprovalRow | null = null;
    let staleFingerprintMatch: DurableApprovalRow | null = null;
    let dbQueried = false;
    let queryError: string | null = null;

    if (this.dataSource && candidateScopes.length > 0) {
      dbQueried = true;
      try {
        for (const scope of candidateScopes) {
          const rows = (await this.dataSource.query(
            `SELECT "id", "scope_type", "scope_id", "tool_name", "pattern_preview", ` +
              `"policy_fingerprint", "max_uses", "used_count", "expires_at", "reason" ` +
              `FROM "agent_durable_approvals" ` +
              `WHERE "scope_type" = $1 ` +
              `  AND "scope_id" = $2 ` +
              `  AND "tool_name" = $3 ` +
              `  AND "pattern_digest" = $4 ` +
              `  AND "revoked_at" IS NULL ` +
              `  AND "expires_at" > NOW() ` +
              `  AND "used_count" < "max_uses" ` +
              `ORDER BY "expires_at" ASC, "created_at" ASC, "id" ASC ` +
              `LIMIT 5`,
            [
              scope.scopeType,
              scope.scopeId,
              pattern.toolName,
              pattern.patternDigest,
            ],
          )) as DurableApprovalRow[];

          for (const row of rows) {
            const rowFp = row.policy_fingerprint ?? null;
            if (rowFp === currentPolicyFingerprint) {
              activeMatch = row;
              break;
            }
            if (!staleFingerprintMatch) {
              staleFingerprintMatch = row;
            }
          }
          if (activeMatch) break;
        }
      } catch (err: unknown) {
        queryError = err instanceof Error ? err.message : String(err);
      }
    }

    const evidence: Record<string, unknown> = {
      eligibleForDurableApproval: !isExecutableSourceHardGate,
      patternDigest: pattern.patternDigest,
      patternPreview: pattern.patternPreview,
      currentPolicyFingerprint,
      candidateScopes,
      crossSessionBlockedReason,
      dbQueried,
      queryError: sanitizeEvidenceText(queryError, 200),
      needsApprovalBeforeLayer7,
      matchedTicket: activeMatch
        ? {
            id: activeMatch.id,
            scopeType: activeMatch.scope_type,
            scopeId: activeMatch.scope_id,
            usedCount: Number(activeMatch.used_count),
            maxUses: Number(activeMatch.max_uses),
            remainingUses: Math.max(
              0,
              Number(activeMatch.max_uses) - Number(activeMatch.used_count),
            ),
            expiresAt: activeMatch.expires_at,
          }
        : null,
      staleFingerprintTicket: staleFingerprintMatch
        ? {
            id: staleFingerprintMatch.id,
            scopeType: staleFingerprintMatch.scope_type,
            ticketFingerprint: staleFingerprintMatch.policy_fingerprint,
            currentPolicyFingerprint,
          }
        : null,
    };

    // 命中有效持久化票据且可满足审批要求
    if (activeMatch && !isExecutableSourceHardGate) {
      const remaining = Math.max(
        0,
        Number(activeMatch.max_uses) - Number(activeMatch.used_count),
      );
      return {
        trace: {
          layerKey: "durable_approval",
          precedence: 7,
          layerName:
            "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
          verdict: "allow",
          applicable: true,
          decided: false,
          reason: needsApprovalBeforeLayer7
            ? `命中有效持久化审批票据 ${activeMatch.id}（作用域：${activeMatch.scope_type}，剩余次数：${remaining}，策略指纹一致），可自动满足本次人工审批要求（只读模拟，未消耗次数）。`
            : `存在有效持久化审批票据 ${activeMatch.id}（作用域：${activeMatch.scope_type}，剩余次数：${remaining}）；本次调用前置层已无需审批。`,
          matchedRule: `durable_approval:${activeMatch.scope_type}:${activeMatch.id}`,
          evidence,
          fixItRoute: null,
        },
        satisfiedApproval: needsApprovalBeforeLayer7,
        hints: [],
      };
    }

    if (needsApprovalBeforeLayer7) {
      if (isExecutableSourceHardGate) {
        return {
          trace: {
            layerKey: "durable_approval",
            precedence: 7,
            layerName:
              "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
            verdict: "require_approval",
            applicable: true,
            decided: false,
            reason:
              "本次调用涉及可执行代码源闸门（executable_source），持久化审批票据不可绕过，必须人工单次审批。",
            matchedRule: "executable_source_no_durable_bypass",
            evidence,
            fixItRoute: "/approval-center",
          },
          satisfiedApproval: false,
          hints: [
            {
              label: "前往审批中心单次人工审批",
              route: "/approval-center",
              detail:
                "涉及可执行代码源的调用禁止通过持久化票据自动放行，需在审批中心人工审批。",
              layerKey: "durable_approval",
            },
          ],
        };
      }

      if (staleFingerprintMatch) {
        return {
          trace: {
            layerKey: "durable_approval",
            precedence: 7,
            layerName:
              "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
            verdict: "require_approval",
            applicable: true,
            decided: false,
            reason: `存在模式匹配的持久化票据 ${staleFingerprintMatch.id}（${staleFingerprintMatch.scope_type}），但全局审批策略指纹已变更导致该票据失效，需重新签发或人工审批。`,
            matchedRule: "policy_fingerprint_mismatch",
            evidence,
            fixItRoute: "/agent-grants",
          },
          satisfiedApproval: false,
          hints: [
            {
              label: "重新签发持久化审批票据（策略指纹已变更）",
              route: "/agent-grants",
              detail: `已有票据 ${staleFingerprintMatch.id} 的策略指纹与当前全局边界策略不一致，请在授权管理页重新签发新票据。`,
              layerKey: "durable_approval",
            },
          ],
        };
      }

      const detailReason =
        crossSessionBlockedReason === "subagent_cross_session_blocked"
          ? "未命中当前会话票据；且子代理禁止消费跨会话（employee / project）持久化审批票据，需人工审批。"
          : crossSessionBlockedReason === "dangerous_cross_session_blocked"
            ? "未命中当前会话票据；且危险类工具（dangerous）禁止消费跨会话持久化票据，仅允许同会话票据或人工审批。"
            : candidateScopes.length === 0
              ? "未提供 UUID 形态的 sessionId / employeeId / projectId，无法检索持久化审批票据；按审批要求需人工确认。"
              : "未命中有效持久化审批票据（allow-always），本次调用需等待人工审批。";

      return {
        trace: {
          layerKey: "durable_approval",
          precedence: 7,
          layerName:
            "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
          verdict: "require_approval",
          applicable: true,
          decided: false,
          reason: detailReason,
          matchedRule:
            crossSessionBlockedReason ?? "no_active_durable_approval",
          evidence,
          fixItRoute: "/agent-grants",
        },
        satisfiedApproval: false,
        hints: [
          {
            label: "签发持久化放行票据（Allow-Always）",
            route: "/agent-grants",
            detail:
              "若该工具调用属高频受控操作，管理员可在授权管理页为对应会话/员工/项目签发带次数与有效期上限的持久化审批票据。",
            layerKey: "durable_approval",
          },
          {
            label: "前往审批中心单次放行",
            route: "/approval-center",
            detail: "也可在审批中心对挂起的审批单进行单次人工批准。",
            layerKey: "durable_approval",
          },
        ],
      };
    }

    return {
      trace: {
        layerKey: "durable_approval",
        precedence: 7,
        layerName:
          "持久化放行票据与审批姿态（Durable Approval / Allow-Always）",
        verdict: "allow",
        applicable: true,
        decided: false,
        reason:
          "前置层未触发人工审批要求（或已由更高优先级层直接拦截），无需消费持久化审批票据。",
        matchedRule: null,
        evidence,
        fixItRoute: null,
      },
      satisfiedApproval: false,
      hints: [],
    };
  }

  // ── 私有：最终裁决合成（严格遵循 1 → 7 运行时优先级） ─────────────────

  private doesToolRequireApproval(
    layer2: BoundaryLayerEvalOutput,
    layer3: ToolPermissionLayerEvalOutput,
  ): boolean {
    if (layer3.decision) {
      return layer3.decision.finalEffect === "ask";
    }
    return layer2.trace.verdict === "require_approval";
  }

  private synthesizeFinalVerdict(
    trace: PolicyLayerTraceItemDto[],
    layer2: BoundaryLayerEvalOutput,
    layer3: ToolPermissionLayerEvalOutput,
    layer7: DurableApprovalLayerEvalOutput,
  ): {
    effectiveVerdict: PolicyExplainVerdict;
    decidingLayer: PolicyDecidingLayer;
    summary: string;
  } {
    // 1. 优先级 1..6 中任一层 deny 立即胜出（取优先级最高即最先出现的 deny）
    const firstDeny = trace
      .filter((item) => item.precedence <= 6 && item.verdict === "deny")
      .sort((a, b) => a.precedence - b.precedence)[0];

    if (firstDeny) {
      const otherDenies = trace.filter(
        (item) =>
          item.precedence <= 6 &&
          item.verdict === "deny" &&
          item.layerKey !== firstDeny.layerKey,
      );
      const extraSuffix =
        otherDenies.length > 0
          ? `（另有 ${otherDenies.length} 层亦判定拒绝：${otherDenies.map((d) => d.layerName).join("、")}）`
          : "";
      return {
        effectiveVerdict: "deny",
        decidingLayer: firstDeny.layerKey,
        summary: `被第 ${firstDeny.precedence} 层「${firstDeny.layerName}」拒绝：${firstDeny.reason}${extraSuffix}`,
      };
    }

    // 2. 工具审批需求判定（结合 Layer 2 + Layer 3 统一裁决与 Layer 7 持久化票据）
    const needsApproval = this.doesToolRequireApproval(layer2, layer3);
    if (needsApproval) {
      if (layer7.satisfiedApproval) {
        return {
          effectiveVerdict: "allow",
          decidingLayer: "durable_approval",
          summary: `由第 7 层「${layer7.trace.layerName}」自动放行：${layer7.trace.reason}`,
        };
      }

      const approvalLayer: PolicyLayerKey =
        layer3.decision?.decidedBy === "tool_permission_rule" ||
        layer3.decision?.decidedBy === "employee_approval_policy"
          ? "tool_permission"
          : "hard_boundary";
      const targetTrace =
        approvalLayer === "tool_permission" ? layer3.trace : layer2.trace;
      return {
        effectiveVerdict: "require_approval",
        decidingLayer: approvalLayer,
        summary: `需人工审批（决定层：第 ${targetTrace.precedence} 层「${targetTrace.layerName}」）：${layer3.decision?.reason ?? targetTrace.reason}`,
      };
    }

    // 3. 全部适用层放行
    if (
      layer3.decision &&
      (layer3.decision.decidedBy === "tool_permission_rule" ||
        layer3.decision.decidedBy === "employee_approval_policy") &&
      layer3.decision.finalEffect === "allow"
    ) {
      return {
        effectiveVerdict: "allow",
        decidingLayer: "tool_permission",
        summary: `允许放行（决定层：第 3 层「${layer3.trace.layerName}」）：${layer3.decision.reason}`,
      };
    }

    return {
      effectiveVerdict: "allow",
      decidingLayer: "default_allow",
      summary: "全部适用的 7 层治理策略均已通过，允许放行。",
    };
  }

  private deduplicateFixItHints(
    hints: PolicyFixItHintDto[],
  ): PolicyFixItHintDto[] {
    const seen = new Set<string>();
    const out: PolicyFixItHintDto[] = [];
    for (const hint of hints) {
      const key = `${hint.route}|${hint.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(hint);
    }
    return out;
  }
}
