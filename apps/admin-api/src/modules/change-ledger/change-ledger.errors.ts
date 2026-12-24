import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";

/**
 * W4-9：变更账本业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 透出），
 * 码表取本分片本地定义——分片尚未合并进 `error-codes.ts` 合并点时也能独立编译
 * 与运行；lead 完成合并后两套定义自然同源。状态码缺省 400。
 *
 * 不继承 AppError：避免对未注册码做 `ERROR_CATALOG[code].status` 的空指针解引用。
 * 错误码使用小写点分字面量（如 `change_ledger.not_found`），不登记全大写常量
 * 对象，避免与枚举漂移豁免表冲突。
 */
const CHANGE_LEDGER_DEFS: Record<string, ErrorCodeDef> = {
  /** 按 id 寻址不到账本条目。 */
  "change_ledger.not_found": {
    status: 404,
    zh: "变更记录 {{id}} 不存在",
    en: "Change ledger entry {{id}} not found",
  },
  /** 原条目已被回滚，重复回滚被拒。 */
  "change_ledger.already_rolled_back": {
    status: 409,
    zh: "该变更已被回滚，不能重复回滚",
    en: "This change has already been rolled back and cannot be rolled back again",
  },
  /** 资产已有后续修改，未显式允许覆盖漂移时拒绝回滚。 */
  "change_ledger.state_diverged": {
    status: 409,
    zh: "资产已有后续修改，回滚将覆盖后续改动；如确认仍要回滚，请显式允许",
    en: "The asset has later modifications; rolling back would overwrite them. Confirm explicitly to proceed",
  },
  /** 回滚类型的条目不允许再次回滚（不做反向恢复）。 */
  "change_ledger.rollback_not_allowed": {
    status: 409,
    zh: "回滚事件本身不允许再次回滚",
    en: "A rollback entry cannot be rolled back again",
  },
  /** 配置键名 / 标记属于敏感凭据，禁止经账本回滚。 */
  "change_ledger.secret_key_forbidden": {
    status: 400,
    zh: "该配置项属于敏感凭据，禁止通过账本回滚",
    en: "This configuration item holds sensitive credentials and cannot be rolled back via the ledger",
  },
  /** 回滚执行过程中业务回写失败。 */
  "change_ledger.rollback_failed": {
    status: 500,
    zh: "回滚执行失败，请稍后重试",
    en: "Rollback failed; please try again later",
  },
  /** 非管理员无权查看系统配置类变更记录。 */
  "change_ledger.forbidden": {
    status: 403,
    zh: "无权查看该类变更记录",
    en: "Not authorized to view this change record",
  },
  /** 账本不支持该资产类型的回滚。 */
  "change_ledger.unsupported_asset": {
    status: 400,
    zh: "不支持回滚的资产类型",
    en: "Unsupported asset type for rollback",
  },
};

export class ChangeLedgerError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = CHANGE_LEDGER_DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
