const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth } = require("../middleware/auth");
const {
  nairaToKobo,
  koboToNaira,
  generateReference,
} = require("../utils/money");

const router = express.Router();

function formatInvoice(invoice) {
  return {
    ...invoice,
    totalNaira: koboToNaira(invoice.totalKobo),
    items: invoice.items
      ? invoice.items.map((item) => ({
          ...item,
          unitPriceNaira: koboToNaira(item.unitPriceKobo),
          lineTotalKobo: item.unitPriceKobo * item.quantity,
          lineTotalNaira: koboToNaira(item.unitPriceKobo * item.quantity),
        }))
      : [],
  };
}

// POST /api/invoices — Create a new invoice with line items
router.post("/", requireAuth, async (req, res) => {
  try {
    const { title, clientName, clientEmail, items, isEscrow, dueDate, status } =
      req.body;

    if (
      !title ||
      !clientName ||
      !clientEmail ||
      !Array.isArray(items) ||
      items.length === 0
    ) {
      return res.status(400).json({
        error:
          "title, clientName, clientEmail, and at least one item are required",
      });
    }

    let totalKobo = 0;
    const preparedItems = [];

    for (const item of items) {
      const quantity = Number(item.quantity);
      if (!item.description || !Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({
          error:
            "Each item requires a description and a positive integer quantity",
        });
      }

      const unitPriceKobo = nairaToKobo(item.unitPrice);
      if (unitPriceKobo <= 0) {
        return res.status(400).json({
          error: "Each item unitPrice must be greater than 0",
        });
      }

      totalKobo += unitPriceKobo * quantity;

      preparedItems.push({
        description: item.description.trim(),
        quantity,
        unitPriceKobo,
      });
    }

    const allowedInitialStatuses = ["DRAFT", "PENDING"];
    const initialStatus = allowedInitialStatuses.includes(status)
      ? status
      : "PENDING";

    const invoice = await prisma.invoice.create({
      data: {
        reference: generateReference("INV"),
        title: title.trim(),
        clientName: clientName.trim(),
        clientEmail: clientEmail.trim().toLowerCase(),
        isEscrow: typeof isEscrow === "boolean" ? isEscrow : true,
        dueDate: dueDate ? new Date(dueDate) : null,
        totalKobo,
        status: initialStatus,
        userId: req.user.id,
        items: {
          create: preparedItems,
        },
      },
      include: {
        items: true,
      },
    });

    return res.status(201).json({ invoice: formatInvoice(invoice) });
  } catch (err) {
    console.error("Create invoice error:", err);
    return res.status(500).json({ error: "Failed to create invoice" });
  }
});

// GET /api/invoices — List all invoices created by the logged-in user
router.get("/", requireAuth, async (req, res) => {
  try {
    const invoices = await prisma.invoice.findMany({
      where: { userId: req.user.id },
      include: { items: true },
      orderBy: { createdAt: "desc" },
    });

    return res.json({
      invoices: invoices.map(formatInvoice),
    });
  } catch (err) {
    console.error("List invoices error:", err);
    return res.status(500).json({ error: "Failed to fetch invoices" });
  }
});

// GET /api/invoices/public/:reference — Public view for client payment page
router.get("/public/:reference", async (req, res) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { reference: req.params.reference },
      include: {
        items: true,
        user: {
          select: { businessName: true, email: true },
        },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found" });
    }

    return res.json({ invoice: formatInvoice(invoice) });
  } catch (err) {
    console.error("Get public invoice error:", err);
    return res.status(500).json({ error: "Failed to fetch invoice" });
  }
});

// GET /api/invoices/:id — Get a single invoice owned by the logged-in user
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const invoice = await prisma.invoice.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id,
      },
      include: {
        items: true,
        logs: true,
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found" });
    }

    return res.json({ invoice: formatInvoice(invoice) });
  } catch (err) {
    console.error("Get invoice error:", err);
    return res.status(500).json({ error: "Failed to fetch invoice" });
  }
});

module.exports = router;
