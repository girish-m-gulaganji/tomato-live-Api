import "dotenv/config";
import { randomUUID } from "node:crypto";
import { generateWebhookSignatureHeader } from "../src/utils/webhook-signature";

const args = process.argv.slice(2);
const orderIdArg = args[0] || "00000000-0000-4000-8000-000000000000";
const amountArg = Number(args[1] || "320");
const eventIdArg = args[2] || `evt_test_${randomUUID().slice(0, 8)}`;
const secret = process.env.PAYMENT_WEBHOOK_SECRET || "whsec_aiopen_r2_test";
const baseUrl = process.env.SIM_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;

const rawBody = JSON.stringify({
  id: eventIdArg,
  type: "payment.succeeded",
  data: {
    order_id: orderIdArg,
    amount: amountArg
  }
});

const signatureHeader = generateWebhookSignatureHeader(rawBody, secret);

console.log("URL:", `${baseUrl}/api/payments/webhook`);
console.log("X-Signature:", signatureHeader);
console.log("Body:", rawBody);
console.log("");
console.log("curl command:");
console.log(
  `curl -X POST "${baseUrl}/api/payments/webhook" -H "Content-Type: application/json" -H "X-Signature: ${signatureHeader}" -d '${rawBody}'`
);
