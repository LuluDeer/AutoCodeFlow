/** S9-BRIDGE 自检：target 隔离 / 六类信封 / 坏数据降级 / hook 信任持久化 / 非法参数。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createSettingsResourcesService,
  decodeWorkspaceTarget,
  encodeWorkspaceTarget,
  isSettingsResourceKind,
  REMOTE_TARGET_ID,
  SETTINGS_RESOURCE_KINDS,
  USER_TARGET_ID,
  type SettingsResourcesService,
} from './settings-resources';

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-resources-selftest-'));
  try {
    const userRoot = path.join(base, 'user');
    const ws1 = path.join(base, 'ws-one');
    const ws2 = path.join(base, 'ws-two');
    for (const dir of [userRoot, ws1, ws2]) fs.mkdirSync(dir, { recursive: true });
    const t1 = encodeWorkspaceTarget(ws1);
    const t2 = encodeWorkspaceTarget(ws2);
    const trusted = new Set([t1, t2]);
    const make = (): SettingsResourcesService => createSettingsResourcesService({
      userRoot,
      resolveWorkspaceRoot: async (id) => {
        if (!trusted.has(id)) return null;
        const root = decodeWorkspaceTarget(id);
        return root && fs.existsSync(root) ? root : null;
      },
    });
    let svc = make();

    // 1. target 列表：user + 去重工作区 + remote；workspace id 可逆但明文路径不回桥。
    {
      const targets = await svc.listTargets([ws1, ws2, ws1, '', null]);
      assert.equal(targets.ok, true, 'target 列表必须成功');
      if (targets.ok) {
        assert.deepEqual(targets.data.map((item) => item.id), [USER_TARGET_ID, t1, t2, REMOTE_TARGET_ID]);
        assert.equal(targets.data[1].label, 'ws-one', 'label 只取 basename');
        assert.equal(targets.data[1].kind, 'workspace');
        assert.equal(targets.data.includes(targets.data[1]) && targets.data.filter((i) => i.id === t1).length, 1);
        assert.equal(targets.data.some((item) => item.id.includes(ws1)), false, '明文路径不得回 renderer');
      }
      assert.equal(decodeWorkspaceTarget(t1), path.resolve(ws1));
      assert.equal(decodeWorkspaceTarget('ws-!!!!'), null, '坏 base64url 必须拒绝');
      assert.equal(decodeWorkspaceTarget(t1 + 'x'), null, '污染编码必须拒绝');
    }

    // 2. 六类资源：五类可写 kind 的 list/save/delete 信封 + remote 只读。
    for (const kind of SETTINGS_RESOURCE_KINDS) {
      assert.equal(isSettingsResourceKind(kind), true);
      const before = await svc.list(kind, USER_TARGET_ID);
      assert.equal(before.ok, true, `${kind} 首次 list 应降级空列表`);
      if (before.ok) assert.deepEqual(before.data, []);

      const saved = await svc.save(kind, {
        id: 'alpha', name: 'Alpha', description: 'desc', enabled: true,
        config: { cmd: 'node x', apiKey: 'sk-LEAK', token: 'LEAK', nested: { secret: 'LEAK', safe: 1 } },
      }, USER_TARGET_ID);
      assert.equal(saved.ok, true, `${kind} save 应返回 ok 信封`);
      if (saved.ok) {
        assert.equal(saved.data.id, `t:${USER_TARGET_ID}:alpha`);
        assert.equal(JSON.stringify(saved.data.config).includes('LEAK'), false, `${kind} 敏感字段不得回桥`);
      }
      const after = await svc.list(kind, USER_TARGET_ID);
      if (after.ok) {
        assert.equal(after.data.length, 1, `${kind} save 后应有 1 条`);
        assert.equal(after.data[0].name, 'Alpha');
        assert.equal(after.data[0].status, 'active');
      }
      const removed = await svc.remove(kind, `t:${USER_TARGET_ID}:alpha`);
      assert.equal(removed.ok, true, `${kind} delete 应返回 ok 信封`);
      const empty = await svc.list(kind, USER_TARGET_ID);
      if (empty.ok) assert.deepEqual(empty.data, [], `${kind} delete 后应为空`);
    }
    const remote = await svc.list('mcp', REMOTE_TARGET_ID);
    assert.equal(remote.ok, false, 'remote 只读，不可列资源');
    assert.equal(isSettingsResourceKind('bogus'), false);

    // 3. target 隔离：同名 id 在 user / ws1 / ws2 各写一份，删除 ws1 不串其他目标。
    await svc.save('hooks', { id: 'shared', name: 'User hook' }, USER_TARGET_ID);
    await svc.save('hooks', { id: 'shared', name: 'WS1 hook', source: 'workspace' }, t1);
    await svc.save('hooks', { id: 'shared', name: 'WS2 hook', source: 'workspace' }, t2);
    const names = async (target: string): Promise<string[]> => {
      const list = await svc.list('hooks', target);
      return list.ok ? list.data.map((item) => item.name) : [];
    };
    assert.deepEqual(await names(USER_TARGET_ID), ['User hook']);
    assert.deepEqual(await names(t1), ['WS1 hook']);
    assert.deepEqual(await names(t2), ['WS2 hook']);
    assert.equal(fs.existsSync(path.join(userRoot, 'settings-resources.json')), true);
    assert.equal(fs.existsSync(path.join(ws1, '.acf', 'settings-resources.json')), true);
    assert.equal(fs.existsSync(path.join(ws2, '.acf', 'settings-resources.json')), true);
    assert.equal((await svc.remove('hooks', `t:${t1}:shared`)).ok, true);
    assert.deepEqual(await names(t1), []);
    assert.deepEqual(await names(USER_TARGET_ID), ['User hook']);
    assert.deepEqual(await names(t2), ['WS2 hook']);

    // 4. 坏数据降级：坏 JSON 不崩，返回空列表；重新 save 可覆盖恢复。
    fs.mkdirSync(path.join(ws2, '.acf'), { recursive: true });
    fs.writeFileSync(path.join(ws2, '.acf', 'settings-resources.json'), '{broken json');
    svc = make();
    const degraded = await svc.list('skills', t2);
    assert.equal(degraded.ok, true, '坏 JSON 必须降级而非崩');
    if (degraded.ok) assert.deepEqual(degraded.data, []);
    assert.equal((await svc.save('skills', { id: 'fresh', name: 'Fresh' }, t2)).ok, true);
    const recovered = await svc.list('skills', t2);
    if (recovered.ok) assert.deepEqual(recovered.data.map((item) => item.name), ['Fresh']);

    // 5. workspace hook 信任：服务端持久化、跨实例可见、user 目标不串、可撤销。
    await svc.save('hooks', { id: 'trusted-hook', name: 'T', source: 'workspace' }, t1);
    const entryId = `t:${t1}:trusted-hook`;
    const fresh = make();
    const trustBefore = await fresh.listHookTrust(t1);
    assert.equal(trustBefore.ok, true);
    if (trustBefore.ok) assert.deepEqual(trustBefore.data, []);
    assert.equal((await fresh.setHookTrust(t1, entryId, true)).ok, true);
    const hookList = await fresh.list('hooks', t1);
    if (hookList.ok) {
      assert.equal(hookList.data.find((item) => item.id === entryId)?.trusted, true, '信任状态须进 list 投影');
    }
    const reopened = make();
    const trustAfter = await reopened.listHookTrust(t1);
    if (trustAfter.ok) assert.deepEqual(trustAfter.data, [entryId], '信任必须跨实例持久化');
    const userTrust = await reopened.listHookTrust(USER_TARGET_ID);
    if (userTrust.ok) assert.deepEqual(userTrust.data, [], 'user 目标不得串到 workspace 信任');
    assert.equal((await reopened.setHookTrust(t1, entryId, false)).ok, true);
    const revoked = await make();
    const trustRevoked = await revoked.listHookTrust(t1);
    if (trustRevoked.ok) assert.deepEqual(trustRevoked.data, []);

    // 6. 非法参数一律 ok:false（kind / target / payload / id / 布尔 / 跨目标 id）。
    assert.equal((await svc.list('bogus' as never, USER_TARGET_ID)).ok, false);
    assert.equal((await svc.list('mcp', 'ws-forged')).ok, false);
    assert.equal((await svc.save('mcp', null, USER_TARGET_ID)).ok, false);
    assert.equal((await svc.remove('mcp', '', USER_TARGET_ID)).ok, false);
    assert.equal((await svc.setEnabled('mcp', `t:${USER_TARGET_ID}:alpha`, 'yes')).ok, false);
    assert.equal((await svc.setEnabled('mcp', `t:${USER_TARGET_ID}:missing`, true)).ok, false);
    assert.equal((await svc.setHookTrust(t1, `t:${t2}:shared`, true)).ok, false);
    assert.equal((await svc.setHookTrust(t1, entryId, 'true')).ok, false);
    assert.equal((await svc.listHookTrust(REMOTE_TARGET_ID)).ok, false);

    // 7. setEnabled 真改状态；原子写不留 tmp 残留。
    await svc.save('plugins', { id: 'p1', name: 'P', enabled: false }, USER_TARGET_ID);
    const enabled = await svc.setEnabled('plugins', `t:${USER_TARGET_ID}:p1`, true);
    assert.equal(enabled.ok && enabled.data.enabled, true);
    const plugins = await svc.list('plugins', USER_TARGET_ID);
    if (plugins.ok) assert.equal(plugins.data[0].enabled, true);
    for (const dir of [userRoot, path.join(ws1, '.acf'), path.join(ws2, '.acf')]) {
      if (!fs.existsSync(dir)) continue;
      assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')), [], `原子写不得残留 tmp：${dir}`);
    }

    console.log('local-agent/settings-resources selftest ok (7 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
