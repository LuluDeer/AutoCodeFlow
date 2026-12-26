import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from "@nestjs/common";
import { HttpExceptionFilter } from "../../common/filters/http-exception.filter";
import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W4-1：网关面本地异常过滤器。
 *
 * `LlmGatewayError` 直出 OpenAI 风格错误体 `{error:{message,type,code}}`，不套
 * 全局信封；其余异常回落全局 `HttpExceptionFilter`（与 artifact 上传过滤器同形）。
 */
@Catch()
export class LlmGatewayExceptionFilter implements ExceptionFilter {
  private readonly fallback = new HttpExceptionFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof LlmGatewayError) {
      const res = host.switchToHttp().getResponse<{
        headersSent?: boolean;
        writableEnded?: boolean;
        end?: () => void;
        status: (code: number) => { json: (body: unknown) => void };
      }>();
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end?.();
        }
        return;
      }
      res.status(exception.getStatus()).json({ error: exception.openai });
      return;
    }
    this.fallback.catch(exception, host);
  }
}

// 供守卫 / 控制器类型断言：网关异常本质仍是 HttpException。
export type GatewayHttpException = HttpException;
