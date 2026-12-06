import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { map } from "rxjs/operators";

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<T, any> {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const httpCtx = context.switchToHttp();
    const response = httpCtx.getResponse();
    // SEC(cache-headers): admin-api 的信封响应绝大多数是账号/租户敏感数据
    // （令牌、API Key、用户与系统配置、审计日志等）。浏览器/CDN 若自行缓存
    // JSON，用户登出后仍可能从缓存读到他人数据。这里在全局拦截器里统一钉死
    // no-store，覆盖 auth/users/config/api-keys/event-subscriptions/audit 等
    // 所有走 Nest 响应链的端点——不为改而改，而是此前确实没有任何一处设置。
    //
    // 边界：
    // - /uploads 由 express.static 在 Nest 之外挂载，不经本拦截器（其鉴权由
    //   upload-auth.middleware.ts 负责），缓存策略需在 nginx/静态层另行设定。
    // - SSE/媒体直写端点（metrics-stream、ai-media 等）在 handler 内自行
    //   setHeader("Cache-Control", "no-cache" / "private, no-store")，时序在
    //   本拦截器之后，仍由端点最终决定；两者都是不可缓存指令，语义一致。
    if (
      response &&
      typeof response.setHeader === "function" &&
      (typeof response.getHeader !== "function" ||
        !response.getHeader("Cache-Control"))
    ) {
      response.setHeader("Cache-Control", "no-store");
    }
    return next.handle().pipe(
      map((data) => ({
        code: response.statusCode ?? 200,
        message: "success",
        data: data ?? null,
      })),
    );
  }
}
