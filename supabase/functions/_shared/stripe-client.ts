// Shared Stripe client factory, safe origin resolution, and server-side product catalog helpers.
// Strictly uses npm:stripe@23 and instantiates a fresh Stripe client per invocation.

import Stripe from "npm:stripe@23";

export const STRIPE_API_VERSION = "2026-10-28.endive";
export const CHECKOUT_INTEGRATION_IDENTIFIER = "axionos_checkout_krmvtxqp";

export type BillingInterval = "monthly" | "annual";
export type CreditPackId = "pack_1000" | "pack_5000" | "pack_20000";

export interface CreditPackDefinition {
  id: CreditPackId;
  name: string;
  credits: number;
  priceUsd: number;
  envPriceKey: string;
}

/**
 * Typed Checkout Session creation params supporting the 2026-03-25.dahlia+
 * `integration_identifier` parameter without resorting to `any`.
 */
export type CheckoutSessionCreateParams = Stripe.Checkout.SessionCreateParams & {
  integration_identifier?: string;
};

/**
 * Server-side allowlist of purchasable credit packs.
 * Client payloads may only pass a `pack_id` key — prices and credit amounts
 * are NEVER trusted from client requests.
 */
export const CREDIT_PACKS: Record<CreditPackId, CreditPackDefinition> = {
  pack_1000: {
    id: "pack_1000",
    name: "AxionOS 1.000 Créditos (+1M tokens)",
    credits: 1000,
    priceUsd: 15,
    envPriceKey: "STRIPE_PRICE_PACK_1000",
  },
  pack_5000: {
    id: "pack_5000",
    name: "AxionOS 5.000 Créditos (+5M tokens)",
    credits: 5000,
    priceUsd: 59,
    envPriceKey: "STRIPE_PRICE_PACK_5000",
  },
  pack_20000: {
    id: "pack_20000",
    name: "AxionOS 20.000 Créditos (+20M tokens)",
    credits: 20000,
    priceUsd: 199,
    envPriceKey: "STRIPE_PRICE_PACK_20000",
  },
};

const FALLBACK_ORIGINS = [
  "https://axionos.com",
  "https://axionos.vercel.app",
  "https://synkraios.lovable.app",
  "https://id-preview--ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovable.app",
  "https://ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovableproject.com",
  "https://aios.techstorebrasil.com",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedRedirectOrigins(): string[] {
  const envOriginsRaw = Deno.env.get("ALLOWED_ORIGINS");
  const envOrigins = envOriginsRaw
    ? envOriginsRaw
        .split(",")
        .map((entry) => normalizeOrigin(entry))
        .filter((origin): origin is string => origin !== null)
    : [];

  const combined: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [...envOrigins, ...FALLBACK_ORIGINS]) {
    const normalized = normalizeOrigin(candidate);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      combined.push(normalized);
    }
  }
  return combined;
}

/**
 * Instantiate a fresh Stripe client per call using Fetch HTTP client for Deno Edge Runtime.
 * Prefers Restricted API Key (`STRIPE_API_KEY`, `rk_...`) with fallback to `STRIPE_SECRET_KEY`.
 * Never stores keys globally and never logs keys.
 */
export function createStripeClient(): Stripe | null {
  const apiKey = (
    Deno.env.get("STRIPE_API_KEY") ||
    Deno.env.get("STRIPE_SECRET_KEY") ||
    ""
  ).trim();

  if (!apiKey) {
    return null;
  }

  return new Stripe(apiKey, {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion,
    httpClient: Stripe.createFetchHttpClient(),
  });
}

/**
 * Check if automatic tax is explicitly enabled via environment flag.
 * Defaults to OFF so Stripe Tax is only enabled once active tax registrations exist.
 */
export function isAutomaticTaxEnabled(): boolean {
  return Deno.env.get("STRIPE_ENABLE_AUTOMATIC_TAX") === "true";
}

/**
 * Resolve a safe application origin for Stripe `success_url`, `cancel_url`, and `return_url`.
 * Validates candidates strictly against `ALLOWED_ORIGINS` env + `FALLBACK_ORIGINS`
 * to prevent open redirect attacks.
 */
export function resolveSafeAppOrigin(req: Request, requestedOrigin?: string): string {
  const allowed = getAllowedRedirectOrigins();
  const allowedSet = new Set(allowed);

  const candidates = [
    requestedOrigin,
    req.headers.get("Origin"),
    req.headers.get("Referer"),
  ];

  for (const rawCandidate of candidates) {
    const normalized = normalizeOrigin(rawCandidate);
    if (normalized && allowedSet.has(normalized)) {
      return normalized;
    }
  }

  return allowed[0] || "https://axionos.com";
}

/** Type guard for server-allowlisted credit pack IDs. */
export function isCreditPackId(value: unknown): value is CreditPackId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CREDIT_PACKS, value);
}

/**
 * Resolve the Stripe Price ID for a given plan and billing interval.
 * Checks database column (`dbPriceId`) first, then falls back to environment secret
 * `STRIPE_PRICE_<PLAN>_<INTERVAL>` (e.g. `STRIPE_PRICE_STARTER_MONTHLY`, `STRIPE_PRICE_PRO_ANNUAL`).
 */
export function resolvePlanStripePriceId(
  planName: string,
  interval: BillingInterval,
  dbPriceId?: string | null,
): string | null {
  if (typeof dbPriceId === "string" && dbPriceId.trim().length > 0) {
    return dbPriceId.trim();
  }

  const normalizedPlan = planName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!normalizedPlan) return null;

  const intervalKey = interval === "annual" ? "ANNUAL" : "MONTHLY";
  const envKey = `STRIPE_PRICE_${normalizedPlan}_${intervalKey}`;
  const envVal = Deno.env.get(envKey)?.trim();

  return envVal && envVal.length > 0 ? envVal : null;
}
