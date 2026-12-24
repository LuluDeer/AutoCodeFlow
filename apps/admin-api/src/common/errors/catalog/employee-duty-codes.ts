import type { ErrorCodeDef } from "../error-code-def";

export const EMPLOYEE_DUTY_CODES: Record<string, ErrorCodeDef> = {
  EMPLOYEE_DUTY_CHARTER_NOT_FOUND: {
    status: 404,
    zh: "值守职责配置不存在",
    en: "Duty charter not found",
  },
  EMPLOYEE_DUTY_RUN_NOT_FOUND: {
    status: 404,
    zh: "值守巡检记录不存在",
    en: "Duty run record not found",
  },
  EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND: {
    status: 400,
    zh: "归属数字员工不存在",
    en: "Owning digital employee not found",
  },
  EMPLOYEE_DUTY_INVALID_SCOPE_TYPE: {
    status: 400,
    zh: "职责范围类型不合法",
    en: "Invalid duty scope type",
  },
  EMPLOYEE_DUTY_INVALID_ACTION_TYPE: {
    status: 400,
    zh: "动作类型不合法",
    en: "Invalid action type",
  },
  EMPLOYEE_DUTY_INTERVAL_INVALID: {
    status: 400,
    zh: "巡检周期必须在 5 到 1440 分钟之间",
    en: "Duty interval must be between 5 and 1440 minutes",
  },
  EMPLOYEE_DUTY_VERSION_CONFLICT: {
    status: 409,
    zh: "配置版本已被他人修改，请刷新后重试",
    en: "Duty charter version has changed; refresh and retry",
  },
  EMPLOYEE_DUTY_ACTION_UNSUPPORTED: {
    status: 400,
    zh: "该动作类型暂未开放",
    en: "This action type is not supported yet",
  },
  EMPLOYEE_DUTY_SCOPE_REF_REQUIRED: {
    status: 400,
    zh: "该职责范围类型必须填写范围引用",
    en: "A scope reference is required for this duty scope type",
  },
};
