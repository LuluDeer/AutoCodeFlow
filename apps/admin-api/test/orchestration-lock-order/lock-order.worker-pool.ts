/**
 * 真 OS 子进程池：spawn 真实 node 进程执行同目录 `worker.cjs`（pg 直连 + ts-node
 * 加载真实 TS service），用 stdin 派命令、stdout 的 `@@READY@@ / @@EVENT@@ /
 * @@RESULT@@` 行回收结果。测试侧拿到的是 OS 级 PID 与 exit 信号，不是模拟。
 */
import { spawn, type ChildProcess } from "node:child_process";
import * as path from "node:path";

import { DB, RUN, SCHEMA } from "./lock-order.helper";

const WORKER_PATH = path.join(__dirname, "worker.cjs");

export type WorkerOp = "resumeRun" | "pause" | "start" | "quit";

export interface WorkerCommand {
  id: string;
  op: WorkerOp;
  [key: string]: unknown;
}

export interface WorkerErrorInfo {
  name?: string;
  message: string;
  errorCode?: string | null;
  status?: number | null;
  params?: Record<string, unknown> | null;
  /** PG SQLSTATE：40P01 死锁 / 23505 唯一冲突 / 40001 串行化失败。 */
  pgCode?: string | null;
  pgDetail?: string | null;
  pgConstraint?: string | null;
}

export interface WorkerResult {
  id: string;
  pid: number;
  ok: boolean;
  result?: any;
  error?: WorkerErrorInfo;
  barrierGoAt?: number | null;
}

export interface WorkerEvent {
  type: string;
  id: string;
  pid: number;
  at: number;
}

export class LockOrderWorker {
  readonly pid: number;
  readonly appName: string;
  readonly events: WorkerEvent[] = [];
  private readonly child: ChildProcess;
  private readonly pending = new Map<
    string,
    {
      resolve: (value: WorkerResult) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly readyPromise: Promise<Record<string, unknown>>;
  private resolveReady!: (value: Record<string, unknown>) => void;
  private rejectReady!: (error: Error) => void;
  private stdoutLog = "";
  private stderrLog = "";
  private buffer = "";
  private sequence = 0;
  private exited = false;
  private closing = false;

  constructor(index: number) {
    this.appName = `lockord_w${index}_${RUN}`;
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.child = spawn(process.execPath, [WORKER_PATH, SCHEMA, this.appName], {
      cwd: path.resolve(__dirname, "../.."),
      env: {
        ...process.env,
        DB_HOST: DB.host,
        DB_PORT: String(DB.port),
        DB_USERNAME: DB.username,
        DB_PASSWORD: DB.password,
        DB_DATABASE: DB.database,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (!this.child.pid) throw new Error("spawn worker 未返回 pid");
    this.pid = this.child.pid;
    this.attach();
  }

  private attach(): void {
    this.child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      this.stdoutLog += text;
      this.buffer += text;
      let index = this.buffer.indexOf("\n");
      while (index >= 0) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        this.handleLine(line);
        index = this.buffer.indexOf("\n");
      }
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrLog += chunk.toString();
    });
    this.child.once("exit", (code, signal) => {
      this.exited = true;
      if (this.closing) return;
      const message = `worker pid=${this.pid} 意外退出 code=${String(
        code,
      )} signal=${String(signal)}; stderr=${this.stderrLog}; stdout=${this.stdoutLog}`;
      this.rejectReady(new Error(message));
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${message} (pending ${id})`));
        this.pending.delete(id);
      }
    });
  }

  private handleLine(line: string): void {
    if (!line) return;
    if (line.startsWith("@@READY@@ ")) {
      this.resolveReady(JSON.parse(line.slice("@@READY@@ ".length)));
      return;
    }
    if (line.startsWith("@@EVENT@@ ")) {
      this.events.push(
        JSON.parse(line.slice("@@EVENT@@ ".length)) as WorkerEvent,
      );
      return;
    }
    if (line.startsWith("@@RESULT@@ ")) {
      const result = JSON.parse(
        line.slice("@@RESULT@@ ".length),
      ) as WorkerResult;
      const entry = this.pending.get(result.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(result.id);
      entry.resolve(result);
    }
  }

  async waitReady(timeoutMs = 25_000): Promise<Record<string, unknown>> {
    let timer: NodeJS.Timeout | null = null;
    try {
      return await Promise.race([
        this.readyPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `worker pid=${this.pid} 未在 ${timeoutMs}ms 内 ready; stderr=${this.stderrLog}; stdout=${this.stdoutLog}`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async send(
    command: Omit<WorkerCommand, "id">,
    timeoutMs = 60_000,
  ): Promise<WorkerResult> {
    await this.waitReady();
    if (this.exited) {
      throw new Error(`worker pid=${this.pid} 已退出，无法发送 ${command.op}`);
    }
    const id = `${this.appName}-${++this.sequence}`;
    const full = { ...command, id } as WorkerCommand;
    return new Promise<WorkerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `worker pid=${this.pid} 命令 ${id}(${command.op}) 超时; stderr=${this.stderrLog}; stdout=${this.stdoutLog}`,
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin?.write(`${JSON.stringify(full)}\n`);
    });
  }

  async close(): Promise<void> {
    if (this.exited) return;
    this.closing = true;
    try {
      await this.send({ op: "quit" }, 8_000);
    } catch (_ignored) {
      // fall through to kill
    }
    this.child.stdin?.end();
    if (!this.exited) {
      this.child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (!this.exited) this.child.kill("SIGKILL");
          resolve();
        }, 2_000);
        this.child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  kill(): void {
    this.closing = true;
    if (!this.exited) {
      try {
        this.child.kill("SIGKILL");
      } catch (_ignored) {
        // ignore
      }
    }
  }
}

export async function spawnWorkerPool(
  count: number,
): Promise<LockOrderWorker[]> {
  const workers = Array.from(
    { length: count },
    (_, i) => new LockOrderWorker(i),
  );
  await Promise.all(workers.map((w) => w.waitReady()));
  return workers;
}

export async function closeWorkerPool(
  workers: LockOrderWorker[],
): Promise<void> {
  await Promise.allSettled(workers.map((w) => w.close()));
}
