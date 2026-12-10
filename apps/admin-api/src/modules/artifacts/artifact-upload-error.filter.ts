import { ArgumentsHost, Catch, ExceptionFilter } from "@nestjs/common";
import { MulterError } from "multer";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { HttpExceptionFilter } from "../../common/filters/http-exception.filter";

/**
 * P2-2：上传路由的 multer 超限归一。
 *
 * FileInterceptor 在 handler 之前抛 `MulterError('LIMIT_FILE_SIZE')`，
 * 原先走全局 filter 的 `HttpException` 分支 ⇒ 413 + errorCode=null，
 * 与 service 的二次校验（100MB → AppError(ARTIFACT_TOO_LARGE)，400）口径不一致。
 * 这里只把这一确定性的超限码映射成同一个稳定 400 码；其它异常原样交给
 * 全局 filter 处理，避免本路由的错误响应形状与别处漂移。
 */
@Catch()
export class ArtifactUploadExceptionFilter implements ExceptionFilter {
  private readonly fallback = new HttpExceptionFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    const err = exception as { code?: unknown } | null;
    if (
      exception instanceof MulterError ||
      (exception instanceof Error && err?.code === "LIMIT_FILE_SIZE")
    ) {
      this.fallback.catch(new AppError(ErrorCode.ARTIFACT_TOO_LARGE), host);
      return;
    }
    this.fallback.catch(exception, host);
  }
}
