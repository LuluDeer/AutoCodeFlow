import { AppError } from "../../../common/errors/app-error";
import type { EntityManager } from "typeorm";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { Capability } from "../../capability/entities/capability.entity";
import { classifyCapabilityPermission } from "../../capability/inprocess-gate";
import type { Node } from "../../node/entities/node.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { Employee } from "../entities/employee.entity";
import { evaluateEmployeeScope } from "../evaluation/employee-scope-evaluator";
import type { EmployeeLocalFileAccess } from "./employee-local-file-access.entity";

export const LOCAL_FILE_CAPABILITY = "local.file.read";
export const LOCAL_FILE_READ_LOCK = {
  mode: "pessimistic_read",
  onLocked: "nowait",
} as const;

const OPEN_SESSION_STATUSES: readonly AgentSession["status"][] = [
  "pending",
  "running",
  "waiting_input",
];
const SENSITIVE_LEVELS: ReadonlySet<string> = new Set([
  "sensitive",
  "high",
  "critical",
]);

export interface LocalFileSession {
  employeeId: string;
  employeeName: string;
  threadId: string;
  grantId: string;
  personaPrompt: string | null;
  grantExpiry: Date | null;
}

function canUseThread(session: AgentSession, thread: AgentThread): boolean {
  if (session.status === "succeeded") return true;
  return (
    OPEN_SESSION_STATUSES.includes(session.status) &&
    ["active", "idle"].includes(thread.status)
  );
}

function deviceAllowed(grant: EmployeeGrant, node: Node | undefined): boolean {
  const bindings = grant.deviceBinding;
  return (
    Array.isArray(bindings) &&
    bindings.every((value) => typeof value === "string") &&
    (!node ||
      bindings.length === 0 ||
      bindings.includes(node.deviceFingerprint))
  );
}

function capabilityPolicy(capability: Capability | null): "allow" | "ask" {
  const sensitivity = capability?.manifest?.sensitivity;
  if (
    !capability?.enabled ||
    capability.kind !== "skill" ||
    capability.scope?.guidance === "L1" ||
    capability.manifest?.dangerous === true ||
    (typeof sensitivity === "string" &&
      SENSITIVE_LEVELS.has(sensitivity.trim().toLowerCase()))
  ) {
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  }
  const policy = classifyCapabilityPermission(capability, "read");
  if (policy === "deny") throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  return policy;
}

/** Read current authorization under locks that remain held until the ticket mutation commits. */
export async function authorizeLocalFileSession(
  manager: EntityManager,
  input: {
    sessionId: string;
    userId: number;
    ticket?: Pick<
      EmployeeLocalFileAccess,
      "threadId" | "employeeId" | "grantId"
    >;
    node?: Node;
  },
): Promise<LocalFileSession> {
  const { sessionId, userId, ticket, node } = input;
  const principal = `user:${userId}`;
  const session = await manager.getRepository(AgentSession).findOne({
    where: { id: sessionId, kind: "employee_chat", createdBy: principal },
    select: { id: true, status: true, contextJson: true },
    lock: LOCAL_FILE_READ_LOCK,
  });
  const { employeeId, grantId, versionId } = session?.contextJson ?? {};
  if (
    !session ||
    typeof employeeId !== "string" ||
    !isUuidShape(employeeId) ||
    typeof grantId !== "string" ||
    !isUuidShape(grantId) ||
    typeof versionId !== "string" ||
    !isUuidShape(versionId)
  ) {
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  }
  if (
    ticket &&
    (ticket.employeeId !== employeeId || ticket.grantId !== grantId)
  ) {
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  }
  const thread = await manager.getRepository(AgentThread).findOne({
    where: {
      ...(ticket ? { id: ticket.threadId } : {}),
      sessionId,
      userId,
      employeeId,
      principalKind: "user",
      employeeVersionId: versionId,
    },
    order: { id: "ASC" },
    lock: LOCAL_FILE_READ_LOCK,
  });
  if (
    !thread ||
    !canUseThread(session, thread) ||
    (node && thread.nodeId && thread.nodeId !== node.id)
  ) {
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  }
  const employee = await manager.getRepository(Employee).findOne({
    where: { id: employeeId, status: "published" },
    select: {
      id: true,
      name: true,
      projectId: true,
      status: true,
      currentVersionId: true,
    },
    lock: LOCAL_FILE_READ_LOCK,
  });
  if (!employee?.currentVersionId)
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");

  const versions = manager.getRepository(EmployeeVersion);
  const lockedVersion = await versions.findOne({
    where: { id: thread.employeeVersionId, employeeId },
    select: {
      id: true,
      status: true,
      capabilitySet: true,
      personaPrompt: true,
    },
    lock: LOCAL_FILE_READ_LOCK,
  });
  const currentVersion =
    employee.currentVersionId === thread.employeeVersionId
      ? lockedVersion
      : await versions.findOne({
          where: { id: employee.currentVersionId, employeeId },
          select: { id: true, status: true, capabilitySet: true },
          lock: LOCAL_FILE_READ_LOCK,
        });
  if (
    !lockedVersion ||
    !["published", "deprecated"].includes(lockedVersion.status) ||
    !lockedVersion.capabilitySet?.includes(LOCAL_FILE_CAPABILITY) ||
    currentVersion?.status !== "published"
  ) {
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  }

  const grant = await manager.getRepository(EmployeeGrant).findOne({
    where: {
      id: grantId,
      userId,
      employeeId,
      principalKind: "user",
      status: "active",
    },
    select: {
      id: true,
      status: true,
      capabilitySubset: true,
      scopeJson: true,
      deviceBinding: true,
      expiryAt: true,
    },
    lock: LOCAL_FILE_READ_LOCK,
  });
  if (!grant || !deviceAllowed(grant, node))
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");

  const capability = await manager.getRepository(Capability).findOne({
    where: { key: LOCAL_FILE_CAPABILITY },
    select: {
      id: true,
      key: true,
      kind: true,
      enabled: true,
      scope: true,
      attestation: true,
      manifest: true,
    },
    lock: LOCAL_FILE_READ_LOCK,
  });
  const evaluation = evaluateEmployeeScope({
    identity: {
      actorEmployeeId: employee.id,
      subjectPrincipal: principal,
      threadId: thread.id,
      nodeId: node?.id,
    },
    employee: { status: employee.status, currentVersion },
    grant,
    sessionCapabilities: thread.sessionCapabilities,
    sessionResourceScope: thread.sessionResourceScope,
    policyLayers: { employee: capabilityPolicy(capability) },
    request: {
      capabilityKey: LOCAL_FILE_CAPABILITY,
      resourceScope: employee.projectId
        ? `project:${employee.projectId}`
        : "global",
    },
    principalUserId: userId,
    node,
  });
  // Both allow and ask require a new native confirmation. Sensitive policy values are barred above.
  if (evaluation.decision === "deny")
    throw new AppError("EMPLOYEE_LOCAL_FILE_DENIED");
  return {
    employeeId: employee.id,
    employeeName: employee.name,
    threadId: thread.id,
    grantId: grant.id,
    grantExpiry: grant.expiryAt,
    personaPrompt: lockedVersion.personaPrompt,
  };
}
