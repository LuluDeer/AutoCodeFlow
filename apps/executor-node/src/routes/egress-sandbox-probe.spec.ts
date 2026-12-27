// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 928 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

// Keep verifyToken fast and completely offline (no outbound HTTP retries).
jest.mock('../admin-http-agent', () => ({
  sharedAxios: {
    post: jest.fn().mockRejectedValue({ response: { status: 404 } }),
    get: jest.fn().mockRejectedValue({ response: { status: 404 } }),
  },
  DEFAULT_TIMEOUT_MS: 1_000,
  RETRY_BACKOFF_MS: 1,
  MIN_ATTEMPTS: 1,
  httpStatusOf: (err: unknown) =>
    (err as { response?: { status?: number } } | undefined)?.response?.status,
  isTransientServerError: () => false,
}));

import { config } from '../config';
import {
  createDefaultEgressProbeFn,
  createEgressSandboxProbeRouter,
  EgressProbeFn,
  EgressSandboxProbeDeps,
  hostMatchesAllowlist,
  matchesNoProxy,
  runSandboxSelfTest,
  scrubCredentialsFromText,
  validateBwrapSampleArgv,
  validateProbeTargetUrl,
  verifyDnsSsrfSafe,
  verifyEnvScrubbing,
} from './egress-sandbox-probe';
import {
  __resetBwrapPathCacheForTest,
  buildTaskSandboxArgv,
} from './execute-process-run';

const MANAGED_ENV_KEYS = [
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTOR_ALLOW_NO_TOKEN',
  'EXECUTOR_ALLOW_PRIVATE_NETWORK',
  'EXECUTOR_EGRESS_ALLOW_HOSTS',
  'EGRESS_ALLOW_HOSTS',
  'EXECUTOR_ALLOW_HOSTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'WORK_DIR',
  'TASK_SANDBOX',
] as const;

function buildApp(deps: EgressSandboxProbeDeps = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api', createEgressSandboxProbeRouter(deps));
  return app;
}

describe('Wave 57 EXEC-NODE-1: POST /api/probe-egress & POST /api/sandbox/self-test', () => {
  const savedEnv: Partial<Record<(typeof MANAGED_ENV_KEYS)[number], string>> = {};
  let savedConfig: {
    token: string;
    taskSandbox: string;
    allowPrivateNetwork: boolean;
  };
  let tempDirs: string[] = [];

  beforeEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    savedConfig = {
      token: config.token,
      taskSandbox: config.taskSandbox,
      allowPrivateNetwork: config.allowPrivateNetwork,
    };
    config.token = 'test-executor-token-wave57';
    process.env.EXECUTOR_SHARED_TOKEN = 'test-executor-token-wave57';
    config.taskSandbox = '';
    config.allowPrivateNetwork = false;
    __resetBwrapPathCacheForTest();
    tempDirs = [];
  });

  afterEach(() => {
    for (const key of MANAGED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    config.token = savedConfig.token;
    config.taskSandbox = savedConfig.taskSandbox;
    config.allowPrivateNetwork = savedConfig.allowPrivateNetwork;
    __resetBwrapPathCacheForTest();
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  });

  function makeTempDir(prefix = 'acf-w57-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  // -------------------------------------------------------------------------
  // Auth & Cache-Control Hygiene
  // -------------------------------------------------------------------------
  describe('Authentication & Cache-Control hygiene', () => {
    it('rejects unauthenticated requests with 401 on both endpoints', async () => {
      const app = buildApp();

      const resEgress = await request(app)
        .post('/api/probe-egress')
        .send({ urls: ['https://example.com'] });
      expect(resEgress.status).toBe(401);

      const resSelfTest = await request(app).post('/api/sandbox/self-test').send({});
      expect(resSelfTest.status).toBe(401);
    });

    it('rejects invalid bearer token with 401 on both endpoints', async () => {
      const app = buildApp();

      const resEgress = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer wrong-token')
        .send({ urls: ['https://example.com'] });
      expect(resEgress.status).toBe(401);

      const resSelfTest = await request(app)
        .post('/api/sandbox/self-test')
        .set('Authorization', 'Bearer wrong-token')
        .send({});
      expect(resSelfTest.status).toBe(401);
    });

    it('fails closed with 503 when no executor token is configured', async () => {
      delete process.env.EXECUTOR_SHARED_TOKEN;
      delete process.env.EXECUTOR_SECRET;
      config.token = '';
      const app = buildApp();

      const resEgress = await request(app)
        .post('/api/probe-egress')
        .send({ urls: ['https://example.com'] });
      expect(resEgress.status).toBe(503);

      const resSelfTest = await request(app).post('/api/sandbox/self-test').send({});
      expect(resSelfTest.status).toBe(503);
    });

    it('sets Cache-Control: no-store on both authenticated endpoints', async () => {
      const workDir = makeTempDir();
      const app = buildApp({ getWorkDir: () => workDir });

      const resEgress = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({ urls: ['https://api.example.com'] });
      expect(resEgress.status).toBe(200);
      expect(resEgress.headers['cache-control']).toBe('no-store');

      const resSelfTest = await request(app)
        .post('/api/sandbox/self-test')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({});
      expect(resSelfTest.status).toBe(200);
      expect(resSelfTest.headers['cache-control']).toBe('no-store');
    });
  });

  // -------------------------------------------------------------------------
  // POST /api/probe-egress
  // -------------------------------------------------------------------------
  describe('POST /api/probe-egress', () => {
    it('validates body shape, urls count (1..10), timeoutMs (500..10000), and dryRunPolicyOnly', async () => {
      const app = buildApp();
      const auth = { Authorization: 'Bearer test-executor-token-wave57' };

      const badCases: Array<{ body: unknown; desc: string }> = [
        { body: [], desc: 'array body' },
        { body: {}, desc: 'missing urls' },
        { body: { urls: [] }, desc: 'empty urls' },
        {
          body: {
            urls: Array.from({ length: 11 }, (_, i) => `https://h${i}.example.com`),
          },
          desc: 'more than 10 urls',
        },
        { body: { urls: [''] }, desc: 'blank url entry' },
        { body: { urls: [123] }, desc: 'non-string url entry' },
        {
          body: { urls: ['https://example.com'], timeoutMs: 499 },
          desc: 'timeoutMs below min',
        },
        {
          body: { urls: ['https://example.com'], timeoutMs: 10_001 },
          desc: 'timeoutMs above max',
        },
        {
          body: { urls: ['https://example.com'], timeoutMs: 1200.5 },
          desc: 'non-integer timeoutMs',
        },
        {
          body: { urls: ['https://example.com'], dryRunPolicyOnly: 'false' },
          desc: 'non-boolean dryRunPolicyOnly',
        },
        {
          body: { urls: ['https://example.com'], proxyUrl: 1234 },
          desc: 'non-string proxyUrl',
        },
        {
          body: {
            urls: ['https://example.com'],
            proxyUrl: 'socks5://proxy.example.com:1080',
          },
          desc: 'non-http(s) proxyUrl',
        },
        {
          body: {
            urls: ['https://example.com'],
            proxyUrl: 'http://proxy.example.com:8080?leak=1',
          },
          desc: 'proxyUrl with query string',
        },
      ];

      for (const tc of badCases) {
        const res = await request(app)
          .post('/api/probe-egress')
          .set(auth)
          .send(tc.body as any);
        expect({ desc: tc.desc, status: res.status }).toEqual({
          desc: tc.desc,
          status: 400,
        });
        expect(res.headers['cache-control']).toBe('no-store');
      }
    });

    it('defaults to dryRunPolicyOnly=true and never calls probeFn', async () => {
      const probeFn = jest.fn<ReturnType<EgressProbeFn>, Parameters<EgressProbeFn>>(
        async () => ({ reachable: true, httpStatus: 200, latencyMs: 10 }),
      );
      const app = buildApp({ probeFn });

      const res = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({ urls: ['https://registry.npmjs.org/', 'https://pypi.org/simple/'] });

      expect(res.status).toBe(200);
      expect(res.body.runtime).toBe('node');
      expect(res.body.dryRunPolicyOnly).toBe(true);
      expect(res.body.timeoutMs).toBe(3000);
      expect(probeFn).not.toHaveBeenCalled();
      expect(res.body.results).toEqual([
        {
          url: 'https://registry.npmjs.org/',
          allowedByPolicy: true,
          ssrfSafe: true,
        },
        {
          url: 'https://pypi.org/simple/',
          allowedByPolicy: true,
          ssrfSafe: true,
        },
      ]);
      expect(res.body.summary).toEqual({
        total: 2,
        ssrfSafeCount: 2,
        allowedCount: 2,
        probedCount: 0,
        reachableCount: 0,
      });
    });

    it('strictly rejects loopback, private, link-local, cloud metadata, non-http(s), and embedded credentials even when EXECUTOR_ALLOW_PRIVATE_NETWORK=true', async () => {
      config.allowPrivateNetwork = true;
      process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK = 'true';
      const probeFn = jest.fn<ReturnType<EgressProbeFn>, Parameters<EgressProbeFn>>(
        async () => ({ reachable: true, httpStatus: 200, latencyMs: 5 }),
      );
      const app = buildApp({ probeFn });

      const batch1 = [
        'http://127.0.0.1:8080/health',
        'http://localhost/admin',
        'http://sub.localhost./internal',
        'http://10.0.0.5/secret',
        'http://172.16.12.3/api',
        'http://192.168.1.1/',
        'http://169.254.169.254/latest/meta-data/',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://[::1]:8002/',
        'http://[::ffff:127.0.0.1]/',
      ];

      const res1 = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({ urls: batch1, dryRunPolicyOnly: false });

      expect(res1.status).toBe(200);
      expect(probeFn).not.toHaveBeenCalled();
      expect(res1.body.results).toHaveLength(batch1.length);
      for (const item of res1.body.results) {
        expect(item.ssrfSafe).toBe(false);
        expect(item.allowedByPolicy).toBe(false);
        expect(item.error).toBeTruthy();
      }

      const batch2 = [
        'http://[fe80::1]/',
        'http://[fd00:ec2::254]/latest/meta-data/',
        'http://[fc00::1]/',
        'http://100.64.0.1/',
        'http://0.0.0.0/',
        'http://2130706433/',
        'file:///etc/passwd',
        'ftp://example.com/archive.tar.gz',
        'gopher://example.com:70/',
        'https://targetUser:SuperSecretTarget99@api.example.com/v1',
      ];

      const res2 = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({ urls: batch2, dryRunPolicyOnly: false });

      expect(res2.status).toBe(200);
      expect(probeFn).not.toHaveBeenCalled();
      for (const item of res2.body.results) {
        expect(item.ssrfSafe).toBe(false);
        expect(item.allowedByPolicy).toBe(false);
      }
      const serialized = JSON.stringify(res2.body);
      expect(serialized).not.toContain('targetUser');
      expect(serialized).not.toContain('SuperSecretTarget99');
    });

    it('rejects SSRF proxyUrl targets and never leaks proxy basic-auth credentials in 400 or 200 responses', async () => {
      const probeFn = jest.fn<ReturnType<EgressProbeFn>, Parameters<EgressProbeFn>>(
        async ({ proxyUrl }) => {
          // Intentionally throw an error echoing proxyUrl + Basic token to prove scrubbing
          const token = Buffer.from('corpUser:UltraSecretProxyPass77').toString('base64');
          throw new Error(`connect ECONNREFUSED ${proxyUrl} Authorization: Basic ${token}`);
        },
      );
      const app = buildApp({ probeFn });
      const auth = { Authorization: 'Bearer test-executor-token-wave57' };

      // 1. SSRF proxyUrl with embedded basic-auth -> 400 with zero credential leak
      const badProxyRes = await request(app)
        .post('/api/probe-egress')
        .set(auth)
        .send({
          urls: ['https://api.example.com'],
          proxyUrl: 'http://corpUser:UltraSecretProxyPass77@169.254.169.254:8080',
        });
      expect(badProxyRes.status).toBe(400);
      const badProxyJson = JSON.stringify(badProxyRes.body);
      expect(badProxyJson).not.toContain('corpUser');
      expect(badProxyJson).not.toContain('UltraSecretProxyPass77');

      // Also verify loopback & RFC1918 proxyUrls rejected
      for (const blockedProxy of [
        'http://127.0.0.1:8080',
        'http://localhost:3128',
        'http://10.0.0.2:3128',
        'http://metadata.google.internal:80',
      ]) {
        const r = await request(app)
          .post('/api/probe-egress')
          .set(auth)
          .send({ urls: ['https://api.example.com'], proxyUrl: blockedProxy });
        expect(r.status).toBe(400);
      }

      // 2. Public corporate proxyUrl with basic auth -> safe origin only & scrubbed probe error
      const okProxyRes = await request(app)
        .post('/api/probe-egress')
        .set(auth)
        .send({
          urls: ['https://api.example.com/health'],
          proxyUrl: 'http://corpUser:UltraSecretProxyPass77@proxy.corp.example:8080',
          dryRunPolicyOnly: false,
        });
      expect(okProxyRes.status).toBe(200);
      expect(okProxyRes.body.effectivePolicy.proxyConfigured).toBe(true);
      expect(okProxyRes.body.effectivePolicy.proxyOrigin).toBe(
        'http://proxy.corp.example:8080',
      );
      expect(okProxyRes.body.results[0].reachable).toBe(false);
      const okProxyJson = JSON.stringify(okProxyRes.body);
      expect(okProxyJson).not.toContain('corpUser');
      expect(okProxyJson).not.toContain('UltraSecretProxyPass77');
      expect(okProxyJson).not.toContain(
        Buffer.from('corpUser:UltraSecretProxyPass77').toString('base64'),
      );

      // 3. Env HTTPS_PROXY with basic auth -> safe origin only, credentials never leaked
      process.env.HTTPS_PROXY = 'http://envUser:EnvSecretPass88@envproxy.corp.example:3128';
      const envProxyRes = await request(app)
        .post('/api/probe-egress')
        .set(auth)
        .send({
          urls: ['https://api.example.com/health'],
          dryRunPolicyOnly: true,
        });
      expect(envProxyRes.status).toBe(200);
      expect(envProxyRes.body.effectivePolicy.proxyOrigin).toBe(
        'http://envproxy.corp.example:3128',
      );
      const envProxyJson = JSON.stringify(envProxyRes.body);
      expect(envProxyJson).not.toContain('envUser');
      expect(envProxyJson).not.toContain('EnvSecretPass88');
    });

    it('evaluates allowlist policy and only invokes probeFn for SSRF-safe + allowed URLs when dryRunPolicyOnly=false', async () => {
      process.env.EXECUTOR_EGRESS_ALLOW_HOSTS = 'api.github.com,*.npmjs.org';
      process.env.HTTPS_PROXY = 'http://proxy.corp.example:8080';
      process.env.NO_PROXY = 'api.github.com';

      const probedInputs: Array<{ url: string; proxyUrl: string | null; bypassedProxy: boolean }> = [];
      const probeFn: EgressProbeFn = async (input) => {
        probedInputs.push({
          url: input.url,
          proxyUrl: input.proxyUrl,
          bypassedProxy: input.bypassedProxy,
        });
        if (input.url.includes('api.github.com')) {
          return { reachable: true, httpStatus: 200, latencyMs: 42 };
        }
        return { reachable: true, httpStatus: 301, latencyMs: 75 };
      };

      const app = buildApp({ probeFn });
      const res = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({
          urls: [
            'https://api.github.com/zen',
            'https://registry.npmjs.org/',
            'https://evil-npmjs.org/',
            'http://127.0.0.1:9000/',
          ],
          timeoutMs: 2500,
          dryRunPolicyOnly: false,
        });

      expect(res.status).toBe(200);
      expect(res.body.effectivePolicy).toEqual({
        policyMode: 'allowlist',
        allowHosts: ['api.github.com', '*.npmjs.org'],
        denyPrivateNetwork: true,
        proxyConfigured: true,
        proxyOrigin: 'http://proxy.corp.example:8080',
        noProxyConfigured: true,
      });
      expect(probedInputs).toEqual([
        {
          url: 'https://api.github.com/zen',
          proxyUrl: null,
          bypassedProxy: true,
        },
        {
          url: 'https://registry.npmjs.org/',
          proxyUrl: 'http://proxy.corp.example:8080',
          bypassedProxy: false,
        },
      ]);
      expect(res.body.results).toEqual([
        {
          url: 'https://api.github.com/zen',
          allowedByPolicy: true,
          ssrfSafe: true,
          reachable: true,
          httpStatus: 200,
          latencyMs: 42,
        },
        {
          url: 'https://registry.npmjs.org/',
          allowedByPolicy: true,
          ssrfSafe: true,
          reachable: true,
          httpStatus: 301,
          latencyMs: 75,
        },
        {
          url: 'https://evil-npmjs.org/',
          allowedByPolicy: false,
          ssrfSafe: true,
          error: expect.stringContaining('evil-npmjs.org'),
        },
        {
          url: 'http://127.0.0.1:9000/',
          allowedByPolicy: false,
          ssrfSafe: false,
          error: expect.stringContaining('127.0.0.1'),
        },
      ]);
      expect(res.body.summary).toEqual({
        total: 4,
        ssrfSafeCount: 3,
        allowedCount: 2,
        probedCount: 2,
        reachableCount: 2,
      });
    });

    it('blocks DNS rebinding targets fail-closed before calling probeFn', async () => {
      const probeFn = jest.fn<ReturnType<EgressProbeFn>, Parameters<EgressProbeFn>>(
        async () => ({ reachable: true, httpStatus: 200, latencyMs: 10 }),
      );
      const resolveDns = jest.fn(async (hostname: string) => {
        if (hostname === 'rebind-meta.example.com') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        if (hostname === 'rebind-priv.example.com') {
          return [
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.42', family: 4 },
          ];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      });

      const app = buildApp({ probeFn, resolveDns });
      const res = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({
          urls: [
            'https://rebind-meta.example.com/latest',
            'https://rebind-priv.example.com/api',
            'https://safe.example.com/ping',
          ],
          dryRunPolicyOnly: false,
        });

      expect(res.status).toBe(200);
      expect(probeFn).toHaveBeenCalledTimes(1);
      expect(probeFn.mock.calls[0][0].url).toBe('https://safe.example.com/ping');
      expect(res.body.results[0]).toMatchObject({
        url: 'https://rebind-meta.example.com/latest',
        ssrfSafe: false,
        allowedByPolicy: false,
        reachable: false,
      });
      expect(res.body.results[1]).toMatchObject({
        url: 'https://rebind-priv.example.com/api',
        ssrfSafe: false,
        allowedByPolicy: false,
        reachable: false,
      });
      expect(res.body.results[2]).toMatchObject({
        url: 'https://safe.example.com/ping',
        ssrfSafe: true,
        allowedByPolicy: true,
        reachable: true,
        httpStatus: 200,
      });
    });

    it('default egress probe fn enforces DNS SSRF check fail-closed on rebinding and bad proxy', async () => {
      const defaultProbe = createDefaultEgressProbeFn({
        resolveDns: async () => [{ address: '169.254.169.254', family: 4 }],
      });
      const out = await defaultProbe({
        url: 'https://evil.example.com/test',
        proxyUrl: null,
        timeoutMs: 1000,
        bypassedProxy: false,
      });
      expect(out.reachable).toBe(false);
      expect(out.ssrfViolation).toBe(true);
      expect(out.error).toContain('169.254.169.254');

      const badProxyOut = await defaultProbe({
        url: 'https://safe.example.com/test',
        proxyUrl: 'http://user:MyEnvSecret@127.0.0.1:8080',
        timeoutMs: 1000,
        bypassedProxy: false,
      });
      expect(badProxyOut.reachable).toBe(false);
      expect(badProxyOut.ssrfViolation).toBe(true);
      expect(badProxyOut.error).not.toContain('MyEnvSecret');
    });

    it('does not increment summary.probedCount when DNS rebinding triggers ssrfViolation in active probe', async () => {
      const resolveDns = jest.fn(async (hostname: string) => {
        if (hostname === 'rebind-meta.example.com') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '10.0.0.42', family: 4 }];
      });

      // Omit custom probeFn so router executes defaultProbeFn -> verifyDnsSsrfSafe -> ssrfViolation: true
      const app = buildApp({ resolveDns });
      const res = await request(app)
        .post('/api/probe-egress')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({
          urls: [
            'https://rebind-meta.example.com/latest',
            'https://rebind-priv.example.com/internal',
          ],
          dryRunPolicyOnly: false,
        });

      expect(res.status).toBe(200);
      expect(resolveDns).toHaveBeenCalledTimes(2);
      expect(res.body.results).toHaveLength(2);
      expect(res.body.results[0]).toMatchObject({
        url: 'https://rebind-meta.example.com/latest',
        allowedByPolicy: false,
        ssrfSafe: false,
        reachable: false,
        error: expect.stringContaining('169.254.169.254'),
      });
      expect(res.body.results[1]).toMatchObject({
        url: 'https://rebind-priv.example.com/internal',
        allowedByPolicy: false,
        ssrfSafe: false,
        reachable: false,
        error: expect.stringContaining('10.0.0.42'),
      });
      expect(res.body.summary).toEqual({
        total: 2,
        ssrfSafeCount: 0,
        allowedCount: 0,
        probedCount: 0,
        reachableCount: 0,
      });
    });

    it('verifies helper functions for allowlist, NO_PROXY, URL validation, and credential scrubbing', async () => {
      expect(hostMatchesAllowlist('api.npmjs.org', ['*.npmjs.org'])).toBe(true);
      expect(hostMatchesAllowlist('npmjs.org', ['*.npmjs.org'])).toBe(false);
      expect(hostMatchesAllowlist('evil-npmjs.org', ['*.npmjs.org'])).toBe(false);
      expect(hostMatchesAllowlist('npmjs.org', ['.npmjs.org'])).toBe(true);

      expect(matchesNoProxy(new URL('https://api.example.com'), '.example.com')).toBe(true);
      expect(matchesNoProxy(new URL('https://api.example.com:8443'), 'api.example.com:8443')).toBe(true);
      expect(matchesNoProxy(new URL('https://api.example.com:443'), 'api.example.com:8443')).toBe(false);
      expect(matchesNoProxy(new URL('https://other.org'), '*')).toBe(true);

      expect(validateProbeTargetUrl('https://ok.example.com/a').ok).toBe(true);
      expect(validateProbeTargetUrl('https://ok.example.com/\r\n').ok).toBe(false);

      const scrubbed = scrubCredentialsFromText(
        'failed http://u1:SecretXYZ@proxy.example.com:8080 Basic dTE6U2VjcmV0WFla',
        ['SecretXYZ'],
      );
      expect(scrubbed).not.toContain('SecretXYZ');
      expect(scrubbed).not.toContain('dTE6U2VjcmV0WFla');

      const dnsFail = await verifyDnsSsrfSafe('fail.example.com', async () => {
        throw new Error('ENOTFOUND');
      });
      expect(dnsFail.ok).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // POST /api/sandbox/self-test
  // -------------------------------------------------------------------------
  describe('POST /api/sandbox/self-test', () => {
    it('passes in none mode with writable workDir and verified env scrubbing', async () => {
      const workDir = makeTempDir();
      const app = buildApp({
        platform: 'linux',
        getWorkDir: () => workDir,
        getConfiguredSandboxMode: () => '',
        probeBwrap: () => ({ available: false, version: null }),
      });

      const res = await request(app)
        .post('/api/sandbox/self-test')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({});

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toMatchObject({
        runtime: 'node',
        platform: 'linux',
        configuredMode: 'none',
        bwrapAvailable: false,
        bwrapVersion: null,
        workDirWritable: true,
        sampleArgvValid: true,
        envScrubbingVerified: true,
        overallPass: true,
      });
      expect(Array.isArray(res.body.checks)).toBe(true);
      expect(res.body.checks).toHaveLength(4);
    });

    it('verifies bwrap mode end-to-end: --tmpfs /tmp precedes --tmpfs <workDirRoot> and --bind', async () => {
      const workDir = fs.mkdtempSync(path.join('/tmp', 'acf-w57-bwrap-'));
      tempDirs.push(workDir);
      const workDirRoot = path.resolve(workDir);
      const sampleWd = path.resolve(workDirRoot, '__sandbox_selftest_dryrun__');

      // Validate the exact argv sequence produced by buildTaskSandboxArgv for /tmp/<subdir>
      const validBwrapArgs = [
        '--die-with-parent',
        '--unshare-all',
        '--share-net',
        '--ro-bind',
        '/',
        '/',
        '--tmpfs',
        '/tmp',
        '--tmpfs',
        workDirRoot,
        '--bind',
        sampleWd,
        sampleWd,
        '--proc',
        '/proc',
        '--dev',
        '/dev',
        '--chdir',
        sampleWd,
        '--',
        '/bin/true',
        '--selftest',
      ];

      const app = buildApp({
        platform: 'linux',
        getWorkDir: () => workDir,
        getConfiguredSandboxMode: () => 'bwrap',
        probeBwrap: () => ({ available: true, version: 'bubblewrap 0.9.0' }),
        buildSandboxArgv: () => ({ cmd: '/usr/bin/bwrap', args: validBwrapArgs }),
      });

      const res = await request(app)
        .post('/api/sandbox/self-test')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({});

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        runtime: 'node',
        platform: 'linux',
        configuredMode: 'bwrap',
        bwrapAvailable: true,
        bwrapVersion: 'bubblewrap 0.9.0',
        workDirWritable: true,
        sampleArgvValid: true,
        envScrubbingVerified: true,
        overallPass: true,
      });
    });

    it('fails sampleArgvValid when --tmpfs <workDirRoot> precedes --tmpfs /tmp or --bind precedes --tmpfs', async () => {
      const workDir = fs.mkdtempSync(path.join('/tmp', 'acf-w57-order-'));
      tempDirs.push(workDir);
      const workDirRoot = path.resolve(workDir);
      const sampleWd = path.resolve(workDirRoot, '__sandbox_selftest_dryrun__');

      // Misordered: --tmpfs <workDirRoot> BEFORE --tmpfs /tmp (would shadow workDirRoot!)
      const wrongTmpOrder = validateBwrapSampleArgv(
        {
          cmd: '/usr/bin/bwrap',
          args: [
            '--die-with-parent',
            '--unshare-all',
            '--ro-bind',
            '/',
            '/',
            '--tmpfs',
            workDirRoot,
            '--tmpfs',
            '/tmp',
            '--bind',
            sampleWd,
            sampleWd,
            '--proc',
            '/proc',
            '--dev',
            '/dev',
            '--chdir',
            sampleWd,
            '--',
            '/bin/true',
          ],
        },
        workDirRoot,
        sampleWd,
        '/bin/true',
      );
      expect(wrongTmpOrder.valid).toBe(false);
      expect(wrongTmpOrder.detail).toContain('--tmpfs /tmp');

      // Misordered: --bind BEFORE --tmpfs
      const wrongBindOrder = validateBwrapSampleArgv(
        {
          cmd: '/usr/bin/bwrap',
          args: [
            '--die-with-parent',
            '--unshare-all',
            '--ro-bind',
            '/',
            '/',
            '--bind',
            sampleWd,
            sampleWd,
            '--tmpfs',
            '/tmp',
            '--tmpfs',
            workDirRoot,
            '--proc',
            '/proc',
            '--dev',
            '/dev',
            '--chdir',
            sampleWd,
            '--',
            '/bin/true',
          ],
        },
        workDirRoot,
        sampleWd,
        '/bin/true',
      );
      expect(wrongBindOrder.valid).toBe(false);

      // End-to-end route response reflects overallPass=false
      const app = buildApp({
        platform: 'linux',
        getWorkDir: () => workDir,
        getConfiguredSandboxMode: () => 'bwrap',
        probeBwrap: () => ({ available: true, version: 'bubblewrap 0.9.0' }),
        buildSandboxArgv: () => ({
          cmd: '/usr/bin/bwrap',
          args: [
            '--die-with-parent',
            '--unshare-all',
            '--ro-bind',
            '/',
            '/',
            '--tmpfs',
            workDirRoot,
            '--tmpfs',
            '/tmp',
            '--bind',
            sampleWd,
            sampleWd,
            '--proc',
            '/proc',
            '--dev',
            '/dev',
            '--chdir',
            sampleWd,
            '--',
            '/bin/true',
          ],
        }),
      });

      const res = await request(app)
        .post('/api/sandbox/self-test')
        .set('Authorization', 'Bearer test-executor-token-wave57')
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.sampleArgvValid).toBe(false);
      expect(res.body.overallPass).toBe(false);
    });

    it('fails closed in bwrap mode when bwrap is unavailable or platform is win32', async () => {
      const workDir = makeTempDir();

      const missingBwrap = runSandboxSelfTest({
        platform: 'linux',
        configuredMode: 'bwrap',
        workDir,
        probeBwrap: () => ({ available: false, version: null }),
      });
      expect(missingBwrap.bwrapAvailable).toBe(false);
      expect(missingBwrap.sampleArgvValid).toBe(false);
      expect(missingBwrap.overallPass).toBe(false);

      const win32Bwrap = runSandboxSelfTest({
        platform: 'win32',
        configuredMode: 'bwrap',
        workDir,
        probeBwrap: () => ({ available: true, version: 'ignored' }),
      });
      expect(win32Bwrap.bwrapAvailable).toBe(false);
      expect(win32Bwrap.sampleArgvValid).toBe(false);
      expect(win32Bwrap.overallPass).toBe(false);
    });

    it('fails overallPass when workDir is unwritable or is a symlink', async () => {
      const realDir = makeTempDir();
      const parentDir = makeTempDir();
      const linkPath = path.join(parentDir, 'symlink-workdir');
      fs.symlinkSync(realDir, linkPath);

      const symlinkResult = runSandboxSelfTest({
        platform: 'linux',
        configuredMode: 'none',
        workDir: linkPath,
      });
      expect(symlinkResult.workDirWritable).toBe(false);
      expect(symlinkResult.overallPass).toBe(false);

      const missingDirResult = runSandboxSelfTest({
        platform: 'linux',
        configuredMode: 'none',
        workDir: path.join(parentDir, 'does-not-exist'),
      });
      expect(missingDirResult.workDirWritable).toBe(false);
      expect(missingDirResult.overallPass).toBe(false);
    });

    it('verifies real buildChildEnv scrubs canary secrets without leaving env residue, and detects leaky env builders', () => {
      const beforeKeys = Object.keys(process.env).filter((k) =>
        k.startsWith('ACF_SANDBOX_SELFTEST_SECRET_'),
      );
      expect(beforeKeys).toEqual([]);

      const realCheck = verifyEnvScrubbing();
      expect(realCheck.verified).toBe(true);

      const afterKeys = Object.keys(process.env).filter((k) =>
        k.startsWith('ACF_SANDBOX_SELFTEST_SECRET_'),
      );
      expect(afterKeys).toEqual([]);

      // Simulated leaky child env builder -> must fail verification
      const leakyHostCheck = verifyEnvScrubbing(() => ({ ...process.env }));
      expect(leakyHostCheck.verified).toBe(false);

      const leakyExtraCheck = verifyEnvScrubbing((extra) => ({
        EXECUTOR_SHARED_TOKEN: extra?.EXECUTOR_SHARED_TOKEN,
      }));
      expect(leakyExtraCheck.verified).toBe(false);

      const workDir = makeTempDir();
      const report = runSandboxSelfTest({
        platform: 'linux',
        configuredMode: 'none',
        workDir,
        buildChildEnv: () => ({ ...process.env }),
      });
      expect(report.envScrubbingVerified).toBe(false);
      expect(report.overallPass).toBe(false);
    });

    it('validates real buildTaskSandboxArgv output when bwrap is mocked on PATH', () => {
      if (process.platform === 'win32') return;
      const childProcess = require('child_process') as typeof import('child_process');
      const spawnSpy = jest.spyOn(childProcess, 'spawnSync').mockReturnValue({
        status: 0,
        stdout: '/usr/bin/bwrap\n',
        stderr: '',
        pid: 1234,
        output: [null, '/usr/bin/bwrap\n', ''],
        signal: null,
      } as any);

      try {
        const tmpWorkDir = fs.mkdtempSync(path.join('/tmp', 'acf-w57-real-'));
        tempDirs.push(tmpWorkDir);
        process.env.WORK_DIR = tmpWorkDir;
        config.taskSandbox = 'bwrap';
        __resetBwrapPathCacheForTest();

        const workDirRoot = path.resolve(tmpWorkDir);
        const sampleWd = path.resolve(workDirRoot, '__sandbox_selftest_dryrun__');
        const realArgv = buildTaskSandboxArgv('/bin/true', ['--selftest'], sampleWd, {
          env: {},
        });
        const check = validateBwrapSampleArgv(realArgv, workDirRoot, sampleWd, '/bin/true');
        expect(check.valid).toBe(true);

        const report = runSandboxSelfTest({
          platform: 'linux',
          configuredMode: 'bwrap',
          workDir: tmpWorkDir,
          probeBwrap: () => ({ available: true, version: 'bubblewrap 0.9.0' }),
        });
        expect(report.sampleArgvValid).toBe(true);
        expect(report.overallPass).toBe(true);
      } finally {
        spawnSpy.mockRestore();
      }
    });

    it('rejects non-object request body with 400 and unsupported configuredMode with overallPass=false', async () => {
      const workDir = makeTempDir();
      const app = buildApp({
        platform: 'linux',
        getWorkDir: () => workDir,
        getConfiguredSandboxMode: () => 'docker',
      });
      const auth = { Authorization: 'Bearer test-executor-token-wave57' };

      const badRes = await request(app)
        .post('/api/sandbox/self-test')
        .set(auth)
        .send(['not-an-object']);
      expect(badRes.status).toBe(400);

      const unsupportedRes = await request(app)
        .post('/api/sandbox/self-test')
        .set(auth)
        .send({});
      expect(unsupportedRes.status).toBe(200);
      expect(unsupportedRes.body.configuredMode).toBe('docker');
      expect(unsupportedRes.body.sampleArgvValid).toBe(false);
      expect(unsupportedRes.body.overallPass).toBe(false);
    });
  });
});
