# Escrow Invoice API

A production-grade RESTful backend for creating, managing, and settling standard and escrow-protected invoices with Paystack checkout integration, HMAC SHA-512 webhook verification, atomic database transactions, and immutable audit logging.

> Frontend Repository: [escrow-invoice-ui](https://github.com/Neekbillzz/escrow-invoice-ui) _(Update link if repo name differs)_  
> Live API Base URL: https://your-api.onrender.com _(Update after Render deployment)_  
> Live Web App: https://your-app.vercel.app _(Update after Vercel deployment)_

---

## Key Features

- JWT Authentication & Ownership Scoping: Secure user registration, login, and protected merchant routes scoped strictly to the authenticated user (req.user.id).
- Standard & Escrow Invoice Modes: Supports both direct settlement (isEscrow: false -> PAID) and milestone/delivery-held settlement (isEscrow: true -> IN_ESCROW -> RELEASED), storing all monetary values in integer kobo to prevent floating-point rounding bugs.
- Paystack Checkout & Verification: Initializes hosted Paystack payment sessions with unique transaction references (PAY-...), metadata mapping, and server-side verification (/api/payments/verify/:reference).
- Hardened Webhook Processing: Verifies incoming x-paystack-signature headers using HMAC SHA-512 against the preserved raw request buffer (req.rawBody) to prevent payload tampering and replay attacks.
- Idempotency & Concurrency Guards:
  - Deduplicates repeated webhook deliveries via unique :verified transaction log references and status checks.
  - Re-verifies invoice status (IN_ESCROW) inside atomic prisma.$transaction blocks to eliminate race conditions on concurrent release requests.
  - Validates settled kobo amounts (paystackTx.amount === invoice.totalKobo) before marking invoices paid.
  - Configured with explicit transaction timeouts (maxWait: 15000, timeout: 15000) to handle serverless PostgreSQL (Neon) cold starts reliably.
- **Immutable Audit Trail (TransactionLog):** Automatically records lifecycle events (payment.initialized, payment.succeeded, escrow.released) with timestamps, references, and raw payload snapshots.
- Health & Database Diagnostics: Dedicated GET /health endpoint executing SELECT 1 against PostgreSQL for uptime monitoring and cold-start wakeups.

---

## Tech Stack

- Runtime & Framework: Node.js, Express.js
- Database & ORM: PostgreSQL (Neon), Prisma ORM
- Payments & Cryptography: Paystack REST API, Node.js crypto (HMAC SHA-512)
- Security & Middleware: JSON Web Tokens (jsonwebtoken), bcryptjs, dynamic CORS origin allowlisting, raw body buffer capture

---

## Project Structure

```text
escrow-invoice-api/
├── prisma/
│   └── schema.prisma            # Database models (User, Invoice, InvoiceItem, TransactionLog)
├── src/
│   ├── config/
│   │   └── env.js               # Startup environment validation & configuration exports
│   ├── lib/
│   │   └── prisma.js            # Singleton Prisma client instance
│   ├── middleware/
│   │   └── auth.js              # JWT verification middleware (requireAuth)
│   ├── routes/
│   │   ├── auth.routes.js       # Signup, login, and profile endpoints
│   │   ├── invoice.routes.js    # Invoice CRUD, status filtering, and detail retrieval
│   │   ├── payment.routes.js    # Paystack initialize, verify, webhook, and escrow release
│   │   └── webhook.routes.js    # Dedicated webhook route mount
│   └── utils/
│       └── money.js             # Naira/kobo conversion & unique reference generators
├── index.js                     # Express app entry point, CORS, rawBody parser, route mounting
├── .env.example                 # Environment variable template
└── package.json
```

## Invoice Lifecycle

1. **PENDING:** Merchant creates an invoice with line items (totalKobo calculated server-side).
2. **payment.initialized:** Client or merchant initiates Paystack checkout (POST /api/payments/initialize/:invoiceId).
3. **IN_ESCROW or PAID:** Paystack sends a signed charge.success webhook (or client calls /verify/:reference). After signature, idempotency, and kobo amount checks pass, escrow invoices move to IN_ESCROW while non-escrow invoices move to PAID, logging payment.succeeded.
4. **RELEASED:** Once goods/services are delivered, the merchant triggers POST /api/payments/release/:invoiceId. Inside an atomic transaction, the status transitions from IN_ESCROW to RELEASED with releasedAt recorded and escrow.released logged.

---

### API Endpoints

### System

| Method | Endpoint | Auth   | Description                                                          |
| :----- | :------- | :----- | :------------------------------------------------------------------- |
| GET    | /health  | Public | Verifies API uptime and PostgreSQL database connectivity (SELECT 1). |

---

### Authentication (/api/auth)

| Method | Endpoint           | Auth   | Description                                       |
| :----- | :----------------- | :----- | :------------------------------------------------ |
| POST   | /api/auth/register | Public | Register a new merchant account.                  |
| POST   | /api/auth/login    | Public | Authenticate user and receive a JWT bearer token. |
| GET    | /api/auth/me       | Bearer | Retrieve current authenticated merchant profile.  |

---

### Invoices (/api/invoices)

| Method | Endpoint                 | Auth   | Description                                                |
| :----- | :----------------------- | :----- | :--------------------------------------------------------- |
| POST   | /api/invoices            | Bearer | Create a new standard or escrow invoice with line items.   |
| GET    | /api/invoices            | Bearer | List all invoices belonging to the authenticated merchant. |
| GET    | /api/invoices/:id        | Bearer | Fetch single invoice details, line items, and audit logs.  |
| PATCH  | /api/invoices/:id/cancel | Bearer | Cancel an unpaid (PENDING) invoice.                        |

---

### Payments & Escrow (/api/payments)

| Method | Endpoint                            | Auth          | Description                                                               |
| :----- | :---------------------------------- | :------------ | :------------------------------------------------------------------------ |
| POST   | /api/payments/initialize/:invoiceId | Public        | Initialize a Paystack checkout session for a PENDING invoice.             |
| POST   | /api/payments/verify/:reference     | Public        | Manually verify a Paystack transaction reference and finalize settlement. |
| POST   | /api/payments/release/:invoiceId    | Bearer        | Release funds held in IN_ESCROW to RELEASED (merchant-only).              |
| POST   | /api/payments/webhook               | Paystack HMAC | Receive and process signed Paystack charge.success webhook events.        |

---

## Local Setup & installation

### 1. Clone the Repository

    git clone [https://github.com/Neekbillzz/escrow-invoice-api.git](https://github.com/Neekbillzz/escrow-invoice-api.git)cd escrow-invoice-api
    ---

### 2. install Dependencies

    npm install

### 3. Configure Environment Variables

Create a .env file in the root directory (or copy from .env.example):

.env.example

    PORT=5000
    DATABASE_URL="postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require"
    JWT_SECRET="your_strong_random_jwt_secret"
    PAYSTACK_SECRET_KEY="sk_test_your_paystack_secret_key"
    FRONTEND_URL="http://localhost:5173"

### 4. Generate Prisma Client & Run Migrations

    npx prisma generate
    npx prisma migrate deploy

### 5. Start the Development Server

    npm run dev

The server will start on http://localhost:5000 (verify via GET http://localhost:5000/health).
