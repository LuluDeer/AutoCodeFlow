import { BadRequestException, ValidationPipe } from "@nestjs/common";
import {
  SendNotificationDto,
  SendTestDto,
  NOTIFICATION_CHANNELS_MAX_SIZE,
} from "../dto/send-notification.dto";
import { AlertChannel } from "../notification.service";

/**
 * C0 审计（写面纵深）：通知 title 此前只有 @IsString，C0/Cf 可透传到渠道
 * 载荷。校验判据复用 application.dto.ts 的 IsControlCharFree（全 DTO 层一份
 * 正则）；输出侧 sanitizeLogText 仍是独立兜底，二者不互相替代。
 */
describe("通知 title C0/Cf 写面校验", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const validateSend = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendNotificationDto,
    }) as Promise<SendNotificationDto>;
  const validateTest = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendTestDto,
    }) as Promise<SendTestDto>;

  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = ["中文标题", "😀 emoji title", "title with spaces"];

  it.each(bad)("SendNotificationDto.title 含控制字符 %j → 400", async (v) => {
    await expect(validateSend({ content: "c", title: v })).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each(bad)("SendTestDto.title 含控制字符 %j → 400", async (v) => {
    await expect(
      validateTest({
        channels: [AlertChannel.EMAIL],
        title: v,
        content: "c",
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("合法中文/emoji/空格仍通过（不被误伤）", async () => {
    for (const v of good) {
      await expect(
        validateSend({ content: "c", title: v }),
      ).resolves.toBeTruthy();
      await expect(
        validateTest({
          channels: [AlertChannel.EMAIL],
          title: v,
          content: "c",
        }),
      ).resolves.toBeTruthy();
    }
  });
});

/**
 * C0 审计（第二批）：content/taskName/webhookUrl/taskId 此前只有 @IsString，
 * C0/Cf 可透传到渠道载荷与日志。判据复用 application.dto.ts 唯一 decorator
 * （收敛到 common/utils/control-chars）；webhookUrl 只加 C0 判据，不叠加 URL
 * 格式约束——合法 URL 不含 \p{Cc}/\p{Cf}，原样通过。
 */
describe("通知 content/taskName/webhookUrl/taskId C0/Cf 写面校验", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const validateSend = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendNotificationDto,
    }) as Promise<SendNotificationDto>;
  const validateTest = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendTestDto,
    }) as Promise<SendTestDto>;

  const base = { content: "hello" };
  const testBase = {
    channels: [AlertChannel.EMAIL],
    title: "t",
    content: "c",
  };
  const bad = [
    "line\nbreak",
    "carriage\rreturn",
    "\x1b[31m",
    "\x00nul",
    "rtl\u202eevil",
  ];
  const good = ["中文通知", "😀 emoji note", "note with spaces"];
  const fields = ["content", "taskName", "webhookUrl", "taskId"] as const;

  it.each(fields)(
    "SendNotificationDto.%s 含 LF/CR/ESC/NUL → 400",
    async (field) => {
      for (const v of bad) {
        await expect(validateSend({ ...base, [field]: v })).rejects.toThrow(
          BadRequestException,
        );
      }
    },
  );

  it.each(fields)(
    "SendNotificationDto.%s 合法中文/emoji/空格仍通过",
    async (field) => {
      for (const v of good) {
        await expect(
          validateSend({ ...base, [field]: v }),
        ).resolves.toBeTruthy();
      }
    },
  );

  it("合法 URL（含 query/百分号编码）不被 C0 判据误伤", async () => {
    for (const url of [
      "https://example.com/webhook",
      "https://example.com/hook?token=abc123&x=%E4%B8%AD",
    ]) {
      await expect(
        validateSend({ ...base, webhookUrl: url }),
      ).resolves.toBeTruthy();
    }
  });

  it("SendTestDto.content 含 LF/CR/ESC/NUL → 400", async () => {
    for (const v of bad) {
      await expect(validateTest({ ...testBase, content: v })).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it("SendTestDto.content 合法中文/emoji/空格仍通过", async () => {
    for (const v of good) {
      await expect(
        validateTest({ ...testBase, content: v }),
      ).resolves.toBeTruthy();
    }
  });
});

/**
 * ARRAY-LIMIT 反证：两个 channels[] 此前只有 @IsArray + @IsIn(each)，元素数
 * 无上限。admin-web NotificationSettingsPage 的多选来自 GET /notification/channels，
 * 最多就是 6 个已注册渠道；超出枚举长度的元素必是冗余/异常输入（service 的
 * `channels.includes(...)` 扇出也对它们无操作）。超限 → 400，经全局
 * HttpExceptionFilter 映射为可读的 VALIDATION_FAILED + detail 点名 channels。
 */
describe("通知 channels[] 数组上限（写面 DoS 反证）", () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const validateSend = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendNotificationDto,
    }) as Promise<SendNotificationDto>;
  const validateTest = (value: object) =>
    pipe.transform(value, {
      type: "body",
      metatype: SendTestDto,
    }) as Promise<SendTestDto>;

  const allChannels = Object.values(AlertChannel);

  it("上限 = 已注册渠道数 = 6（email/dingtalk/wecom/slack/webhook/feishu，前后端口径一致）", () => {
    expect(NOTIFICATION_CHANNELS_MAX_SIZE).toBe(6);
    expect(allChannels).toHaveLength(6);
  });

  it("SendNotificationDto.channels 超限 → 400，detail 点名 channels", async () => {
    const channels = Array.from(
      { length: NOTIFICATION_CHANNELS_MAX_SIZE + 1 },
      () => AlertChannel.EMAIL,
    );
    const err = await validateSend({ content: "c", channels }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(
      JSON.stringify((err as BadRequestException).getResponse()),
    ).toContain("channels");
  });

  it("SendTestDto.channels 超限 → 400", async () => {
    const channels = Array.from(
      { length: NOTIFICATION_CHANNELS_MAX_SIZE + 1 },
      () => AlertChannel.EMAIL,
    );
    await expect(
      validateTest({ channels, title: "t", content: "c" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("恰好全选所有渠道不被误伤（两个 DTO 都通过）", async () => {
    await expect(
      validateSend({ content: "c", channels: allChannels }),
    ).resolves.toBeTruthy();
    await expect(
      validateTest({ channels: allChannels, title: "t", content: "c" }),
    ).resolves.toBeTruthy();
  });
});
