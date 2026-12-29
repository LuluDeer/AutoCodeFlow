import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { getQueueToken } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import axios from "axios";
import { Queue } from "bullmq";
import Redis from "ioredis";
import { DataSource } from "typeorm";
import { EVENT_SCHEMA_VERSION } from "../../../common/events/domain-events";
import { SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import { RedisLockService } from "../../../common/services/redis-lock.service";
import * as safeHttp from "../../../common/utils/safe-http.util";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { AiService } from "../../ai/ai.service";
import { Application } from "../../application/entities/application.entity";
import { SystemConfigService } from "../../config/config.service";
import { ExecutorMetricsHistory } from "../../executor/entities/executor-metrics-history.entity";
import { Executor } from "../../executor/entities/executor.entity";
import { ExecutorPullService } from "../../executor/executor-pull.service";
import { ExecutorService } from "../../executor/executor.service";
import { PROTOCOL_CONTROL_PLANE_MIN } from "../../executor/protocol-compat.util";
import { NotificationService } from "../../notification/notification.service";
import { Project } from "../../project/project.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../entities/task-execution.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { BlockStrategy, Task, TaskTriggerType } from "../entities/task.entity";
import { TaskService } from "../task.service";

// From apps/admin-api, with both image tags already cached locally:
// node --experimental-vm-modules ./node_modules/jest/bin/jest.js --runInBand --forceExit=false \
//   --runTestsByPath src/modules/task/__tests__/block-strategy-gate-pull-delivery-real-stack.spec.ts
// Ordinary sweeps never start or inspect Docker. An explicit run fails if any prerequisite is absent.
const explicitPath =
  process.argv.includes("--runTestsByPath") &&
  process.argv.some((arg) => resolve(arg) === __filename);
const describeRealStack = explicitPath ? describe : describe.skip;
const exec = promisify(execFile);
const dockerEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
const idPattern = /^[a-f0-9]{64}$/;
const fixtureLabel = "io.autocodeflow.fixture";

async function docker(args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const { stdout } = await exec("docker", args, {
    encoding: "utf8",
    timeout: 5_000,
    env: { ...dockerEnv, ...extraEnv },
  });
  return stdout.trim();
}

async function localDockerHost() {
  const host = await docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]).catch(() => {
    throw new Error("The real-stack suite requires a local Docker CLI/context");
  });
  if (!host.startsWith("unix:///")) {
    throw new Error(
      "The real-stack suite requires a Unix-socket Docker context",
    );
  }
  return host;
}

type Container = { name: string; id?: string };

async function startContainer(
  host: string,
  container: Container,
  imageRef: string,
  innerPort: number,
  options: string[],
  command: string[],
  env?: NodeJS.ProcessEnv,
) {
  const image = await docker([
    "--host",
    host,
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
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Invalid image ID");
  const id = await docker(
    [
      "--host",
      host,
      "container",
      "create",
      "--pull",
      "never",
      "--name",
      container.name,
      "--label",
      `${fixtureLabel}=${container.name}`,
      "--publish",
      `127.0.0.1::${innerPort}`,
      ...options,
      image,
      ...command,
    ],
    env,
  ).catch(() => {
    // A child_process error can include argv; Redis uses an ephemeral password.
    throw new Error(`Could not create private ${imageRef} container`);
  });
  if (!idPattern.test(id)) throw new Error("Invalid fixture container ID");
  container.id = id;
  await docker(["--host", host, "container", "start", id]);
  const mapping = await docker([
    "--host",
    host,
    "port",
    id,
    `${innerPort}/tcp`,
  ]);
  const port = Number(/^127\.0\.0\.1:([0-9]+)$/.exec(mapping)?.[1]);
  if (
    !Number.isInteger(port) ||
    port <= 1024 ||
    port > 65535 ||
    port === 5432 ||
    port === 6379
  ) {
    throw new Error(`Unexpected private ${imageRef} port mapping`);
  }
  return { id, port };
}

async function removeContainer(host: string, container: Container) {
  // If create failed before returning the ID, remove by name only after proving ownership.
  const id =
    container.id ??
    (await docker([
      "--host",
      host,
      "container",
      "inspect",
      "--format",
      `{{.Id}} {{index .Config.Labels "${fixtureLabel}"}}`,
      container.name,
    ]).then(
      (result) => {
        const [id, owner] = result.split(" ");
        if (!idPattern.test(id) || owner !== container.name) {
          throw new Error(
            `Refusing to remove a container not owned by ${container.name}`,
          );
        }
        return id;
      },
      (err: { stderr?: string }) => {
        if (/no such (container|object):/i.test(err.stderr ?? "")) return;
        throw err;
      },
    ));
  if (id) await docker(["--host", host, "container", "rm", "-f", "-v", id]);
}

async function ready<T>(name: string, check: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      return await check();
    } catch {
      if (Date.now() >= deadline) throw new Error(`Private ${name} not ready`);
      await delay(200);
    }
  }
}

function redisRunId(info: string) {
  const id = /^run_id:([a-f0-9]{40})\r?$/m.exec(info)?.[1];
  if (!id || !/^redis_version:7\./m.test(info)) {
    throw new Error("Could not identify the disposable Redis 7 instance");
  }
  return id;
}

async function drain(...operations: Array<Promise<unknown> | undefined>) {
  const results = await Promise.allSettled(operations);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (errors.length) throw new AggregateError(errors, "Fixture cleanup failed");
}

describeRealStack(
  "COVER_EARLY pull delivery on private PostgreSQL and Redis",
  () => {
    const run = `acf-cover-pull-${randomUUID()}`;
    const pgContainer = { name: `${run}-pg` };
    const redisContainer = { name: `${run}-redis` };
    let host: string | undefined;
    let ds: DataSource;
    let redis: Redis;
    let taskQueue: Queue<{ executionId: string }>;
    let nest: TestingModule;
    let taskService: TaskService;
    let executorService: ExecutorService;
    let pullService: ExecutorPullService;

    beforeAll(async () => {
      host = await localDockerHost();
      const db = "acf_cover_pull";
      const pgPassword = randomUUID();
      const redisPassword = randomUUID();
      const pg = await startContainer(
        host,
        pgContainer,
        "postgres:16-alpine",
        5432,
        [
          "--env",
          `POSTGRES_USER=${db}`,
          "--env",
          "POSTGRES_PASSWORD",
          "--env",
          `POSTGRES_DB=${db}`,
        ],
        ["-c", `cluster_name=${run}`],
        { POSTGRES_PASSWORD: pgPassword },
      );
      const redisPort = await startContainer(
        host,
        redisContainer,
        "redis:7-alpine",
        6379,
        [],
        [
          "redis-server",
          "--requirepass",
          redisPassword,
          "--save",
          "",
          "--appendonly",
          "no",
        ],
      );
      await ready("PostgreSQL", () =>
        docker([
          "--host",
          host!,
          "exec",
          pg.id,
          "pg_isready",
          "-q",
          "-h",
          "127.0.0.1",
          "-U",
          db,
          "-d",
          db,
        ]),
      );
      const expectedRedisId = await ready("Redis", async () =>
        redisRunId(
          await docker(
            [
              "--host",
              host!,
              "exec",
              "--env",
              "REDISCLI_AUTH",
              redisPort.id,
              "redis-cli",
              "--raw",
              "INFO",
              "server",
            ],
            { REDISCLI_AUTH: redisPassword },
          ),
        ),
      );

      // Prove both mapped listeners belong to these containers before any schema/key writes.
      const connection = {
        host: "127.0.0.1",
        port: redisPort.port,
        password: redisPassword,
        db: 0,
      };
      redis = new Redis({
        ...connection,
        lazyConnect: true,
        enableOfflineQueue: false,
        connectTimeout: 3_000,
        commandTimeout: 3_000,
        retryStrategy: () => null,
      });
      await redis.connect();
      expect(await redis.ping()).toBe("PONG");
      expect(redisRunId(await redis.info("server"))).toBe(expectedRedisId);

      const repositories = [
        Task,
        TaskExecution,
        Executor,
        ExecutorMetricsHistory,
        ExecutionLogLine,
        TaskVersion,
        Project,
      ];
      ds = new DataSource({
        type: "postgres",
        host: "127.0.0.1",
        port: pg.port,
        username: db,
        password: pgPassword,
        database: db,
        ssl: false,
        synchronize: false,
        installExtensions: false,
        uuidExtension: "pgcrypto",
        entities: [Application, ...repositories],
        extra: {
          max: 4,
          connectionTimeoutMillis: 3_000,
          statement_timeout: 3_000,
        },
      });
      await ds.initialize();
      const [identity] = await ds.query(
        "SELECT current_database() AS db, current_setting('cluster_name') AS cluster, version()",
      );
      expect(identity).toEqual({
        db,
        cluster: run,
        version: expect.stringMatching(/^PostgreSQL 16\./),
      });
      await ds.synchronize();

      taskQueue = new Queue("task-queue", {
        connection: {
          ...connection,
          connectTimeout: 3_000,
          retryStrategy: () => null,
        },
        prefix: run,
      }); // no worker
      await taskQueue.waitUntilReady();
      // No ConfigModule/AppModule and no ConfigService process.env fallback.
      const fixtureConfig: Record<string, unknown> = {
        "redis.host": connection.host,
        "redis.port": connection.port,
        "redis.password": connection.password,
        "redis.db": connection.db,
        "executor.preferDeployedExecutor": false,
      };
      nest = await Test.createTestingModule({
        providers: [
          TaskService,
          ExecutorService,
          ExecutorPullService,
          RedisLockService,
          {
            provide: ConfigService,
            useValue: {
              get: (key: string, fallback?: unknown) =>
                fixtureConfig[key] ?? fallback,
            },
          },
          { provide: DataSource, useValue: ds },
          ...repositories.map((entity) => ({
            provide: getRepositoryToken(entity),
            useValue: ds.getRepository(entity),
          })),
          { provide: getQueueToken("task-queue"), useValue: taskQueue },
          {
            provide: SecretsCryptoService,
            useValue: { maskForResponse: () => null },
          },
          {
            provide: SystemConfigService,
            useValue: { findOne: async () => null },
          },
          { provide: SchedulerService, useValue: {} },
          { provide: NotificationService, useValue: {} },
          { provide: AiService, useValue: {} },
          { provide: AiAnalysisService, useValue: {} },
        ],
      }).compile();
      await nest.init();
      taskService = nest.get(TaskService);
      executorService = nest.get(ExecutorService);
      pullService = nest.get(ExecutorPullService);
    }, 60_000);

    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
      try {
        try {
          await nest?.close();
        } finally {
          await drain(
            taskQueue?.close(),
            ds?.isInitialized ? ds.destroy() : undefined,
          );
        }
      } finally {
        redis?.disconnect();
        if (host)
          await drain(
            removeContainer(host, pgContainer),
            removeContainer(host, redisContainer),
          );
      }
    }, 30_000);

    function forbidPush() {
      const failure = new Error(
        "Unexpected outbound HTTP fallback in the pull-delivery fixture",
      );
      // Block at push entry, before DNS, and at the HTTP call itself. The service swallows
      // push errors (best effort), so each test checks all three tripwires explicitly.
      const sharedToken = jest
        .spyOn(executorService, "getSharedToken")
        .mockRejectedValue(failure);
      const pin = jest
        .spyOn(safeHttp, "assertAndPinExecutorUrl")
        .mockRejectedValue(failure);
      const post = jest.spyOn(axios, "post").mockRejectedValue(failure);
      return () => {
        expect(sharedToken).not.toHaveBeenCalled();
        expect(pin).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
      };
    }

    async function executor(address: string, runningTaskCount: number) {
      const row = { id: randomUUID(), address };
      await ds.getRepository(Executor).insert({
        ...row,
        appName: "cover-pull-fixture",
        deviceFingerprint: randomBytes(32).toString("hex"),
        dispatchMode: "pull",
        runningTaskCount,
        protocolVersion: PROTOCOL_CONTROL_PLANE_MIN,
      });
      return row;
    }

    async function coveringTask() {
      const row = { id: randomUUID(), name: `cover-${randomUUID()}` };
      await ds.getRepository(Task).insert({
        ...row,
        triggerType: TaskTriggerType.MANUAL,
        blockStrategy: BlockStrategy.COVER_EARLY,
        executorId: null,
        applicationId: null,
      });
      return row;
    }

    async function running(
      task: { id: string; name: string },
      owner: { id: string; address: string },
      params: { fixture: string },
    ) {
      const id = randomUUID();
      const repository = ds.getRepository(TaskExecution);
      await repository.save(
        repository.create({
          id,
          taskId: task.id,
          taskName: task.name,
          executorId: owner.id,
          executorAddress: owner.address,
          startTime: new Date(),
          status: ExecutionStatus.RUNNING,
          params,
        }),
      );
      return id;
    }

    const pull = (id: string) =>
      pullService.pullWork(id, 0, { wantTask: false, wantCommands: true });
    const depth = (keySuffix: string) => redis.llen(`acf:cmd:${keySuffix}`);
    const execution = (id: string) =>
      ds.getRepository(TaskExecution).findOneByOrFail({ id });
    const slots = async (id: string) =>
      (await ds.getRepository(Executor).findOneByOrFail({ id }))
        .runningTaskCount;

    async function expectKill(
      id: string,
      executionId: string,
      triggeredAt: number,
    ) {
      const work = await pull(id);
      expect(work.task).toBeNull();
      expect(work.commands).toEqual([
        {
          type: "kill-execution",
          payload: { executionId },
          commandId: expect.stringMatching(
            /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
          ),
          schemaVersion: EVENT_SCHEMA_VERSION,
          issuedAt: expect.any(Number),
        },
      ]);
      const { commandId, issuedAt } = work.commands[0] as {
        commandId: string;
        issuedAt: number;
      };
      expect(issuedAt).toBeGreaterThanOrEqual(triggeredAt);
      expect(issuedAt).toBeLessThanOrEqual(Date.now());
      expect(await pullService.getCommandMeta(commandId)).toEqual({
        type: "kill-execution",
        executorId: id,
        appId: null,
        deploymentId: null,
      });
      expect(await depth(id)).toBe(0);
      expect(await pull(id)).toEqual({ task: null, commands: [] });
    }

    async function expectCovered(
      id: string,
      executorId: string,
      address: string,
    ) {
      expect(await execution(id)).toMatchObject({
        status: ExecutionStatus.CANCELLED,
        executorId,
        executorAddress: address,
        errorMessage: "Task was covered by new trigger",
        endTime: expect.any(Date),
      });
    }

    async function expectReplacement(
      id: string,
      taskId: string,
      params: Record<string, unknown>,
    ) {
      expect(await execution(id)).toMatchObject({
        taskId,
        status: ExecutionStatus.PENDING,
        params,
      });
      // TaskService supplies a BullMQ priority, so an unconsumed job can be prioritized.
      const jobs = await taskQueue.getJobs(["wait", "prioritized"]);
      expect(
        jobs
          .filter((job) => job.data.executionId === id)
          .map((job) => ({ name: job.name, data: job.data })),
      ).toEqual([{ name: "execute", data: { executionId: id } }]);
    }

    it("routes only to the covered executor ID, even when the address is ambiguous", async () => {
      const noPush = forbidPush();
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      const address = "shared-executor.invalid:9010";
      const sibling = await executor(address, 7);
      const owner = await executor(address, 3);
      const task = await coveringTask();
      const params = { fixture: "owner" };
      const oldId = await running(task, owner, params);
      const siblingId = await running(task, sibling, { fixture: "sibling" });

      await executorService.notifyExecutorKill(oldId, address, null);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("executor-address-ambiguous"),
      );
      expect(
        await Promise.all([depth(owner.id), depth(sibling.id), depth(address)]),
      ).toEqual([0, 0, 0]);
      expect(await pull(sibling.id)).toEqual({ task: null, commands: [] });
      expect(await pull(owner.id)).toEqual({ task: null, commands: [] });
      noPush();

      const triggeredAt = Date.now();
      const replacement = await taskService.trigger(task.id, { params });

      await expectCovered(oldId, owner.id, address);
      expect(await execution(siblingId)).toMatchObject({
        status: ExecutionStatus.RUNNING,
        endTime: null,
      });
      expect(await slots(owner.id)).toBe(3);
      expect(await slots(sibling.id)).toBe(7);
      // The production address-only slot UPDATE fails closed on PG's multi-row scalar subquery.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `Failed to release executor slot for ${address}`,
        ),
      );
      expect(await pull(sibling.id)).toEqual({ task: null, commands: [] });
      expect(await depth(owner.id)).toBe(1);
      expect(await depth(address)).toBe(0);
      await expectKill(owner.id, oldId, triggeredAt);
      await expectReplacement(replacement.id, task.id, params);
      noPush();
    }, 20_000);

    it("decrements a uniquely addressed executor's actual PG slot exactly once", async () => {
      const noPush = forbidPush();
      const owner = await executor("unique-executor.invalid:9010", 3);
      const task = await coveringTask();
      const params = { fixture: "unique" };
      const oldId = await running(task, owner, params);

      const triggeredAt = Date.now();
      const replacement = await taskService.trigger(task.id, { params });

      await expectCovered(oldId, owner.id, owner.address);
      expect(await slots(owner.id)).toBe(2);
      await expectKill(owner.id, oldId, triggeredAt);
      await expectReplacement(replacement.id, task.id, params);
      noPush();
    }, 20_000);
    // Service-level integration only: no HTTP endpoint, machine auth, or executor process.
  },
);
