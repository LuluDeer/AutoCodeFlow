import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { SendNotificationDto, SendTestDto } from "../dto/send-notification.dto";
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
