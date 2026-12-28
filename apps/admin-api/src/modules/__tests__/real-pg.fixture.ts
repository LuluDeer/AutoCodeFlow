import type { DataSource, QueryRunner } from "typeorm";
import { getEnvVar } from "../../config/env";

// W-22：Jest 在 Nest DI 初始化前就要决定是否注册真库测试，不能依赖 ConfigService。
// setupFiles 已提供夹具默认值。只用显式环境变量，不从开发机 .env 补连接参数。
const host = getEnvVar("DB_HOST");
const database = getEnvVar("DB_DATABASE");
const username = getEnvVar("DB_USERNAME") ?? "autoflow";
const password = getEnvVar("DB_PASSWORD");
const dbPort = getEnvVar("DB_PORT");
export const describeWithPg = host ? describe : describe.skip;

export function loopbackHost(host: string | undefined): string {
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error("real-PG/Redis tests require a loopback host");
  }
  return host;
}

export function testPort(value: string | undefined, fallback: number): number {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("invalid real-PG/Redis test port");
  }
  return port;
}

export function realPgOptions(localDatabase: `autoflow_r${number}_pg`) {
  if (database !== "autoflow_test" && database !== localDatabase) {
    throw new Error(`refuse to run real-PG suite against database=${database}`);
  }
  return {
    type: "postgres" as const,
    host: loopbackHost(host),
    port: testPort(dbPort, 5432),
    username,
    password,
    database,
    synchronize: false,
    logging: false,
  };
}

// 查询和仓储共用一个快照，既看得到自己的写入，又不把夹具发布给其他 worker。
// 回滚也适用于 append-only 的 audit_logs，不需要关闭审计保护。
export async function beginFixture(dataSource: DataSource) {
  const runner = dataSource.createQueryRunner();
  try {
    await runner.startTransaction("REPEATABLE READ");
    return runner;
  } catch (error) {
    await runner.release();
    throw error;
  }
}

export async function endFixture(
  dataSource: DataSource,
  ...runners: QueryRunner[]
) {
  if (!dataSource?.isInitialized) return;
  try {
    await Promise.all(
      runners.map(async (runner) => {
        try {
          await runner?.rollbackTransaction();
        } finally {
          await runner?.release();
        }
      }),
    );
  } finally {
    await dataSource.destroy();
  }
}
