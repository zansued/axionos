import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { SYSTEM_USER_ID } from "../_shared/auth.ts";
import { isValidUuid, timingSafeEqual } from "../_shared/url-safety.ts";
import {
  CREDIT_PACKS,
  createStripeClient,
  isCreditPackId,
  resolvePlanStripePriceId,
  type BillingInterval,
} from "../_shared/stripe-client.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, stripe-signature, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface StripeWebhookEvent {
  id: string;
  type: string;
  created?: number;
  livemode?: boolean;
  data: {
    object: Record<string, unknown>;
  };
}

interface BillingAccountRow {
  id: string;
  organization_id: string;
  plan_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id?: string | null;
  billing_email: string | null;
  billing_status: string;
  billing_interval?: string | null;
  cancel_at_period_end?: boolean | null;
  bonus_credits?: number | null;
  risk_flag?: string | null;
}

interface ProductPlanRow {
  id: string;
  plan_name: string;
  monthly_price_usd: number;
  monthly_credits?: number | null;
  stripe_price_id_monthly?: string | null;
  stripe_price_id_annual?: string | null;
  is_active: boolean;
}

interface HandlerResult {
  action: string;
  success: boolean;
}

interface ResolvedPlanInfo {
  planId: string;
  interval?: BillingInterval;
  monthlyCredits: number;
}

interface RiskEventContext {
  billingAccount: BillingAccountRow | null;
  organizationId: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  chargeId: string | null;
  paymentIntentId: string | null;
  metadata: Record<string, string>;
}

/**
 * Subscription & Billing Webhook — processes Stripe webhook events for:
 * - Checkout fulfillment (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`)
 * - Subscription lifecycle (`customer.subscription.created|updated|deleted`)
 * - Invoice lifecycle (`invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`)
 * - Customer sync (`customer.updated`)
 * - Risk & dispute handling (`charge.dispute.created`, `radar.early_fraud_warning.created`, `charge.refunded`)
 *
 * Security & correctness guarantees:
 * - Constant-time HMAC-SHA256 verification across all `v1=` signatures with 300s replay window
 * - Atomic idempotency via `stripe_webhook_events` primary key (`23505` duplicate short-circuit)
 * - First-class Stripe object graph mapping (`stripe_subscription_id` / `stripe_customer_id` / `price.id`)
 *   with `metadata.organization_id` and `metadata.plan_id` strictly as explicit fallbacks
 */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders, status: 204 });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ success: false, message: "Method not allowed" }),
      { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }

  try {
    const payload = await req.text();
    const signatureHeader = req.headers.get("stripe-signature");
    const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");

    if (!webhookSecret) {
      console.error("[subscription-webhook] STRIPE_WEBHOOK_SECRET not configured");
      return jsonError("Webhook secret not configured", 500);
    }
    if (!signatureHeader) {
      return jsonError("Missing stripe-signature header", 400);
    }

    const isValid = await verifyStripeSignature(payload, signatureHeader, webhookSecret);
    if (!isValid) {
      return jsonError("Invalid signature", 400);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return jsonError("Invalid JSON payload", 400);
    }

    const event = parseWebhookEvent(parsed);
    if (!event) {
      return jsonError("Malformed Stripe event payload", 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      console.error("[subscription-webhook] Missing Supabase environment variables");
      return jsonError("Server configuration error", 500);
    }
    const supabase = createClient(supabaseUrl, serviceKey);

    // Atomic idempotency lock via `stripe_webhook_events`
    const idempotency = await acquireEventIdempotencyLock(supabase, event);
    if (idempotency === "duplicate") {
      return jsonOk({
        success: true,
        duplicate: true,
        event_id: event.id,
        event_type: event.type,
      });
    }

    let result: HandlerResult;
    try {
      result = await dispatchWebhookEvent(event, supabase);
    } catch (handlerError) {
      if (idempotency === "recorded") {
        await releaseEventIdempotencyLock(supabase, event.id);
      }
      throw handlerError;
    }

    if (!result.success) {
      // Allow Stripe retry on transient failures by releasing the idempotency lock
      if (idempotency === "recorded") {
        await releaseEventIdempotencyLock(supabase, event.id);
      }
      return new Response(
        JSON.stringify({
          success: false,
          message: "Failed to process webhook event",
          event_id: event.id,
          event_type: event.type,
          action: result.action,
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    return jsonOk({
      success: true,
      message: "Webhook processed",
      event_id: event.id,
      event_type: event.type,
      action: result.action,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("[subscription-webhook] Unhandled webhook error:", message);
    return jsonError("Internal error", 500);
  }
});

// ─── Event Dispatch ───

async function dispatchWebhookEvent(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return await handleCheckoutSessionFulfillment(event, supabase);

    case "checkout.session.async_payment_failed":
      return await handleCheckoutAsyncPaymentFailed(event, supabase);

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return await handleSubscriptionEvent(event, supabase);

    case "invoice.paid":
    case "invoice.payment_succeeded":
      return await handleInvoicePaid(event, supabase);

    case "invoice.payment_failed":
      return await handleInvoicePaymentFailed(event, supabase);

    case "customer.updated":
      return await handleCustomerUpdated(event, supabase);

    case "charge.dispute.created":
      return await handleChargeDisputeCreated(event, supabase);

    case "radar.early_fraud_warning.created":
      return await handleEarlyFraudWarningCreated(event, supabase);

    case "charge.refunded":
      return await handleChargeRefunded(event, supabase);

    default:
      return { action: "event_ignored", success: true };
  }
}

// ─── Stripe Signature Verification ───
// Stripe sends: t=timestamp,v1=hex_hmac_sha256
async function verifyStripeSignature(
  payload: string,
  header: string,
  secret: string,
  toleranceSeconds = 300,
): Promise<boolean> {
  try {
    const elements = header.split(",").map((e) => e.trim());
    const timestamp = elements.find((e) => e.startsWith("t="))?.slice(2);
    const signatures = elements
      .filter((e) => e.startsWith("v1="))
      .map((e) => e.slice(3))
      .filter(Boolean);

    if (!timestamp || signatures.length === 0) return false;

    const ts = parseInt(timestamp, 10);
    if (isNaN(ts)) return false;
    const age = Math.abs(Math.floor(Date.now() / 1000) - ts);
    if (age > toleranceSeconds) return false;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    const signedPayload = `${timestamp}.${payload}`;
    const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));

    const expectedSig = Array.from(new Uint8Array(mac))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    // Constant-time comparison against ALL v1= signatures (supports Stripe secret rotation)
    let matched = false;
    for (const signature of signatures) {
      if (timingSafeEqual(expectedSig, signature)) {
        matched = true;
      }
    }
    return matched;
  } catch {
    return false;
  }
}

// ─── Atomic Idempotency Helpers ───

async function acquireEventIdempotencyLock(
  supabase: SupabaseClient,
  event: StripeWebhookEvent,
): Promise<"recorded" | "duplicate" | "table_missing"> {
  const obj = event.data.object;
  const payloadSummary = {
    object_id: asString(obj.id),
    object_type: asString(obj.object),
    customer: extractStripeId(obj.customer),
    subscription: extractStripeId(obj.subscription),
    status: asString(obj.status),
    payment_status: asString(obj.payment_status),
    livemode: Boolean(event.livemode),
  };

  const { error } = await supabase.from("stripe_webhook_events").insert({
    event_id: event.id,
    event_type: event.type,
    payload_summary: payloadSummary,
  });

  if (!error) {
    return "recorded";
  }

  if (error.code === "23505") {
    return "duplicate";
  }

  if (isMissingTableError(error, "stripe_webhook_events")) {
    console.warn(
      "[subscription-webhook] stripe_webhook_events table not migrated yet; proceeding without DB idempotency lock.",
    );
    return "table_missing";
  }

  console.error("[subscription-webhook] Idempotency insert error:", error.message);
  return "table_missing";
}

async function releaseEventIdempotencyLock(
  supabase: SupabaseClient,
  eventId: string,
): Promise<void> {
  try {
    await supabase.from("stripe_webhook_events").delete().eq("event_id", eventId);
  } catch {
    // best-effort rollback
  }
}

// ─── Checkout Handlers ───

async function handleCheckoutSessionFulfillment(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const session = event.data.object;
  const sessionId = asString(session.id);
  const mode = asString(session.mode);
  const paymentStatus = asString(session.payment_status);

  // Strictly gate fulfillment on payment_status !== "unpaid" (async payment methods)
  if (!paymentStatus || paymentStatus === "unpaid") {
    return { action: "checkout_deferred_unpaid", success: true };
  }

  const metadata = extractMetadata(session.metadata);
  const customerId = extractStripeId(session.customer);
  const subscriptionId = extractStripeId(session.subscription);
  const fallbackOrgId = metadata.organization_id || asString(session.client_reference_id);
  const customerDetails = asRecord(session.customer_details);
  const billingEmail = asString(customerDetails?.email) || asString(session.customer_email);

  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });
  const organizationId =
    billingAccount?.organization_id ||
    (isValidUuid(fallbackOrgId) ? fallbackOrgId : null);

  if (!organizationId) {
    console.error("[subscription-webhook] Could not resolve organization for checkout session:", sessionId);
    return { action: "checkout_org_not_found", success: false };
  }

  if (mode === "payment" && metadata.kind === "credit_pack") {
    const packId = metadata.pack_id;
    const creditsFromPack = isCreditPackId(packId) ? CREDIT_PACKS[packId].credits : 0;
    const creditsFromMeta = Number.parseInt(metadata.credits || "0", 10);
    const creditsToAdd = creditsFromPack > 0 ? creditsFromPack : creditsFromMeta;

    if (!Number.isFinite(creditsToAdd) || creditsToAdd <= 0) {
      console.error("[subscription-webhook] Invalid credit amount for session:", sessionId);
      return { action: "credit_pack_invalid_amount", success: false };
    }

    // Secondary idempotency guard across checkout.session.completed & async_payment_succeeded
    if (sessionId) {
      const alreadyCredited = await hasCreditLedgerEntry(supabase, {
        organizationId,
        reason: "credit_pack_purchase",
        refType: "checkout_session",
        refId: sessionId,
      });
      if (alreadyCredited) {
        return { action: "credit_pack_already_fulfilled", success: true };
      }
    }

    const ensuredAccount = await ensureBillingAccountRow(supabase, {
      existing: billingAccount,
      organizationId,
      customerId,
      billingEmail,
    });
    if (!ensuredAccount) {
      return { action: "credit_pack_account_ensure_failed", success: false };
    }

    const currentBonus = Math.max(0, Number(ensuredAccount.bonus_credits ?? 0));
    const nextBonus = currentBonus + creditsToAdd;

    const { error: updateErr } = await supabase
      .from("billing_accounts")
      .update({
        bonus_credits: nextBonus,
        ...(customerId && !ensuredAccount.stripe_customer_id
          ? { stripe_customer_id: customerId }
          : {}),
        ...(billingEmail && !ensuredAccount.billing_email ? { billing_email: billingEmail } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", ensuredAccount.id);

    if (updateErr) {
      console.error("[subscription-webhook] Failed to credit bonus_credits:", updateErr.message);
      return { action: "credit_pack_update_failed", success: false };
    }

    await recordCreditLedgerEntry(supabase, {
      organizationId,
      delta: creditsToAdd,
      balanceAfter: nextBonus,
      reason: "credit_pack_purchase",
      refType: "checkout_session",
      refId: sessionId || event.id,
    });

    await writeAuditLog(supabase, {
      organizationId,
      action: "credit_pack_purchased",
      category: "billing",
      severity: "info",
      entityType: "billing_accounts",
      entityId: ensuredAccount.id,
      message: `Pacote de ${creditsToAdd.toLocaleString("pt-BR")} créditos creditado via Stripe Checkout.`,
      metadata: {
        event_id: event.id,
        session_id: sessionId,
        pack_id: packId || null,
        credits_added: creditsToAdd,
        bonus_credits_after: nextBonus,
      },
    });

    return { action: "credit_pack_fulfilled", success: true };
  }

  if (mode === "subscription") {
    let priceId: string | null = null;
    let resolvedInterval: BillingInterval = metadata.interval === "annual" ? "annual" : "monthly";

    // Prefer first-class Stripe Subscription price lookup when API key is configured
    if (subscriptionId) {
      const stripe = createStripeClient();
      if (stripe) {
        try {
          const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
          const firstItem = stripeSub.items?.data?.[0];
          if (firstItem?.price?.id) {
            priceId = firstItem.price.id;
          }
          if (firstItem?.price?.recurring?.interval === "year") {
            resolvedInterval = "annual";
          } else if (firstItem?.price?.recurring?.interval === "month") {
            resolvedInterval = "monthly";
          }
        } catch (err) {
          console.warn(
            "[subscription-webhook] Could not expand subscription during checkout fulfillment:",
            err instanceof Error ? err.message : "unknown error",
          );
        }
      }
    }

    const planInfo = await resolvePlanInfo(supabase, priceId, metadata.plan_id);
    const targetPlanId = planInfo?.planId || billingAccount?.plan_id || null;
    const finalInterval: BillingInterval = planInfo?.interval || resolvedInterval;

    if (billingAccount) {
      const updatePayload: Record<string, unknown> = {
        billing_status: "active",
        billing_interval: finalInterval,
        cancel_at_period_end: false,
        updated_at: new Date().toISOString(),
      };
      if (customerId) updatePayload.stripe_customer_id = customerId;
      if (subscriptionId) updatePayload.stripe_subscription_id = subscriptionId;
      if (targetPlanId) updatePayload.plan_id = targetPlanId;
      if (billingEmail) updatePayload.billing_email = billingEmail;

      const { error: updateErr } = await supabase
        .from("billing_accounts")
        .update(updatePayload)
        .eq("id", billingAccount.id);

      if (updateErr) {
        console.error("[subscription-webhook] Subscription checkout update failed:", updateErr.message);
        return { action: "subscription_checkout_update_failed", success: false };
      }
    } else {
      const resolvedPlanId = targetPlanId || (await findDefaultPlanId(supabase));
      if (!resolvedPlanId) {
        console.error("[subscription-webhook] No product_plan available to create billing_accounts row");
        return { action: "subscription_checkout_no_plan", success: false };
      }

      const { error: insertErr } = await supabase.from("billing_accounts").upsert(
        {
          organization_id: organizationId,
          plan_id: resolvedPlanId,
          stripe_customer_id: customerId,
          stripe_subscription_id: subscriptionId,
          billing_email: billingEmail,
          billing_status: "active",
          billing_interval: finalInterval,
          cancel_at_period_end: false,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id" },
      );

      if (insertErr) {
        console.error("[subscription-webhook] Subscription checkout upsert failed:", insertErr.message);
        return { action: "subscription_checkout_upsert_failed", success: false };
      }
    }

    await writeAuditLog(supabase, {
      organizationId,
      action: "subscription_checkout_completed",
      category: "billing",
      severity: "info",
      entityType: "billing_accounts",
      entityId: billingAccount?.id ?? null,
      message: "Assinatura Stripe ativada via Checkout Session.",
      metadata: {
        event_id: event.id,
        session_id: sessionId,
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
        plan_id: targetPlanId,
        interval: finalInterval,
      },
    });

    return { action: "subscription_checkout_completed", success: true };
  }

  return { action: "checkout_mode_ignored", success: true };
}

async function handleCheckoutAsyncPaymentFailed(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const session = event.data.object;
  const sessionId = asString(session.id);
  const metadata = extractMetadata(session.metadata);
  const customerId = extractStripeId(session.customer);
  const subscriptionId = extractStripeId(session.subscription);
  const fallbackOrgId = metadata.organization_id || asString(session.client_reference_id);

  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });
  const organizationId =
    billingAccount?.organization_id ||
    (isValidUuid(fallbackOrgId) ? fallbackOrgId : null);

  await writeAuditLog(supabase, {
    organizationId,
    action: "checkout_async_payment_failed",
    category: "billing",
    severity: "warning",
    entityType: "billing_accounts",
    entityId: billingAccount?.id ?? null,
    message: "Pagamento assíncrono do Stripe Checkout falhou. Nenhum crédito ou plano foi concedido.",
    metadata: {
      event_id: event.id,
      session_id: sessionId,
      mode: asString(session.mode),
      pack_id: metadata.pack_id || null,
      stripe_customer_id: customerId,
    },
  });

  return { action: "async_payment_failed_logged", success: true };
}

// ─── Subscription Lifecycle Handlers ───

async function handleSubscriptionEvent(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const subscription = event.data.object;
  const subscriptionId = asString(subscription.id);
  const customerId = extractStripeId(subscription.customer);
  const metadata = extractMetadata(subscription.metadata);
  const fallbackOrgId = metadata.organization_id;

  const actionMap: Record<string, string> = {
    "customer.subscription.created": "created",
    "customer.subscription.updated": "updated",
    "customer.subscription.deleted": "deleted",
  };
  const action = actionMap[event.type] || "updated";

  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });

  const organizationId =
    billingAccount?.organization_id ||
    (isValidUuid(fallbackOrgId) ? fallbackOrgId : null);

  if (!billingAccount && !organizationId) {
    console.error(
      "[subscription-webhook] Billing account not found for subscription event:",
      subscriptionId,
      customerId,
    );
    return { action: `${action}_account_not_found`, success: false };
  }

  const itemsObj = asRecord(subscription.items);
  const itemsList = Array.isArray(itemsObj?.data) ? itemsObj.data : [];
  const firstItem = asRecord(itemsList[0]);
  const priceObj = asRecord(firstItem?.price);
  const recurringObj = asRecord(priceObj?.recurring);
  const priceId = asString(priceObj?.id);

  const planInfo = await resolvePlanInfo(supabase, priceId, metadata.plan_id);

  let billingInterval: BillingInterval =
    billingAccount?.billing_interval === "annual" ? "annual" : "monthly";
  const recurringInterval = asString(recurringObj?.interval);
  if (recurringInterval === "year") {
    billingInterval = "annual";
  } else if (recurringInterval === "month") {
    billingInterval = "monthly";
  } else if (planInfo?.interval) {
    billingInterval = planInfo.interval;
  } else if (metadata.interval === "annual") {
    billingInterval = "annual";
  }

  const isDeleted = event.type === "customer.subscription.deleted";
  const billingStatus = isDeleted
    ? "canceled"
    : asString(subscription.status) || "active";
  const cancelAtPeriodEnd = isDeleted ? false : Boolean(subscription.cancel_at_period_end);

  // Stripe API 2025-03-31.basil+ / 2026-10-28.endive places period timestamps on items.data[0]
  const periodStartUnix =
    asNumber(firstItem?.current_period_start) ?? asNumber(subscription.current_period_start);
  const periodEndUnix =
    asNumber(firstItem?.current_period_end) ?? asNumber(subscription.current_period_end);

  const updateFields: Record<string, unknown> = {
    billing_status: billingStatus,
    billing_interval: billingInterval,
    cancel_at_period_end: cancelAtPeriodEnd,
    updated_at: new Date().toISOString(),
  };

  if (customerId) updateFields.stripe_customer_id = customerId;
  if (subscriptionId) updateFields.stripe_subscription_id = subscriptionId;
  if (planInfo?.planId && !isDeleted) updateFields.plan_id = planInfo.planId;
  if (periodStartUnix) {
    updateFields.current_period_start = new Date(periodStartUnix * 1000).toISOString();
  }
  if (periodEndUnix) {
    updateFields.current_period_end = new Date(periodEndUnix * 1000).toISOString();
  }

  if (billingAccount) {
    const { error: updateErr } = await supabase
      .from("billing_accounts")
      .update(updateFields)
      .eq("id", billingAccount.id);

    if (updateErr) {
      console.error("[subscription-webhook] Subscription update failed:", updateErr.message);
      return { action: `${action}_failed`, success: false };
    }
  } else if (organizationId) {
    const planId = planInfo?.planId || (await findDefaultPlanId(supabase));
    if (!planId) {
      return { action: `${action}_no_plan`, success: false };
    }

    const { error: upsertErr } = await supabase.from("billing_accounts").upsert(
      {
        organization_id: organizationId,
        plan_id: planId,
        ...updateFields,
      },
      { onConflict: "organization_id" },
    );

    if (upsertErr) {
      console.error("[subscription-webhook] Subscription upsert failed:", upsertErr.message);
      return { action: `${action}_failed`, success: false };
    }
  }

  return { action: `${action}_success`, success: true };
}

// ─── Invoice Lifecycle Handlers ───

async function handleInvoicePaid(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const invoice = event.data.object;
  const invoiceId = asString(invoice.id);
  const customerId = extractStripeId(invoice.customer);
  const subscriptionId = extractInvoiceSubscriptionId(invoice);
  const fallbackOrgId = extractInvoiceFallbackOrgId(invoice);

  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });

  if (!billingAccount) {
    console.error("[subscription-webhook] Billing account not found for paid invoice:", invoiceId);
    return { action: "invoice_paid_account_not_found", success: false };
  }

  const updateFields: Record<string, unknown> = {
    billing_status: "active",
    updated_at: new Date().toISOString(),
  };

  // Clear non-disputed risk flags once payment succeeds
  if (billingAccount.risk_flag && billingAccount.risk_flag !== "disputed") {
    updateFields.risk_flag = null;
  }

  if (subscriptionId && !billingAccount.stripe_subscription_id) {
    updateFields.stripe_subscription_id = subscriptionId;
  }

  const { error: updateErr } = await supabase
    .from("billing_accounts")
    .update(updateFields)
    .eq("id", billingAccount.id);

  if (updateErr) {
    console.error("[subscription-webhook] Failed to activate account on invoice paid:", updateErr.message);
    return { action: "invoice_paid_update_failed", success: false };
  }

  // Record monthly included plan credits when invoice is a subscription creation or renewal cycle
  const billingReason = asString(invoice.billing_reason);
  if (
    invoiceId &&
    (billingReason === "subscription_cycle" || billingReason === "subscription_create")
  ) {
    const alreadyRecorded = await hasCreditLedgerEntry(supabase, {
      organizationId: billingAccount.organization_id,
      reason: "monthly_plan_allowance",
      refType: "invoice",
      refId: invoiceId,
    });

    if (!alreadyRecorded) {
      const monthlyCredits = await resolvePlanMonthlyCredits(supabase, billingAccount.plan_id);
      if (monthlyCredits > 0) {
        const bonusCredits = Math.max(0, Number(billingAccount.bonus_credits ?? 0));
        await recordCreditLedgerEntry(supabase, {
          organizationId: billingAccount.organization_id,
          delta: monthlyCredits,
          balanceAfter: monthlyCredits + bonusCredits,
          reason: "monthly_plan_allowance",
          refType: "invoice",
          refId: invoiceId,
        });
      }
    }
  }

  return { action: "invoice_paid_processed", success: true };
}

async function handleInvoicePaymentFailed(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const invoice = event.data.object;
  const invoiceId = asString(invoice.id);
  const customerId = extractStripeId(invoice.customer);
  const subscriptionId = extractInvoiceSubscriptionId(invoice);
  const fallbackOrgId = extractInvoiceFallbackOrgId(invoice);

  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });

  if (!billingAccount) {
    console.error("[subscription-webhook] Billing account not found for failed invoice:", invoiceId);
    return { action: "payment_failed_account_not_found", success: false };
  }

  const { error: updateErr } = await supabase
    .from("billing_accounts")
    .update({
      billing_status: "past_due",
      updated_at: new Date().toISOString(),
    })
    .eq("id", billingAccount.id);

  if (updateErr) {
    console.error("[subscription-webhook] Failed to mark account past_due:", updateErr.message);
    return { action: "payment_failed_update_failed", success: false };
  }

  await writeAuditLog(supabase, {
    organizationId: billingAccount.organization_id,
    action: "invoice_payment_failed",
    category: "billing",
    severity: "warning",
    entityType: "billing_accounts",
    entityId: billingAccount.id,
    message: "Falha na cobrança da fatura Stripe. Conta marcada como past_due.",
    metadata: {
      event_id: event.id,
      invoice_id: invoiceId,
      attempt_count: asNumber(invoice.attempt_count),
      amount_due: asNumber(invoice.amount_due),
      currency: asString(invoice.currency),
    },
  });

  return { action: "payment_failed_processed", success: true };
}

// ─── Customer Sync Handler ───

async function handleCustomerUpdated(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const customer = event.data.object;
  const customerId = asString(customer.id);
  const email = asString(customer.email);
  const metadata = extractMetadata(customer.metadata);

  const billingAccount = await resolveBillingAccount(supabase, {
    customerId,
    fallbackOrgId: metadata.organization_id,
  });

  if (!billingAccount) {
    return { action: "customer_updated_ignored_unknown", success: true };
  }

  if (email && email !== billingAccount.billing_email) {
    const { error: updateErr } = await supabase
      .from("billing_accounts")
      .update({
        billing_email: email,
        updated_at: new Date().toISOString(),
      })
      .eq("id", billingAccount.id);

    if (updateErr) {
      console.error("[subscription-webhook] Failed to sync billing_email:", updateErr.message);
      return { action: "customer_updated_failed", success: false };
    }
  }

  return { action: "customer_updated_processed", success: true };
}

// ─── Risk-Side Event Handlers ───

async function handleChargeDisputeCreated(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const dispute = event.data.object;
  const disputeId = asString(dispute.id);
  const chargeField = dispute.charge;
  const chargeObj = asRecord(chargeField);
  const chargeId = extractStripeId(chargeField);
  const paymentIntentId =
    extractStripeId(dispute.payment_intent) || extractStripeId(chargeObj?.payment_intent);
  const directCustomerId = extractStripeId(chargeObj?.customer);
  const directMetadata = {
    ...extractMetadata(chargeObj?.metadata),
    ...extractMetadata(dispute.metadata),
  };

  const ctx = await resolveRiskEventContext(supabase, {
    chargeId,
    paymentIntentId,
    customerId: directCustomerId,
    metadata: directMetadata,
  });

  if (ctx.billingAccount) {
    const { error: updateErr } = await supabase
      .from("billing_accounts")
      .update({
        risk_flag: "disputed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", ctx.billingAccount.id);

    if (updateErr) {
      console.error("[subscription-webhook] Failed to flag disputed account:", updateErr.message);
      return { action: "dispute_update_failed", success: false };
    }
  }

  await writeAuditLog(supabase, {
    organizationId: ctx.organizationId,
    action: "charge_dispute_created",
    category: "billing_risk",
    severity: "critical",
    entityType: "billing_accounts",
    entityId: ctx.billingAccount?.id ?? null,
    message: `Disputa de cobrança aberta no Stripe (${asString(dispute.reason) || "unknown"}). Execuções bloqueadas até resolução.`,
    metadata: {
      event_id: event.id,
      dispute_id: disputeId,
      charge_id: ctx.chargeId,
      payment_intent_id: ctx.paymentIntentId,
      stripe_customer_id: ctx.customerId,
      stripe_subscription_id: ctx.subscriptionId,
      amount: asNumber(dispute.amount),
      currency: asString(dispute.currency),
      reason: asString(dispute.reason),
      status: asString(dispute.status),
    },
  });

  return { action: "dispute_recorded", success: true };
}

async function handleEarlyFraudWarningCreated(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const warning = event.data.object;
  const warningId = asString(warning.id);
  const chargeField = warning.charge;
  const chargeObj = asRecord(chargeField);
  const chargeId = extractStripeId(chargeField);
  const paymentIntentId =
    extractStripeId(warning.payment_intent) || extractStripeId(chargeObj?.payment_intent);
  const directCustomerId = extractStripeId(chargeObj?.customer);
  const directMetadata = extractMetadata(chargeObj?.metadata);

  const ctx = await resolveRiskEventContext(supabase, {
    chargeId,
    paymentIntentId,
    customerId: directCustomerId,
    metadata: directMetadata,
  });

  if (ctx.billingAccount && ctx.billingAccount.risk_flag !== "disputed") {
    const { error: updateErr } = await supabase
      .from("billing_accounts")
      .update({
        risk_flag: "fraud_warning",
        updated_at: new Date().toISOString(),
      })
      .eq("id", ctx.billingAccount.id);

    if (updateErr) {
      console.error("[subscription-webhook] Failed to set fraud_warning flag:", updateErr.message);
      return { action: "fraud_warning_update_failed", success: false };
    }
  }

  await writeAuditLog(supabase, {
    organizationId: ctx.organizationId,
    action: "radar_early_fraud_warning_created",
    category: "billing_risk",
    severity: "critical",
    entityType: "billing_accounts",
    entityId: ctx.billingAccount?.id ?? null,
    message: `Stripe Radar emitiu alerta precoce de fraude (${asString(warning.fraud_type) || "unknown"}).`,
    metadata: {
      event_id: event.id,
      warning_id: warningId,
      charge_id: ctx.chargeId,
      payment_intent_id: ctx.paymentIntentId,
      stripe_customer_id: ctx.customerId,
      stripe_subscription_id: ctx.subscriptionId,
      fraud_type: asString(warning.fraud_type),
      actionable: Boolean(warning.actionable),
    },
  });

  return { action: "fraud_warning_recorded", success: true };
}

async function handleChargeRefunded(
  event: StripeWebhookEvent,
  supabase: SupabaseClient,
): Promise<HandlerResult> {
  const charge = event.data.object;
  const chargeId = asString(charge.id);
  const paymentIntentId = extractStripeId(charge.payment_intent);
  const directCustomerId = extractStripeId(charge.customer);
  const amount = asNumber(charge.amount) ?? 0;
  const amountRefunded = asNumber(charge.amount_refunded) ?? 0;
  const isFullRefund = Boolean(charge.refunded) || (amount > 0 && amountRefunded >= amount);

  const ctx = await resolveRiskEventContext(supabase, {
    chargeId,
    paymentIntentId,
    customerId: directCustomerId,
    metadata: extractMetadata(charge.metadata),
    inspectCheckoutSession: true,
  });

  let creditsDeducted = 0;

  if (ctx.billingAccount) {
    const packId = ctx.metadata.pack_id;
    const creditsFromPack = isCreditPackId(packId) ? CREDIT_PACKS[packId].credits : 0;
    const creditsFromMeta = Number.parseInt(ctx.metadata.credits || "0", 10);
    const totalPackCredits =
      ctx.metadata.kind === "credit_pack" || creditsFromPack > 0 || creditsFromMeta > 0
        ? creditsFromPack > 0
          ? creditsFromPack
          : creditsFromMeta
        : 0;

    let nextBonusCredits = Math.max(0, Number(ctx.billingAccount.bonus_credits ?? 0));

    if (totalPackCredits > 0 && chargeId) {
      const refundRatio =
        isFullRefund || amount <= 0 ? 1 : Math.min(1, Math.max(0, amountRefunded / amount));
      const targetTotalDeduction = Math.round(totalPackCredits * refundRatio);
      const alreadyDeducted = await getRefundedCreditsForCharge(
        supabase,
        ctx.billingAccount.organization_id,
        chargeId,
      );
      const netDeduction = Math.max(0, targetTotalDeduction - alreadyDeducted);

      if (netDeduction > 0) {
        nextBonusCredits = Math.max(0, nextBonusCredits - netDeduction);
        creditsDeducted = netDeduction;
      }
    }

    const updateFields: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (creditsDeducted > 0) {
      updateFields.bonus_credits = nextBonusCredits;
    }
    if (isFullRefund && ctx.billingAccount.risk_flag !== "disputed") {
      updateFields.risk_flag = "refunded";
    }

    if (Object.keys(updateFields).length > 1) {
      const { error: updateErr } = await supabase
        .from("billing_accounts")
        .update(updateFields)
        .eq("id", ctx.billingAccount.id);

      if (updateErr) {
        console.error("[subscription-webhook] Failed to apply refund update:", updateErr.message);
        return { action: "charge_refunded_update_failed", success: false };
      }
    }

    if (creditsDeducted > 0 && chargeId) {
      await recordCreditLedgerEntry(supabase, {
        organizationId: ctx.billingAccount.organization_id,
        delta: -creditsDeducted,
        balanceAfter: nextBonusCredits,
        reason: "charge_refunded",
        refType: "charge",
        refId: chargeId,
      });
    }
  }

  await writeAuditLog(supabase, {
    organizationId: ctx.organizationId,
    action: "charge_refunded",
    category: "billing_risk",
    severity: "warning",
    entityType: "billing_accounts",
    entityId: ctx.billingAccount?.id ?? null,
    message: creditsDeducted > 0
      ? `Reembolso processado no Stripe. ${creditsDeducted.toLocaleString("pt-BR")} créditos bônus estornados.`
      : "Reembolso de cobrança processado no Stripe.",
    metadata: {
      event_id: event.id,
      charge_id: chargeId,
      payment_intent_id: ctx.paymentIntentId,
      stripe_customer_id: ctx.customerId,
      stripe_subscription_id: ctx.subscriptionId,
      amount,
      amount_refunded: amountRefunded,
      is_full_refund: isFullRefund,
      credits_deducted: creditsDeducted,
    },
  });

  return { action: "charge_refunded_processed", success: true };
}

// ─── Object Graph Resolution Helpers ───

async function resolveBillingAccount(
  supabase: SupabaseClient,
  lookup: {
    subscriptionId?: string | null;
    customerId?: string | null;
    fallbackOrgId?: string | null;
  },
): Promise<BillingAccountRow | null> {
  // 1. First-class Stripe Subscription ID lookup
  if (lookup.subscriptionId) {
    const { data, error } = await supabase
      .from("billing_accounts")
      .select("*")
      .eq("stripe_subscription_id", lookup.subscriptionId)
      .maybeSingle();

    if (!error && data) {
      return data as unknown as BillingAccountRow;
    }
  }

  // 2. First-class Stripe Customer ID lookup
  if (lookup.customerId) {
    const { data, error } = await supabase
      .from("billing_accounts")
      .select("*")
      .eq("stripe_customer_id", lookup.customerId)
      .maybeSingle();

    if (!error && data) {
      return data as unknown as BillingAccountRow;
    }
  }

  // 3. Explicit fallback: metadata.organization_id / client_reference_id
  if (lookup.fallbackOrgId && isValidUuid(lookup.fallbackOrgId)) {
    const { data, error } = await supabase
      .from("billing_accounts")
      .select("*")
      .eq("organization_id", lookup.fallbackOrgId)
      .maybeSingle();

    if (!error && data) {
      return data as unknown as BillingAccountRow;
    }
  }

  return null;
}

async function resolveRiskEventContext(
  supabase: SupabaseClient,
  input: {
    chargeId: string | null;
    paymentIntentId: string | null;
    customerId: string | null;
    metadata: Record<string, string>;
    inspectCheckoutSession?: boolean;
  },
): Promise<RiskEventContext> {
  let customerId = input.customerId;
  let subscriptionId: string | null = null;
  let paymentIntentId = input.paymentIntentId;
  let mergedMetadata: Record<string, string> = { ...input.metadata };

  const stripe = createStripeClient();
  if (stripe && input.chargeId && (!customerId || input.inspectCheckoutSession)) {
    try {
      const charge = await stripe.charges.retrieve(input.chargeId, {
        expand: ["invoice", "payment_intent"],
      });
      const chargeRecord = charge as unknown as Record<string, unknown>;
      if (!customerId) {
        customerId = extractStripeId(chargeRecord.customer);
      }
      if (!paymentIntentId) {
        paymentIntentId = extractStripeId(chargeRecord.payment_intent);
      }
      const invoiceObj = asRecord(chargeRecord.invoice);
      if (invoiceObj) {
        subscriptionId = extractInvoiceSubscriptionId(invoiceObj);
      }
      const piObj = asRecord(chargeRecord.payment_intent);
      mergedMetadata = {
        ...extractMetadata(piObj?.metadata),
        ...extractMetadata(chargeRecord.metadata),
        ...mergedMetadata,
      };
    } catch (err) {
      console.warn(
        "[subscription-webhook] Could not expand Stripe charge for risk event:",
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }

  // If refund metadata wasn't attached directly on charge/PI, inspect Checkout Session by PaymentIntent
  if (
    stripe &&
    input.inspectCheckoutSession &&
    paymentIntentId &&
    !mergedMetadata.pack_id &&
    !mergedMetadata.credits
  ) {
    try {
      const sessions = await stripe.checkout.sessions.list({
        payment_intent: paymentIntentId,
        limit: 1,
      });
      const matchedSession = sessions.data[0];
      if (matchedSession) {
        const sessionRecord = matchedSession as unknown as Record<string, unknown>;
        if (!customerId) {
          customerId = extractStripeId(sessionRecord.customer);
        }
        mergedMetadata = {
          ...extractMetadata(sessionRecord.metadata),
          ...mergedMetadata,
        };
      }
    } catch (err) {
      console.warn(
        "[subscription-webhook] Could not inspect Checkout Session for refunded payment_intent:",
        err instanceof Error ? err.message : "unknown error",
      );
    }
  }

  const fallbackOrgId = mergedMetadata.organization_id || null;
  const billingAccount = await resolveBillingAccount(supabase, {
    subscriptionId,
    customerId,
    fallbackOrgId,
  });

  const organizationId =
    billingAccount?.organization_id ||
    (isValidUuid(fallbackOrgId) ? fallbackOrgId : null);

  return {
    billingAccount,
    organizationId,
    customerId,
    subscriptionId,
    chargeId: input.chargeId,
    paymentIntentId,
    metadata: mergedMetadata,
  };
}

async function resolvePlanInfo(
  supabase: SupabaseClient,
  priceId: string | null,
  fallbackPlanId?: string | null,
): Promise<ResolvedPlanInfo | null> {
  const { data: plansData, error } = await supabase
    .from("product_plans")
    .select("*")
    .order("sort_order", { ascending: true });

  if (error || !plansData) {
    return null;
  }

  const plans = plansData as unknown as ProductPlanRow[];

  // 1. First-class Stripe Price ID resolution (DB columns first, then STRIPE_PRICE_* env)
  if (priceId) {
    for (const plan of plans) {
      if (plan.stripe_price_id_monthly && plan.stripe_price_id_monthly === priceId) {
        return {
          planId: plan.id,
          interval: "monthly",
          monthlyCredits: Math.max(0, Number(plan.monthly_credits ?? 0)),
        };
      }
      if (plan.stripe_price_id_annual && plan.stripe_price_id_annual === priceId) {
        return {
          planId: plan.id,
          interval: "annual",
          monthlyCredits: Math.max(0, Number(plan.monthly_credits ?? 0)),
        };
      }
    }

    for (const plan of plans) {
      if (resolvePlanStripePriceId(plan.plan_name, "monthly", null) === priceId) {
        return {
          planId: plan.id,
          interval: "monthly",
          monthlyCredits: Math.max(0, Number(plan.monthly_credits ?? 0)),
        };
      }
      if (resolvePlanStripePriceId(plan.plan_name, "annual", null) === priceId) {
        return {
          planId: plan.id,
          interval: "annual",
          monthlyCredits: Math.max(0, Number(plan.monthly_credits ?? 0)),
        };
      }
    }
  }

  // 2. Explicit fallback: metadata.plan_id
  if (fallbackPlanId && isValidUuid(fallbackPlanId)) {
    const matched = plans.find((plan) => plan.id === fallbackPlanId);
    if (matched) {
      return {
        planId: matched.id,
        monthlyCredits: Math.max(0, Number(matched.monthly_credits ?? 0)),
      };
    }
  }

  return null;
}

async function resolvePlanMonthlyCredits(
  supabase: SupabaseClient,
  planId: string,
): Promise<number> {
  const { data, error } = await supabase
    .from("product_plans")
    .select("*")
    .eq("id", planId)
    .maybeSingle();

  if (error || !data) return 0;

  const plan = data as unknown as ProductPlanRow & { max_tokens_per_month?: number };
  const explicitCredits = Number(plan.monthly_credits ?? 0);
  if (Number.isFinite(explicitCredits) && explicitCredits > 0) {
    return Math.floor(explicitCredits);
  }

  const maxTokens = Number(plan.max_tokens_per_month ?? 0);
  return Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens / 1000) : 0;
}

async function findDefaultPlanId(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase
    .from("product_plans")
    .select("id")
    .eq("is_active", true)
    .order("monthly_price_usd", { ascending: true })
    .order("sort_order", { ascending: true })
    .limit(1)
    .maybeSingle();

  return data && typeof data.id === "string" ? data.id : null;
}

async function ensureBillingAccountRow(
  supabase: SupabaseClient,
  params: {
    existing: BillingAccountRow | null;
    organizationId: string;
    customerId: string | null;
    billingEmail: string | null;
  },
): Promise<BillingAccountRow | null> {
  if (params.existing) return params.existing;

  const defaultPlanId = await findDefaultPlanId(supabase);
  if (!defaultPlanId) return null;

  const { data, error } = await supabase
    .from("billing_accounts")
    .upsert(
      {
        organization_id: params.organizationId,
        plan_id: defaultPlanId,
        stripe_customer_id: params.customerId,
        billing_email: params.billingEmail,
        billing_status: "active",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id" },
    )
    .select("*")
    .maybeSingle();

  if (error || !data) {
    console.error("[subscription-webhook] ensureBillingAccountRow failed:", error?.message);
    return null;
  }

  return data as unknown as BillingAccountRow;
}

// ─── Credit Ledger & Audit Helpers ───

async function hasCreditLedgerEntry(
  supabase: SupabaseClient,
  query: {
    organizationId: string;
    reason: string;
    refType: string;
    refId: string;
  },
): Promise<boolean> {
  const { data, error } = await supabase
    .from("org_credit_ledger")
    .select("id")
    .eq("organization_id", query.organizationId)
    .eq("reason", query.reason)
    .eq("ref_type", query.refType)
    .eq("ref_id", query.refId)
    .limit(1);

  if (error) {
    if (!isMissingTableError(error, "org_credit_ledger")) {
      console.warn("[subscription-webhook] Credit ledger lookup error:", error.message);
    }
    return false;
  }

  return Array.isArray(data) && data.length > 0;
}

async function getRefundedCreditsForCharge(
  supabase: SupabaseClient,
  organizationId: string,
  chargeId: string,
): Promise<number> {
  const { data, error } = await supabase
    .from("org_credit_ledger")
    .select("delta")
    .eq("organization_id", organizationId)
    .eq("reason", "charge_refunded")
    .eq("ref_type", "charge")
    .eq("ref_id", chargeId);

  if (error || !Array.isArray(data)) {
    return 0;
  }

  let total = 0;
  for (const row of data) {
    const delta = Number((row as { delta?: unknown }).delta ?? 0);
    if (Number.isFinite(delta) && delta < 0) {
      total += Math.abs(delta);
    }
  }
  return total;
}

async function recordCreditLedgerEntry(
  supabase: SupabaseClient,
  entry: {
    organizationId: string;
    delta: number;
    balanceAfter: number | null;
    reason: string;
    refType: string;
    refId: string;
  },
): Promise<void> {
  const { error } = await supabase.from("org_credit_ledger").insert({
    organization_id: entry.organizationId,
    delta: entry.delta,
    balance_after: entry.balanceAfter,
    reason: entry.reason,
    ref_type: entry.refType,
    ref_id: entry.refId,
  });

  if (error && !isMissingTableError(error, "org_credit_ledger")) {
    console.error("[subscription-webhook] Failed to insert org_credit_ledger:", error.message);
  }
}

async function writeAuditLog(
  supabase: SupabaseClient,
  entry: {
    organizationId: string | null;
    action: string;
    category: string;
    severity: "info" | "warning" | "critical";
    entityType: string;
    entityId: string | null;
    message: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await supabase.from("audit_logs").insert({
    user_id: SYSTEM_USER_ID,
    organization_id: entry.organizationId,
    action: entry.action,
    category: entry.category,
    severity: entry.severity,
    entity_type: entry.entityType,
    entity_id: entry.entityId && isValidUuid(entry.entityId) ? entry.entityId : null,
    message: entry.message,
    metadata: entry.metadata,
  });

  if (error) {
    console.error("[subscription-webhook] Failed to write audit_logs:", error.message);
  }
}

// ─── Parsing & Utility Helpers ───

function parseWebhookEvent(raw: unknown): StripeWebhookEvent | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = asString(obj.id);
  const type = asString(obj.type);
  const data = asRecord(obj.data);
  const dataObject = asRecord(data?.object);
  if (!id || !type || !dataObject) return null;

  return {
    id,
    type,
    created: asNumber(obj.created) ?? undefined,
    livemode: typeof obj.livemode === "boolean" ? obj.livemode : undefined,
    data: { object: dataObject },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function extractStripeId(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  const obj = asRecord(value);
  return asString(obj?.id);
}

function extractMetadata(value: unknown): Record<string, string> {
  const obj = asRecord(value);
  if (!obj) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      result[k] = v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      result[k] = String(v);
    }
  }
  return result;
}

function extractInvoiceSubscriptionId(invoice: Record<string, unknown>): string | null {
  const parent = asRecord(invoice.parent);
  const parentSubDetails = asRecord(parent?.subscription_details);
  const fromParent = extractStripeId(parentSubDetails?.subscription);
  if (fromParent) return fromParent;

  return extractStripeId(invoice.subscription);
}

function extractInvoiceFallbackOrgId(invoice: Record<string, unknown>): string | null {
  const parent = asRecord(invoice.parent);
  const parentSubDetails = asRecord(parent?.subscription_details);
  const parentMeta = extractMetadata(parentSubDetails?.metadata);
  if (parentMeta.organization_id) return parentMeta.organization_id;

  const subDetails = asRecord(invoice.subscription_details);
  const subDetailsMeta = extractMetadata(subDetails?.metadata);
  if (subDetailsMeta.organization_id) return subDetailsMeta.organization_id;

  const invoiceMeta = extractMetadata(invoice.metadata);
  return invoiceMeta.organization_id || null;
}

function isMissingTableError(
  error: { code?: string; message?: string },
  tableName: string,
): boolean {
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message || "").toLowerCase();
  return msg.includes(tableName.toLowerCase()) && (msg.includes("does not exist") || msg.includes("not find"));
}

function jsonOk(data: Record<string, unknown>) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function jsonError(message: string, status: number) {
  return new Response(
    JSON.stringify({ success: false, message }),
    { status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
}
