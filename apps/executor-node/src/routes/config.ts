/**
 * Configuration hot-reload endpoint.
 * Allows admin-api to push configuration updates without executor restart.
 */
import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { verifyToken } from '../middleware/auth';
import { config } from '../config';
import { initAdminClients } from '../admin-client';
import { normalizeAdminApiBaseUrl } from '../admin-api-url';
import { logger } from '../logger';
import { listActiveExecutionIds, validateExecutionWorkDir } from './execute';
// A3-C：协议闸门/响应契约（由 packages/executor-protocol/protocol.json 生成，勿手改产物）
import {
  ConfigReloadRequestSchema,
  ConfigReloadResponseSchema,
} from '../generated/protocol.schemas';

export const configRouter = Router();
configRouter.use(verifyToken as any);

interface ConfigReloadRequest {
  maxConcurrentTasks?: number;
  taskTimeoutSeconds?: number;
  heartbeatIntervalSeconds?: number;
  adminApiUrl?: string;
  adminApiUrlInternal?: string;
  adminApiUrlExternal?: string;
  adminApiUrls?: string[];
  // workDir 与 WORK_DIR 两个字段名都接受（env 变量名为 WORK_DIR，运维直觉
  // 常按大写提交）。
  workDir?: string;
  WORK_DIR?: string;
}

function rebuildAdminApiUrls(
  explicitUrls?: string[],
  candidates?: { adminApiUrlInternal?: string; adminApiUrl?: string },
): string[] {
  const configuredUrls = (explicitUrls ?? [])
    .map((url) => url.trim())
    .filter(Boolean);

  if (configuredUrls.length > 0) return configuredUrls;
  const internalUrl = (
    candidates ? candidates.adminApiUrlInternal : config.adminApiUrlInternal
  )?.trim();
  if (internalUrl) return [internalUrl];
  const primaryUrl = (candidates ? candidates.adminApiUrl : config.adminApiUrl)?.trim();
  if (primaryUrl) return [primaryUrl];
  return [];
}

interface ConfigReloadResponse {
  success: boolean;
  message: string;
  // A3-C：响应字段名以 executor-protocol 为单一事实源（snake_case），与
  // executor-python / protocol.json 的 ConfigReloadResponse 对齐——node 旧实现
  // 用 camelCase（updatedFields/ignoredFields）是三方里唯一的漂移点。
  updated_fields: string[];
  /** E-22: request keys this endpoint does not understand. Reported instead of
   *  silently dropped — a typo'd/unsupported field used to come back as
   *  `success: true` with an empty update list, which reads as "applied". */
  ignored_fields: string[];
}

/**
 * A3-C：出参必经生成的协议 schema——契约不再只是被测试引用的产物。
 * 这里构造的响应若不满足 ConfigReloadResponse（缺字段/类型错）即服务端 bug，
 * 直接抛出走 500，而不是把一个畸形探针/响应发回 admin。
 */
function buildReloadResponse(input: {
  success: boolean;
  message: string;
  updatedFields: string[];
  ignoredFields: string[];
}): ConfigReloadResponse {
  const payload: ConfigReloadResponse = {
    success: input.success,
    message: input.message,
    updated_fields: input.updatedFields,
    ignored_fields: input.ignoredFields,
  };
  const checked = ConfigReloadResponseSchema.safeParse(payload);
  if (!checked.success) {
    const where = checked.error.issues[0]?.path.join('.') || '(root)';
    throw new Error(
      `config reload 响应违反 executor-protocol 协议，位置 ${where}：` +
        checked.error.issues[0]?.message,
    );
  }
  return payload;
}

/** Every key /config/reload actually honours (both workDir spellings). */
const KNOWN_CONFIG_FIELDS = new Set([
  'maxConcurrentTasks',
  'taskTimeoutSeconds',
  'heartbeatIntervalSeconds',
  'adminApiUrl',
  'adminApiUrlInternal',
  'adminApiUrlExternal',
  'adminApiUrls',
  'workDir',
  'WORK_DIR',
]);

function collectIgnoredFields(body: unknown): string[] {
  if (body === null || typeof body !== 'object') return [];
  return Object.keys(body as Record<string, unknown>)
    .filter((key) => !KNOWN_CONFIG_FIELDS.has(key))
    .sort();
}

configRouter.post('/config/reload', async (req: Request, res: Response) => {
  const body = req.body as ConfigReloadRequest;
  const updatedFields: string[] = [];
  // E-22: surface unrecognised keys rather than silently returning success.
  const ignoredFields = collectIgnoredFields(req.body);

  try {
    // A3-C：先做手检（数值下界，400 文案更具体且被既有用例钉住），再过协议
    // 闸门——与 routes/execute.ts 同一原则：手检兜具体文案，生成的 schema 兜
    // 手检没覆盖的**类型/形状**错误（如 maxConcurrentTasks 传字符串、
    // adminApiUrls 传非数组），且必须发生在任何 config 写入**之前**，畸形载荷
    // 绝不允许改到一半状态。
    if (
      body.maxConcurrentTasks !== undefined &&
      (body.maxConcurrentTasks < 1 || body.maxConcurrentTasks > 10_000)
    ) {
      // NETOPT-D P3-5: 上界与 E9 采纳域一致（admin 心跳体截断到 10000、容量
      // 账本 MAX_RUNNING_EXECUTION_IDS 同源）；热更放开无上界会让 accept 放行
      // 的并发数超出心跳/账本可表达范围，自相矛盾。
      res.status(400).json({ error: 'maxConcurrentTasks 必须在 1 到 10000 之间' });
      return;
    }
    if (body.taskTimeoutSeconds !== undefined && body.taskTimeoutSeconds < 1) {
      res.status(400).json({ error: 'taskTimeoutSeconds 必须 >= 1' });
      return;
    }
    // NETOPT-9-5: upper cap as well as the lower bound. admin-api's stale
    // sweep judges OFFLINE from its own stored interval ×3 (default 30s×3=90s);
    // a hot-reload to >=120s would make every heartbeat land inside the
    // "stale" window and the executor get marked OFFLINE between beats
    // (dispatch stops, desktop tray blinks). The shared protocol schema only
    // enforces min(5), so this executor-side gate is the operative bound.
    if (
      body.heartbeatIntervalSeconds !== undefined &&
      (body.heartbeatIntervalSeconds < 5 || body.heartbeatIntervalSeconds > 60)
    ) {
      res.status(400).json({ error: 'heartbeatIntervalSeconds 必须在 5 到 60 之间' });
      return;
    }
    const parsedReq = ConfigReloadRequestSchema.safeParse(req.body);
    if (!parsedReq.success) {
      const first = parsedReq.error.issues[0];
      const where = first.path.length ? first.path.join('.') : '(root)';
      res.status(400).json({ error: `无效的 config reload 请求：${where}：${first.message}` });
      return;
    }

    // Phase 1: 原子预校验——在改写任何 config.* / process.env / adminUrls 之前，
    // 把 workDir 与候选 adminApiUrls 全部校验完毕，拒绝时零部分写入。
    let resolvedNewWorkDir: string | undefined;
    if (body.workDir !== undefined || body.WORK_DIR !== undefined) {
      const raw = String(body.workDir ?? body.WORK_DIR).trim();
      const isAbsolute = path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw);
      if (!raw || !isAbsolute || /(^|[\\/])\.\.([\\/]|$)/.test(raw)) {
        res.status(400).json({ error: 'workDir 必须是绝对路径且不含 ".." 片段' });
        return;
      }
      const resolvedNew = path.resolve(raw);
      if (!fs.existsSync(resolvedNew)) {
        res.status(400).json({ error: `workDir 不存在：${resolvedNew}` });
        return;
      }
      try {
        if (fs.lstatSync(resolvedNew).isSymbolicLink()) {
          res.status(400).json({ error: 'workDir 不能是符号链接' });
          return;
        }
      } catch (err: unknown) {
        res.status(400).json({ error: `workDir 校验失败：${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      const active = listActiveExecutionIds();
      for (const executionId of active) {
        const guard = validateExecutionWorkDir(path.join(resolvedNew, executionId), resolvedNew);
        if (guard !== null) {
          res.status(400).json({ error: `活跃执行 ${executionId} 的 workDir 校验失败：${guard}` });
          return;
        }
      }
      if (active.length > 0) {
        res.status(400).json({ error: `旧目录上仍有 ${active.length} 个执行在运行，此时不能切换 workDir` });
        return;
      }
      resolvedNewWorkDir = resolvedNew;
    }

    let adminApiUrlsChanged = false;
    let explicitAdminApiUrls: string[] | undefined;
    let hasValidAdminApiUrl = false;
    let ignoredEmptyAdminApiUrl = false;
    let nextAdminApiUrl = config.adminApiUrl;
    let nextAdminApiUrlInternal = config.adminApiUrlInternal;

    if (body.adminApiUrl !== undefined) {
      // Pull-mode config reload root-cause (R12-fix): admin-api omits
      // `adminApiUrl` when it has none configured, but OLDER admin versions /
      // other producers may still send "" — applying an empty string rebuilds
      // admin client URLs to [] and permanently kills long-poll/heartbeat.
      // An empty value carries no usable information; ignore it (keep the
      // current connection topology) instead of clobbering it.
      if (typeof body.adminApiUrl === 'string' && body.adminApiUrl.trim().length > 0) {
        nextAdminApiUrl = body.adminApiUrl;
        if (body.adminApiUrlInternal === undefined && body.adminApiUrls === undefined) {
          nextAdminApiUrlInternal = body.adminApiUrl;
        }
        hasValidAdminApiUrl = true;
        adminApiUrlsChanged = true;
      } else {
        ignoredEmptyAdminApiUrl = true;
      }
    }

    if (body.adminApiUrlInternal !== undefined) {
      nextAdminApiUrlInternal = body.adminApiUrlInternal;
      adminApiUrlsChanged = true;
    }

    if (body.adminApiUrls !== undefined) {
      explicitAdminApiUrls = body.adminApiUrls;
      adminApiUrlsChanged = true;
    }

    let nextAdminUrls: string[] | undefined;
    if (adminApiUrlsChanged) {
      nextAdminUrls = rebuildAdminApiUrls(explicitAdminApiUrls, {
        adminApiUrlInternal: nextAdminApiUrlInternal,
        adminApiUrl: nextAdminApiUrl,
      });
      if (nextAdminUrls.map(normalizeAdminApiBaseUrl).filter(Boolean).length === 0) {
        res.status(400).json({ error: '未配置任何中台（admin）地址' });
        return;
      }
    }

    // Phase 2: 全部校验通过，先切换 admin client（原子，若异常则尚未改写任何 config.*），
    // 再统一提交内存配置与日志。
    if (adminApiUrlsChanged && nextAdminUrls) {
      initAdminClients(nextAdminUrls);
    }

    if (body.maxConcurrentTasks !== undefined) {
      config.maxConcurrentTasks = body.maxConcurrentTasks;
      updatedFields.push('maxConcurrentTasks');
      logger.info(`Hot-reloaded maxConcurrentTasks=${body.maxConcurrentTasks}`);
    }

    if (body.taskTimeoutSeconds !== undefined) {
      config.taskTimeoutSeconds = body.taskTimeoutSeconds;
      updatedFields.push('taskTimeoutSeconds');
      logger.info(`Hot-reloaded taskTimeoutSeconds=${body.taskTimeoutSeconds}`);
    }

    if (body.heartbeatIntervalSeconds !== undefined) {
      config.heartbeatIntervalSeconds = body.heartbeatIntervalSeconds;
      updatedFields.push('heartbeatIntervalSeconds');
      logger.info(`Hot-reloaded heartbeatIntervalSeconds=${body.heartbeatIntervalSeconds}`);
    }

    if (resolvedNewWorkDir !== undefined) {
      // config.workDir 是读 process.env 的 getter——热更新写 env 即全链路生效
      // （含 workDir 派生的日志/回调目录解析路径）。E10：file-logger 的
      // logsDir 已改惰性解析（getLogsDir 每次经 config.workDir 重算），与
      // routes/logs.ts 的读路径、callback.ts 的 getCallbackDir 对齐；新增
      // workDir 派生路径时必须保持"调用期解析"，不得模块加载期固化。
      process.env.WORK_DIR = resolvedNewWorkDir;
      updatedFields.push('workDir');
      logger.info(`Hot-reloaded workDir=${resolvedNewWorkDir}`);
    }

    if (hasValidAdminApiUrl) {
      config.adminApiUrl = nextAdminApiUrl;
      if (body.adminApiUrlInternal === undefined && body.adminApiUrls === undefined) {
        config.adminApiUrlInternal = nextAdminApiUrlInternal;
      }
      updatedFields.push('adminApiUrl');
      logger.info(`Hot-reloaded adminApiUrl=${body.adminApiUrl}`);
    } else if (ignoredEmptyAdminApiUrl) {
      ignoredFields.push('adminApiUrl(empty)');
      logger.warn('Config reload ignored empty adminApiUrl (kept existing admin URLs)');
    }

    if (body.adminApiUrlInternal !== undefined) {
      config.adminApiUrlInternal = body.adminApiUrlInternal;
      updatedFields.push('adminApiUrlInternal');
      logger.info(`Hot-reloaded adminApiUrlInternal=${body.adminApiUrlInternal}`);
    }

    if (body.adminApiUrlExternal !== undefined) {
      config.adminApiUrlExternal = body.adminApiUrlExternal;
      updatedFields.push('adminApiUrlExternal');
      logger.info(`Hot-reloaded adminApiUrlExternal=${body.adminApiUrlExternal}`);
    }

    if (body.adminApiUrls !== undefined) {
      updatedFields.push('adminApiUrls');
      logger.info(`Hot-reloaded adminApiUrls=${body.adminApiUrls.join(',')}`);
    }

    if (adminApiUrlsChanged && nextAdminUrls) {
      config.adminApiUrls = nextAdminUrls;
    }

    if (ignoredFields.length > 0) {
      logger.warn(`Config reload ignored unsupported field(s): ${ignoredFields.join(', ')}`);
    }

    if (updatedFields.length === 0) {
      res.json(
        buildReloadResponse({
          success: true,
          message: ignoredFields.length > 0
            ? `没有需要更新的字段（已忽略不支持的字段：${ignoredFields.join(', ')}）`
            : '没有需要更新的字段',
          updatedFields: [],
          ignoredFields,
        }),
      );
      return;
    }

    res.json(
      buildReloadResponse({
        success: true,
        message: `已更新 ${updatedFields.length} 个字段`,
        updatedFields,
        ignoredFields,
      }),
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`Config reload failed: ${msg}`);
    res.status(500).json({ error: `config reload 失败：${msg}` });
  }
});
