/**
 * P2-1：per-execId 的「权威计数预检 → rename」串行化（**进程内**）。
 *
 * 同一 execId 的「读目录 → 发布」必须互斥，否则并发上传会各自读到「未满」后
 * 一起落盘，突破 MAX_ARTIFACT_COUNT。本类只覆盖同进程并发；多副本（P2-2）另由
 * SystemConfigService.withAdvisoryLock 的 PG 会话级 advisory lock 串行，两者
 * 叠加（进程内锁先挡一层，减少跨实例锁争用）。
 *
 * 注意：昂贵的 tmp 写入不在这把锁内——`ArtifactsService.writeArtifact` 先在锁外
 * 完成 writeFile(tmp)，再进来只做一次 readdir + rename，避免写盘期间占住
 * advisory lock 的 PG 池连接（P2 运营风险）。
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
