/**
 * 第二批桥接层自检：侧栏状态持久化 + 精确未读清理 + 终端 PTY 生命周期。
 * 仅用临时目录与 /bin/sh；不依赖 Electron，不碰 renderer UI。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createTerminalSessionFromIpc } from './ipc';
import { LocalSessionStore } from './session-store';
import type { LocalSession } from './types';
import {
  isTabTerminalSessionId,
  makeTabTerminalSessionId,
  parseTerminalSessionId,
} from './terminal-session-id';
import {
  activeTerminalCount,
  createTerminalSession,
  disposeAllTerminals,
  killTerminal,
  onTerminalData,
  resizeTerminal,
  writeTerminal,
} from './terminal-pty';

function seed(id: string): LocalSession {
  const now = new Date().toISOString();
  return {
    id, title: '桥接自检', goal: 'bridge', workspaceRoot: os.tmpdir(), status: 'idle',
    createdAt: now, updatedAt: now, model: 'self-test', steps: [], approvals: [],
  };
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-bridge-selftest-'));
  try {
    const store = new LocalSessionStore(base);
    const saved = await store.save(seed('bridge-1'));
    assert.equal(saved.pinned, undefined, '旧数据缺字段保持 undefined');
    assert.equal(saved.unreadAt, undefined, '旧数据未读 marker 缺省');

    await store.updateSidebarState('bridge-1', (s) => { s.unreadAt = 'm2'; });
    await store.markRead('bridge-1', 'm1');
    assert.equal((await store.get('bridge-1'))?.unreadAt, 'm2', '精确 marker 不匹配不得误删新 marker');
    await store.markRead('bridge-1', 'm2');
    assert.equal((await store.get('bridge-1'))?.unreadAt, null, '精确 marker 匹配才清空');

    await store.updateSidebarState('bridge-1', (s) => {
      s.pinned = true;
      s.archived = true;
      s.groupId = 'g1';
      s.order = 7;
    });
    const after = await store.get('bridge-1');
    assert.equal(after?.pinned, true, '置顶落盘');
    assert.equal(after?.archived, true, '归档落盘');
    assert.equal(after?.groupId, 'g1', '分组落盘');
    assert.equal(after?.order, 7, '排序落盘');

    // 终端会话 id 纯契约：第一 tab 无后缀，2..4 带 suffix，非法形态一律 null。
    assert.deepEqual(parseTerminalSessionId('bridge-plain'), {
      baseSessionId: 'bridge-plain', tabIndex: null, terminalId: 'bridge-plain',
    });
    assert.deepEqual(parseTerminalSessionId('bridge-plain::tab::2'), {
      baseSessionId: 'bridge-plain', tabIndex: 2, terminalId: 'bridge-plain::tab::2',
    });
    assert.deepEqual(parseTerminalSessionId('bridge-plain::tab::1'), {
      baseSessionId: 'bridge-plain', tabIndex: 1, terminalId: 'bridge-plain::tab::1',
    }, 'suffix 1 宽容接受，base 仍归一');
    assert.equal(makeTabTerminalSessionId('bridge-plain', 1), 'bridge-plain');
    assert.equal(makeTabTerminalSessionId('bridge-plain', 2), 'bridge-plain::tab::2');
    assert.equal(makeTabTerminalSessionId('bridge-plain', 4), 'bridge-plain::tab::4');
    assert.equal(isTabTerminalSessionId('bridge-plain::tab::1'), true, 'suffix 1 宽容接受');
    assert.equal(isTabTerminalSessionId('bridge-plain'), false, '无后缀不是 tab suffix');
    for (const bad of [
      '', ' ', 'bad id', 'bad/path', 'bad:colon', 'bad::tab::0', 'bad::tab::5',
      'bad::tab::-1', 'bad::tab::x', 'bad::tab::01', 'bad::tab::2::tab::3',
      'bad::tab::2/extra', 'a'.repeat(129), 'a'.repeat(200),
    ]) {
      assert.equal(parseTerminalSessionId(bad), null, `非法 id 必须拒绝: ${bad.slice(0, 24)}`);
    }
    assert.equal(parseTerminalSessionId(null), null, '非字符串 id 必须拒绝');
    assert.equal(makeTabTerminalSessionId('bridge-plain', 0), null);
    assert.equal(makeTabTerminalSessionId('bridge-plain', 5), null);
    assert.equal(makeTabTerminalSessionId('bridge-plain', 1.5), null);
    assert.equal(makeTabTerminalSessionId('bad id', 2), null);

    // PTY：裸 /bin/sh 输入 echo 后必须收到输出；越界 session 不能写/resize/kill 别人的会话。
    const chunks: string[] = [];
    const unsubscribe = onTerminalData((p) => { if (p.sessionId === 'pty-ok') chunks.push(p.data); });
    const created = createTerminalSession({ sessionId: 'pty-ok', workspaceRoot: base });
    assert.deepEqual(created, { ok: true, sessionId: 'pty-ok' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(writeTerminal('pty-ok', 'echo bridge-ok\n'), true, '写 PTY 成功');
    assert.equal(resizeTerminal('pty-ok', 120, 40), true, 'resize 成功');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(chunks.join('').includes('bridge-ok'), 'PTY 输出广播必须到达订阅者');
    assert.equal(writeTerminal('pty-other', 'x'), false, '未创建 session 不得写');
    assert.equal(resizeTerminal('pty-other', 80, 24), false, '未创建 session 不得 resize');
    assert.equal(killTerminal('pty-other'), false, '未创建 session 不得 kill');
    assert.equal(activeTerminalCount(), 1, '活跃 PTY 计数正确');
    assert.equal(killTerminal('pty-ok'), true, 'kill 成功');
    assert.equal(activeTerminalCount(), 0, 'kill 后清理');

    for (let i = 0; i < 5; i += 1) {
      const result = createTerminalSession({ sessionId: `pty-cap-${i}`, workspaceRoot: base });
      if (i < 4) assert.equal(result.ok, true);
      else assert.deepEqual(result, { ok: false, error: 'too_many_sessions' });
    }
    disposeAllTerminals();

    // 带 suffix 的创建请求：归属校验看 base，PTY 注册表 / 广播 / write / resize / kill 看 full id。
    const tabBase = 'bridge-tab';
    const tab2 = makeTabTerminalSessionId(tabBase, 2)!;
    const checkedIds: string[] = [];
    const tabDeps = {
      getSession: async (id: string) => {
        checkedIds.push(id);
        return { workspaceRoot: base };
      },
      getTrustedSessionRoots: () => [base],
    };
    const tabChunks: string[] = [];
    const tabUnsubscribe = onTerminalData((p) => { if (p.sessionId === tab2) tabChunks.push(p.data); });
    const tabCreated = await createTerminalSessionFromIpc({
      sessionId: tab2,
      workspaceRoot: base,
    }, tabDeps);
    assert.deepEqual(tabCreated, { ok: true, sessionId: tab2 });
    assert.deepEqual(checkedIds, [tabBase], 'suffix 会话必须按 base sessionId 校验归属');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(writeTerminal(tab2, 'echo tab-ok\n'), true, 'PTY key 必须是 full id');
    assert.equal(resizeTerminal(tab2, 100, 30), true, 'resize 必须认 full id');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(tabChunks.join('').includes('tab-ok'), 'full id 广播必须到达订阅者');
    assert.equal(killTerminal(tab2), true, 'kill 必须认 full id');
    tabUnsubscribe();

    // 旧 id 不带 suffix：仍按原 id 校验并作为 PTY key。
    checkedIds.length = 0;
    const legacy = 'bridge-legacy';
    const legacyCreated = await createTerminalSessionFromIpc({
      sessionId: legacy,
      workspaceRoot: base,
    }, tabDeps);
    assert.deepEqual(legacyCreated, { ok: true, sessionId: legacy });
    assert.deepEqual(checkedIds, [legacy], '旧 id 必须原样校验');
    assert.equal(killTerminal(legacy), true, '旧 id PTY key 不变');

    // 恶意 suffix 不得绕过 workspace 闸，也不得创建 PTY。
    checkedIds.length = 0;
    let maliciousError: unknown;
    try {
      await createTerminalSessionFromIpc({
        sessionId: 'bridge-tab::tab::9',
        workspaceRoot: base,
      }, tabDeps);
    } catch (error) {
      maliciousError = error;
    }
    assert.ok(maliciousError instanceof Error, '恶意 suffix 必须拒绝');
    assert.equal((maliciousError as Error).message, 'invalid sessionId');
    assert.deepEqual(checkedIds, [], '恶意 suffix 不得进入 workspace 校验');
    assert.equal(activeTerminalCount(), 0, '恶意 suffix 不得创建 PTY');

    unsubscribe();
    console.log('bridge selftest passed: sidebar state + exact unread marker + PTY lifecycle/cap + tab session id contract');
  } finally {
    disposeAllTerminals();
    // Windows 上 PTY/文件句柄刚释放时 rmSync 可能瞬时 EPERM（CI windows-latest
    // 实测 bridge.selftest.js:188 因此使 test:main 整条失败）；maxRetries 让
    // Node rimraf 对 EPERM/EBUSY 做有界重试，POSIX 行为不变。
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
