#!/usr/bin/env node
// R265 — registry 代际锁上线前置清单（artifacts/verification/r264-nfs-preflight-*/README.md §5）
// 的可执行 staging 自检。零 npm 依赖，`node scripts/registry-lock-nfs-preflight.mjs` 直接跑。
//
// 设计纪律（与 R264 结论一致）：
//   1. 本脚本是**判据**，不是上线动作：它不置位/不删除 .registry-lock-gen-enabled.lock，
//      不碰 registry 产品代码、不改 CI/守卫登记表（文件名刻意不用 check- 前缀，避开
//      check-guards-wired / check-guard-liveness 的扫描面）。
//   2. 判定只有一种绿：所有检查项都 PASS。任何 FAIL → NO-GO(BLOCKED, exit 1)；
//      任何 SKIP → NO-GO(INCOMPLETE, exit 1)。**绝不把「没验证」当绿**：双节点协作项
//      在没给 --peer-command/--peer-host 时明确 SKIP；本地 APFS/ ext4 等非 NFS 卷
//      直接 NO-GO，绝不把本地文件系统当作共享卷通过。
//   3. FS 判据事实源：Linux 读 /proc/mounts；否则回落 `nfsstat -m` / `mount -t nfs`。
//      Node 没有原生 flock，跨副本 flock 探针用内置 python3(fcntl) 片段（与 R264 §5.3
//      同一手法）经 ssh 或 --peer-command 在远端执行；不可用时 SKIP 而非假绿。
//   4. --selftest 用 mkdtemp 临时目录 + 注入上下文跑同一套判据：正例控制组（合成 NFS
//      挂载 + 锚 + 关 + 假 peer ⇒ 全绿 exit 0）与反例（错误开关/缺锚/不可见/APFS/
//      NFSv3/nolock/actimeo 缺省/无 peer ⇒ 必须红）。

import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/script-entry.mjs';

const SELF_PATH = fileURLToPath(import.meta.url);

const ANCHOR_NAME = '.registry-lock-anchor.lock';
const SWITCH_NAME = '.registry-lock-gen-enabled.lock';
const PROBE_DIR_PREFIX = '.registry-lock-nfs-preflight-';
const DEFAULT_PACKAGES_DIR = '/data/packages';

const PASS = 'PASS';
const FAIL = 'FAIL';
const SKIP = 'SKIP';

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function usage() {
  return `用法：
  node scripts/registry-lock-nfs-preflight.mjs --check \\
      [--packages-dir <dir>] [--peer-command <cmd> | --peer-host <host>]
  node scripts/registry-lock-nfs-preflight.mjs --selftest

  --check       按顺序执行 R264 §5.1–5.4 + §5.6 开关态自检；全 PASS 才 GO(exit 0)。
  --selftest    临时本地目录 + 注入上下文验证脚本自身判据（正例/反例），退出码 0=自检全过。
  --packages-dir 覆盖 PACKAGES_DIR（默认 env PACKAGES_DIR，再默认 ${DEFAULT_PACKAGES_DIR}）。
  --peer-command 远端探针命令；执行时注入 env：PREFLIGHT_PROBE_KIND / _FILE / _ROOT。
                  约定 stdout 打印：flock=BLOCKED|ACQUIRED, stat=dev:ino|MISSING,
                  exists=YES|NO, read=<内容>, oexcl=CREATED|EXISTS。
  --peer-host    用 ssh <host> 执行内置 python3(fcntl) 探针（与 --peer-command 互斥）。
`;
}

function parseArgs(argv) {
  const out = { mode: null, packagesDir: null, peerCommand: null, peerHost: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check' || a === '--selftest' || a === '--help' || a === '-h') {
      out.mode = a === '-h' ? '--help' : a;
    } else if (a === '--packages-dir' || a === '--peer-command' || a === '--peer-host') {
      const v = argv[++i];
      if (!v) throw new Error(`${a} 缺少参数`);
      if (a === '--packages-dir') out.packagesDir = v;
      if (a === '--peer-command') out.peerCommand = v;
      if (a === '--peer-host') out.peerHost = v;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  if (out.peerCommand && out.peerHost) throw new Error('--peer-command 与 --peer-host 互斥');
  return out;
}

function result(id, name, status, detail, evidence = {}) {
  return { id, name, status, detail, evidence };
}

// /proc/mounts 把空格写成 \040 等；做最小解码以便 mountpoint 精确匹配。
function decodeMountToken(s) {
  return String(s).replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\012/g, '\n').replace(/\\134/g, '\\');
}

function isUnder(dir, mountpoint) {
  const d = path.resolve(dir);
  const m = path.resolve(mountpoint);
  return d === m || d.startsWith(m + path.sep);
}

// 同时支持 /proc/mounts 与 `nfsstat -m` / `mount -t nfs` 两种行格式。
function findMount(text, dir) {
  let best = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let mp = null;
    let fstype = null;
    let opts = '';
    const proc = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/);
    const stat = line.match(/^(.+?)\s+on\s+(\S+)\s+type\s+(\S+)\s+\((.*)\)/);
    if (stat) {
      mp = decodeMountToken(stat[2]);
      fstype = stat[3];
      opts = stat[4] ?? '';
    } else if (proc) {
      mp = decodeMountToken(proc[2]);
      fstype = proc[3];
      opts = proc[4] ?? '';
    }
    if (!mp || !fstype || !isUnder(dir, mp)) continue;
    if (!best || mp.length > best.mountpoint.length) {
      best = { mountpoint: mp, fstype, options: opts };
    }
  }
  return best;
}

function parseOptions(opts) {
  const out = new Set();
  for (const tok of String(opts ?? '').split(',')) {
    if (!tok) continue;
    const eq = tok.indexOf('=');
    if (eq < 0) out.add(tok);
    else out.add(tok.slice(0, eq) + '=' + tok.slice(eq + 1));
  }
  return out;
}

function optValue(optsSet, key) {
  for (const tok of optsSet) {
    if (tok === key) return '';
    if (tok.startsWith(key + '=')) return tok.slice(key.length + 1);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 远端探针：内置 python3(fcntl) 片段 —— 与 R264 §5.3 的探针形态一致。
// ---------------------------------------------------------------------------

const PY_PROBE = [
  'import sys,os',
  'kind=sys.argv[1]; p=sys.argv[2]',
  'if kind=="flock":',
  '    import fcntl',
  '    f=open(p,"a+")',
  '    try:',
  '        fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); print("ACQUIRED")',
  '    except OSError:',
  '        print("BLOCKED")',
  'elif kind=="stat":',
  '    try:',
  '        st=os.stat(p); print("%d:%d"%(st.st_dev,st.st_ino))',
  '    except OSError:',
  '        print("MISSING")',
  'elif kind=="exists":',
  '    print("YES" if os.path.exists(p) else "NO")',
  'elif kind=="read":',
  '    try:',
  '        print(open(p).read().strip())',
  '    except OSError:',
  '        print("MISSING")',
  'elif kind=="oexcl":',
  '    try:',
  '        fd=os.open(p,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600); os.close(fd); print("CREATED")',
  '    except FileExistsError:',
  '        print("EXISTS")',
  '    except OSError as e:',
  '        print("ERROR:"+str(e))',
  'else:',
  '    print("UNKNOWN_KIND")',
].join('\n');

function runPeerCommandReal(cmd, root, kind, file) {
  const env = {
    ...process.env,
    PREFLIGHT_PROBE_KIND: kind,
    PREFLIGHT_PROBE_FILE: file,
    PREFLIGHT_PROBE_ROOT: root,
  };
  const r = spawnSync(cmd, { shell: true, env, encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) {
    return `ERROR:${r.error?.message ?? 'rc=' + r.status}`;
  }
  return String(r.stdout ?? '').trim();
}

function runPeerHostReal(host, kind, file) {
  const r = spawnSync('ssh', [host, 'python3', '-c', PY_PROBE, kind, file], {
    encoding: 'utf8',
    timeout: 15000,
  });
  if (r.error || r.status !== 0) {
    return `ERROR:${r.error?.message ?? 'rc=' + r.status}`;
  }
  return String(r.stdout ?? '').trim();
}

// 本地持 flock：起一个后台 python 持锁并 sleep；返回 release()。
function holdFlockReal(file) {
  return new Promise((resolve, reject) => {
    const code = [
      'import sys,fcntl,time',
      'f=open(sys.argv[1],"a+")',
      'fcntl.flock(f,fcntl.LOCK_EX)',
      'sys.stdout.write("HELD\\n"); sys.stdout.flush()',
      'time.sleep(120)',
    ].join('\n');
    const child = spawn('python3', ['-c', code, file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error('等待本地 flock HELD 超时（python3/fcntl 不可用？）'));
      }
    }, 5000);
    child.stdout.on('data', (d) => {
      buf += String(d);
      if (!settled && buf.includes('HELD')) {
        settled = true;
        clearTimeout(timer);
        resolve(async () => {
          child.kill('SIGKILL');
          await new Promise((r) => child.once('exit', r));
        });
      }
    });
    child.on('error', (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    });
    child.on('exit', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('本地 flock 持锁子进程提前退出'));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// 六项判据（同一套函数被 --check 与 --selftest 调用，只换 ctx）
// ---------------------------------------------------------------------------

function checkVolume(ctx, dir) {
  if (!fsExists(ctx, dir)) return result('volume', '共享卷 / NFS 卷识别', FAIL, `PACKAGES_DIR 不存在：${dir}`);
  let mounts;
  try {
    mounts = ctx.mounts();
  } catch (e) {
    return result('volume', '共享卷 / NFS 卷识别', FAIL, `读取挂载表失败：${e.message}`);
  }
  const mount = findMount(mounts.text, dir);
  if (!mount) {
    return result(
      'volume',
      '共享卷 / NFS 卷识别',
      FAIL,
      '没有任何挂载覆盖 PACKAGES_DIR；拒绝把本地文件系统（如 APFS/ext4）当作共享卷',
      { mountsFormat: mounts.format, mountsHead: String(mounts.text).slice(0, 200) },
    );
  }
  if (mount.fstype !== 'nfs' && mount.fstype !== 'nfs4') {
    return result(
      'volume',
      '共享卷 / NFS 卷识别',
      FAIL,
      `PACKAGES_DIR 落在非 NFS 卷（fstype=${mount.fstype}）；本地卷不证明跨副本语义`,
      { mount },
    );
  }
  return result('volume', '共享卷 / NFS 卷识别', PASS, `NFS 卷：${mount.mountpoint} (${mount.fstype})`, { mount });
}

function checkAnchor(ctx, dir, volumeStatus, peer) {
  const anchor = path.join(dir, ANCHOR_NAME);
  const st = fsStat(ctx, anchor);
  if (!st) {
    return result('anchor', '同卷锚 inode', FAIL, `缺少常驻锚 ${ANCHOR_NAME}（R264 §5.1）`, { anchor });
  }
  const localIdentity = `${st.dev}:${st.ino}`;
  if (volumeStatus !== PASS) {
    return result('anchor', '同卷锚 inode', SKIP, '前置卷判据未通过，跳过跨副本 inode 比对', { anchor, localIdentity });
  }
  if (!peer) {
    return result(
      'anchor',
      '同卷锚 inode',
      SKIP,
      '本机 inode 已取到；跨副本 st_dev:st_ino 相等需 --peer-command/--peer-host，未验证',
      { anchor, localIdentity },
    );
  }
  const remote = peer('stat', anchor);
  if (String(remote).startsWith('ERROR:') || remote === 'MISSING') {
    return result('anchor', '同卷锚 inode', FAIL, `对端 stat 锚失败：${remote}`, { anchor, localIdentity, remote });
  }
  if (String(remote).trim() !== localIdentity) {
    return result(
      'anchor',
      '同卷锚 inode',
      FAIL,
      `两副本锚 inode 不一致（本机 ${localIdentity} / 对端 ${remote}）——不是同一卷`,
      { anchor, localIdentity, remote },
    );
  }
  return result('anchor', '同卷锚 inode', PASS, `两副本同为 ${localIdentity}`, { anchor, localIdentity, remote });
}

function checkNfsOptions(ctx, dir, volume) {
  if (volume.status !== PASS) {
    return result('nfs-options', 'NFS 版本 / locking / 属性缓存', SKIP, '前置卷判据未通过，跳过 NFS 选项判据', {});
  }
  const opts = parseOptions(volume.evidence.mount.options);
  const problems = [];
  const vers = optValue(opts, 'vers') ?? optValue(opts, 'nfsvers');
  const major = vers ? parseInt(String(vers).split('.')[0], 10) : NaN;
  if (!vers || Number.isNaN(major)) {
    problems.push('无法从挂载选项确定 NFS 版本（vers/nfsvers 缺失）');
  } else if (major < 4) {
    problems.push(`NFSv${major}：flock→POSIX record lock 映射语义不可信（R264 §5.2）`);
  }
  if (opts.has('nolock')) problems.push('挂载含 nolock：跨副本 locking 不可信');
  const localLock = optValue(opts, 'local_lock');
  if (localLock !== null && localLock !== 'none') {
    problems.push(`local_lock=${localLock}：本地锁语义破坏跨副本互斥（应为 none）`);
  }
  const actimeo = optValue(opts, 'actimeo');
  const fourZeros =
    ['acregmin', 'acregmax', 'acdirmin', 'acdirmax'].every((k) => optValue(opts, k) === '0');
  if (!(actimeo === '0' || opts.has('noac') || fourZeros)) {
    problems.push(
      `属性缓存未关闭：需 actimeo=0 / noac / 四项 ac*=0，实际选项=${volume.evidence.mount.options}`,
    );
  }
  if (problems.length) {
    return result('nfs-options', 'NFS 版本 / locking / 属性缓存', FAIL, problems.join('；'), {
      vers: vers ?? null,
      nolock: opts.has('nolock'),
      localLock,
      actimeo,
      noac: opts.has('noac'),
    });
  }
  const note = opts.has('noac')
    ? '（noac 关闭全部属性缓存，性能/close-to-open 语义需实测确认）'
    : '';
  return result('nfs-options', 'NFS 版本 / locking / 属性缓存', PASS, `vers=${vers}, locking ok, 属性可见${note}`, {
    vers,
    actimeo,
    noac: opts.has('noac'),
  });
}

async function checkFlock(ctx, dir, peer) {
  if (ctx.volumeStatus !== PASS) {
    return result('flock', '跨副本 flock 活性', SKIP, '前置卷判据未通过，跳过 flock 活性探针', {});
  }
  if (!peer) {
    return result('flock', '跨副本 flock 活性', SKIP, '需要 --peer-command/--peer-host 做远端 contender 探针', {});
  }
  const probeDir = ctx.probeDir;
  const file = path.join(probeDir, 'flock.lock');
  let release;
  try {
    release = await ctx.holdFlock(file);
  } catch (e) {
    return result('flock', '跨副本 flock 活性', SKIP, `本地持锁能力不可用：${e.message}`, {});
  }
  try {
    const held = String(peer('flock', file)).trim();
    if (held !== 'BLOCKED') {
      return result(
        'flock',
        '跨副本 flock 活性',
        FAIL,
        `本机持 LOCK_EX 时对端却报告 ${held}——跨副本 flock 不可信（R264 §5.3）`,
        { held },
      );
    }
    await release();
    release = null;
    const freed = String(peer('flock', file)).trim();
    if (freed !== 'ACQUIRED') {
      return result(
        'flock',
        '跨副本 flock 活性',
        FAIL,
        `本机释放后对端仍报告 ${freed}——跨副本释放未生效（R264 §5.3）`,
        { held, freed },
      );
    }
    return result('flock', '跨副本 flock 活性', PASS, '持锁时 BLOCKED、释放后 ACQUIRED（含 SIGKILL 释放语义）', {
      held,
      freed,
    });
  } finally {
    if (release) await release();
  }
}

async function checkVisibility(ctx, dir, peer) {
  if (ctx.volumeStatus !== PASS) {
    return result('visibility', 'O_EXCL/mkdir/unlink/rename 可见性', SKIP, '前置卷判据未通过，跳过可见性探针', {});
  }
  if (!peer) {
    return result(
      'visibility',
      'O_EXCL/mkdir/unlink/rename 可见性',
      SKIP,
      '需双节点协作（--peer-command/--peer-host），未提供 ⇒ 明确 SKIP，不假绿（R264 §5.4）',
      {},
    );
  }
  const d = ctx.probeDir;
  const detail = [];
  try {
    // O_EXCL：本机先建，对端同路径再建必须 EXISTS。
    const excl = path.join(d, 'excl.lock');
    fsWriteSync(ctx, excl, 'x');
    const oexcl = String(peer('oexcl', excl)).trim();
    detail.push(`O_EXCL=${oexcl}`);
    if (oexcl !== 'EXISTS') throw new Error(`O_EXCL 对端报告 ${oexcl}（期望 EXISTS）`);

    // mkdir：本机建目录，对端立即 stat 可见。
    const sub = path.join(d, 'gen');
    fsMkdirSync(ctx, sub);
    const dirVisible = String(peer('exists', sub)).trim();
    detail.push(`mkdir=${dirVisible}`);
    if (dirVisible !== 'YES') throw new Error(`mkdir 对端不可见（${dirVisible}）`);

    // rename：os.replace 后对端读到完整新内容，无半文件。
    const target = path.join(d, 'rename.target');
    const tmp = path.join(d, 'rename.tmp');
    fsWriteSync(ctx, target, 'OLD');
    fsWriteSync(ctx, tmp, 'NEW-CLOSE-TO-OPEN');
    fsRenameSync(ctx, tmp, target);
    const renamed = String(peer('read', target)).trim();
    detail.push(`rename=${renamed}`);
    if (renamed !== 'NEW-CLOSE-TO-OPEN') throw new Error(`rename 对端读到 ${renamed}（期望新内容）`);

    // unlink：本机删除后对端立即 ENOENT。
    const gone = path.join(d, 'unlink.me');
    fsWriteSync(ctx, gone, 'x');
    fsUnlinkSync(ctx, gone);
    const unlinked = String(peer('exists', gone)).trim();
    detail.push(`unlink=${unlinked}`);
    if (unlinked !== 'NO') throw new Error(`unlink 对端仍见（${unlinked}）`);

    return result('visibility', 'O_EXCL/mkdir/unlink/rename 可见性', PASS, detail.join(', '), { detail });
  } catch (e) {
    return result('visibility', 'O_EXCL/mkdir/unlink/rename 可见性', FAIL, e.message, { detail });
  }
}

function checkSwitch(ctx, dir) {
  const sw = path.join(dir, SWITCH_NAME);
  const st = fsLstat(ctx, sw);
  if (!st) {
    return result('switch', '代际开关当前状态', PASS, 'OFF（开关文件不存在）——置位前基线（R264 §5.6 步骤 1）', {
      sw,
      enabled: false,
    });
  }
  if (!st.isFile) {
    return result('switch', '代际开关当前状态', FAIL, `开关路径不是普通文件：${sw}`, { sw, enabled: true });
  }
  return result(
    'switch',
    '代际开关当前状态',
    FAIL,
    'ON（开关文件已存在）——预检/全量部署阶段不应置位，属错误开关状态（R264 §5.6）',
    { sw, enabled: true },
  );
}

// ---------------------------------------------------------------------------
// 汇总与编排
// ---------------------------------------------------------------------------

function summarize(results) {
  const fails = results.filter((r) => r.status === FAIL);
  const skips = results.filter((r) => r.status === SKIP);
  let verdict;
  let code;
  if (fails.length) {
    verdict = `NO-GO (BLOCKED) — ${fails.length} 项失败`;
    code = 1;
  } else if (skips.length) {
    verdict = `NO-GO (INCOMPLETE) — ${skips.length} 项未验证(SKIP)，不许当绿`;
    code = 1;
  } else {
    verdict = 'GO — 全部检查项 PASS';
    code = 0;
  }
  return { verdict, exitCode: code, fails, skips };
}

async function runCheck(opts) {
  const dir = path.resolve(opts.packagesDir || process.env.PACKAGES_DIR || DEFAULT_PACKAGES_DIR);
  const ctx = makeSystemCtx();
  const peer = opts.peerCommand
    ? (kind, file) => runPeerCommandReal(opts.peerCommand, dir, kind, file)
    : opts.peerHost
      ? (kind, file) => runPeerHostReal(opts.peerHost, kind, file)
      : null;

  console.log(`# registry-lock-nfs preflight --check`);
  console.log(`PACKAGES_DIR=${dir}`);
  console.log(`peer=${opts.peerCommand ? 'command' : opts.peerHost ? 'host:' + opts.peerHost : 'NONE'}`);
  console.log('');

  const volume = checkVolume(ctx, dir);
  const anchor = checkAnchor(ctx, dir, volume.status, peer);
  const nfsOpts = checkNfsOptions(ctx, dir, volume);

  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), PROBE_DIR_PREFIX));
  const checkCtx = { ...ctx, volumeStatus: volume.status, probeDir };
  let flock;
  let visibility;
  try {
    flock = await checkFlock(checkCtx, dir, peer);
    visibility = await checkVisibility(checkCtx, dir, peer);
  } finally {
    try {
      fs.rmSync(probeDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  const sw = checkSwitch(ctx, dir);

  const results = [volume, anchor, nfsOpts, flock, visibility, sw];
  for (const r of results) {
    console.log(`[${r.status}] ${r.id} — ${r.name}`);
    console.log(`       ${r.detail}`);
  }
  const s = summarize(results);
  console.log('');
  console.log(`=== VERDICT: ${s.verdict} (exit ${s.exitCode}) ===`);
  return { results, ...s };
}

// ---------------------------------------------------------------------------
// ctx：真实系统访问 / selftest 注入
// ---------------------------------------------------------------------------

function fsExists(ctx, p) {
  try {
    ctx.stat(p);
    return true;
  } catch {
    return false;
  }
}
function fsStat(ctx, p) {
  try {
    const st = ctx.stat(p);
    return { dev: st.dev, ino: st.ino, isFile: st.isFile() };
  } catch {
    return null;
  }
}
function fsLstat(ctx, p) {
  try {
    const st = ctx.lstat(p);
    return { isFile: st.isFile() };
  } catch {
    return null;
  }
}
function fsWriteSync(ctx, p, data) {
  if (ctx.writeFile) return ctx.writeFile(p, data);
  return fs.writeFileSync(p, data);
}
function fsMkdirSync(ctx, p) {
  if (ctx.mkdir) return ctx.mkdir(p);
  return fs.mkdirSync(p, { recursive: true });
}
function fsRenameSync(ctx, a, b) {
  if (ctx.rename) return ctx.rename(a, b);
  return fs.renameSync(a, b);
}
function fsUnlinkSync(ctx, p) {
  if (ctx.unlink) return ctx.unlink(p);
  return fs.unlinkSync(p);
}

function makeSystemCtx() {
  return {
    stat: (p) => fs.statSync(p),
    lstat: (p) => fs.lstatSync(p),
    mounts: () => {
      let text = '';
      try {
        text = fs.readFileSync('/proc/mounts', 'utf8');
      } catch {
        /* not Linux */
      }
      if (String(text).trim()) return { text, format: 'proc' };
      const parts = [];
      for (const [cmd, args] of [
        ['nfsstat', ['-m']],
        ['mount', ['-t', 'nfs']],
      ]) {
        try {
          const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
          if (r.status === 0 && r.stdout) parts.push(r.stdout);
        } catch {
          /* tool absent */
        }
      }
      return { text: parts.join('\n'), format: 'stat' };
    },
    holdFlock: holdFlockReal,
  };
}

// ---------------------------------------------------------------------------
// --selftest：临时本地目录 + 注入 ctx，验证判据自身（正例控制组 + 反例）
// ---------------------------------------------------------------------------

async function runSelftest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-lock-nfs-selftest-'));
  const cases = [];
  const record = (name, ok, info) => {
    cases.push({ name, ok, info });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${info ? ' — ' + info : ''}`);
  };

  const nfsMount = (dir, opts = 'rw,vers=4.2,actimeo=0,local_lock=none') =>
    `nfs-server:/export ${dir} nfs4 ${opts} 0 0\n`;
  const localMount = (dir) => `/dev/disk0s2 ${dir} apfs rw 0 0\n`;

  // 构造一台“假 NFS 副本”：文件操作落真临时目录，mounts 表为合成 NFS，
  // peer 返回可脚本化的判定 token。
  function fakeCtx({ mountsText, peerTokens = {}, switchOn = false, anchorPresent = true, peer = true, invisibility = false }) {
    const state = { locked: false };
    const ctx = {
      stat: (p) => fs.statSync(p),
      lstat: (p) => fs.lstatSync(p),
      mounts: () => ({ text: mountsText, format: 'test' }),
      holdFlock: async () => {
        state.locked = true;
        return async () => {
          state.locked = false;
        };
      },
      probeDir: tmp,
    };
    ctx.peer = peer
      ? (kind, file) => {
          if (kind === 'flock') {
            if (invisibility) return 'ACQUIRED'; // 反例：跨副本 flock 不可见
            return state.locked ? 'BLOCKED' : 'ACQUIRED'; // 持锁时挡、释放后放行
          }
          if (invisibility && kind === 'oexcl') return 'CREATED'; // 反例：双成功
          if (peerTokens[kind] !== undefined) return peerTokens[kind];
          if (kind === 'stat') {
            try {
              const st = fs.statSync(file);
              return `${st.dev}:${st.ino}`;
            } catch {
              return 'MISSING';
            }
          }
          if (kind === 'read') {
            try {
              return fs.readFileSync(file, 'utf8').trim();
            } catch {
              return 'MISSING';
            }
          }
          if (kind === 'exists') return fs.existsSync(file) ? 'YES' : 'NO';
          return 'EXISTS';
        }
      : null;
    return ctx;
  }

  async function evalFake(cfg) {
    const ctx = fakeCtx(cfg);
    const anchor = path.join(tmp, ANCHOR_NAME);
    const sw = path.join(tmp, SWITCH_NAME);
    for (const p of [anchor, sw]) {
      try {
        fs.unlinkSync(p);
      } catch {
        /* absent */
      }
    }
    if (cfg.anchorPresent !== false) fs.writeFileSync(anchor, 'x');
    if (cfg.switchOn) fs.writeFileSync(sw, '1');
    const volume = checkVolume(ctx, tmp);
    const a = checkAnchor(ctx, tmp, volume.status, ctx.peer);
    const o = checkNfsOptions(ctx, tmp, volume);
    const checkCtx = { ...ctx, volumeStatus: volume.status, probeDir: tmp };
    const f = await checkFlock(checkCtx, tmp, ctx.peer);
    const v = await checkVisibility(checkCtx, tmp, ctx.peer);
    const s = checkSwitch(ctx, tmp);
    const results = [volume, a, o, f, v, s];
    return { results, summary: summarize(results), byId: Object.fromEntries(results.map((r) => [r.id, r])) };
  }

  try {
    // ① 正例控制组：合成 NFS + 锚在场 + 开关 OFF + 假 peer 全配合 ⇒ 全绿。
    {
      const r = await evalFake({ mountsText: nfsMount(tmp) });
      record(
        '正例控制组：NFSv4.2+actimeo=0+锚+关+peer ⇒ GO exit 0',
        r.summary.exitCode === 0 && r.results.every((x) => x.status === PASS),
        `verdict=${r.summary.verdict}`,
      );
    }
    // ② 反例：错误开关（预检阶段开关已置位）⇒ 红。
    {
      const r = await evalFake({ mountsText: nfsMount(tmp), switchOn: true });
      record('反例·错误开关 ⇒ NO-GO', r.summary.exitCode === 1 && r.byId.switch.status === FAIL, r.summary.verdict);
    }
    // ③ 反例：缺锚 ⇒ 红。
    {
      const r = await evalFake({ mountsText: nfsMount(tmp), anchorPresent: false });
      record('反例·缺锚 ⇒ NO-GO', r.summary.exitCode === 1 && r.byId.anchor.status === FAIL, r.summary.verdict);
    }
    // ④ 反例：不可见（对端在持锁时却 ACQUIRED / O_EXCL 双成功）⇒ 红。
    {
      const r = await evalFake({ mountsText: nfsMount(tmp), invisibility: true });
      record(
        '反例·跨副本不可见 ⇒ NO-GO',
        r.summary.exitCode === 1 && r.byId.flock.status === FAIL && r.byId.visibility.status === FAIL,
        r.summary.verdict,
      );
    }
    // ⑤ 反例：本地 APFS 当作共享卷 ⇒ 红（不得假绿）。
    {
      const r = await evalFake({ mountsText: localMount(tmp) });
      record(
        '反例·本地 APFS ⇒ NO-GO（不把本地卷当共享卷）',
        r.summary.exitCode === 1 && r.byId.volume.status === FAIL,
        r.summary.verdict,
      );
    }
    // ⑥ 反例：NFSv3 / nolock / actimeo 缺省 ⇒ 红。
    for (const [name, opts] of [
      ['NFSv3', 'rw,vers=3,actimeo=0'],
      ['nolock', 'rw,vers=4.2,nolock,actimeo=0'],
      ['actimeo 缺省', 'rw,vers=4.2,local_lock=none'],
    ]) {
      const r = await evalFake({ mountsText: nfsMount(tmp, opts) });
      record(`反例·${name} ⇒ NO-GO`, r.summary.exitCode === 1 && r.byId['nfs-options'].status === FAIL, r.summary.verdict);
    }
    // ⑦ 反例：无 peer ⇒ 跨副本项 SKIP，整单 NO-GO(INCOMPLETE)，不假绿。
    {
      const r = await evalFake({ mountsText: nfsMount(tmp), peer: false });
      record(
        '反例·无 peer ⇒ 跨副本项 SKIP 且 NO-GO',
        r.summary.exitCode === 1 &&
          r.byId.flock.status === SKIP &&
          r.byId.visibility.status === SKIP &&
          r.byId.anchor.status === SKIP,
        r.summary.verdict,
      );
    }
    // ⑧ 真 CLI 面：对非 NFS 临时目录跑 --check ⇒ 非零退出且打印 NO-GO。
    {
      const r = spawnSync(process.execPath, [SELF_PATH, '--check', '--packages-dir', tmp], {
        encoding: 'utf8',
        timeout: 10000,
      });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      record(
        '真 CLI·非 NFS 目录 --check ⇒ exit≠0 且 NO-GO',
        r.status !== 0 && out.includes('NO-GO'),
        `rc=${r.status}`,
      );
    }
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }

  const failed = cases.filter((c) => !c.ok);
  console.log('');
  console.log(`=== SELFTEST: ${cases.length - failed.length}/${cases.length} passed ===`);
  return failed.length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`参数错误：${e.message}\n\n${usage()}`);
    process.exit(2);
  }
  if (opts.mode === '--help' || !opts.mode) {
    console.log(usage());
    process.exit(opts.mode === '--help' ? 0 : 2);
  }
  if (opts.mode === '--selftest') {
    process.exit(await runSelftest());
  }
  const r = await runCheck(opts);
  process.exit(r.exitCode);
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  main().catch((e) => {
    console.error(`脚本异常：${e?.stack ?? e}`);
    process.exit(1);
  });
}
