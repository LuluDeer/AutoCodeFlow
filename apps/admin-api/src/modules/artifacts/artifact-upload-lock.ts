/**
 * P2-1：per-execId 上传串行化。
 *
 * 同一 execId 的「计数预检 → tmp 写入 → rename」必须互斥，否则并发上传会各自
 * 读到「未满」后一起落盘，突破 MAX_ARTIFACT_COUNT。进程内有效；跨实例仍靠
 * tmp+rename 的文件系统原子性防撕裂（不引入 DB 依赖）。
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
