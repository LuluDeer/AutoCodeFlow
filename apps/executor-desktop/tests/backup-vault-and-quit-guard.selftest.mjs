// ALLOW: Wave 44–58 功能与测试集中本文件（runQuitGuardTests@L502 函数体 490 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 DESKTOP-2 selftest:
 *   1. `src/main/backup-vault.ts` — Encrypted Portable Backup Vault (`acf-vault-backup/1`)
 *      (production scrypt + AES-256-GCM round-trip, header inspection without decrypting,
 *      passphrase strength checks, wrong passphrase & ciphertext/tag/IV/salt/AAD tampering
 *      rejection, post-decrypt entry SHA-256 checksum verification, atomic 0o600 file write,
 *      and <= 25 MiB bounded read cap).
 *   2. `src/main/quit-guard.ts` — Active-Runtime Quit Confirmation Coordinator
 *      (idle immediate allow, active cancel / quit_now / wait_and_quit graceful drain,
 *      drain-during-prompt race, concurrent before-quit re-entrancy coalescing, bilingual
 *      summary generation, fail-safe hooks, and programmatic confirm bypass).
 *
 * Run via:
 *   node apps/executor-desktop/tests/backup-vault-and-quit-guard.selftest.mjs
 */

import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const ts = require(path.join(DESKTOP_ROOT, 'node_modules', 'typescript'));

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTs(relPath, mocks = {}) {
  const filePath = path.isAbsolute(relPath) ? relPath : path.join(DESKTOP_ROOT, relPath);
  const source = fs.readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    if (
      id.startsWith('node:') ||
      id === 'fs' ||
      id === 'path' ||
      id === 'os' ||
      id === 'crypto' ||
      id === 'child_process' ||
      id === 'url'
    ) {
      return require(id);
    }
    throw new Error(`unexpected require in selftest (${path.basename(filePath)}): ${id}`);
  };
  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', js)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

const vault = loadTs('src/main/backup-vault.ts');
const quitGuardMod = loadTs('src/main/quit-guard.ts');

const FAST_SCRYPT = { N: 1024, r: 8, p: 1 };

function makeSamplePayload() {
  return {
    config: {
      adminApiUrl: 'https://acf.example.internal',
      executorName: 'workstation-alpha',
      executorToken: 'secret-exec-token-998877',
      uiLanguage: 'zh',
      theme: 'dark',
      maxConcurrentTasks: 4,
    },
    localState: {
      recentWorkspaces: ['/Users/dev/repo-a', '/Users/dev/repo-b'],
      localAgentProviders: [
        {
          id: 'provider-1',
          label: 'Primary LLM',
          baseUrl: 'https://llm.example.internal/v1',
          apiKey: 'sk-super-secret-api-key-123456',
          model: 'gpt-5',
        },
      ],
    },
    entries: {
      kbFolderSync: { rules: [{ id: 'r1', folder: '/Users/dev/docs', enabled: true }] },
      quickAskPrefs: { hotkey: 'CommandOrControl+Shift+Space' },
    },
    metadata: {
      appVersion: '1.12.4',
      platform: 'darwin',
      note: 'pre-migration snapshot',
    },
  };
}

function flipBase64Byte(b64) {
  const buf = Buffer.from(b64, 'base64');
  buf[0] ^= 0xff;
  return buf.toString('base64');
}

function makeFakeEvent() {
  return {
    prevented: false,
    preventCount: 0,
    preventDefault() {
      this.prevented = true;
      this.preventCount += 1;
    },
  };
}

// ── Part 1: Encrypted Portable Backup Vault ──────────────────────────────────

async function runBackupVaultTests() {
  console.log('\n[1/2] backup-vault.ts');

  await check('production default scrypt + AES-256-GCM round-trip & header inspection', () => {
    const payload = makeSamplePayload();
    const passphrase = 'Correct-Horse-Battery-Staple!2026';

    const env1 = vault.createBackupVault(payload, passphrase, {
      appVersion: '1.12.4',
      createdAt: '2026-12-27T03:00:00.000Z',
    });
    const env2 = vault.createBackupVault(payload, passphrase, {
      appVersion: '1.12.4',
      createdAt: '2026-12-27T03:00:00.000Z',
    });

    assert.equal(env1.format, 'acf-vault-backup/1');
    assert.equal(env1.appVersion, '1.12.4');
    assert.equal(env1.createdAt, '2026-12-27T03:00:00.000Z');
    assert.equal(env1.kdf.algorithm, 'scrypt');
    assert.equal(env1.kdf.N, vault.DEFAULT_SCRYPT_PARAMS.N);
    assert.equal(env1.kdf.r, vault.DEFAULT_SCRYPT_PARAMS.r);
    assert.equal(env1.kdf.p, vault.DEFAULT_SCRYPT_PARAMS.p);
    assert.equal(env1.kdf.keyLen, 32);
    assert.equal(Buffer.from(env1.kdf.salt, 'base64').length, 32);
    assert.equal(env1.cipher.algorithm, 'aes-256-gcm');
    assert.equal(env1.cipher.authTagLength, 16);
    assert.equal(Buffer.from(env1.cipher.iv, 'base64').length, 12);
    assert.equal(Buffer.from(env1.authTag, 'base64').length, 16);

    // Random salt & IV guarantee distinct ciphertexts for identical plaintext.
    assert.notEqual(env1.kdf.salt, env2.kdf.salt);
    assert.notEqual(env1.cipher.iv, env2.cipher.iv);
    assert.notEqual(env1.ciphertext, env2.ciphertext);

    const rawStr = vault.serializeBackupVault(env1);
    const rawBuf = Buffer.from(rawStr, 'utf8');

    // No plaintext secret or passphrase leakage in serialized vault.
    assert.ok(!rawStr.includes('secret-exec-token-998877'));
    assert.ok(!rawStr.includes('sk-super-secret-api-key-123456'));
    assert.ok(!rawStr.includes(passphrase));

    // Header inspection works without decrypting (both string and Buffer).
    const headerFromStr = vault.inspectBackupVaultHeader(rawStr);
    const headerFromBuf = vault.inspectBackupVaultHeader(rawBuf);
    assert.deepEqual(headerFromStr, headerFromBuf);
    assert.equal(headerFromStr.format, 'acf-vault-backup/1');
    assert.equal(headerFromStr.appVersion, '1.12.4');
    assert.equal(headerFromStr.entryCount, 5); // config, entry:kbFolderSync, entry:quickAskPrefs, localState, metadata
    assert.ok(headerFromStr.totalPlaintextBytes > 0);
    assert.deepEqual(
      headerFromStr.entries.map((e) => e.name),
      ['config', 'entry:kbFolderSync', 'entry:quickAskPrefs', 'localState', 'metadata'],
    );
    assert.equal('ciphertext' in headerFromStr, false);
    assert.equal('authTag' in headerFromStr, false);

    // Full restore from string and Buffer matches original payload.
    const restoredFromStr = vault.restoreBackupVault(rawStr, passphrase);
    const restoredFromBuf = vault.restoreBackupVault(rawBuf, passphrase);
    assert.deepEqual(restoredFromStr, payload);
    assert.deepEqual(restoredFromBuf, payload);
  });

  await check('passphrase strength validation rejects weak passphrases without leaking input', () => {
    const payload = { config: { theme: 'light' } };
    const weakInputs = ['', '1234567', 'abc', '        ', '\t\n      ', null, 12345678];

    for (const weak of weakInputs) {
      assert.throws(
        () => vault.createBackupVault(payload, weak, { scryptParams: FAST_SCRYPT }),
        (err) => {
          assert.ok(err instanceof vault.BackupVaultError);
          assert.equal(err.code, 'WEAK_PASSPHRASE');
          if (typeof weak === 'string' && weak.trim().length > 0) {
            assert.ok(!err.message.includes(weak), 'error must not leak passphrase');
          }
          return true;
        },
      );
    }
  });

  await check('wrong passphrase is rejected with WRONG_PASSPHRASE_OR_TAMPERED and no leak', () => {
    const payload = makeSamplePayload();
    const realPass = 'MyVaultPass#2026';
    const wrongPass = 'MyVaultPass#2027';
    const env = vault.createBackupVault(payload, realPass, { scryptParams: FAST_SCRYPT });
    const raw = vault.serializeBackupVault(env);

    for (const bad of [wrongPass, '', 'short', null]) {
      assert.throws(
        () => vault.restoreBackupVault(raw, bad),
        (err) => {
          assert.ok(err instanceof vault.BackupVaultError);
          assert.equal(err.code, 'WRONG_PASSPHRASE_OR_TAMPERED');
          assert.ok(!err.message.includes(realPass));
          if (typeof bad === 'string' && bad.length > 0) {
            assert.ok(!err.message.includes(bad));
          }
          return true;
        },
      );
    }
  });

  await check('ciphertext, authTag, IV, salt, and AAD-bound header tampering are all rejected', () => {
    const payload = makeSamplePayload();
    const pass = 'TamperTestPass#99';
    const env = vault.createBackupVault(payload, pass, {
      appVersion: '1.12.4',
      createdAt: '2026-12-27T01:02:03.000Z',
      scryptParams: FAST_SCRYPT,
    });

    const tamperCases = [
      ['ciphertext bit-flip', { ...env, ciphertext: flipBase64Byte(env.ciphertext) }],
      ['authTag bit-flip', { ...env, authTag: flipBase64Byte(env.authTag) }],
      ['iv bit-flip', { ...env, cipher: { ...env.cipher, iv: flipBase64Byte(env.cipher.iv) } }],
      ['salt bit-flip', { ...env, kdf: { ...env.kdf, salt: flipBase64Byte(env.kdf.salt) } }],
      ['header appVersion tamper (AAD)', { ...env, appVersion: '9.9.9' }],
      ['header createdAt tamper (AAD)', { ...env, createdAt: '2025-01-01T00:00:00.000Z' }],
      [
        'header entry checksum tamper (AAD)',
        {
          ...env,
          entries: env.entries.map((entry, idx) =>
            idx === 0 ? { ...entry, sha256: '0'.repeat(64) } : entry,
          ),
        },
      ],
    ];

    for (const [label, mutated] of tamperCases) {
      assert.throws(
        () => vault.restoreBackupVault(JSON.stringify(mutated), pass),
        (err) => {
          assert.ok(err instanceof vault.BackupVaultError, `${label} must throw BackupVaultError`);
          assert.equal(err.code, 'WRONG_PASSPHRASE_OR_TAMPERED', `${label} error code mismatch`);
          return true;
        },
      );
    }

    // Mutating format version is rejected as INVALID_FORMAT before decryption.
    assert.throws(
      () => vault.restoreBackupVault(JSON.stringify({ ...env, format: 'acf-vault-backup/99' }), pass),
      (err) => err instanceof vault.BackupVaultError && err.code === 'INVALID_FORMAT',
    );
  });

  await check('post-decryption entry SHA-256 checksum mismatch throws CHECKSUM_MISMATCH', () => {
    // Construct a syntactically & cryptographically valid GCM envelope encrypted with the real key
    // and matching AAD, but whose declared manifest entry SHA-256 disagrees with the inner payload.
    const pass = 'ChecksumGatePass#2026';
    const salt = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const kdf = {
      algorithm: 'scrypt',
      N: FAST_SCRYPT.N,
      r: FAST_SCRYPT.r,
      p: FAST_SCRYPT.p,
      keyLen: 32,
      salt: salt.toString('base64'),
    };
    const cipherHeader = {
      algorithm: 'aes-256-gcm',
      iv: iv.toString('base64'),
      authTagLength: 16,
    };
    const innerBundle = {
      format: 'acf-vault-backup/1',
      payload: { config: { theme: 'dark' } },
    };
    const forgedEntries = [
      {
        name: 'config',
        sha256: 'f'.repeat(64), // intentionally wrong SHA-256 for {"theme":"dark"}
        bytes: Buffer.byteLength('{"theme":"dark"}', 'utf8'),
      },
    ];
    const createdAt = '2026-12-27T04:00:00.000Z';
    const appVersion = '1.12.4';

    // Exact canonical AAD (keys sorted lexicographically).
    const aadObj = {
      appVersion,
      cipher: {
        algorithm: cipherHeader.algorithm,
        authTagLength: cipherHeader.authTagLength,
        iv: cipherHeader.iv,
      },
      createdAt,
      entries: forgedEntries.map((e) => ({ bytes: e.bytes, name: e.name, sha256: e.sha256 })),
      format: 'acf-vault-backup/1',
      kdf: {
        N: kdf.N,
        algorithm: kdf.algorithm,
        keyLen: kdf.keyLen,
        p: kdf.p,
        r: kdf.r,
        salt: kdf.salt,
      },
    };
    const aad = Buffer.from(JSON.stringify(aadObj), 'utf8');
    const key = crypto.scryptSync(pass, salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p });
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(JSON.stringify(innerBundle), 'utf8')),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    key.fill(0);

    const forgedEnvelope = {
      format: 'acf-vault-backup/1',
      createdAt,
      appVersion,
      kdf,
      cipher: cipherHeader,
      entries: forgedEntries,
      authTag: authTag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };

    assert.throws(
      () => vault.restoreBackupVault(JSON.stringify(forgedEnvelope), pass),
      (err) => err instanceof vault.BackupVaultError && err.code === 'CHECKSUM_MISMATCH',
    );
  });

  await check('invalid schemas, DoS scrypt bounds, and minScryptN policy are rejected', () => {
    const badRawInputs = [
      '',
      'not-json',
      '[]',
      '{}',
      JSON.stringify({ format: 'wrong/1' }),
      null,
      42,
    ];
    for (const raw of badRawInputs) {
      assert.throws(
        () => vault.inspectBackupVaultHeader(raw),
        (err) => err instanceof vault.BackupVaultError && err.code === 'INVALID_FORMAT',
      );
    }

    // DoS high scrypt N rejected on creation & restore.
    assert.throws(
      () =>
        vault.createBackupVault(
          { config: { ok: true } },
          'StrongPass#1234',
          { scryptParams: { N: 1 << 22, r: 8, p: 1 } },
        ),
      (err) => err instanceof vault.BackupVaultError && err.code === 'INVALID_FORMAT',
    );

    // Non-power-of-two scrypt N rejected.
    assert.throws(
      () =>
        vault.createBackupVault(
          { config: { ok: true } },
          'StrongPass#1234',
          { scryptParams: { N: 3000, r: 8, p: 1 } },
        ),
      (err) => err instanceof vault.BackupVaultError && err.code === 'INVALID_FORMAT',
    );

    // minScryptN policy on restore blocks lower-cost vaults when strict policy is requested.
    const fastEnv = vault.createBackupVault(
      { config: { ok: true } },
      'StrongPass#1234',
      { scryptParams: FAST_SCRYPT },
    );
    assert.throws(
      () =>
        vault.restoreBackupVault(vault.serializeBackupVault(fastEnv), 'StrongPass#1234', {
          minScryptN: 32768,
        }),
      (err) => err instanceof vault.BackupVaultError && err.code === 'INVALID_FORMAT',
    );
  });

  await check('writeBackupVaultFile performs atomic 0o600 write & readBackupVaultFile restores cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-backup-vault-'));
    try {
      const targetPath = path.join(tmpDir, 'nested', vault.backupVaultFileName(new Date('2026-12-27T00:00:00Z')));
      const payload1 = makeSamplePayload();
      const payload2 = { config: { theme: 'light', updated: true }, localState: { count: 2 } };
      const pass = 'AtomicWritePass#2026';

      vault.writeBackupVaultFile(targetPath, payload1, pass, { scryptParams: FAST_SCRYPT });

      const stat = fs.statSync(targetPath);
      if (process.platform !== 'win32') {
        assert.equal(stat.mode & 0o777, 0o600, 'vault file mode must be 0o600 on POSIX');
      }

      // No leftover temp files in directory.
      const dirEntries = fs.readdirSync(path.dirname(targetPath));
      assert.equal(dirEntries.length, 1);
      assert.ok(dirEntries[0].endsWith('.acfvault'));

      // Inspect header from disk without decrypting.
      const header = vault.inspectBackupVaultFile(targetPath);
      assert.equal(header.format, 'acf-vault-backup/1');
      assert.equal(header.entryCount, 5);

      // Read & decrypt from disk.
      assert.deepEqual(vault.readBackupVaultFile(targetPath, pass), payload1);

      // Atomic overwrite replaces cleanly without leaving temp files.
      vault.writeBackupVaultFile(targetPath, payload2, pass, { scryptParams: FAST_SCRYPT });
      assert.deepEqual(vault.readBackupVaultFile(targetPath, pass), payload2);
      assert.equal(fs.readdirSync(path.dirname(targetPath)).length, 1);

      // Failed write (weak passphrase) leaves existing vault untouched.
      assert.throws(
        () => vault.writeBackupVaultFile(targetPath, payload1, 'short'),
        (err) => err instanceof vault.BackupVaultError && err.code === 'WEAK_PASSPHRASE',
      );
      assert.deepEqual(vault.readBackupVaultFile(targetPath, pass), payload2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await check('size cap (<= 25 MiB) rejects oversized files before allocating full buffer', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-backup-vault-size-'));
    try {
      // Sparse file > 25 MiB tests exact 25 MiB default cap instantly without heavy disk I/O.
      const hugeFile = path.join(tmpDir, 'oversized.acfvault');
      const fd = fs.openSync(hugeFile, 'w');
      try {
        fs.ftruncateSync(fd, vault.MAX_BACKUP_VAULT_BYTES + 1);
      } finally {
        fs.closeSync(fd);
      }

      assert.throws(
        () => vault.readBackupVaultFile(hugeFile, 'AnyPassphrase#123'),
        (err) => err instanceof vault.BackupVaultError && err.code === 'FILE_TOO_LARGE',
      );
      assert.throws(
        () => vault.inspectBackupVaultFile(hugeFile),
        (err) => err instanceof vault.BackupVaultError && err.code === 'FILE_TOO_LARGE',
      );

      // Custom smaller maxBytes cap also enforced on read & create.
      const smallFile = path.join(tmpDir, 'small.acfvault');
      vault.writeBackupVaultFile(smallFile, makeSamplePayload(), 'CapCheckPass#123', {
        scryptParams: FAST_SCRYPT,
      });
      assert.throws(
        () => vault.readBackupVaultFile(smallFile, 'CapCheckPass#123', { maxBytes: 128 }),
        (err) => err instanceof vault.BackupVaultError && err.code === 'FILE_TOO_LARGE',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

// ── Part 2: Active-Runtime Quit Confirmation Coordinator ─────────────────────

async function runQuitGuardTests() {
  console.log('\n[2/2] quit-guard.ts');

  await check('idle runtime allows immediate quit without preventing default or prompting', () => {
    let confirmCalls = 0;
    let forceQuitCalls = 0;
    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({
        runningExecutions: 0,
        activeStreams: 0,
        pendingTasks: 0,
      }),
      confirmQuit: async () => {
        confirmCalls += 1;
        return 'cancel';
      },
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    const ev = makeFakeEvent();
    const res = guard.handleBeforeQuit(ev);
    assert.equal(res.allowed, true);
    assert.equal(res.reason, 'idle');
    assert.equal(ev.prevented, false);
    assert.equal(confirmCalls, 0);
    assert.equal(forceQuitCalls, 0);
    assert.equal(guard.isDraining(), false);
    assert.equal(guard.isConfirmed(), false);
  });

  await check('active work + cancel stays alive and builds structured bilingual summary', async () => {
    let capturedSummary = null;
    let forceQuitCalls = 0;
    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({
        runningExecutions: 2,
        activeStreams: 1,
        pendingTasks: 3,
        activeFileTriggers: 1,
        details: ['deploy-pipeline\x07\nprod', 'sync-kb-folder'],
      }),
      getLocale: () => 'en',
      confirmQuit: async (summary) => {
        capturedSummary = summary;
        return 'cancel';
      },
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    const ev = makeFakeEvent();
    const res = guard.handleBeforeQuit(ev);
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'prompting');
    assert.equal(ev.prevented, true);
    assert.equal(guard.isPromptOpen(), true);

    const decision = await res.decisionPromise;
    assert.equal(decision, 'cancel');
    assert.equal(guard.isPromptOpen(), false);
    assert.equal(guard.isConfirmed(), false);
    assert.equal(guard.isDraining(), false);
    assert.equal(forceQuitCalls, 0);

    // Bilingual summary assertions.
    assert.ok(capturedSummary);
    assert.equal(capturedSummary.locale, 'en');
    assert.equal(capturedSummary.work.totalActive, 7);
    assert.equal(capturedSummary.work.runningExecutions, 2);
    assert.equal(capturedSummary.work.activeStreams, 1);
    assert.equal(capturedSummary.work.pendingTasks, 3);
    assert.equal(capturedSummary.work.activeFileTriggers, 1);
    assert.deepEqual(capturedSummary.work.details, ['deploy-pipeline prod', 'sync-kb-folder']);
    assert.ok(capturedSummary.bilingual.zh.detail.includes('2 个正在运行的执行任务'));
    assert.ok(capturedSummary.bilingual.zh.detail.includes('1 个进行中的 Agent 实时会话流'));
    assert.ok(capturedSummary.bilingual.zh.detail.includes('3 个待完成的本地工作区写入'));
    assert.ok(capturedSummary.bilingual.zh.detail.includes('1 个活跃的文件监听触发任务'));
    assert.ok(capturedSummary.bilingual.en.detail.includes('2 running executions'));
    assert.ok(capturedSummary.bilingual.en.detail.includes('1 active agent stream'));
    assert.ok(capturedSummary.bilingual.en.detail.includes('3 pending local workspace writes'));
    assert.ok(capturedSummary.bilingual.en.detail.includes('1 active file trigger'));
    assert.equal(capturedSummary.title, capturedSummary.bilingual.en.title);
  });

  await check('active work + quit_now confirms, invokes onForceQuit once, and allows next before-quit', async () => {
    let confirmCalls = 0;
    let forceQuitCalls = 0;
    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({
        runningExecutions: 1,
        activeStreams: 0,
        pendingTasks: 0,
      }),
      confirmQuit: async () => {
        confirmCalls += 1;
        return 'quit_now';
      },
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    const ev1 = makeFakeEvent();
    const res1 = guard.handleBeforeQuit(ev1);
    assert.equal(res1.allowed, false);
    assert.equal(ev1.prevented, true);

    const decision = await res1.decisionPromise;
    assert.equal(decision, 'quit_now');
    assert.equal(guard.isConfirmed(), true);
    assert.equal(guard.isDraining(), false);
    assert.equal(forceQuitCalls, 1);

    // Subsequent before-quit triggered by onForceQuit / app.quit() is allowed immediately.
    const ev2 = makeFakeEvent();
    const res2 = guard.handleBeforeQuit(ev2);
    assert.equal(res2.allowed, true);
    assert.equal(res2.reason, 'confirmed');
    assert.equal(ev2.prevented, false);
    assert.equal(confirmCalls, 1);
    assert.equal(forceQuitCalls, 1);
  });

  await check('active work + wait_and_quit arms graceful drain and auto-quits when work reaches 0', async () => {
    const work = { runningExecutions: 1, activeStreams: 1, pendingTasks: 1 };
    const drainEvents = [];
    let forceQuitCalls = 0;

    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({ ...work }),
      confirmQuit: async () => 'wait_and_quit',
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
      onDrainStateChanged: (state) => drainEvents.push(state),
    });

    // Not draining yet: notifyWorkDrained is a no-op.
    assert.equal(guard.notifyWorkDrained(), false);

    const ev1 = makeFakeEvent();
    const res1 = guard.handleBeforeQuit(ev1);
    assert.equal(res1.allowed, false);
    assert.equal(ev1.prevented, true);

    const decision = await res1.decisionPromise;
    assert.equal(decision, 'wait_and_quit');
    assert.equal(guard.isDraining(), true);
    assert.equal(guard.isConfirmed(), false);
    assert.equal(forceQuitCalls, 0);
    assert.deepEqual(drainEvents, [true]);

    // Partial drain: still active -> does not quit.
    work.runningExecutions = 0;
    assert.equal(guard.notifyWorkDrained(), false);
    assert.equal(guard.isDraining(), true);
    assert.equal(forceQuitCalls, 0);

    work.activeStreams = 0;
    assert.equal(guard.notifyWorkDrained(), false);
    assert.equal(forceQuitCalls, 0);

    // Final active item completes -> auto-quits exactly once.
    work.pendingTasks = 0;
    assert.equal(guard.notifyWorkDrained(), true);
    assert.equal(guard.isDraining(), false);
    assert.equal(guard.isConfirmed(), true);
    assert.equal(forceQuitCalls, 1);
    assert.deepEqual(drainEvents, [true, false]);

    // Idempotent duplicate drain notifications do not double-quit.
    assert.equal(guard.notifyWorkDrained(), false);
    assert.equal(forceQuitCalls, 1);

    // Next before-quit proceeds cleanly.
    const ev2 = makeFakeEvent();
    const res2 = guard.handleBeforeQuit(ev2);
    assert.equal(res2.allowed, true);
    assert.equal(res2.reason, 'confirmed');
    assert.equal(ev2.prevented, false);
  });

  await check('wait_and_quit triggers immediately if work finishes while dialog is open', async () => {
    const work = { runningExecutions: 1, activeStreams: 0, pendingTasks: 0 };
    let resolveDialog;
    let forceQuitCalls = 0;

    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({ ...work }),
      confirmQuit: () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    const ev = makeFakeEvent();
    const res = guard.handleBeforeQuit(ev);
    assert.equal(res.allowed, false);
    assert.equal(guard.isPromptOpen(), true);

    // Work drains while user is still reading the dialog.
    work.runningExecutions = 0;
    resolveDialog('wait_and_quit');

    await res.decisionPromise;
    assert.equal(guard.isConfirmed(), true);
    assert.equal(guard.isDraining(), false);
    assert.equal(forceQuitCalls, 1);
  });

  await check('re-entrancy guard coalesces concurrent before-quit events while dialog is open', async () => {
    let confirmCalls = 0;
    let resolveDialog;
    let forceQuitCalls = 0;

    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({ runningExecutions: 0, activeStreams: 2, pendingTasks: 0 }),
      confirmQuit: () => {
        confirmCalls += 1;
        return new Promise((resolve) => {
          resolveDialog = resolve;
        });
      },
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    const ev1 = makeFakeEvent();
    const ev2 = makeFakeEvent();
    const ev3 = makeFakeEvent();

    const r1 = guard.handleBeforeQuit(ev1);
    const r2 = guard.handleBeforeQuit(ev2);
    const r3 = guard.handleBeforeQuit(ev3);

    assert.equal(ev1.prevented, true);
    assert.equal(ev2.prevented, true);
    assert.equal(ev3.prevented, true);
    assert.equal(r1.reason, 'prompting');
    assert.equal(r2.reason, 'coalesced');
    assert.equal(r3.reason, 'coalesced');
    assert.equal(r2.decisionPromise, r1.decisionPromise);
    assert.equal(r3.decisionPromise, r1.decisionPromise);
    assert.equal(confirmCalls, 1, 'confirmQuit must only be called once while dialog is open');

    resolveDialog('cancel');
    const [d1, d2, d3] = await Promise.all([
      r1.decisionPromise,
      r2.decisionPromise,
      r3.decisionPromise,
    ]);
    assert.deepEqual([d1, d2, d3], ['cancel', 'cancel', 'cancel']);
    assert.equal(guard.isPromptOpen(), false);
    assert.equal(forceQuitCalls, 0);

    // After dialog closes, a new before-quit opens a fresh dialog cleanly.
    const ev4 = makeFakeEvent();
    const r4 = guard.handleBeforeQuit(ev4);
    assert.equal(r4.reason, 'prompting');
    assert.equal(confirmCalls, 2);
    resolveDialog('quit_now');
    await r4.decisionPromise;
    assert.equal(forceQuitCalls, 1);
  });

  await check('draining re-prompt, cancelDrain, fail-safe error handling, and markConfirmed bypass', async () => {
    const work = { runningExecutions: 1, activeStreams: 0, pendingTasks: 0 };
    const seenDrainingFlags = [];
    let nextDecision = 'wait_and_quit';
    let forceQuitCalls = 0;

    const guard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({ ...work }),
      confirmQuit: async (summary) => {
        seenDrainingFlags.push(summary.draining);
        return nextDecision;
      },
      onForceQuit: () => {
        forceQuitCalls += 1;
      },
    });

    // First quit -> arm drain.
    const r1 = guard.handleBeforeQuit(makeFakeEvent());
    await r1.decisionPromise;
    assert.equal(guard.isDraining(), true);

    // Second quit while draining -> re-prompts with draining=true; user cancels drain.
    nextDecision = 'cancel';
    const r2 = guard.handleBeforeQuit(makeFakeEvent());
    assert.equal(r2.reason, 'draining_prompting');
    await r2.decisionPromise;
    assert.deepEqual(seenDrainingFlags, [false, true]);
    assert.equal(guard.isDraining(), false);

    // Arm drain again, then programmatically cancel via cancelDrain().
    nextDecision = 'wait_and_quit';
    await guard.handleBeforeQuit(makeFakeEvent()).decisionPromise;
    assert.equal(guard.isDraining(), true);
    assert.equal(guard.cancelDrain(), true);
    assert.equal(guard.cancelDrain(), false);
    work.runningExecutions = 0;
    assert.equal(guard.notifyWorkDrained(), false);
    assert.equal(forceQuitCalls, 0);

    // Probe failure never traps user in unquittable app.
    const failingProbeGuard = quitGuardMod.createQuitGuard({
      getActiveWork: () => {
        throw new Error('disk probe boom');
      },
      confirmQuit: async () => 'cancel',
      onForceQuit: () => undefined,
    });
    const evProbe = makeFakeEvent();
    const resProbe = failingProbeGuard.handleBeforeQuit(evProbe);
    assert.equal(resProbe.allowed, true);
    assert.equal(resProbe.reason, 'probe_failed');
    assert.equal(evProbe.prevented, false);

    // Rejecting confirmQuit falls back safely to cancel.
    const failingDialogGuard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({ runningExecutions: 1, activeStreams: 0, pendingTasks: 0 }),
      confirmQuit: async () => {
        throw new Error('dialog failed');
      },
      onForceQuit: () => {
        throw new Error('should not quit');
      },
    });
    const rFail = failingDialogGuard.handleBeforeQuit(makeFakeEvent());
    assert.equal(await rFail.decisionPromise, 'cancel');
    assert.equal(failingDialogGuard.isPromptOpen(), false);
    assert.equal(failingDialogGuard.isConfirmed(), false);

    // markConfirmed bypasses active-work confirmation (e.g. crashGuard / quitAndInstall).
    failingDialogGuard.markConfirmed();
    const evBypass = makeFakeEvent();
    const rBypass = failingDialogGuard.handleBeforeQuit(evBypass);
    assert.equal(rBypass.allowed, true);
    assert.equal(rBypass.reason, 'confirmed');
    assert.equal(evBypass.prevented, false);
  });

  await check('[P1-2] wait_and_quit drains cleanly on stopped FileWatchTriggerManager & Employee SSE stream transitions', async () => {
    // (a) FileWatchTriggerManager pending debounce cleared by stopRule() triggers onPendingWorkChanged(0) -> quitGuard.notifyWorkDrained()
    const pureTriggers = loadTs('src/main/local-triggers/file-watch-triggers-pure.ts');
    const triggerMgrMod = loadTs('src/main/local-triggers/file-watch-triggers.ts', {
      './file-watch-triggers-pure': pureTriggers,
    });
    const listeners = [];
    const timers = new Map();
    let nextTimerId = 1;
    let triggerForceQuits = 0;

    let triggerGuard;
    const mgr = new triggerMgrMod.FileWatchTriggerManager({
      homeDir: '/Users/tester',
      watchFactory: (_dir, _opts, onEv) => {
        listeners.push(onEv);
        return { close: () => undefined };
      },
      setTimer: (fn) => {
        const id = nextTimerId++;
        timers.set(id, fn);
        return id;
      },
      clearTimer: (id) => {
        timers.delete(id);
      },
      onTrigger: () => undefined,
      onPendingWorkChanged: (pendingCount) => {
        if (pendingCount === 0) triggerGuard.notifyWorkDrained();
      },
    });

    triggerGuard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({
        runningExecutions: 0,
        activeStreams: 0,
        pendingTasks: 0,
        activeFileTriggers: mgr.getTotalPendingDebounceCount(),
      }),
      confirmQuit: async () => 'wait_and_quit',
      onForceQuit: () => {
        triggerForceQuits += 1;
      },
    });

    const started = mgr.startRule(
      pureTriggers.createDefaultTriggerRule({
        id: 'drain-rule',
        watchDir: '/tmp/drain-ws',
        globPatterns: ['*.log'],
        debounceMs: 5000,
        targetId: 'sop-drain',
      }),
    );
    assert.equal(started.ok, true);
    listeners[0]('change', 'app.log');
    assert.equal(mgr.getTotalPendingDebounceCount(), 1);

    const quitRes = triggerGuard.handleBeforeQuit(makeFakeEvent());
    assert.equal(quitRes.allowed, false);
    assert.equal(await quitRes.decisionPromise, 'wait_and_quit');
    assert.equal(triggerGuard.isDraining(), true);
    assert.equal(triggerForceQuits, 0);

    // Stopping the rule clears its pending debounce and MUST wake QuitGuard instead of deadlocking
    mgr.stopRule('drain-rule');
    assert.equal(mgr.getTotalPendingDebounceCount(), 0);
    assert.equal(triggerGuard.isDraining(), false);
    assert.equal(triggerGuard.isConfirmed(), true);
    assert.equal(triggerForceQuits, 1);
    mgr.disposeAll();

    // (b) employee-stream: stopEmployeeStreamSubscription transitioning 1 -> 0 fires onAllEmployeeStreamsStopped -> quitGuard.notifyWorkDrained()
    const streamMod = loadTs('src/main/acf-console/employee-stream.ts', {
      './auth': {
        getActiveContext: () => ({
          baseUrl: 'https://acf.example.internal',
          accessToken: 'token-1',
        }),
        onSessionInvalidated: () => () => undefined,
        refreshAccessToken: async () => null,
      },
      './client': {
        acfFetch: () => new Promise(() => undefined),
        buildAcfUrl: (base, p) => `${base}${p}`,
        sanitizeText: (s) => String(s ?? ''),
      },
    });
    let streamForceQuits = 0;
    const streamGuard = quitGuardMod.createQuitGuard({
      getActiveWork: () => ({
        runningExecutions: 0,
        activeStreams: streamMod.activeEmployeeStreamCount(),
        pendingTasks: 0,
      }),
      confirmQuit: async () => 'wait_and_quit',
      onForceQuit: () => {
        streamForceQuits += 1;
      },
    });
    const unsubStreamStopped = streamMod.onAllEmployeeStreamsStopped(() => {
      streamGuard.notifyWorkDrained();
    });
    try {
      const subRes = streamMod.startEmployeeStreamSubscription(
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        0,
        () => undefined,
      );
      assert.equal(subRes.ok, true);
      assert.equal(streamMod.activeEmployeeStreamCount(), 1);

      const streamQuitRes = streamGuard.handleBeforeQuit(makeFakeEvent());
      assert.equal(streamQuitRes.allowed, false);
      assert.equal(await streamQuitRes.decisionPromise, 'wait_and_quit');
      assert.equal(streamGuard.isDraining(), true);
      assert.equal(streamForceQuits, 0);

      streamMod.stopEmployeeStreamSubscription('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
      assert.equal(streamMod.activeEmployeeStreamCount(), 0);
      assert.equal(streamGuard.isDraining(), false);
      assert.equal(streamGuard.isConfirmed(), true);
      assert.equal(streamForceQuits, 1);
    } finally {
      unsubStreamStopped();
      streamMod.stopAllEmployeeStreamSubscriptions();
    }

    // (c) Verify main/index.ts wires localAgentService.onActiveWorkChanged & fileWatchTriggerManager.onPendingWorkChanged to quitGuard
    const mainIndexSrc = fs.readFileSync(path.join(DESKTOP_ROOT, 'src/main/index.ts'), 'utf8');
    assert.ok(
      mainIndexSrc.includes('localAgentService.onActiveWorkChanged'),
      'main/index.ts must wire localAgentService.onActiveWorkChanged to quitGuard.notifyWorkDrained',
    );
    assert.ok(
      mainIndexSrc.includes('onPendingWorkChanged'),
      'main/index.ts must wire fileWatchTriggerManager.onPendingWorkChanged to quitGuard.notifyWorkDrained',
    );
  });
}

async function main() {
  console.log('Running Wave 55 DESKTOP-2 selftest (backup-vault & quit-guard)...');
  await runBackupVaultTests();
  await runQuitGuardTests();
  console.log(`\nPASS: ${passed} checks succeeded.`);
}

main().catch((err) => {
  console.error('\nFAIL:', err);
  process.exit(1);
});
