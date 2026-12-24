/**
 * The optional supporter unlock: Stripe Checkout with a signed webhook, or
 * "pretend payments" with no keys. Plain fetch and node:crypto, no packages.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const PRICE_CENTS = 900;
export const CURRENCY = "nzd";
export const PRODUCT = "Keep this gift page for a year, and 4K reveal video";
const TOLERANCE_S = 300;

/**
 * The mode to run in. Anything but "pretend" or a fully keyed "stripe" is off.
 * @returns {"off"|"pretend"|"stripe"}
 */
export function paymentMode({ mode, secretKey, webhookSecret } = {}) {
  if (mode === "pretend") return "pretend";
  if (mode === "stripe" && secretKey && webhookSecret) return "stripe";
  return "off";
}

/** Whether Stripe signed exactly this body, recently. */
export function verifySignature(body, header, secret, now = Date.now()) {
  const parts = String(header || "").split(",").map((p) => p.split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!secret || !/^\d+$/.test(t || "") || Math.abs(now / 1000 - Number(t)) > TOLERANCE_S) return false;
  const want = createHmac("sha256", secret).update(`${t}.`).update(body).digest();
  return parts.some(([k, v]) => {
    if (k !== "v1" || !/^[0-9a-f]{64}$/.test(v || "")) return false;
    return timingSafeEqual(want, Buffer.from(v, "hex"));
  });
}

/** The reference of a gift whose unlock an event says is paid, or null. */
export function paidReference(event) {
  const session = event?.data?.object;
  const done = event?.type === "checkout.session.completed" || event?.type === "checkout.session.async_payment_succeeded";
  if (!done || session?.payment_status !== "paid") return null;
  if (session.amount_total !== PRICE_CENTS || session.currency !== CURRENCY) return null;
  return session.metadata?.ref || null;
}

/** `ref` stands in for the gift: Stripe is never told the gift's address. */
export async function createCheckout({ secretKey, ref, returnUrl, fetchImpl }) {
  const form = new URLSearchParams({
    mode: "payment",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": CURRENCY,
    "line_items[0][price_data][unit_amount]": String(PRICE_CENTS),
    "line_items[0][price_data][product_data][name]": PRODUCT,
    "metadata[ref]": ref,
    success_url: returnUrl,
    cancel_url: returnUrl,
  });
  const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const session = res.ok ? await res.json() : null;
  if (!session?.url?.startsWith("https://")) throw new Error("Checkout failed.");
  return session.url;
}
