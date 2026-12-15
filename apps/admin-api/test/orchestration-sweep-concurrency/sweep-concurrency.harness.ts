/**
 * 两个 e2e spec 共用的生命周期：建独立 schema → 起真 Nest app → 起 4 个真 OS
 * 子进程；结束按相反顺序收口（先关子进程，再关 app，最后 DROP SCHEMA CASCADE）。
 *
 * 每个 spec 文件在 jest 里各有独立模块注册表，因此 `RUN / SCHEMA` 按 spec 重新
 * 生成 —— 两个文件并行或串行都不会共用同一个 schema。
 */
import {
  HAS_DB,
  TestApp,
  createApp,
  setupSchema,
  teardownSchema,
} from "./sweep-concurrency.helper";
import {
  closeWorkerPool,
  spawnWorkerPool,
  type SweepWorker,
} from "./sweep-concurrency.worker-pool";

export interface Harness {
  testApp: TestApp;
  workers: SweepWorker[];
}

export async function setupHarness(workerCount = 4): Promise<Harness> {
  await setupSchema();
  const testApp = await createApp();
  const workers = await spawnWorkerPool(workerCount);
  return { testApp, workers };
}

export async function teardownHarness(harness: Harness | null): Promise<void> {
  if (!harness) return;
  try {
    await closeWorkerPool(harness.workers);
    await harness.testApp.app.close();
  } finally {
    await teardownSchema();
  }
}

export { HAS_DB };
