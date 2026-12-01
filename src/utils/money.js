const crypto = require("crypto");

// Convert Naira (e.g., 1500 or "1500.50") safely to integer Kobo
function nairaToKobo(nairaAmount) {
  const num = Number(nairaAmount);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error("Invalid Naira amount");
  }
  return Math.round(num * 100);
}

// Convert integer Kobo back to Naira for display responses
function koboToNaira(koboAmount) {
  return Number((Number(koboAmount) / 100).toFixed(2));
}

function generateReference(prefix = "INV") {
  const randomPart = crypto.randomBytes(4).toString("hex").toUpperCase();
  const timestamp = Date.now().toString().slice(-6);
  return `${prefix}-${timestamp}-${randomPart}`;
}

module.exports = {
  nairaToKobo,
  koboToNaira,
  generateReference,
};