import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { isIP } from "node:net";
import { SystemConfigService } from "../config/config.service";
import { ChannelConfigStore } from "../notification/channel-config.store";
import { parseProvidersJson } from "../ai/ai-providers";
import {
  classifyAddressRisk,
  isMetadataAddress,
  type AddressRisk,
} from "../../common/utils/safe-http.util";

/**
 * P1.4：启动期「私网出站前提」预检（warn，不阻断）。
 *
 * ## 为什么是 warn 而不是 fail
 * 生产部署可能用公网模型/公网 webhook，DB 里残留一个私网地址、或渠道从未保存过，
 * 都不应该让整个控制面起不来。这里只把「运行期配置已经指向私网、但对应的
 * allowPrivateNetwork 开关仍是 false」的错位在启动日志里显式喊出来——漏配 env 时
 * agent 路由失败的形态和「模型没调工具」几乎一样，排障方向很容易带偏。
 *
 * ## 判定边界
 * - 只对 **IP 字面量**做同步分类；主机名（如 `ollama.local`）交给请求期 DNS 解析，
 *   这里不做 DNS 查询（与 SSRF 守卫的既有分层一致，避免启动期被外网阻塞）。
 * - 云元数据地址（169.254.169.254 等）任何开关态都恒拒，不在「建议开开关」范围内，
 *   故跳过。
 * - 读到配置异常 / 仓储缺失一律静默降级（返回空），预检绝不抛异常阻断启动。
 */

/**
 * 开关可以解锁放行的风险类别。
 * 与 evaluateOutboundPosture / 部署文档 R66/ADR-033 契约一致：开关**只**解锁
 * RFC1918 `private-lan`；loopback / cgnat(restricted) / link-local / reserved
 * 任何开关状态都恒拒，不在「建议开开关」范围内。
 */
const FLAG_GATED_RISKS: ReadonlySet<AddressRisk> = new Set(["private-lan"]);

@Injectable()
export class PrivateNetworkPreflightService implements OnModuleInit {
  private readonly logger = new Logger(PrivateNetworkPreflightService.name);

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly systemConfig?: SystemConfigService,
    @Optional() private readonly channelStore?: ChannelConfigStore,
  ) {}

  async onModuleInit(): Promise<void> {
    // 两道预检各自兜底：任一抛错都不影响其余检查与启动流程。
    try {
      await this.checkAiRoutes();
    } catch {
      // 预检降级：不阻断启动。
    }
    try {
      await this.checkNotificationChannels();
    } catch {
      // 预检降级：不阻断启动。
    }
  }

  /** 读运行期配置；键不存在 / 仓储不可用一律返回空串。 */
  private async readConfig(key: string): Promise<string> {
    if (!this.systemConfig) return "";
    try {
      const row = await this.systemConfig.findOne(key);
      return row?.value ?? "";
    } catch {
      return "";
    }
  }

  /**
   * 判断 URL 是否指向「开关可解锁」的私网目标；是则返回该 host，否则返回 null。
   * 非 http(s)、非法 URL、公网、恒拒元数据地址均返回 null。
   */
  private gatedPrivateHost(rawUrl: string): string | null {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!host) return null;
    if (isMetadataAddress(host)) return null;
    // 主机名交请求期 DNS；这里只对 IP 字面量做确定判定。
    if (!isIP(host)) return null;
    const risk = classifyAddressRisk(host);
    if (risk && FLAG_GATED_RISKS.has(risk)) return host;
    return null;
  }

  private async checkAiRoutes(): Promise<void> {
    const allowPrivate =
      this.config.get<boolean>("ai.allowPrivateNetwork") === true;
    if (allowPrivate) return; // 已放开私网出站，无错位需要提醒。

    const providersRaw = await this.readConfig("ai.providers");
    const { entries } = parseProvidersJson(providersRaw);

    // Agent 路由优先级：用途级覆盖 → 全局缺省（与 resolveAiRoute 一致）。
    const override = (await this.readConfig("ai.routes.agent.provider")).trim();
    const global = (await this.readConfig("ai.provider")).trim();
    const providerId = override.toLowerCase() || global.toLowerCase();

    const targets = providerId
      ? entries.filter((e) => e.id === providerId)
      : entries;

    for (const entry of targets) {
      const host = this.gatedPrivateHost(entry.baseUrl);
      if (host) {
        this.logger.warn(
          `AI 路由「${entry.id}」指向私网地址 ${host}，但 AI_ALLOW_PRIVATE_NETWORK=false，` +
            `该私网 OpenAI 兼容端点调用将被 SSRF 闸拒绝。` +
            `若为本机/内网部署模型，请设 AI_ALLOW_PRIVATE_NETWORK=true；` +
            `只连公网模型时保持 false 以缩小 SSRF 暴露面。`,
        );
      }
    }
  }

  private async checkNotificationChannels(): Promise<void> {
    const allowPrivate =
      this.config.get<boolean>("notification.allowPrivateNetwork") === true;
    if (allowPrivate || !this.channelStore) return;

    const channels = await this.channelStore.listPersisted();
    for (const channel of channels) {
      if (!channel.enabled) continue; // 已停用渠道不参与出站，无需提醒。
      for (const raw of Object.values(channel.config)) {
        const host = this.gatedPrivateHost(String(raw ?? ""));
        if (host) {
          this.logger.warn(
            `通知渠道「${channel.key}」指向私网地址 ${host}，但 NOTIF_ALLOW_PRIVATE_NETWORK=false，` +
              `该私网 webhook 出站将被 SSRF 闸拒绝。` +
              `内网自建网关/IM 代理请设 NOTIF_ALLOW_PRIVATE_NETWORK=true；` +
              `只连公网 webhook 时保持 false 以缩小 SSRF 暴露面。`,
          );
          break;
        }
      }
    }
  }
}
