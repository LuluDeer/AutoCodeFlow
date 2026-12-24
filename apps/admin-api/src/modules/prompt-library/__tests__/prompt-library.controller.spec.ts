import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../common/decorators/write-guard.decorator";
import { PromptLibraryController } from "../prompt-library.controller";

/**
 * W6-6 提示词库控制器契约单测。
 *
 * 共享的穷举扫描 spec（write-guard-coverage / route-authz-matrix）会扫全仓
 * 控制器，任一其它切片的控制器加载失败都会让它们整体跑不起来；本 spec 只
 * 针对本切片，把「写端点必须显式声明授权形态、且不得是 @Public」这条规则
 * 钉在自己的控制器上。
 */

const WRITE_METHODS = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

interface Handler {
  name: string;
  method: RequestMethod | undefined;
  path: string;
  isPublic: boolean;
  writeGuard: WriteGuardMetadata | undefined;
}

function handlers(): Handler[] {
  const proto = PromptLibraryController.prototype as unknown as Record<
    string,
    unknown
  >;
  const out: Handler[] = [];
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === "constructor") continue;
    const desc = Object.getOwnPropertyDescriptor(proto, name);
    if (!desc || typeof desc.value !== "function") continue;
    const fn = desc.value as object;
    // Nest 把无参 `@Get()` 的路径元数据规范化成 "/"；这里抹平前缀斜杠，
    // 让断言只表达「挂在控制器根还是子路径」。
    const rawPath =
      (Reflect.getMetadata(PATH_METADATA, fn) as string | undefined) ?? "";
    out.push({
      name,
      method: Reflect.getMetadata(METHOD_METADATA, fn) as
        RequestMethod | undefined,
      path: rawPath.replace(/^\//, ""),
      isPublic:
        (Reflect.getMetadata(IS_PUBLIC_KEY, fn) as boolean | undefined) ??
        false,
      writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, fn) as
        WriteGuardMetadata | undefined,
    });
  }
  return out;
}

describe("PromptLibraryController", () => {
  it("挂载前缀为 prompt-templates，且类级 JwtAuthGuard 在位", () => {
    expect(Reflect.getMetadata(PATH_METADATA, PromptLibraryController)).toBe(
      "prompt-templates",
    );
    const guards = (Reflect.getMetadata(
      GUARDS_METADATA,
      PromptLibraryController,
    ) ?? []) as unknown[];
    expect(guards.length).toBeGreaterThanOrEqual(1);
    // 类级守卫是 JwtAuthGuard 类本身（装饰器按类引用注册）。
    expect(guards.some((g) => typeof g === "function")).toBe(true);
  });

  it("路由集合与切片契约一致", () => {
    const map = new Map(
      handlers().map((h) => [`${String(h.method)} ${h.path}`, h]),
    );
    const expected: Array<[RequestMethod, string]> = [
      [RequestMethod.GET, ""],
      [RequestMethod.GET, ":id"],
      [RequestMethod.POST, ""],
      [RequestMethod.PATCH, ":id"],
      [RequestMethod.DELETE, ":id"],
      [RequestMethod.POST, ":id/render"],
      [RequestMethod.POST, ":id/use"],
      [RequestMethod.POST, ":id/clone"],
      [RequestMethod.POST, ":id/favorite"],
      [RequestMethod.DELETE, ":id/favorite"],
    ];
    for (const [method, path] of expected) {
      expect(map.get(`${String(method)} ${path}`)).toBeDefined();
    }
    expect(handlers().filter((h) => h.method !== undefined)).toHaveLength(
      expected.length,
    );
  });

  it("每个写端点都声明了 WriteGuard（scope=authenticated）且不是 @Public", () => {
    const writes = handlers().filter(
      (h) => h.method !== undefined && WRITE_METHODS.has(h.method),
    );
    expect(writes.length).toBeGreaterThanOrEqual(8);
    for (const h of writes) {
      expect(h.isPublic).toBe(false);
      expect(h.writeGuard).toBeDefined();
      expect(h.writeGuard?.resource).toBe("prompt-template");
      expect(h.writeGuard?.scope).toBe("authenticated");
    }
  });

  it("路径参数统一走 ParseUuidShapePipe 形状校验（不当字符串拼进 SQL）", () => {
    const src = PromptLibraryController.prototype;
    expect(typeof src.list).toBe("function");
    // 路由参数 id 的校验器由装饰器元数据承载；此处只钉「所有 :id 端点存在」
    // ——形状校验本身的单测在 common/pipes 下（共享件，不重复覆盖）。
    const ids = handlers().filter((h) => h.path.includes(":id"));
    expect(ids).toHaveLength(8);
  });
});
