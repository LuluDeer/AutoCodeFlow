import type { EmployeeGrade } from "./entities/employee.entity";

/** 管理链最大节点数（含自己）：P3 契约 §3.5。 */
export const MAX_ORG_DEPTH = 3;

/**
 * 单次向上遍历的最大步数：脏数据成环时防死循环。
 * 正常链在 `depthOf` 的 ≤3 判定前就终止；这里只兜底环/超长链。
 */
export const MAX_ORG_WALK_STEPS = 64;

/** 组织树节点的事实源字段（员工实体子集，纯函数不依赖仓储）。 */
export interface OrgTreeNodeSource {
  id: string;
  name: string;
  title: string | null;
  grade: EmployeeGrade;
  status: string;
  managerId: string | null;
}

export interface OrgTreeNode extends OrgTreeNodeSource {
  directReportCount: number;
}

export interface OrgTree {
  nodes: OrgTreeNode[];
  roots: string[];
}

/** 直接下级数：`managerId === id` 的行数（归档员工也计入，保持全量口径）。 */
export function directReportCount(
  employees: readonly Pick<OrgTreeNodeSource, "managerId">[],
  managerId: string,
): number {
  let count = 0;
  for (const employee of employees) {
    if (employee.managerId === managerId) count += 1;
  }
  return count;
}

function compareOrgNodes(a: OrgTreeNodeSource, b: OrgTreeNodeSource): number {
  if (a.grade !== b.grade) return a.grade === "L2" ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * 构建扁平组织树：`nodes` 按 `grade DESC, name ASC, id ASC` 稳定排序；
 * `roots` 为无主管（`managerId` 为空或指向不存在的行——后者只应出现在脏数据里，
 * 仍按根展示，避免节点从视图消失）。
 */
export function buildOrgTree(employees: readonly OrgTreeNodeSource[]): OrgTree {
  const ids = new Set(employees.map((e) => e.id));
  const nodes: OrgTreeNode[] = employees
    .map((e) => ({
      id: e.id,
      name: e.name,
      title: e.title,
      grade: e.grade,
      status: e.status,
      managerId: e.managerId,
      directReportCount: directReportCount(employees, e.id),
    }))
    .sort(compareOrgNodes);
  const roots = nodes
    .filter((n) => n.managerId === null || !ids.has(n.managerId))
    .map((n) => n.id);
  // 脏数据兜底：成环节点没有任何「无主管」入口，若不补根会从组织树视图整体
  // 消失。按 nodes 的稳定顺序把每个未覆盖分量的第一个节点提升为根；正常数据
  // 不会走到这里（service 写入前已拒绝环）。
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.managerId && ids.has(node.managerId)) {
      const list = children.get(node.managerId) ?? [];
      list.push(node.id);
      children.set(node.managerId, list);
    }
  }
  const reachable = new Set<string>();
  const markReachable = (id: string): void => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const child of children.get(id) ?? []) markReachable(child);
  };
  for (const root of roots) markReachable(root);
  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      roots.push(node.id);
      markReachable(node.id);
    }
  }
  return { nodes, roots };
}

/** 组织规则违规：由服务层映射为对应 `AppError` 错误码。 */
export class OrgTreeRuleError extends Error {
  constructor(
    readonly code: "EMPLOYEE_MANAGER_CYCLE" | "EMPLOYEE_ORG_DEPTH_EXCEEDED",
  ) {
    super(code);
    this.name = "OrgTreeRuleError";
  }
}

/**
 * 环检测：从 `managerId` 出发沿 `loadManagerId` 向上走；遇到 `selfId` 或重复
 * 节点（脏数据自身的环）即抛 `EMPLOYEE_MANAGER_CYCLE`。超过 `maxSteps` 仍未
 * 走完同样按环 fail-closed（正常链远短于该上限）。
 */
export function assertNoCycle(
  selfId: string,
  managerId: string | null,
  loadManagerId: (id: string) => string | null,
  maxSteps = MAX_ORG_WALK_STEPS,
): void {
  const seen = new Set<string>([selfId]);
  let current = managerId;
  let steps = 0;
  while (current !== null) {
    if (seen.has(current)) throw new OrgTreeRuleError("EMPLOYEE_MANAGER_CYCLE");
    if (steps >= maxSteps) throw new OrgTreeRuleError("EMPLOYEE_MANAGER_CYCLE");
    seen.add(current);
    current = loadManagerId(current);
    steps += 1;
  }
}

/**
 * 深度：含自己（或待创建员工）共多少节点。超过 `maxDepth`（默认 3）抛
 * `EMPLOYEE_ORG_DEPTH_EXCEEDED`；途中遇环先抛 `EMPLOYEE_MANAGER_CYCLE`
 * （规则 4 先于规则 5）。
 */
export function depthOf(
  selfId: string,
  managerId: string | null,
  loadManagerId: (id: string) => string | null,
  maxDepth = MAX_ORG_DEPTH,
  maxSteps = MAX_ORG_WALK_STEPS,
): number {
  const seen = new Set<string>([selfId]);
  let depth = 1;
  let current = managerId;
  let steps = 0;
  while (current !== null) {
    if (seen.has(current)) throw new OrgTreeRuleError("EMPLOYEE_MANAGER_CYCLE");
    if (steps >= maxSteps) throw new OrgTreeRuleError("EMPLOYEE_MANAGER_CYCLE");
    depth += 1;
    if (depth > maxDepth) {
      throw new OrgTreeRuleError("EMPLOYEE_ORG_DEPTH_EXCEEDED");
    }
    seen.add(current);
    current = loadManagerId(current);
    steps += 1;
  }
  return depth;
}
