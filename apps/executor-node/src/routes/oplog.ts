import path from 'path';
import { Router, Request, Response } from 'express';
import { config } from '../config';
import { clampOplogTail, readOplogSnapshot } from '../oplog';

export const oplogRouter = Router();

/**
 * Wave 41 Slice F (F-1): Live executor process/ops log tail endpoint.
 * Mounted under `/api` behind the shared `verifyToken` middleware (same auth as
 * `/api/execute`, `/api/logs`, `/api/deploy`, `/api/update-package`).
 */
oplogRouter.get('/oplog', (req: Request, res: Response) => {
  const tail = clampOplogTail(req.query.tail);
  const fallbackLogFile =
    process.env.EXECUTOR_OPLOG_FILE || process.env.LOG_FILE || null;
  const snapshot = readOplogSnapshot({
    tail,
    logsDir: path.resolve(path.join(config.workDir, 'logs')),
    logRetentionDays: config.logRetentionDays,
    fallbackLogFile,
  });
  res.json(snapshot);
});
