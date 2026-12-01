import { NestFactory } from "@nestjs/core";
import { ValidationPipe, Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import cors from "cors";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { ADMIN_COOKIE_NAME } from "./admin/admin.constants";
import { AppModule } from "./app.module";
import { AllExceptionsFilter } from "./common/all-exceptions.filter";
import { adminUiOrigin, corsOrigins, envInt, isProduction } from "./config/env";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Nest's default logger is fine; sensitive values are never logged by it.
    abortOnError: false,
    rawBody: true,
  });

  // One reverse proxy (nginx / Caddy / a platform load balancer) in front of the
  // API. Trusting exactly one hop keeps req.ip meaningful for OTP rate limits.
  if ((process.env.TRUST_PROXY || "true") !== "false") {
    app.set("trust proxy", 1);
  }

  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.useBodyParser("json", { limit: "100kb" });
  app.useBodyParser("urlencoded", { limit: "100kb", extended: true });

  const allowedOrigins = new Set(corsOrigins());
  const brandCors = cors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      // Server-to-server calls and curl have no Origin header.
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin)) return callback(null, true);
      // Local development only.
      if (!isProduction() && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} is not allowed`), false);
    },
    credentials: false,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-API-Key", "Authorization", "X-Request-Id", "X-Tracking-Secret"],
    exposedHeaders: ["X-Request-Id"],
    maxAge: 600,
  });

  // Admin routes are browser-facing but never share a CORS policy with the
  // brand dashboard. Credentials are allowed because the admin session is an
  // httpOnly cookie; the brand dashboard continues to use its API key server-side.
  const adminCors = cors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      if (origin === adminUiOrigin()) return callback(null, true);
      return callback(new Error(`Origin ${origin} is not allowed for /admin`), false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "X-Requested-With",
      "Idempotency-Key",
      "X-Request-Id",
    ],
    exposedHeaders: ["X-Request-Id"],
    maxAge: 600,
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const path = req.path || "";
    if (path === "/admin" || path.startsWith("/admin/")) {
      return adminCors(req, res, next);
    }
    return brandCors(req, res, next);
  });

  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  // OpenAPI is a staging-only convenience. It is not exposed in production.
  if ((process.env.NODE_ENV || "").toLowerCase() === "staging") {
    const swaggerConfig = new DocumentBuilder()
      .setTitle("Rati Admin API")
      .setDescription("Super-admin API. Authenticate with the rati_admin_session cookie.")
      .setVersion("1.0")
      .addCookieAuth(ADMIN_COOKIE_NAME)
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("admin/docs", app, document);
  }

  const port = envInt("PORT", 3002);
  await app.listen(port, "0.0.0.0");

  const logger = new Logger("Bootstrap");
  logger.log(`Rati API listening on port ${port} (env: ${process.env.NODE_ENV || "development"})`);
  if (!isProduction()) {
    logger.warn("Development mode: development OTP fallback may be enabled (OTP_DEV_MODE).");
  }
}

void bootstrap().catch((err) => {
  // Printed once, without a stack full of environment values.
  console.error("[Rati API] Fatal bootstrap error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
