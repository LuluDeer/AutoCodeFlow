import * as fs from 'fs';
import * as path from 'path';
import { checkPathWithinDomains } from '../path-domain';

/**
 * P7a（agent-and-deployment）：Agent 沙箱工作区（设计文档 07 §5）。
 *
 * ## 沙箱在这里防什么
 * 「Agent 误删用户文件 / 误改系统配置」——不是防恶意代码（07 §5 的诚实
 * 结论：能操作本机已登录软件的 Agent 天然拥有用户权限，L1 沙箱防误操作、
 * 防不住恶意）。因此所有文件操作**必须**落在本模块划出的
 * `<workDir>/agent-workspace/<assignmentId>/` 之内，路径解析复用
 * path-domain 的 realpath 手法（折叠 symlink 祖先，Windows 大小写不敏感）。
 *
 * ## 为什么复用 checkPathWithinDomains
 * 同一条「renderer/LLM 提供的路径绝不裸用」的纪律——LLM 生成的代码里的
 * 路径与渲染层 IPC 的路径在信任模型上是**同级的不可信输入**。返回的
 * resolvedPath 才是 I/O 用的路径（TOCTOU 缓解，见 path-domain.ts 头注）。
 */

export const AGENT_WORKSPACE_DIRNAME = 'agent-workspace';

/** DL-18：列表上限可注入，但硬顶 500；候选样本另设上限只为排序留出全量视野。 */
export const AGENT_LIST_MAX = 200;
export const AGENT_LIST_HARD_CAP = 500;
const AGENT_SCAN_MAX = 5000;

/** 把外部注入的 max 收敛到 [1, 500]；非法值回落默认 200。 */
function clampAgentListMax(max: unknown): number {
  if (typeof max !== 'number' || !Number.isFinite(max)) return AGENT_LIST_MAX;
  return Math.min(AGENT_LIST_HARD_CAP, Math.max(1, Math.trunc(max)));
}

/** assignmentId 与执行 id 同款字符集（防路径穿越载荷）。 */
const ASSIGNMENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidAssignmentId(id: unknown): id is string {
  return typeof id === 'string' && ASSIGNMENT_ID_PATTERN.test(id) && id.length <= 128;
}

/**
 * 预检只读遮罩的敏感路径判定（最小导出，供 local-agent/tool-preflight 使用）。
 *
 * 只命中明确敏感的元数据 / 凭据目标，不把整个隐藏文件面一刀切：
 * - `.git` / `.acf` 等元数据目录（按路径段匹配，`foo.git` 不算）；
 * - `.env` 与 `.env.*`；
 * - 已知凭据文件（私钥、证书、凭据存储、常见 CLI 凭据配置）。
 * 因此 `.gitignore`、`.github/config.yml` 等普通隐藏文件仍然放行。
 */
const SENSITIVE_PATH_SEGMENTS = new Set(['.git', '.acf', '.ssh', '.aws', '.kube', '.gnupg']);
const SENSITIVE_BASENAMES = new Set([
  '.env', '.npmrc', '.pypirc', '.netrc', '.htpasswd', '.git-credentials',
  'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
  'credentials', 'credentials.json', 'secrets.json', 'secrets.yaml', 'secrets.yml',
  'service-account.json', 'auth.json', 'token.json',
]);
const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx']);

export function isSensitiveWorkspacePath(relPath: unknown): boolean {
  if (typeof relPath !== 'string') return false;
  const normalized = relPath.trim().replace(/\\/g, '/');
  if (!normalized) return false;
  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
    .map((segment) => segment.toLowerCase());
  if (segments.length === 0) return false;
  if (segments.some((segment) => SENSITIVE_PATH_SEGMENTS.has(segment))) return true;
  const base = segments[segments.length - 1] ?? '';
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (SENSITIVE_BASENAMES.has(base)) return true;
  const dot = base.lastIndexOf('.');
  return dot > 0 && SENSITIVE_EXTENSIONS.has(base.slice(dot));
}

/**
 * 创建（或复用）一次指派的沙箱工作区，返回绝对根路径。
 * `assignmentId` 必须通过封闭字符集校验——它直接拼进路径。
 */
export function ensureWorkspace(workDir: string, assignmentId: string): string {
  if (!isValidAssignmentId(assignmentId)) {
    throw new Error(`invalid assignment id: ${String(assignmentId).slice(0, 64)}`);
  }
  const root = path.join(workDir, AGENT_WORKSPACE_DIRNAME, assignmentId);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

/**
 * LLM/候选应用提供的路径 → 工作区内绝对路径。
 * 穿越载荷（`../`、绝对路径、盘符）一律拒绝；返回值必须用于实际 I/O。
 */
export function resolveWithinWorkspace(
  workspaceRoot: string,
  candidate: unknown,
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    return { ok: false, error: 'path is empty' };
  }
  if (path.isAbsolute(candidate) || /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('~')) {
    return { ok: false, error: 'absolute/home paths are not allowed — use workspace-relative paths' };
  }
  const result = checkPathWithinDomains(path.join(workspaceRoot, candidate), [workspaceRoot]);
  if (!result.ok || result.resolvedPath === undefined) {
    return { ok: false, error: result.error ?? 'path escapes the agent workspace' };
  }
  // 额外约束：realpath 后必须仍在工作区内（防 symlink 指出域外）
  //
  // realpathSync 在 workspaceRoot **不存在**时抛 ENOENT——而本函数的契约是
  // 「返回 ok:false，绝不抛」（调用方是 LLM 驱动的路径解析，抛出去就是一次
  // 会话崩溃）。工作区由 ensureWorkspace 创建，但配置里的 workDir 可能指向
  // 一个已被清理/迁移走的目录——那时"工作区不存在"应当如实报为解析失败。
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
  } catch {
    return { ok: false, error: 'agent workspace does not exist' };
  }
  const normalizedRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const normalizedTarget = process.platform === 'win32' ? result.resolvedPath.toLowerCase() : result.resolvedPath;
  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: 'path escapes the agent workspace' };
  }
  return { ok: true, path: result.resolvedPath };
}

/**
 * 工作区内绝对路径 → 工作区相对路径（POSIX 分隔符）。域外返回 null。
 *
 * ★ 为什么不能直接 `path.relative(workspaceRoot, abs)`（真实缺陷，2026-09-28）：
 * `resolveWithinWorkspace` 返回的是**经 realpath 折叠**的绝对路径，而调用方
 * 手上的 `workspaceRoot` 常是**未折叠**的原始字符串。两者在「工作区祖先含
 * symlink」时不属于同一棵字符串树——macOS 上 `os.tmpdir()` 返回
 * `/var/folders/...`，而 realpath 是 `/private/var/folders/...`（`/var` 本身
 * 是指向 `/private/var` 的 symlink），于是 `path.relative` 算出
 * `../../../../private/var/...` 这种穿越形态。
 *
 * 后果是**静默**的：调用方（runtime.ts 的 GUI/浏览器截图上传）拿到这个"相对
 * 路径"后 `path.join(workspaceRoot, rel)` 会拼出域外路径而读不到文件，截图
 * 上传默默失败，Agent 观察面里只剩一条本机路径字符串。故这里把 root 也折叠
 * 一次再算相对路径——两边同源，结果才是真正的域内相对路径。
 *
 * 该缺陷只在 macOS 复现（Windows/Linux 的 tmpdir 通常已是 realpath），故
 * CI 的 desktop-macos-bundle 是唯一能抓到它的闸；workspace.selftest.ts 用
 * 「symlink 祖先」形态把它变成跨平台可复现的回归断言。
 */
export function toWorkspaceRelative(workspaceRoot: string, absPath: string): string | null {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
  } catch {
    // 工作区不存在时退回词法解析：与 resolveWithinWorkspace 的失败语义一致
    // （那里也把「根不存在」收敛为解析失败，而不是抛）。
    realRoot = path.resolve(workspaceRoot);
  }
  const rel = path.relative(realRoot, path.resolve(absPath)).replace(/\\/g, '/');
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith('../')) return null;
  // 盘符形态（win32 跨盘时 path.relative 会返回绝对路径）同样视为域外。
  if (path.isAbsolute(rel) || /^[a-zA-Z]:\//.test(rel)) return null;
  return rel;
}

/**
 * 列出工作区文件（相对路径，供 LLM 观察自身产物）。
 *
 * ★ 目录遍历**绝不跟随 symlink**：工作区内一个指向域外的链接若被跟随，
 * 列目录就变成了「把域外文件列进 Agent 的观察面」——沙箱的可见性边界被
 * 悄悄扩大，而 `resolveWithinWorkspace` 那道闸完全管不到（它只校验**输入**
 * 路径，不校验 walk 到达的路径）。readdirSync 的 `withFileTypes` 给出
 * `isSymbolicLink()`，据此跳过而不是跟随。
 *
 * DL-18：先收集全量候选、排序，再按 max 截断——旧实现在每个目录
 * `entries.slice(0, 200)` 后才排序，260 个文件的真机场景会把排序靠后的
 * 产物直接漏掉，而不是「列出最重要的 200 个」。
 */
export function listWorkspaceFiles(workspaceRoot: string, sub: string = '.', max: number = AGENT_LIST_MAX): string[] {
  const abs = resolveWithinWorkspace(workspaceRoot, sub);
  if (!abs.ok) return [];
  if (!fs.existsSync(abs.path)) return [];
  const out: string[] = [];
  let total = 0;
  const cap = clampAgentListMax(max);
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > 4) return; // 深度上限：防环形/超深目录拖垮探测
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = prefix === '' ? e.name : `${prefix}/${e.name}`;
      // 链接（含 junction）一律不跟随、也不列为目录——它可能指向域外。
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        walk(path.join(dir, e.name), rel, depth + 1);
        continue;
      }
      total += 1;
      if (out.length < AGENT_SCAN_MAX) out.push(rel);
    }
  };
  walk(abs.path, sub === '.' ? '' : sub, 0);
  out.sort();
  const files = out.slice(0, cap);
  // agent 侧不跨 IPC：元信息用不可枚举属性，保持 deepStrictEqual 等既有断言语义不变。
  Object.defineProperties(files, {
    truncated: { value: total > files.length, enumerable: false, configurable: true },
    total: { value: total, enumerable: false, configurable: true },
  });
  return files;
}

/** 读取工作区内文本文件（大小上限 256KB——防超大文件塞爆 LLM 上下文）。 */
export function readWorkspaceFile(workspaceRoot: string, rel: string): { ok: true; content: string } | { ok: false; error: string } {
  const resolved = resolveWithinWorkspace(workspaceRoot, rel);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  try {
    const stat = fs.statSync(resolved.path);
    if (!stat.isFile()) return { ok: false, error: 'not a regular file' };
    if (stat.size > 256 * 1024) return { ok: false, error: 'file too large (>256KB)' };
    return { ok: true, content: fs.readFileSync(resolved.path, 'utf8') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * P3-3：单指派工作区总量预算（默认 200MB，测试可注入更小值）。
 * 单文件 1MB 上限只防「单发超大」；LLM 可以 20 文件 × N 轮地慢性填满磁盘
 * （ 试跑/验收/录屏全落同一工作区），总量预算是第二道闸。录屏/截图等
 * 平台自产产物也计入占用——超限时对 LLM 的新写入如实拒绝。
 */
export const WORKSPACE_TOTAL_BUDGET_BYTES = 200 * 1024 * 1024;

/** 统计工作区现有占用（字节数）。目录深度封顶防环形/病态树拖垮写入路径。 */
function workspaceUsedBytes(root: string): number {
  let total = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 12) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      // 链接不跟随也不计体积（与 listWorkspaceFiles 同款纪律）
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else {
        try {
          const st = fs.statSync(p);
          if (st.isFile()) total += st.size;
        } catch { /* 竞态删除的文件不计 */ }
      }
    }
  };
  walk(root, 0);
  return total;
}

/**
 * 写工作区内文本文件（内容上限 1MB——候选应用源码的合理上界）。
 * P3-3：另受工作区**总量预算**约束——现有占用 + 本次写入 > 预算 → 拒绝
 * （拒绝先行，绝不先写后判）。
 */
export function writeWorkspaceFile(
  workspaceRoot: string,
  rel: string,
  content: string,
  totalBudgetBytes: number = WORKSPACE_TOTAL_BUDGET_BYTES,
): { ok: true; path: string } | { ok: false; error: string } {
  // 第 6 轮审计 P2（写入面）：文件名里的控制字符没有任何合法用途，却是
  // 「LLM 自建文件名 → 候选包 manifest 的 entrypoint」这条注入链的起点
  // （候选包那侧另有校验 + YAML 转义两道闸，这里是更早的一道：不让这种
  // 文件在工作区里存在）。只拒控制字符，不收窄其余字符集——中文/空格/
  // 井号文件名都是合法产物。
  if (typeof rel === 'string' && /[\u0000-\u001f\u007f-\u009f]/.test(rel)) {
    return { ok: false, error: 'path contains control characters' };
  }
  const resolved = resolveWithinWorkspace(workspaceRoot, rel);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  if (typeof content !== 'string' || content.length > 1024 * 1024) {
    return { ok: false, error: 'content empty or too large (>1MB)' };
  }
  const incoming = Buffer.byteLength(content, 'utf8');
  if (Number.isFinite(totalBudgetBytes) && totalBudgetBytes > 0) {
    const used = workspaceUsedBytes(workspaceRoot);
    if (used + incoming > totalBudgetBytes) {
      return {
        ok: false,
        error: `workspace total budget exceeded: used ${used} + incoming ${incoming} > budget ${totalBudgetBytes} bytes`,
      };
    }
  }
  try {
    fs.mkdirSync(path.dirname(resolved.path), { recursive: true });
    fs.writeFileSync(resolved.path, content, 'utf8');
    return { ok: true, path: resolved.path };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
