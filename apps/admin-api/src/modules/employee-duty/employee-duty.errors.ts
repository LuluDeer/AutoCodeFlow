import { HttpException } from "@nestjs/common";

/**
 * W4-7：值守职责域业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 透出），
 * 但错误码表取本分片本地常量——分片尚未合并进全局 `error-codes.ts` 合并点时
 * 也能独立编译与运行；lead 完成合并后两套定义自然同源。
 *
 * 错误码全部为字符串字面量，状态码缺省 400；不继承 AppError：避免对未注册码
 * 做目录空指针解引用。
 */

/** 本地错误码定义（普通对象，非 `as const` / freeze，不进 enum-drift 扫描面）。 */
const ERROR_DEFS: Record<string, { status: number; message: string }> = {
  EMPLOYEE_DUTY_CHARTER_NOT_FOUND: {
    status: 404,
    message: "值守职责配置不存在",
  },
  EMPLOYEE_DUTY_RUN_NOT_FOUND: {
    status: 404,
    message: "值守巡检记录不存在",
  },
  EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND: {
    status: 400,
    message: "归属数字员工不存在",
  },
  EMPLOYEE_DUTY_INVALID_SCOPE_TYPE: {
    status: 400,
    message: "职责范围类型不合法",
  },
  EMPLOYEE_DUTY_INVALID_ACTION_TYPE: {
    status: 400,
    message: "动作类型不合法",
  },
  EMPLOYEE_DUTY_INTERVAL_INVALID: {
    status: 400,
    message: "巡检周期必须在 5 到 1440 分钟之间",
  },
  EMPLOYEE_DUTY_VERSION_CONFLICT: {
    status: 409,
    message: "配置版本已被他人修改，请刷新后重试",
  },
  EMPLOYEE_DUTY_ACTION_UNSUPPORTED: {
    status: 400,
    message: "该动作类型暂未开放",
  },
  EMPLOYEE_DUTY_SCOPE_REF_REQUIRED: {
    status: 400,
    message: "该职责范围类型必须填写范围引用",
  },
  EMPLOYEE_DUTY_SKILL_NOT_FOUND: {
    status: 400,
    message: "技能不存在或已停用",
  },
  EMPLOYEE_DUTY_SKILL_TARGET_MISSING: {
    status: 400,
    message: "run_skill 动作必须配置技能目标",
  },
  EMPLOYEE_DUTY_INVALID_PRECHECK_CONFIG: {
    status: 400,
    message: "零 token 预检配置不合法",
  },
  EMPLOYEE_DUTY_PRECHECK_URL_REQUIRED: {
    status: 400,
    message: "http_health 预检必须配置合法的 HTTP(S) URL",
  },
};

export class EmployeeDutyError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = ERROR_DEFS[code];
    const status = def?.status ?? 400;
    const message = def?.message ?? code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
