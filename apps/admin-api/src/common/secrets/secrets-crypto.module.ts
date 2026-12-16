import { Module } from "@nestjs/common";
import { SecretsCryptoService } from "./secrets-crypto.service";

/**
 * ARCH-02：secrets 加密/解密独立模块。
 *
 * 此前 `SecretsCryptoService` 由 TaskModule 导出、ExecutorModule 反向 import
 * 取单例，是 task↔executor 模块环的闭环成因之一。本模块把服务收敛到
 * `common/secrets/`：task 与 executor（以及 agent/ai 等其它消费方）各自显式
 * import 本模块取同一单例，模块依赖方向不再跨 task/executor 互指。
 */
@Module({
  providers: [SecretsCryptoService],
  exports: [SecretsCryptoService],
})
export class SecretsCryptoModule {}
