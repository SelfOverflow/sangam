import type { ErrorResponse, HealthResponse } from "@sangam/shared";
import cors from "cors";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type { AppConfig } from "./config";

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  void req;
  if (res.headersSent) {
    next(err);
    return;
  }
  const body: ErrorResponse = { error: "Internal Server Error" };
  res.status(500).json(body);
}

export function createApp(config: AppConfig): Express {
  const app = express();
  app.disable("x-powered-by");

  const allowAll = config.corsOrigins.includes("*");
  const allowedOrigins = new Set(config.corsOrigins);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowAll || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
    }),
  );

  app.get("/health", (_req, res) => {
    const body: HealthResponse = { status: "ok" };
    res.status(200).json(body);
  });

  app.use((_req, res) => {
    const body: ErrorResponse = { error: "Not Found" };
    res.status(404).json(body);
  });

  app.use(errorHandler);
  return app;
}
