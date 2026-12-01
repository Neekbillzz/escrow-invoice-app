const requiredVars = ["DATABASE_URL", "JWT_SECRET", "PAYSTACK_SECRET_KEY"];

for (const key of requiredVars) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

module.exports = {
  port: Number(process.env.PORT) || 5000,
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  paystackSecretKey: process.env.PAYSTACK_SECRET_KEY || "",
  frontendUrl: process.env.FRONTEND_URL || "",
};
