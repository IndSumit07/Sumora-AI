import { paymentWebhook } from "./controllers/payment.controller.js";
import mongoose from "mongoose";
import { redis } from "./services/redis.service.js";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";

/* require all the routes here */
import authRouter from "./routes/auth.routes.js";
import interviewRouter from "./routes/interview.routes.js";
import paymentRouter from "./routes/payment.routes.js";
import feedbackRouter from "./routes/feedback.routes.js";

const app = express();

/* ── Trust Render's proxy so express-rate-limit reads the real client IP ── */
app.set("trust proxy", 1);

/* ── Security headers ── */
app.use(helmet());

/* ── CORS ── */
export const ALLOWED_ORIGINS = [
  "https://www.sumoraai.in",
  "https://sumoraai.in",
  "http://localhost:5173",
  "http://localhost",       // Docker: Nginx serves client on port 80
  "http://localhost:80",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow server-to-server / curl requests (no origin header)
      if (!origin) return callback(null, true);
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      callback(new Error(`CORS: origin '${origin}' not allowed`));
    },
    credentials: true,
  }),
);

/* ── Body parsing with size limits ── */
// Signature verification requires the original bytes, before JSON parsing.
app.post("/api/payment/webhook", express.raw({ type: "application/json", limit: "256kb" }), paymentWebhook);
app.use(["/api/interview/end", "/api/interview/checkpoint"], express.json({ limit: "512kb" }));
app.use("/api/interview", express.json({ limit: "96kb" }));
app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: false, limit: "16kb" }));
app.use(cookieParser());

/* ── Disable fingerprinting ── */
app.disable("x-powered-by");

/* ── Routes ── */
app.use("/api/auth", authRouter);
app.use("/api/interview", interviewRouter);
app.use("/api/payment", paymentRouter);
app.use("/api/feedback", feedbackRouter);

/* ── Health check (used by client to detect cold-start) ── */
app.get("/api/health", (_req, res) => res.status(200).json({ status: "ok" }));

app.get("/api/ready", (_req, res) => {
  const ready = mongoose.connection.readyState === 1 && redis.status === "ready";
  res.status(ready ? 200 : 503).json({ ready });
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === "entity.too.large" || error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ message: "Request too large." });
  }
  if (error.type === "entity.parse.failed" || error.name === "MulterError") {
    return res.status(400).json({ message: "Invalid request." });
  }
  console.error("Request failed", error.name);
  res.status(500).json({ message: "Request failed. Please try again." });
});

export default app;
