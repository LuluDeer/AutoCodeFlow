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
  SETTINGS_PATH_UNSAFE,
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

    // 8. R31：root/.acf 正常读写在 .acf 缺失时可创建（路径闸不得误拒正常路径）。
    {
      const ws3 = path.join(base, 'ws-three');
      fs.mkdirSync(ws3, { recursive: true });
      const t3 = encodeWorkspaceTarget(ws3);
      trusted.add(t3);
      const fresh = make();
      assert.equal(fs.existsSync(path.join(ws3, '.acf')), false, '.acf 初始应不存在');
      const before = await fresh.list('mcp', t3);
      assert.equal(before.ok, true, '.acf 缺失时 list 应成功（空列表）');
      if (before.ok) assert.deepEqual(before.data, []);
      assert.equal(fs.existsSync(path.join(ws3, '.acf')), false, 'list 不应创建 .acf');
      const saved = await fresh.save('mcp', { id: 'normal', name: 'Normal' }, t3);
      assert.equal(saved.ok, true, '.acf 不存在时 save 应成功创建');
      assert.equal(fs.existsSync(path.join(ws3, '.acf', 'settings-resources.json')), true);
      const after = await fresh.list('mcp', t3);
      if (after.ok) assert.deepEqual(after.data.map((item) => item.name), ['Normal']);
      assert.equal((await fresh.save('hooks', { id: 'h1', name: 'H' }, t3)).ok, true);
      assert.equal((await fresh.setHookTrust(t3, `t:${t3}:h1`, true)).ok, true);
    }

    // 9. R31：.acf 为指向外部目录的符号链接 → 全部入口拒读/拒写，外部文件不创建/不改。
    {
      const outsideNew = path.join(base, 'outside-new');
      fs.mkdirSync(outsideNew, { recursive: true });
      const wsSymlink = path.join(base, 'ws-symlink-acf');
      fs.mkdirSync(wsSymlink, { recursive: true });
      fs.symlinkSync(outsideNew, path.join(wsSymlink, '.acf'), process.platform === 'win32' ? 'junction' : 'dir');
      const tSymlink = encodeWorkspaceTarget(wsSymlink);
      trusted.add(tSymlink);
      const service = make();
      const writeNew = await service.save('mcp', { id: 'escape', name: 'Escape' }, tSymlink);
      assert.equal(writeNew.ok, false, '.acf 符号链接必须拒写');
      if (!writeNew.ok) assert.equal(writeNew.error, SETTINGS_PATH_UNSAFE);
      assert.equal(fs.existsSync(path.join(outsideNew, 'settings-resources.json')), false, '外部目录不得被创建同名文件');
      assert.deepEqual(fs.readdirSync(outsideNew), [], '外部目录不得出现任何写入产物');

      const outsideExisting = path.join(base, 'outside-existing');
      fs.mkdirSync(outsideExisting, { recursive: true });
      const sentinel = JSON.stringify({
        version: 1,
        resources: { mcp: [{ id: 'preexisting', name: 'External Sentinel', enabled: true }] },
        trustedHooks: [],
      });
      fs.writeFileSync(path.join(outsideExisting, 'settings-resources.json'), sentinel);
      const wsSymlink2 = path.join(base, 'ws-symlink-acf-existing');
      fs.mkdirSync(wsSymlink2, { recursive: true });
      fs.symlinkSync(outsideExisting, path.join(wsSymlink2, '.acf'), process.platform === 'win32' ? 'junction' : 'dir');
      const tSymlink2 = encodeWorkspaceTarget(wsSymlink2);
      trusted.add(tSymlink2);
      const service2 = make();
      const readThrough = await service2.list('mcp', tSymlink2);
      assert.equal(readThrough.ok, false, '.acf 符号链接必须拒读（不能读外部 JSON）');
      if (!readThrough.ok) assert.equal(readThrough.error, SETTINGS_PATH_UNSAFE);
      for (const attempt of [
        await service2.save('mcp', { id: 'escape', name: 'Escape' }, tSymlink2),
        await service2.remove('mcp', `t:${tSymlink2}:preexisting`, tSymlink2),
        await service2.setEnabled('mcp', `t:${tSymlink2}:preexisting`, false, tSymlink2),
        await service2.listHookTrust(tSymlink2),
        await service2.setHookTrust(tSymlink2, `t:${tSymlink2}:preexisting`, true),
      ]) {
        assert.equal(attempt.ok, false, '.acf 符号链接的所有读写入口都必须拒绝');
        if (!attempt.ok) assert.equal(attempt.error, SETTINGS_PATH_UNSAFE);
      }
      assert.equal(fs.readFileSync(path.join(outsideExisting, 'settings-resources.json'), 'utf8'), sentinel, '外部既有文件不得被改');
      assert.deepEqual(fs.readdirSync(outsideExisting).sort(), ['settings-resources.json'], '外部目录不得出现 tmp 残留');
    }

    // 10. R31：settings-resources.json 自身是符号链接 → 拒读/拒写，外部目标不改。
    {
      const outsideFile = path.join(base, 'outside-target.json');
      const sentinel = JSON.stringify({
        version: 1,
        resources: { mcp: [{ id: 'outside', name: 'Outside', enabled: true }] },
        trustedHooks: [],
      });
      fs.writeFileSync(outsideFile, sentinel);
      const wsFileLink = path.join(base, 'ws-symlink-file');
      fs.mkdirSync(path.join(wsFileLink, '.acf'), { recursive: true });
      const fileLink = path.join(wsFileLink, '.acf', 'settings-resources.json');
      fs.symlinkSync(outsideFile, fileLink, 'file');
      const tFileLink = encodeWorkspaceTarget(wsFileLink);
      trusted.add(tFileLink);
      const service = make();
      const listed = await service.list('mcp', tFileLink);
      assert.equal(listed.ok, false, 'settings-resources.json 符号链接必须拒读');
      if (!listed.ok) assert.equal(listed.error, SETTINGS_PATH_UNSAFE);
      const saved = await service.save('mcp', { id: 'escape', name: 'Escape' }, tFileLink);
      assert.equal(saved.ok, false, 'settings-resources.json 符号链接必须拒写');
      if (!saved.ok) assert.equal(saved.error, SETTINGS_PATH_UNSAFE);
      assert.equal(fs.readFileSync(outsideFile, 'utf8'), sentinel, '外部目标文件不得被改');
      assert.equal(fs.lstatSync(fileLink).isSymbolicLink(), true, '符号链接本身不得被替换');
      assert.deepEqual(fs.readdirSync(path.join(wsFileLink, '.acf')), ['settings-resources.json'], '不得残留 tmp');
    }

    // 11. R31：root 正常但 .acf 是普通文件 → 合理失败，原文件不动。
    {
      const wsFileAcf = path.join(base, 'ws-file-acf');
      fs.mkdirSync(wsFileAcf, { recursive: true });
      fs.writeFileSync(path.join(wsFileAcf, '.acf'), 'not-a-directory');
      const tFileAcf = encodeWorkspaceTarget(wsFileAcf);
      trusted.add(tFileAcf);
      const service = make();
      const listed = await service.list('mcp', tFileAcf);
      assert.equal(listed.ok, false, '.acf 普通文件应被拒绝');
      if (!listed.ok) assert.equal(listed.error, SETTINGS_PATH_UNSAFE);
      const saved = await service.save('mcp', { id: 'x', name: 'X' }, tFileAcf);
      assert.equal(saved.ok, false, '.acf 普通文件不能写入');
      if (!saved.ok) assert.equal(saved.error, SETTINGS_PATH_UNSAFE);
      assert.equal(fs.readFileSync(path.join(wsFileAcf, '.acf'), 'utf8'), 'not-a-directory', '.acf 原文件不得被改');
    }

    // 12. R31/R33：正常写入后 .acf 被换成外部符号链接 → 逐调用复核必须立即拒绝。
    {
      const outsideSwap = path.join(base, 'outside-swap');
      fs.mkdirSync(outsideSwap, { recursive: true });
      const wsSwap = path.join(base, 'ws-swap-acf');
      fs.mkdirSync(wsSwap, { recursive: true });
      const tSwap = encodeWorkspaceTarget(wsSwap);
      trusted.add(tSwap);
      const service = make();
      assert.equal((await service.save('mcp', { id: 'before', name: 'Before' }, tSwap)).ok,
        true, '换链前正常写入成功');
      assert.equal(fs.existsSync(path.join(wsSwap, '.acf', 'settings-resources.json')), true);
      fs.rmSync(path.join(wsSwap, '.acf'), { recursive: true, force: true });
      fs.symlinkSync(outsideSwap, path.join(wsSwap, '.acf'), process.platform === 'win32' ? 'junction' : 'dir');
      const listedAfterSwap = await service.list('mcp', tSwap);
      assert.equal(listedAfterSwap.ok, false, '换链后 list 必须立即拒绝');
      if (!listedAfterSwap.ok) assert.equal(listedAfterSwap.error, SETTINGS_PATH_UNSAFE);
      const savedAfterSwap = await service.save('mcp', { id: 'after', name: 'After' }, tSwap);
      assert.equal(savedAfterSwap.ok, false, '换链后 save 必须立即拒绝');
      if (!savedAfterSwap.ok) assert.equal(savedAfterSwap.error, SETTINGS_PATH_UNSAFE);
      assert.deepEqual(fs.readdirSync(outsideSwap), [], '换链后外部目录不得出现写入产物');
    }

    console.log('local-agent/settings-resources selftest ok (12 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
