'use strict';

/**
 * R30 真 Electron e2e 主进程 IPC stub（在装载 dist/main/index.js 之前安装）。
 *
 * 行为由 ACF_R30_SPEC 指向的 JSON 文件驱动：目录懒加载条目 / 失败预算 / 截断元信息、
 * git status 失败预算、export-text 返回队列、config:save 失败预算。
 * 所有过桥调用都记录到 globalThis.__r30，测试用 app.evaluate 读真实载荷。
 * 只读 stub：不碰真实工作区、不依赖真实 PTY / 外网 / 真实 git。
 */

const fs = require('fs');
const path = require('path');
const electron = require('electron');

const SPEC = JSON.parse(fs.readFileSync(process.env.ACF_R30_SPEC, 'utf8'));
const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const origHandle = electron.ipcMain.handle.bind(electron.ipcMain);

const REC = (globalThis.__r30 = {
  dirCalls: [],
  gitStatusCalls: [],
  gitDiffCalls: [],
  exportCalls: [],
  configSaveCalls: [],
  clipboardCalls: [],
  sendCalls: [],
  decideCalls: [],
  thoughtCalls: [],
  permissionCalls: [],
  scopedPlanCalls: [],
  archiveCalls: [],
  cancelCalls: [],
  config: null,
  gitStatusFail: SPEC.gitStatusFail === true,
});

const clone = (value) => JSON.parse(JSON.stringify(value));
const ok = (data) => ({ ok: true, data });

const SESSIONS = new Map((SPEC.sessions || []).map((s) => [s.id, clone(s)]));
let CONFIG = clone(SPEC.config || {});
const dirFailBudget = { ...(SPEC.dirFailures || {}) };
let gitFailBudget = Number(SPEC.gitStatusFailures || 0);
let configSaveFailBudget = Number(SPEC.configSaveFailures || 0);
let exportCursor = 0;

const all = () => Array.from(SESSIONS.values()).map(clone);
const get = (id) => SESSIONS.get(String(id));
function save(next) {
  if (next && next.id) SESSIONS.set(next.id, next);
  return next ? clone(next) : null;
}
function patch(id, fields) {
  const cur = get(id);
  if (!cur) return null;
  return save({ ...cur, ...fields });
}

/** 目录懒加载：按 relDir 取条目；隐藏项只在 showHidden===true 时返回。 */
function dirListing(relDir, showHidden) {
  const raw = (SPEC.dirEntries && SPEC.dirEntries[relDir]) || [];
  const entries = [];
  for (const item of raw) {
    if (!item || typeof item.path !== 'string') continue;
    if (item.hidden === true && showHidden !== true) continue;
    const entry = { name: item.name, path: item.path, type: item.type === 'dir' ? 'dir' : 'file' };
    if (entry.type === 'file' && typeof item.size === 'number') entry.size = item.size;
    entries.push(entry);
  }
  const meta = (SPEC.dirTruncated && SPEC.dirTruncated[relDir]) || {};
  return {
    entries,
    truncated: meta.truncated === true,
    total: typeof meta.total === 'number' ? meta.total : entries.length,
  };
}

function fileContentOf(filePath) {
  const table = SPEC.fileContents || {};
  if (Object.prototype.hasOwnProperty.call(table, filePath)) return String(table[filePath]);
  return `// r30 stub content for ${filePath}\n`;
}

electron.ipcMain.handle = (channel, listener) => {
  if (channel === 'localAgent:listSessions' || channel === 'localAgent:listSessionsWithDeleted') {
    return origHandle(channel, async () => ok(all()));
  }
  if (channel === 'localAgent:getSession') {
    return origHandle(channel, async (_e, id) => ok(get(id) || null));
  }
  if (channel === 'localAgent:getProviders') {
    return origHandle(channel, async () => ok(clone(SPEC.providers || [])));
  }
  if (channel === 'localAgent:probeLocalProviders') {
    return origHandle(channel, async () => ok({ candidates: [], failures: [] }));
  }
  if (channel === 'localAgent:readRecentWorkspaces') {
    return origHandle(channel, async () => ok(clone(SPEC.recentWorkspaces || [])));
  }
  if (channel === 'localAgent:getConnectionStatus') {
    return origHandle(channel, async () =>
      ok({ state: 'connected', reason: 'ok', message: 'stub connected', checkedAt: '', baseUrlMasked: 'http://stub.local', version: '2.1.0' }));
  }
  if (channel === 'localAgent:listWorkspaceFiles') {
    return origHandle(channel, async () => ok(clone(SPEC.workspaceFiles || [])));
  }
  if (channel === 'localAgent:listWorkspaceDir') {
    return origHandle(channel, async (_e, input) => {
      const relDir = input && typeof input.relDir === 'string' ? input.relDir : '';
      const showHidden = Boolean(input && input.showHidden === true);
      REC.dirCalls.push({ relDir, showHidden });
      const budget = Number(dirFailBudget[relDir] || 0);
      if (budget > 0) {
        dirFailBudget[relDir] = budget - 1;
        return { ok: false, error: SPEC.dirError || 'EACCES: permission denied (r30 stub)' };
      }
      return ok(dirListing(relDir, showHidden));
    });
  }
  if (channel === 'localAgent:readWorkspaceFile') {
    return origHandle(channel, async (_e, input) => {
      const filePath = String((input && (input.path || input.relPath)) || '');
      const content = fileContentOf(filePath);
      return ok({ path: filePath, content, size: content.length });
    });
  }
  if (channel === 'localAgent:getWorkspaceGitStatus') {
    return origHandle(channel, async (_e, input) => {
      REC.gitStatusCalls.push(clone(input || {}));
      if (REC.gitStatusFail === true || gitFailBudget > 0) {
        if (gitFailBudget > 0) gitFailBudget -= 1;
        return { ok: false, error: SPEC.gitStatusError || 'git status unavailable (r30 stub)' };
      }
      return ok(clone(SPEC.gitStatus || { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] }));
    });
  }
  if (channel === 'localAgent:getWorkspaceGitDiff') {
    return origHandle(channel, async (_e, input) => {
      REC.gitDiffCalls.push(clone(input || {}));
      if (SPEC.gitDiffError) return { ok: false, error: SPEC.gitDiffError };
      const base = SPEC.gitDiff || { path: (input && input.path) || '', diff: '', truncated: false, totalLines: 0 };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      return ok(clone({ ...base, path: base.path || (input && input.path) || '' }));
    });
  }
  if (channel === 'file:export-text') {
    return origHandle(channel, async (_e, input) => {
      REC.exportCalls.push(clone(input || {}));
      const list = Array.isArray(SPEC.exportResults) && SPEC.exportResults.length > 0
        ? SPEC.exportResults
        : [{ ok: true, path: '/tmp/qa-r30-export.txt' }];
      const result = list[Math.min(exportCursor, list.length - 1)];
      exportCursor += 1;
      return clone(result);
    });
  }
  if (channel === 'config:get') {
    return origHandle(channel, async () => ({ ...CONFIG }));
  }
  if (channel === 'config:save') {
    return origHandle(channel, async (_e, next) => {
      REC.configSaveCalls.push(clone(next || {}));
      if (configSaveFailBudget > 0) {
        configSaveFailBudget -= 1;
        return { ok: false, error: SPEC.configSaveError || 'EACCES: disk write rejected (r30 stub)' };
      }
      CONFIG = { ...CONFIG, ...(next || {}) };
      REC.config = clone(CONFIG);
      return { ok: true };
    });
  }
  if (channel === 'clipboard:write-text') {
    return origHandle(channel, async (_e, text) => {
      REC.clipboardCalls.push(typeof text === 'string' ? text : String(text));
      return true;
    });
  }
  if (channel === 'localAgent:createSession') {
    return origHandle(channel, async () => ok(clone((SPEC.sessions || [])[0] || null)));
  }
  if (channel === 'localAgent:sendMessage') {
    return origHandle(channel, async (_e, input) => {
      REC.sendCalls.push(clone(input || {}));
      const cur = get(input && input.id);
      if (!cur) return { ok: false, error: 'stub: session missing' };
      const next = { ...cur, status: SPEC.sendStatus || 'running', updatedAt: new Date().toISOString() };
      SESSIONS.set(next.id, next);
      return ok(clone(next));
    });
  }
  if (channel === 'localAgent:decideApproval') {
    return origHandle(channel, async (_e, input) => {
      REC.decideCalls.push(clone(input || {}));
      const cur = get(input && input.id);
      if (!cur) return { ok: false, error: 'stub: session missing' };
      const approvals = (cur.approvals || []).map((item) => item.key === (input && input.key)
        ? {
          ...item,
          status: input.decision === 'grant' ? 'granted' : 'denied',
          ...(input.scope ? { scope: input.scope } : {}),
          ...(typeof input.reason === 'string' ? { reason: input.reason } : {}),
        }
        : item);
      return ok(patch(cur.id, { approvals }));
    });
  }
  if (channel === 'localAgent:setSessionThoughtLevel') {
    return origHandle(channel, async (_e, input) => {
      REC.thoughtCalls.push(clone(input || {}));
      const cur = get(input && input.id);
      if (!cur) return { ok: false, error: 'stub: session missing' };
      const level = input && typeof input.thoughtLevel === 'string' ? input.thoughtLevel : '';
      const next = { ...cur };
      if (level) next.thoughtLevel = level;
      else delete next.thoughtLevel;
      return ok(save(next));
    });
  }
  if (channel === 'localAgent:approveScopedPlan') {
    return origHandle(channel, async (_e, input) => {
      REC.scopedPlanCalls.push(clone(input || {}));
      const cur = get(input && input.sessionId);
      if (!cur) return { ok: false, error: 'stub: session missing' };
      const targetMode = input && input.targetMode === 'full_access' ? 'full_access' : 'guarded';
      const session = patch(cur.id, { permissionMode: targetMode });
      // preload.projectLocalPlanGrant 要求完整 LocalPlanApprovalGrant 契约（version/digest/scope/时间），
      // 与 main/local-agent/service.ts 的真实回执同形，否则投影为 null 触发「返回格式错误」。
      const approvedIds = Array.isArray(input && input.approvedStepIds) ? input.approvedStepIds : [];
      const steps = Array.isArray(input && input.steps) ? input.steps : [];
      return ok({
        grant: {
          version: 1,
          planDigest: input && input.planDigest,
          approvedStepIds: approvedIds,
          skippedStepIds: steps.filter((s) => !approvedIds.includes(s.id)).map((s) => s.id),
          targetMode,
          allowedScope: input && input.allowedScope,
          sessionId: cur.id,
          approvedAt: new Date().toISOString(),
        },
        session,
      });
    });
  }
  if (channel === 'localAgent:setPermissionMode') {
    return origHandle(channel, async (_e, input) => {
      REC.permissionCalls.push(clone(input || {}));
      return ok(patch(input && input.id, { permissionMode: input && input.permissionMode }));
    });
  }
  if (channel === 'localAgent:setSessionArchived') {
    return origHandle(channel, async (_e, input) => {
      REC.archiveCalls.push(clone(input || {}));
      return ok(patch(input && input.id, { archived: Boolean(input && input.archived === true) }));
    });
  }
  if (channel === 'localAgent:searchSessions') {
    return origHandle(channel, async () => ok(clone(SPEC.searchHits || [])));
  }
  if (channel === 'localAgent:cancel') {
    return origHandle(channel, async (_e, id) => {
      REC.cancelCalls.push(String(id));
      return ok(get(id) || null);
    });
  }
  if (channel === 'localAgent:markSessionRead') {
    return origHandle(channel, async (_e, input) => ok(get(input && input.id) || null));
  }
  return origHandle(channel, listener);
};

require(APP_ENTRY);
