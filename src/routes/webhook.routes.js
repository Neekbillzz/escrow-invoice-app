const express = require("express");
const crypto = require("crypto");
const prisma = require("../lib/prisma");
const config = require("../config/env");

const router = express.Router();

// POST /api/webhooks/paystack
router.post("/paystack", async (req, res) => {
  try {
    if (!config.paystackSecretKey) {
      console.error("PAYSTACK_SECRET_KEY missing for webhook verification");
      return res.status(500).json({ error: "Webhook secret not configured" });
    }

    const signature = req.headers["x-paystack-signature"];
    if (!signature || !req.rawBody) {
      return res.status(401).json({ error: "Missing signature or raw body" });
    }

    const expectedSignature = crypto
      .createHmac("sha512", config.paystackSecretKey)
      .update(req.rawBody)
      .digest("hex");

    const sigBuffer = Buffer.from(signature, "utf8");
    const expBuffer = Buffer.from(expectedSignature, "utf8");

    if (
      sigBuffer.length !== expBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, expBuffer)
    ) {
      return res.status(401).json({ error: "Invalid Paystack signature" });
    }

    const event = req.body;
    const eventType = event?.event;
    const data = event?.data || {};
    const reference = data?.reference;

    if (eventType === "charge.success" && reference) {
      const paystackRef = `${reference}:charge.success`;
      const amountKobo = Number(data.amount) || 0;

      // Locate invoice via metadata.invoiceId or initial TransactionLog
      let invoiceId = data.metadata?.invoiceId;

      if (!invoiceId) {
        const initLog = await prisma.transactionLog.findUnique({
          where: { paystackRef: reference },
        });
        invoiceId = initLog?.invoiceId;
      }

      if (invoiceId) {
        const invoice = await prisma.invoice.findUnique({
          where: { id: invoiceId },
        });

        if (invoice) {
          const nextStatus = invoice.isEscrow ? "IN_ESCROW" : "PAID";
          const now = new Date();

          await prisma.$transaction(async (tx) => {
            await tx.invoice.update({
              where: { id: invoice.id },
              data: {
                status: nextStatus,
                paidAt: invoice.paidAt || now,
              },
            });

            // Avoid duplicate log failure if Paystack retries the same webhook
            await tx.transactionLog.upsert({
              where: { paystackRef },
              update: {
                eventType,
                amountKobo: amountKobo || invoice.totalKobo,
                rawPayload: event,
              },
              create: {
                invoiceId: invoice.id,
                paystackRef,
                eventType,
                amountKobo: amountKobo || invoice.totalKobo,
                rawPayload: event,
              },
            });
          });
        }
      }
    }

    // Always acknowledge receipt to Paystack quickly
    return res.sendStatus(200);
  } catch (err) {
    console.error("Paystack webhook error:", err);
    return res.status(500).json({ error: "Webhook handling failed" });
  }
});

module.exports = router;
