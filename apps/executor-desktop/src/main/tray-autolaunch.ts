/**
 * TR-03：托盘「开机自启」勾选态的**唯一真值源**。
 *
 * 背景（R392 托盘审计）：托盘勾选原先读 `config.autoStart`，而设置页开关读
 * `autolaunch:get`（OS 登录项真值）。用户在系统里手工删除登录项、或应用路径
 * 变化导致条目失效时，两处呈现相反状态：托盘显示「已开启」、设置页显示关闭。
 *
 * 约定：
 *  - 勾选态只跟 OS 查询结果（`getAutoLaunchEnabled()`，与设置页同源）走；
 *  - `config.autoStart` 只是**期望值**（写入成功后落盘），绝不参与渲染；
 *  - 查询失败保留上一次真值并记日志（fail-safe，不把「未知」冒充「关闭」）。
 *
 * 本模块不 import electron，selftest 可直接驱动异步刷新 / 并发合并 / 失败回退。
 */

export interface TrayAutoLaunchLog {
  warn(message: string): void;
}

const NO_LOG: TrayAutoLaunchLog = { warn: () => undefined };

export class TrayAutoLaunchState {
  private enabled = false;
  private inFlight: Promise<boolean> | null = null;

  constructor(
    private readonly query: () => Promise<boolean>,
    private readonly onChange: () => void = () => undefined,
    private readonly log: TrayAutoLaunchLog = NO_LOG,
  ) {}

  /** 最近一次 OS 真值——托盘 checkbox 的唯一渲染依据。 */
  get checked(): boolean {
    return this.enabled;
  }

  /** 同步更新已知真值（如 set 请求成功后立刻反馈）；值不变不触发菜单重建。 */
  set(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.onChange();
  }

  /**
   * 重新查询 OS 真值并同步勾选态。
   *
   * 并发调用合并为同一个在飞 Promise：托盘菜单每次 rebuild 都会触发刷新，
   * 状态行 / tooltip / 语言切换等场景可能连续 rebuild，不能把 `isEnabled()`
   * 的调用风暴打满。
   */
  refresh(): Promise<boolean> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      try {
        const next = (await this.query()) === true;
        this.set(next);
        return next;
      } catch (err: unknown) {
        this.log.warn(`tray auto-launch query failed: ${err instanceof Error ? err.message : String(err)}`);
        return this.enabled;
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }
}
