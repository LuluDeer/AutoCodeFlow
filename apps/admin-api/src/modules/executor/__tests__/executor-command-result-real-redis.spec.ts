import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import Redis from "ioredis";
import { SystemConfigService } from "../../config/config.service";
import { ExecutorCommandResultDto } from "../dto/executor-command-result.dto";
import { Executor } from "../entities/executor.entity";
import { ExecutorPullService } from "../executor-pull.service";
import { ExecutorController } from "../executor.controller";
import { ExecutorService } from "../executor.service";

// From apps/admin-api, with redis:7-alpine cached on a local Unix-socket Docker daemon:
// node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand --forceExit=false \
//   --runTestsByPath src/modules/executor/__tests__/executor-command-result-real-redis.spec.ts
// Ordinary sweeps do not inspect Docker. An explicit run fails on missing prerequisites.
const explicitPath =
  process.argv.includes("--runTestsByPath") &&
  process.argv.some((arg) => resolve(arg) === __filename);
const describeRealRedis = explicitPath ? describe : describe.skip;
const exec = promisify(execFile);
const imageRef = "redis:7-alpine";
const fixtureLabel = "io.autocodeflow.fixture";
const idPattern = /^[a-f0-9]{64}$/;

async function docker(args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const { stdout } = await exec("docker", args, {
    encoding: "utf8",
    timeout: 5_000,
    killSignal: "SIGKILL",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv },
  });
  return stdout.trim();
}

function redisRunId(info: string) {
  const id = /^run_id:([a-f0-9]{40})\r?$/m.exec(info)?.[1];
  if (!id || !/^redis_version:7\./m.test(info)) {
    throw new Error("Could not identify the private Redis 7 instance");
  }
  return id;
}

class PrivateRedis {
  private readonly name = `acf-cmdres-${randomUUID()}`;
  private host?: string;
  private image?: string;
  private id?: string;
  client?: Redis;

  async start() {
    const host = await docker([
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ]).catch(() => {
      throw new Error(
        "Command-result integration requires local Docker CLI/context",
      );
    });
    if (!host.startsWith("unix:///")) {
      throw new Error(
        "Command-result integration requires a Unix-socket Docker context",
      );
    }
    const run = (args: string[], env?: NodeJS.ProcessEnv) =>
      docker(["--host", host, ...args], env);
    const image = await run([
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      imageRef,
    ]).catch(() => {
      throw new Error(
        `A running local Docker daemon with cached ${imageRef} is required (no image pull)`,
      );
    });
    if (!/^sha256:[a-f0-9]{64}$/.test(image))
      throw new Error("Invalid Redis image ID");

    const password = randomUUID();
    this.host = host; // From here on, teardown may inspect the random fixture name.
    this.image = image;
    const id = await run([
      "container",
      "create",
      "--pull",
      "never",
      "--name",
      this.name,
      "--label",
      `${fixtureLabel}=${this.name}`,
      "--publish",
      "127.0.0.1::6379",
      image,
      "redis-server",
      "--requirepass",
      password,
      "--save",
      "",
      "--appendonly",
      "no",
    ]).catch(() => {
      // Do not surface child_process errors that include the test password in argv.
      throw new Error("Could not create the private Redis container");
    });
    if (!idPattern.test(id)) throw new Error("Invalid Redis container ID");
    this.id = id;
    await this.ownedId(host);
    await run(["container", "start", id]);
    const mapping = await run(["container", "port", id, "6379/tcp"]);
    const port = Number(/^127\.0\.0\.1:([0-9]+)$/.exec(mapping)?.[1]);
    if (
      !Number.isInteger(port) ||
      port <= 1024 ||
      port > 65535 ||
      port === 6379
    ) {
      throw new Error("Unexpected private Redis port mapping");
    }

    const deadline = Date.now() + 10_000;
    let expectedId: string;
    for (;;) {
      try {
        expectedId = redisRunId(
          await run(
            [
              "exec",
              "--env",
              "REDISCLI_AUTH",
              id,
              "redis-cli",
              "--raw",
              "INFO",
              "server",
            ],
            { REDISCLI_AUTH: password },
          ),
        );
        break;
      } catch {
        if (Date.now() >= deadline)
          throw new Error("Private Redis did not become ready");
        await delay(200);
      }
    }

    const connection = { host: "127.0.0.1", port, password, db: 0 };
    this.client = new Redis({
      ...connection,
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 3_000,
      commandTimeout: 3_000,
      retryStrategy: () => null,
    });
    await this.client.connect();
    // Verify the mapped listener belongs to our container before production can write keys.
    expect(redisRunId(await this.client.info("server"))).toBe(expectedId);
    return connection;
  }

  async close() {
    this.client?.disconnect();
    const { host } = this;
    if (!host) return;
    // If create timed out, a container may exist even though it did not return an ID.
    const id = await this.ownedId(host, true);
    if (id) await docker(["--host", host, "container", "rm", "-f", "-v", id]);
  }

  private async ownedId(host: string, allowMissing = false) {
    const identity = await docker([
      "--host",
      host,
      "container",
      "inspect",
      "--format",
      `{{.Id}} {{.Name}} {{index .Config.Labels "${fixtureLabel}"}} {{.Image}}`,
      this.name,
    ]).catch((err: { stderr?: string }) => {
      if (allowMissing && /no such (container|object):/i.test(err.stderr ?? ""))
        return undefined;
      throw err;
    });
    if (identity === undefined) return;
    const [id, name, owner, image] = identity.split(" ");
    if (
      !idPattern.test(id) ||
      name !== `/${this.name}` ||
      owner !== this.name ||
      image !== this.image ||
      (this.id && id !== this.id)
    ) {
      throw new Error(`Unexpected ownership for Redis fixture ${this.name}`);
    }
    return id;
  }
}

type ResultInput = Pick<
  ExecutorCommandResultDto,
  "ok" | "status" | "error" | "durationMs"
>;

describeRealRedis("Executor command-result on private Redis", () => {
  const fixture = new PrivateRedis();
  const address = "http://same-address.invalid:9100";
  const makeActor = (role: string) => ({
    token: `cmdres-test-${role}`,
    executor: Object.assign(new Executor(), {
      id: randomUUID(),
      address,
      deviceFingerprint: randomBytes(32).toString("hex"),
    }),
  });
  const owner = makeActor("owner");
  const sibling = makeActor("sibling");
  let nest: TestingModule | undefined;

  beforeAll(async () => {
    const connection = await fixture.start();
    const fixtureConfig: Record<string, unknown> = {
      "redis.host": connection.host,
      "redis.port": connection.port,
      "redis.password": connection.password,
      "redis.db": connection.db,
    };
    // Controlled identity stub only. Direct controller calls do not cover real machine
    // authentication, HTTP guards/DTO validation, or deployment/PG side effects.
    const authenticateMachineRequest: ExecutorService["authenticateMachineRequest"] =
      async (presentedAddress, token, opts) => {
        const actor = [owner, sibling].find(
          ({ token: expected, executor }) =>
            presentedAddress === executor.address &&
            token === expected &&
            opts?.deviceFingerprint === executor.deviceFingerprint,
        );
        return actor
          ? {
              ok: true,
              executor: actor.executor,
              via: "per-executor",
              resolvedBy: "fingerprint",
            }
          : { ok: false, executor: null, via: "none", resolvedBy: "none" };
      };
    nest = await Test.createTestingModule({
      providers: [
        ExecutorPullService,
        { provide: ExecutorService, useValue: { authenticateMachineRequest } },
        { provide: SystemConfigService, useValue: {} },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) =>
              fixtureConfig[key] ?? fallback,
          },
        },
        // Build the real controller without registering HTTP routes or their guards.
        {
          provide: ExecutorController,
          inject: [
            ExecutorService,
            ConfigService,
            SystemConfigService,
            ExecutorPullService,
          ],
          useFactory: (
            service: ExecutorService,
            config: ConfigService,
            systemConfig: SystemConfigService,
            pull: ExecutorPullService,
          ) => new ExecutorController(service, config, systemConfig, pull),
        },
      ],
    }).compile();
    await nest.init();
  }, 60_000);

  afterAll(async () => {
    try {
      await nest?.close();
    } finally {
      await fixture.close();
    }
  }, 30_000);

  it("rejects a same-address sibling and replaces the expiring result only for the owner", async () => {
    const redis = fixture.client!;
    const controller = nest!.get(ExecutorController);
    const pull = nest!.get(ExecutorPullService);
    const type = "kill-execution";
    const commandId = await pull.enqueueCommand(owner.executor.id, type, {
      executionId: randomUUID(),
    });
    const meta = {
      type,
      executorId: owner.executor.id,
      deploymentId: null,
      appId: null,
    };
    expect(await pull.getCommandMeta(commandId)).toEqual(meta);
    expect(JSON.parse((await redis.get(`acf:cmdmeta:${commandId}`))!)).toEqual(
      meta,
    );

    const key = `acf:cmdres:${commandId}`;
    const common = { commandId, type, address };
    const report = (actor: typeof owner, result: ResultInput) =>
      controller.reportCommandResult(
        {
          ...common,
          ...result,
          deviceFingerprint: actor.executor.deviceFingerprint,
        },
        `Bearer ${actor.token}`,
      );
    const rejectSibling = async () => {
      await expect(
        report(sibling, {
          ok: false,
          status: 501,
          error: "sibling",
          durationMs: 99,
        }),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_COMMAND_RESULT_NOT_OWNED",
        params: { commandId },
      });
    };
    const expectOwnerResult = async (result: ResultInput) => {
      const before = Date.now();
      await expect(report(owner, result)).resolves.toEqual({ ok: true });
      const after = Date.now();
      const raw = await redis.get(key);
      expect(raw).not.toBeNull();
      const stored = JSON.parse(raw!) as { reportedAt: string };
      expect(stored).toEqual({
        ...common,
        ...result,
        error: result.error ?? null,
        reportedAt: expect.any(String),
      });
      const reportedAt = Date.parse(stored.reportedAt);
      expect(reportedAt).toBeGreaterThanOrEqual(before);
      expect(reportedAt).toBeLessThanOrEqual(after);
      expect(stored.reportedAt).toBe(new Date(reportedAt).toISOString());
      expect(await pull.getCommandResult(commandId)).toEqual(stored);
      const ttl = await redis.pttl(key);
      expect(ttl).toBeGreaterThan(590_000); // Allow time spent on the reads above.
      expect(ttl).toBeLessThanOrEqual(600_000);
      return raw;
    };

    await rejectSibling();
    expect(await redis.get(key)).toBeNull();
    expect(await redis.pttl(key)).toBe(-2);
    expect(await pull.getCommandResult(commandId)).toBeNull();

    const first = await expectOwnerResult({
      ok: true,
      status: 200,
      durationMs: 31,
    });
    // Simulate an aged result by shortening only this disposable key's TTL, without sleeping.
    expect(await redis.pexpire(key, 120_000)).toBe(1);
    const expiry = await redis.pexpiretime(key);
    await rejectSibling();
    expect(await redis.get(key)).toBe(first);
    expect(await redis.pexpiretime(key)).toBe(expiry);

    // Same command ID, deliberately different result: last write wins and restores the TTL.
    await expectOwnerResult({
      ok: false,
      status: 500,
      error: "owner retry failed",
      durationMs: 48,
    });
    expect(await redis.keys("acf:cmdres:*")).toEqual([key]);
  }, 30_000);
});
