import { AppError } from "../../common/errors/app-error";
import { validateRegisterIdentityFields } from "./executor-register-validate.util";

/**
 * R37-A4：PATCH /api/executors/:id 元数据的入站校验闸（register 同口径）。
 *
 * 直接复用 register 身份字段的单一事实源 `validateRegisterIdentityFields`：
 *   · tags 为 simple-array 列，元素含逗号会被劈裂成额外标签，非数组输入
 *     改变类型契约 ⇒ 400；
 *   · tags 64 项 × 64 字节、description ≤300 字节、groupName ≤255 字节且禁
 *     控制字符/引号/反斜杠/反引号 ⇒ 400；
 *   · 非法一律抛稳定 400 `EXECUTOR_REGISTER_FIELD_INVALID`（field/reason 进
 *     参数，不回显原始脏值）且发生在任何 DB 读/写之前。
 *
 * 抽成独立纯函数（零 DI）：executor.service.ts 已在体量基线顶格，只接一行
 * 调用，判据本身与 register 保持逐字同源，杜绝两份拷贝漂移。
 */
export function assertValidExecutorMetadata(data: {
  tags?: string[] | null;
  description?: string | null;
  groupName?: string | null;
}): void {
  const invalid = validateRegisterIdentityFields(data);
  if (invalid) {
    throw new AppError("EXECUTOR_REGISTER_FIELD_INVALID", invalid);
  }
}
