import * as dns from "node:dns";
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { InboundEmailDelivery } from "./entities/inbound-email-delivery.entity";
import { InboundEmailTrigger } from "./entities/inbound-email-trigger.entity";
import { InboundEmailController } from "./inbound-email.controller";
import {
  INBOUND_EMAIL_DNS_LOOKUP,
  InboundEmailService,
} from "./inbound-email.service";
import type { ImapDnsLookupFn } from "./inbound-email.util";

/**
 * 生产默认异步 DNS 解析器（`dns.promises.lookup(host, { all: true })`）。
 * 供 `InboundEmailService` 在保存/更新 IMAP 主机时执行真实 DNS 解析 SSRF 拦截；
 * 解析报错、空结果或命中私网/元数据 IP 时由 `assertImapHostWithOptionalDns` fail-closed 拒绝。
 */
export const defaultImapDnsLookup: ImapDnsLookupFn = async (
  hostname: string,
) => {
  const records = await dns.promises.lookup(hostname, { all: true });
  return records.map((record) => ({ address: record.address }));
};

/**
 * 入站认证邮件（IMAP）触发器与受限读取接入模块（`InboundEmailModule`）。
 *
 * 依赖边界极简且零循环依赖：
 *  - 注册 `TypeOrmModule.forFeature([InboundEmailTrigger, InboundEmailDelivery])`；
 *  - 默认绑定 `INBOUND_EMAIL_DNS_LOOKUP`（基于 `dns.promises.lookup(..., { all: true })`），
 *    防止公网域名重绑定到私网或云元数据地址；
 *  - 全局 `AuditService` 以 `@Optional()` 注入；
 *  - 导出 `InboundEmailService`，供 IMAP 轮询器或调度桥接层调用 `processInboundEmail(...)`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([InboundEmailTrigger, InboundEmailDelivery]),
  ],
  controllers: [InboundEmailController],
  providers: [
    {
      provide: INBOUND_EMAIL_DNS_LOOKUP,
      useValue: defaultImapDnsLookup,
    },
    InboundEmailService,
  ],
  exports: [InboundEmailService],
})
export class InboundEmailModule {}
