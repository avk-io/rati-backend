import { Injectable, NestMiddleware, Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

type TimedRequest = Request & { requestId?: string };

/**
 * Access log with method, path, status and duration. Bodies and headers are
 * never logged so API keys and OTPs cannot leak into log storage.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger("HTTP");

  use(req: TimedRequest, res: Response, next: NextFunction) {
    const started = Date.now();
    res.on("finish", () => {
      const duration = Date.now() - started;
      const line = `${req.method} ${req.originalUrl?.split("?")[0]} ${res.statusCode} ${duration}ms [${
        req.requestId ?? "-"
      }]`;
      if (res.statusCode >= 500) this.logger.error(line);
      else if (res.statusCode >= 400) this.logger.warn(line);
      else this.logger.log(line);
    });
    next();
  }
}
