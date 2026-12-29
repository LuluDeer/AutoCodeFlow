import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "js-yaml";
import { DataSource, In, QueryRunner } from "typeorm";
import { Application } from "../../application/entities/application.entity";
import { Executor } from "../../executor/entities/executor.entity";
import { Project } from "../../project/project.entity";
import {
  applyBlockStrategyGate,
  releaseExecutorSlotByAddress,
} from "../block-strategy-gate";
import {
  ExecutionStatus,
  TaskExecution,
} from "../entities/task-execution.entity";
import { BlockStrategy, Task, TaskTriggerType } from "../entities/task.entity";

// Run with: cd apps/admin-api && npm test -- --runInBand --runTestsByPath \
//   src/modules/task/__tests__/block-strategy-gate-real-pg.spec.ts
// CI preloads one of its pinned service images. Locally, cache postgres:16-alpine.
// Never use DB_* or the CI service port: this suite creates its own database.
const ciJob =
  process.env.GITHUB_ACTIONS === "true" &&
  ["admin-api-test", "admin-api-coverage"].includes(
    process.env.GITHUB_JOB ?? "",
  )
    ? process.env.GITHUB_JOB
    : undefined;
const explicitPath =
  process.argv.includes("--runTestsByPath") &&
  process.argv.some((arg) => resolve(arg) === __filename);

function imageRefs(job: string | undefined): string[] {
  if (!job) return ["postgres:16-alpine"];
  const workflow = load(
    readFileSync(
      resolve(__dirname, "../../../../../../.github/workflows/ci.yml"),
      "utf8",
    ),
  ) as {
    jobs?: Record<string, { services?: { postgres?: { image?: string } } }>;
  };
  const image = workflow.jobs?.[job]?.services?.postgres?.image?.match(
    /\/library\/postgres:16-alpine@sha256:[a-f0-9]{64}$/,
  )?.[0];
  if (!image) {
    throw new Error(
      `Cannot identify the pinned PostgreSQL service image for ${job}`,
    );
  }
  return [`docker.io${image}`, `public.ecr.aws/docker${image}`];
}
const dockerEnv = { ...process.env };
delete dockerEnv.DOCKER_HOST;
delete dockerEnv.DOCKER_CONTEXT;
const probe = (args: string[], env = dockerEnv) =>
  spawnSync("docker", args, { encoding: "utf8", timeout: 5_000, env });

function unavailable(reason: string): { reason: string } {
  // Hosted CI uses a local Docker daemon with a preloaded PG image: absence is red.
  if (ciJob) throw new Error(reason);
  return { reason };
}

function discoverDocker():
  { host: string; image: string } | { reason: string } {
  if (!ciJob && !explicitPath) {
    return {
      reason:
        "run this spec explicitly with --runTestsByPath and its full path from apps/admin-api",
    };
  }
  const context = probe(
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    process.env,
  );
  if ((context.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return unavailable("Docker CLI not installed");
  }
  if (context.error || context.status !== 0) {
    throw context.error ?? new Error(context.stderr);
  }
  const host = context.stdout.trim();
  // A remote Docker daemon's published port would not belong to our loopback.
  if (!host.startsWith("unix:///")) {
    return unavailable("a local Unix-socket Docker context is required");
  }
  const server = probe([
    "--host",
    host,
    "version",
    "--format",
    "{{.Server.Version}}",
  ]);
  if (server.error || server.status !== 0) {
    if (
      !server.error &&
      /cannot connect to the Docker daemon|failed to connect to the docker API/i.test(
        server.stderr,
      )
    ) {
      return unavailable("local Docker daemon is not running");
    }
    throw server.error ?? new Error(server.stderr);
  }
  for (const ref of imageRefs(ciJob)) {
    const result = probe([
      "--host",
      host,
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      ref,
    ]);
    if (
      result.status === 0 &&
      /^sha256:[a-f0-9]{64}$/.test(result.stdout.trim())
    ) {
      return { host, image: result.stdout.trim() };
    }
    if (result.error || !/no such image/i.test(result.stderr)) {
      throw (
        result.error ??
        new Error(`Cannot resolve local image ${ref}: ${result.stderr}`)
      );
    }
  }
  return unavailable(
    ciJob
      ? `no cached pinned PostgreSQL service image for ${ciJob}`
      : "no cached postgres:16-alpine image (docker pull postgres:16-alpine)",
  );
}

const docker = discoverDocker();
if (explicitPath && "reason" in docker) {
  process.stderr.write(
    `Skipping COVER_EARLY real-PG suite: ${docker.reason}\n`,
  );
}
const describeWithPg = "reason" in docker ? describe.skip : describe;
const suite = "COVER_EARLY on PostgreSQL with two TypeORM connections";
const dbName = "acf_cover_gate";
const dbUser = "acf_cover_gate";
const exec = promisify(execFile);

async function dockerCommand(args: string[], password?: string) {
  if ("reason" in docker) throw new Error(docker.reason);
  return exec("docker", ["--host", docker.host, ...args], {
    encoding: "utf8",
    timeout: 5_000,
    env: password ? { ...dockerEnv, POSTGRES_PASSWORD: password } : dockerEnv,
  });
}

async function removeOwnContainer(
  name: string,
  createdId?: string,
): Promise<void> {
  if (createdId) {
    await dockerCommand(["container", "rm", "-f", "-v", createdId]);
    return;
  }
  // A create failure can occur before the ID is returned to us.
  const inspected = await dockerCommand([
    "container",
    "inspect",
    "--format",
    '{{.Id}} {{index .Config.Labels "io.autocodeflow.fixture"}}',
    name,
  ]).catch((error: { stderr?: string }) => {
    if (/no such (container|object):/i.test(error.stderr ?? "")) return null;
    throw error;
  });
  if (!inspected) return;
  const [id, fixture] = inspected.stdout.trim().split(" ");
  if (!/^[a-f0-9]{64}$/.test(id) || fixture !== name) {
    throw new Error(
      `Refusing to remove container not owned by this fixture: ${name}`,
    );
  }
  await dockerCommand(["container", "rm", "-f", "-v", id]);
}

async function drain(...operations: Array<Promise<unknown> | undefined>) {
  const results = await Promise.allSettled(operations);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}

const { WAITING, RUNNING, SUCCESS, CANCELLED } = ExecutionStatus;
const oldAddress = "old-executor.invalid:9010";
const newAddress = "new-executor.invalid:9020";
const oldId = randomUUID();
const newId = randomUUID();
const oldOwner = { executorAddress: oldAddress, executorId: oldId };
const newOwner = { executorAddress: newAddress, executorId: newId };
const finishedAt = new Date("2026-01-01T00:00:00.000Z");
const params = { job: "same", nested: { z: false, a: 1 } };
const incoming = { nested: { a: 1, z: false }, job: "same" };

describeWithPg(
  "reason" in docker ? `${suite} (skipped: ${docker.reason})` : suite,
  () => {
    let name: string | undefined;
    let createdId: string | undefined;
    let ds: DataSource | undefined;
    let cover: QueryRunner;
    let contender: QueryRunner;

    beforeAll(async () => {
      if ("reason" in docker) throw new Error(docker.reason);
      name = `acf-cover-gate-${randomUUID()}`;
      const password = randomUUID();
      const { stdout } = await dockerCommand(
        [
          "container",
          "create",
          "--pull",
          "never",
          "--name",
          name,
          "--label",
          `io.autocodeflow.fixture=${name}`,
          "--publish",
          "127.0.0.1::5432",
          "--env",
          `POSTGRES_USER=${dbUser}`,
          "--env",
          "POSTGRES_PASSWORD",
          "--env",
          `POSTGRES_DB=${dbName}`,
          docker.image,
          "-c",
          `cluster_name=${name}`,
        ],
        password,
      );
      const id = stdout.trim();
      if (!/^[a-f0-9]{64}$/.test(id))
        throw new Error("Docker returned an invalid container ID");
      createdId = id;
      await dockerCommand(["container", "start", id]);
      const { stdout: published } = await dockerCommand([
        "port",
        id,
        "5432/tcp",
      ]);
      const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(published.trim())?.[1]);
      if (
        !Number.isInteger(port) ||
        port <= 1024 ||
        port === 5432 ||
        port > 65535
      ) {
        throw new Error(
          `Unexpected PostgreSQL port mapping: ${published.trim()}`,
        );
      }

      const readyArgs = [
        "exec",
        id,
        "pg_isready",
        "-q",
        "-h",
        "127.0.0.1",
        "-p",
        "5432",
        "-U",
        dbUser,
        "-d",
        dbName,
      ];
      const deadline = Date.now() + 10_000;
      for (;;) {
        const ready = await dockerCommand(readyArgs).then(
          () => true,
          (error: { code?: number; stderr?: string }) => {
            // pg_isready 1/2 means starting/not responding; Docker errors are fatal.
            if ((error.code === 1 || error.code === 2) && !error.stderr)
              return false;
            throw error;
          },
        );
        if (ready) break;
        if (Date.now() >= deadline)
          throw new Error("Disposable PostgreSQL did not become ready");
        await delay(250);
      }

      ds = new DataSource({
        type: "postgres",
        host: "127.0.0.1",
        port,
        username: dbUser,
        password,
        database: dbName,
        ssl: false,
        synchronize: false,
        // With PG 16's built-in gen_random_uuid(), initialize() needs no DDL.
        installExtensions: false,
        uuidExtension: "pgcrypto",
        entities: [Application, Project, Task, TaskExecution, Executor],
        extra: {
          max: 2,
          connectionTimeoutMillis: 3_000,
          statement_timeout: 3_000,
        },
      });
      await ds.initialize();
      const [identity] = await ds.query(
        "SELECT current_database() AS db, current_setting('cluster_name') AS cluster, version()",
      );
      // Confirm this exact disposable instance before any schema or data writes.
      expect(identity).toEqual({
        db: dbName,
        cluster: name,
        version: expect.stringMatching(/^PostgreSQL 16\./),
      });
      await ds.synchronize();
      cover = ds.createQueryRunner();
      contender = ds.createQueryRunner();
      await drain(cover.connect(), contender.connect());
      const pid = async (runner: QueryRunner) =>
        (await runner.query("SELECT pg_backend_pid() AS pid"))[0].pid;
      expect(await pid(cover)).not.toBe(await pid(contender));
      await contender.manager.getRepository(Executor).insert([
        {
          id: oldId,
          address: oldAddress,
          appName: "old",
          deviceFingerprint: oldId,
        },
        {
          id: newId,
          address: newAddress,
          appName: "new",
          deviceFingerprint: newId,
        },
      ]);
    }, 60_000);

    afterAll(async () => {
      try {
        try {
          // Both releases must finish before draining the pool, even on a fixture error.
          await drain(cover?.release(), contender?.release());
        } finally {
          if (ds?.isInitialized) await ds.destroy();
        }
      } finally {
        if (name) await removeOwnContainer(name, createdId);
      }
    }, 15_000);

    it.each([
      {
        name: "WAITING snapshot gains a RUNNING owner",
        initial: { status: WAITING, executorAddress: null, executorId: null },
        competing: { status: RUNNING, ...newOwner },
        released: newAddress,
        notified: newOwner,
      },
      {
        name: "RUNNING address changes but retains the old ID",
        initial: { status: RUNNING, ...oldOwner },
        competing: {
          status: RUNNING,
          executorAddress: newAddress,
          executorId: oldId,
        },
        released: newAddress,
        notified: null,
        warning: "executor address changed but executor ID did not",
      },
      {
        name: "RUNNING winner explicitly clears the ID and still routes by address",
        initial: { status: RUNNING, ...oldOwner },
        competing: {
          status: RUNNING,
          executorAddress: oldAddress,
          executorId: null,
        },
        released: oldAddress,
        notified: { executorAddress: oldAddress, executorId: null },
      },
      {
        name: "committed SUCCESS beats covering; no release or notification",
        initial: { status: RUNNING, ...oldOwner },
        competing: { status: SUCCESS, ...oldOwner },
        released: null,
        notified: null,
        warning: "already reached a terminal state",
      },
    ])("$name", async ({ initial, competing, released, notified, warning }) => {
      const task = {
        id: randomUUID(),
        name: `cover-${randomUUID()}`,
        blockStrategy: BlockStrategy.COVER_EARLY,
      };
      const id = randomUUID();
      const ownRepo = cover.manager.getRepository(TaskExecution);
      const competingRepo = contender.manager.getRepository(TaskExecution);
      const slots = contender.manager.getRepository(Executor);
      await contender.manager
        .getRepository(Task)
        .insert({ ...task, triggerType: TaskTriggerType.MANUAL });
      await slots.update({ id: In([oldId, newId]) }, { runningTaskCount: 3 });
      await competingRepo.save(
        competingRepo.create({
          id,
          taskId: task.id,
          taskName: task.name,
          params,
          ...initial,
        }),
      );
      const completed = competing.status === SUCCESS;
      const callbackResult = { completedBy: "competing-callback" };
      const readExecution = () => competingRepo.findOneByOrFail({ id });
      const realFind = ownRepo.find.bind(ownRepo);
      const find = jest
        .spyOn(ownRepo, "find")
        .mockImplementationOnce(async (options) => {
          // Pause exactly at the stale snapshot boundary. No timing guesses and no mock UPDATE/RETURNING.
          const rows = await realFind(options);
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({ id, ...initial });
          await contender.startTransaction();
          try {
            const result = await competingRepo
              .createQueryBuilder()
              .update(TaskExecution)
              .set({
                ...competing,
                ...(completed
                  ? {
                      result: () => "CAST(:callbackResult AS jsonb)",
                      endTime: finishedAt,
                    }
                  : {}),
              })
              .where('"id" = :id AND "status" = :status', {
                id,
                status: initial.status,
              })
              .setParameter("callbackResult", JSON.stringify(callbackResult))
              .execute();
            expect(result.affected).toBe(1);
            await contender.commitTransaction();
          } finally {
            if (contender.isTransactionActive)
              await contender.rollbackTransaction();
          }
          return rows;
        });

      const releaseStates: ExecutionStatus[] = [];
      const notifyStates: ExecutionStatus[] = [];
      const releaseSlot = jest.fn(async (address: string | null) => {
        releaseStates.push((await readExecution()).status);
        await releaseExecutorSlotByAddress(cover.manager, address);
      });
      const notifyKill = jest.fn(
        async (_id: string, _address: string, _owner?: string | null) => {
          notifyStates.push((await readExecution()).status);
        },
      );
      const warn = jest.fn<void, [string]>();
      try {
        await expect(
          applyBlockStrategyGate(task, incoming, ownRepo, {
            warn,
            releaseSlot,
            notifyKill,
          }),
        ).resolves.toBe("proceed");
        expect(find).toHaveBeenCalledTimes(1);
      } finally {
        find.mockRestore();
      }

      expect(await readExecution()).toMatchObject({
        ...competing,
        status: completed ? SUCCESS : CANCELLED,
        endTime: completed ? finishedAt : expect.any(Date),
        errorMessage: completed ? null : "Task was covered by new trigger",
        result: completed ? callbackResult : null,
      });
      expect(releaseSlot.mock.calls).toEqual(released ? [[released]] : []);
      expect(releaseStates).toEqual(released ? [CANCELLED] : []);
      for (const owner of [oldOwner, newOwner]) {
        const executor = await slots.findOneByOrFail({ id: owner.executorId });
        expect(executor.runningTaskCount).toBe(
          released === owner.executorAddress ? 2 : 3,
        );
      }
      expect(notifyKill.mock.calls).toEqual(
        notified ? [[id, notified.executorAddress, notified.executorId]] : [],
      );
      // Assert outside best-effort notifyKill: the gate catches errors from that hook.
      expect(notifyStates).toEqual(notified ? [CANCELLED] : []);
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining("kill notification failed"),
      );
      if (warning)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(warning));
    });
  },
);
