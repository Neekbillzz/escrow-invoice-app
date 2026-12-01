const express = require("express");
const crypto = require("crypto");
const prisma = require("../lib/prisma");
const config = require("../config/env");
const { requireAuth } = require("../middleware/auth");
const { koboToNaira, generateReference } = require("../utils/money");

const router = express.Router();

// POST /api/payments/initialize/:invoiceId — Start Paystack checkout for an invoice
router.post("/initialize/:invoiceId", async (req, res) => {
  try {
    if (!config.paystackSecretKey) {
      return res
        .status(500)
        .json({ error: "PAYSTACK_SECRET_KEY is not configured" });
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.invoiceId },
      include: {
        user: { select: { businessName: true, email: true } },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found" });
    }

    if (invoice.status === "CANCELLED") {
      return res
        .status(400)
        .json({ error: "Cancelled invoices cannot be paid" });
    }

    if (["PAID", "IN_ESCROW", "RELEASED"].includes(invoice.status)) {
      return res
        .status(400)
        .json({ error: `Invoice is already ${invoice.status}` });
    }

    // Generate a unique Paystack reference per initialization attempt
    const paystackRef = generateReference("PAY");

    const frontendBaseUrl =
      process.env.FRONTEND_URL || req.headers.origin || "http://localhost:5173";

    const paystackResponse = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.paystackSecretKey}`,
          "Content-Type": "application/json",
        },

        body: JSON.stringify({
          email: invoice.clientEmail,
          callback_url: `${frontendBaseUrl}/invoices/${invoice.id}`,
          amount: invoice.totalKobo, // Already in Kobo
          reference: paystackRef,
          metadata: {
            invoiceId: invoice.id,
            invoiceReference: invoice.reference,
            isEscrow: invoice.isEscrow,
            merchantBusiness: invoice.user?.businessName || "",
          },
        }),
      },
    );

    const paystackData = await paystackResponse.json();

    if (!paystackResponse.ok || !paystackData.status) {
      console.error("Paystack initialize error:", paystackData);
      return res.status(502).json({
        error: paystackData.message || "Failed to initialize Paystack payment",
      });
    }

    await prisma.transactionLog.create({
      data: {
        invoiceId: invoice.id,
        paystackRef,
        eventType: "payment.initialized",
        amountKobo: invoice.totalKobo,
        rawPayload: paystackData,
      },
    });

    return res.status(200).json({
      message: "Payment initialized",
      reference: paystackRef,
      invoiceReference: invoice.reference,
      amountKobo: invoice.totalKobo,
      amountNaira: koboToNaira(invoice.totalKobo),
      isEscrow: invoice.isEscrow,
      authorization_url: paystackData.data.authorization_url,
      access_code: paystackData.data.access_code,
    });
  } catch (err) {
    console.error("Initialize payment error:", err);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/payments/release/:invoiceId — Release funds held in escrow
router.post("/release/:invoiceId", requireAuth, async (req, res) => {
  try {
    const invoice = await prisma.invoice.findFirst({
      where: {
        id: req.params.invoiceId,
        userId: req.user.id,
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found" });
    }

    if (!invoice.isEscrow) {
      return res
        .status(400)
        .json({ error: "This invoice is not an escrow invoice" });
    }

    if (invoice.status !== "IN_ESCROW") {
      return res.status(400).json({
        error: `Cannot release funds when invoice status is ${invoice.status}`,
      });
    }

    const now = new Date();
    const releaseRef = generateReference("REL");

    const updatedInvoice = await prisma.$transaction(
      async (tx) => {
        const current = await tx.invoice.findUnique({
          where: { id: invoice.id },
        });

        if (!current || current.status !== "IN_ESCROW") {
          const err = new Error(
            `Cannot release funds when invoice status is ${current?.status || "UNKNOWN"}`,
          );
          err.statusCode = 400;
          throw err;
        }

        const saved = await tx.invoice.update({
          where: { id: invoice.id },
          data: {
            status: "RELEASED",
            releasedAt: now,
          },
          include: { items: true },
        });

        await tx.transactionLog.create({
          data: {
            invoiceId: invoice.id,
            paystackRef: releaseRef,
            eventType: "escrow.released",
            amountKobo: invoice.totalKobo,
            rawPayload: {
              releasedByUserId: req.user.id,
              releasedAt: now.toISOString(),
              invoiceReference: invoice.reference,
            },
          },
        });

        return saved;
      },
      {
        maxWait: 15000,
        timeout: 15000,
      },
    );

    return res.json({
      message: "Escrow funds released",
      invoice: {
        ...updatedInvoice,
        totalNaira: koboToNaira(updatedInvoice.totalKobo),
      },
    });
  } catch (err) {
    if (err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    console.error("Release escrow error:", err);
    return res.status(500).json({ error: "Failed to release escrow funds" });
  }
});

// Shared helper to mark a successful Paystack transaction once
async function finalizeSuccessfulPayment(paystackTx) {
  const reference = paystackTx?.reference;
  const verifiedRef = `${reference}:verified`;
  const invoiceId = paystackTx?.metadata?.invoiceId;

  return prisma.$transaction(
    async (tx) => {
      const existingVerifiedLog = await tx.transactionLog.findUnique({
        where: { paystackRef: verifiedRef },
      });

      const invoice = invoiceId
        ? await tx.invoice.findUnique({
            where: { id: invoiceId },
            include: { items: true, logs: true },
          })
        : await tx.invoice.findFirst({
            where: { reference },
            include: { items: true, logs: true },
          });

      if (!invoice) {
        return { notFound: true };
      }

      if (existingVerifiedLog || invoice.status !== "PENDING") {
        return { alreadyProcessed: true, invoice };
      }

      if (
        paystackTx?.amount !== undefined &&
        paystackTx?.amount !== null &&
        Number(paystackTx.amount) !== Number(invoice.totalKobo)
      ) {
        const err = new Error(
          `Amount mismatch: expected ${invoice.totalKobo} kobo, got ${paystackTx.amount}`,
        );
        err.statusCode = 400;
        throw err;
      }

      const now = new Date();
      const nextStatus = invoice.isEscrow === false ? "PAID" : "IN_ESCROW";

      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          status: nextStatus,
          paidAt: now,
        },
      });

      await tx.transactionLog.create({
        data: {
          invoiceId: invoice.id,
          paystackRef: verifiedRef,
          eventType: "payment.succeeded",
          amountKobo: invoice.totalKobo,
          rawPayload: paystackTx ?? {
            reference,
            channel: paystackTx?.channel || null,
            paidAt: paystackTx?.paid_at || null,
          },
        },
      });

      const refreshedInvoice = await tx.invoice.findUnique({
        where: { id: invoice.id },
        include: { items: true, logs: true },
      });

      return { alreadyProcessed: false, invoice: refreshedInvoice };
    },
    {
      maxWait: 15000,
      timeout: 15000,
    },
  );
}

// POST /api/payments/verify/:reference - Verify a Paystack transaction by reference
router.post("/verify/:reference", async (req, res) => {
  try {
    if (!config.paystackSecretKey) {
      return res
        .status(500)
        .json({ error: "PAYSTACK_SECRET_KEY is not configured" });
    }

    const { reference } = req.params;
    if (!reference) {
      return res.status(400).json({ error: "Payment reference is required" });
    }

    const paystackResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${config.paystackSecretKey}`,
          "Content-Type": "application/json",
        },
      },
    );

    const paystackData = await paystackResponse.json();
    if (!paystackResponse.ok || !paystackData.status) {
      return res.status(400).json({
        error: paystackData.message || "Could not verify payment with Paystack",
      });
    }

    const txData = paystackData.data;
    if (txData.status !== "success") {
      return res.status(400).json({
        error: `Payment status is '${txData.status}', not successful yet`,
      });
    }

    const result = await finalizeSuccessfulPayment(txData);
    if (result.notFound) {
      return res.status(404).json({ error: "Associated invoice not found" });
    }

    return res.json({
      message: result.alreadyProcessed
        ? "Payment was already verified"
        : "Payment verified successfully",
      invoice: {
        ...result.invoice,
        totalNaira: koboToNaira(result.invoice.totalKobo),
      },
    });
  } catch (err) {
    console.error("Verify payment error:", err);
    return res.status(500).json({ error: "Failed to verify payment" });
  }
});

// POST /api/payments/webhook - Handle incoming Paystack webhook events
router.post("/webhook", async (req, res) => {
  try {
    if (!config.paystackSecretKey) {
      return res
        .status(500)
        .json({ error: "PAYSTACK_SECRET_KEY is not configured" });
    }

    const signature = req.headers["x-paystack-signature"];
    const rawBody = req.rawBody
      ? req.rawBody
      : Buffer.from(JSON.stringify(req.body || {}));

    const expectedSignature = crypto
      .createHmac("sha512", config.paystackSecretKey)
      .update(rawBody)
      .digest("hex");

    if (!signature || signature !== expectedSignature) {
      return res.status(401).json({ error: "Invalid Paystack signature" });
    }
    const event = req.body;
    if (event?.event === "charge.success" && event?.data) {
      await finalizeSuccessfulPayment(event.data);
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error("Paystack webhook error:", err);
    return res.status(500).json({ error: "Webhook processing failed" });
  }
});

module.exports = router;
