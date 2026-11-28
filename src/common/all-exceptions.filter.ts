import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { isProduction } from "../config/env";
import { REQUEST_ID_HEADER } from "./request-id.middleware";

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId?: string;
  path: string;
  timestamp: string;
}

const PRISMA_ERROR_MAP: Record<string, { status: number; message: string }> = {
  P2002: { status: HttpStatus.CONFLICT, message: "A record with this value already exists" },
  P2003: { status: HttpStatus.BAD_REQUEST, message: "Related record does not exist" },
  P2025: { status: HttpStatus.NOT_FOUND, message: "Record not found" },
};

/**
 * Single error shape for the whole API. Internal details and stack traces are
 * logged, never returned to the client in production.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string }>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = "Internal Server Error";
    let message: string | string[] = "An unexpected error occurred";
    let code = "INTERNAL_ERROR";

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const payload = exception.getResponse();
      if (typeof payload === "string") {
        message = payload;
      } else if (payload && typeof payload === "object") {
        const body = payload as { message?: string | string[]; error?: string; code?: string };
        message = body.message ?? exception.message;
        error = body.error ?? exception.name;
        if (body.code) code = body.code;
      }
      if (code === "INTERNAL_ERROR") {
        code =
          status === HttpStatus.BAD_REQUEST
            ? "BAD_REQUEST"
            : status === HttpStatus.UNAUTHORIZED
              ? "UNAUTHORIZED"
              : status === HttpStatus.FORBIDDEN
                ? "FORBIDDEN"
                : status === HttpStatus.NOT_FOUND
                  ? "NOT_FOUND"
                  : status === HttpStatus.CONFLICT
                    ? "CONFLICT"
                    : status === HttpStatus.TOO_MANY_REQUESTS
                      ? "RATE_LIMITED"
                      : status === HttpStatus.GONE
                        ? "GONE"
                        : `HTTP_${status}`;
      }
    } else if (exception && typeof exception === "object" && "code" in exception) {
      const code = String((exception as { code?: unknown }).code);
      const mapped = PRISMA_ERROR_MAP[code];
      if (mapped) {
        status = mapped.status;
        error = HttpStatus[mapped.status] ?? "Error";
        message = mapped.message;
      }
    }

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.originalUrl} -> ${status} [${request.requestId ?? "-"}]`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      if (isProduction()) {
        message = "An unexpected error occurred";
      }
    } else if (status !== HttpStatus.NOT_FOUND) {
      this.logger.warn(
        `${request.method} ${request.originalUrl} -> ${status}: ${
          Array.isArray(message) ? message.join("; ") : message
        } [${request.requestId ?? "-"}]`,
      );
    }

    const requestPath = request.originalUrl?.split("?")[0] ?? request.path;
    if (requestPath === "/admin" || requestPath.startsWith("/admin/")) {
      if (response.headersSent) return;
      response.setHeader(REQUEST_ID_HEADER, request.requestId ?? "");
      response.status(status).json({
        code,
        message: Array.isArray(message) ? message.join("; ") : message,
        requestId: request.requestId ?? "",
      });
      return;
    }

    const body: ErrorBody = {
      statusCode: status,
      error,
      message,
      requestId: request.requestId,
      path: requestPath,
      timestamp: new Date().toISOString(),
    };

    if (response.headersSent) return;
    response.setHeader(REQUEST_ID_HEADER, request.requestId ?? "");
    response.status(status).json(body);
  }
}
