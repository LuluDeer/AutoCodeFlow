import { Inject, Injectable, Optional } from "@nestjs/common";
import type { DataSource } from "typeorm";

/**
 * 反证夹具：**上一轮 P0 的逐字形态**。
 *
 * `import type` 引 `DataSource`（运行期不存在该绑定），构造参数没有 `@Inject` 兜底。
 * `emitDecoratorMetadata` 因此发不出一个可当 token 的值：
 *
 *   - `tsc`（生产构建，有跨文件类型信息）→ `Function`
 *   - ts-jest 的 `transpileModule`（isolatedModules，看不到 import 是不是纯类型）→ `Object`
 *
 * 两个值都必然在 provider 注册表里查不到 ⇒ `UnknownDependenciesException` —>
 * 整个模块装配失败。本文件只被判据 spec import，**不进入 AppModule 图**，
 * 所以它平时不会污染真实判据的结果。
 */
@Injectable()
export class ImportTypePortFixture {
  constructor(private readonly dataSource: DataSource) {
    void this.dataSource;
  }
}

/** 反证夹具的正面对照：同样的 `import type`，但补了显式 token ⇒ 判据必须放行。 */
@Injectable()
export class ExplicitTokenFixture {
  constructor(
    @Inject("DATA_SOURCE")
    private readonly dataSource: DataSource,
  ) {
    void this.dataSource;
  }
}

/**
 * 反证夹具：`import type` + `@Optional()`。
 *
 * 结构上同样不可当 token，但 Nest 对 optional 依赖查不到时**不抛错**（注入 undefined），
 * 所以它不构成装配失败 ⇒ 判据必须**不**报它（库里 9 处 `X | null` + `@Optional()`
 * 全靠这条语义放行，见 checker 的 findStructuralViolations 头注）。
 */
@Injectable()
export class OptionalImportTypeFixture {
  constructor(
    @Optional()
    private readonly dataSource?: DataSource | null,
  ) {
    void this.dataSource;
  }
}
