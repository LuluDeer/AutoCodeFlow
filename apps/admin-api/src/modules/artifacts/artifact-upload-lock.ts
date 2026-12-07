/**
 * P2-1：per-execId 上传串行化（**进程内**）。
 *
 * 同一 execId 的「计数预检 → tmp 写入 → rename」必须互斥，否则并发上传会各自
 * 读到「未满」后一起落盘，突破 MAX_ARTIFACT_COUNT。本类只覆盖同进程并发；
 * 多副本（P2-2）另由 SystemConfigService.withAdvisoryLock 的 PG 会话级
 * advisory lock 串行，两者叠加（进程内锁先挡一层，减少跨实例锁争用）。
 */
export class ArtifactUploadLock {
  private readonly locks = new Map<string, Promise<void>>();

  /** 链尾 Promise 只会 resolve，不会 reject：单次失败不得卡死后续上传。 */
  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    this.locks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === tail) {
        this.locks.delete(key);
      }
    }
  }
}

/**
 * P2-2：跨实例上传互斥的 advisory lock key。
 *
 * 只由 execId 决定（与副本/进程无关），形如 `artifacts.upload.<execId>`；
 * SystemConfigService 再对它做 FNV-1a 哈希得到 `pg_advisory_lock` 的整型 key。
 * 抽成纯函数是为了能直接钉住「key 稳定」——key 一变，正在排队的上传就会各
 * 自拿到不同的锁，跨实例互斥静默失效（不会有任何报错）。
 */
export function artifactUploadLockKey(execId: string): string {
  return `artifacts.upload.${execId}`;
}
