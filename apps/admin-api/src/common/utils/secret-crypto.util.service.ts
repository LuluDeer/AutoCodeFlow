/**
 * 兼容 re-export 占位（ARCH-02）：实现已迁至 `common/secrets/`。
 *
 * 新代码请直接从 `../secrets/secrets-crypto.service` 导入；本文件仅为既有
 * 调用方保留旧路径，避免大批量改 import。不要在此文件新增实现。
 */
export { SecretsCryptoService } from "../secrets/secrets-crypto.service";
