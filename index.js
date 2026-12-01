require("dotenv").config();
const express = require("express");
const cors = require("cors");
const config = require("./src/config/env");
const prisma = require("./src/lib/prisma");
const authRoutes = require("./src/routes/auth.routes");
const invoiceRoutes = require("./src/routes/invoice.routes");
const paymentRoutes = require("./src/routes/payment.routes");
const webhookRoutes = require("./src/routes/webhook.routes");

const app = express();

const allowedOrigins = [
  process.env.FRONTEND_URL,
  "http://localhost:5173",
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  }),
);

// Preserve raw body buffer for Paystack HMAC-SHA512 webhook verification
app.use(
  express.json({
    verify: (req, _res, buf) => {
      if (
        req.originalUrl.startsWith("/api/webhooks/paystack") ||
        req.originalUrl.startsWith("/api/webhooks/webhook") ||
        req.originalUrl.startsWith("/api/payments/webhook")
      ) {
        req.rawBody = buf;
      }
    },
  }),
);

// Health & database connectivity check
app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected" });
  } catch (err) {
    console.error("Health check error:", err);
    res.status(500).json({ status: "error", database: "disconnected" });
  }
});

// Routes
app.use("/api/auth", authRoutes);

app.use("/api/invoices", invoiceRoutes);

app.use("/api/payments", paymentRoutes);

app.use("/api/webhooks", webhookRoutes);

// 404 fallback
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

const server = app.listen(config.port, () => {
  console.log(`Server running on port ${config.port}`);
});
