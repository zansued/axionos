import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership } from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import {
  CHECKOUT_INTEGRATION_IDENTIFIER,
  CREDIT_PACKS,
  createStripeClient,
  isAutomaticTaxEnabled,
  isCreditPackId,
  resolvePlanStripePriceId,
  resolveSafeAppOrigin,
  type BillingInterval,
  type CheckoutSessionCreateParams,
} from "../_shared/stripe-client.ts";

interface CheckoutRequestBody {
  organization_id?: unknown;
  kind?: unknown;
  plan_id?: unknown;
  interval?: unknown;
  pack_id?: unknown;
  origin?: unknown;
}

interface ProductPlanRecord {
  id: string;
  plan_name: string;
  monthly_price_usd: number;
  is_active: boolean;
  stripe_price_id_monthly?: string | null;
  stripe_price_id_annual?: string | null;
}

interface BillingAccountRecord {
  id: string;
  organization_id: string;
  plan_id: string;
  stripe_customer_id: string | null;
  billing_email: string | null;
  billing_status: string;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const auth = await authenticateWithRateLimit(req, "stripe-checkout");
  if (auth instanceof Response) return auth;

  let body: CheckoutRequestBody;
  try {
    body = (await req.json()) as CheckoutRequestBody;
  } catch {
    return errorResponse("Invalid JSON payload", 400, req);
  }

  const organizationId = body.organization_id;
  if (!isValidUuid(organizationId)) {
    return errorResponse("Valid organization_id is required", 400, req);
  }

  const membershipDenied = await requireOrgMembership(
    auth.serviceClient,
    auth.user.id,
    organizationId,
    { allowedRoles: ["owner", "admin"], req },
  );
  if (membershipDenied) return membershipDenied;

  const kind = body.kind;
  if (kind !== "subscription" && kind !== "credit_pack") {
    return errorResponse("Invalid kind: must be 'subscription' or 'credit_pack'", 400, req);
  }

  let planId: string | null = null;
  let interval: BillingInterval = "monthly";
  let packId: keyof typeof CREDIT_PACKS | null = null;

  if (kind === "subscription") {
    if (!isValidUuid(body.plan_id)) {
      return errorResponse("Valid plan_id is required for subscription checkout", 400, req);
    }
    planId = body.plan_id;

    if (body.interval !== undefined) {
      if (body.interval !== "monthly" && body.interval !== "annual") {
        return errorResponse("Invalid interval: must be 'monthly' or 'annual'", 400, req);
      }
      interval = body.interval;
    }
  } else {
    if (!isCreditPackId(body.pack_id)) {
      return errorResponse("Invalid pack_id: unknown credit pack", 400, req);
    }
    packId = body.pack_id;
  }

  const stripe = createStripeClient();
  if (!stripe) {
    return errorResponse(
      "Stripe não configurado no servidor. Defina a variável STRIPE_API_KEY.",
      503,
      req,
    );
  }

  const requestedOrigin = typeof body.origin === "string" ? body.origin : undefined;
  const origin = resolveSafeAppOrigin(req, requestedOrigin);

  try {
    // 1. Validate target plan upfront when creating a subscription checkout
    let targetPlan: ProductPlanRecord | null = null;
    let subscriptionPriceId: string | null = null;

    if (kind === "subscription" && planId) {
      const { data: planRow, error: planErr } = await auth.serviceClient
        .from("product_plans")
        .select("*")
        .eq("id", planId)
        .eq("is_active", true)
        .maybeSingle();

      if (planErr) {
        console.error("[stripe-checkout] Failed to query product_plans:", planErr.message);
        return errorResponse("Erro ao consultar plano selecionado.", 500, req);
      }

      if (!planRow) {
        return errorResponse("Plano não encontrado ou inativo.", 404, req);
      }

      targetPlan = planRow as unknown as ProductPlanRecord;

      if (
        Number(targetPlan.monthly_price_usd) <= 0 ||
        targetPlan.plan_name.trim().toLowerCase() === "free"
      ) {
        return errorResponse("O plano Free não requer checkout.", 400, req);
      }

      const dbPriceId =
        interval === "annual"
          ? targetPlan.stripe_price_id_annual
          : targetPlan.stripe_price_id_monthly;

      subscriptionPriceId = resolvePlanStripePriceId(targetPlan.plan_name, interval, dbPriceId);
      if (!subscriptionPriceId) {
        return errorResponse(
          "Stripe Price ID não configurado para este plano. Configure `stripe_price_id_monthly`/`annual` no banco ou secret `STRIPE_PRICE_*`.",
          422,
          req,
        );
      }
    }

    // 2. Look up or create Stripe Customer and persist stripe_customer_id on billing_accounts
    const { data: existingBillingRow, error: billingLookupErr } = await auth.serviceClient
      .from("billing_accounts")
      .select("id, organization_id, plan_id, stripe_customer_id, billing_email, billing_status")
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (billingLookupErr) {
      console.error("[stripe-checkout] Billing account lookup failed:", billingLookupErr.message);
      return errorResponse("Erro ao consultar conta de faturamento.", 500, req);
    }

    const existingBilling = existingBillingRow as BillingAccountRecord | null;
    let stripeCustomerId = existingBilling?.stripe_customer_id || null;

    if (!stripeCustomerId) {
      const { data: orgRow } = await auth.serviceClient
        .from("organizations")
        .select("name")
        .eq("id", organizationId)
        .maybeSingle();

      const customerEmail = existingBilling?.billing_email || auth.user.email || undefined;
      const orgName =
        orgRow && typeof orgRow.name === "string" && orgRow.name.trim().length > 0
          ? orgRow.name.trim()
          : undefined;

      const customer = await stripe.customers.create({
        email: customerEmail,
        name: orgName,
        metadata: {
          organization_id: organizationId,
        },
      });

      stripeCustomerId = customer.id;

      if (existingBilling) {
        const { error: updateErr } = await auth.serviceClient
          .from("billing_accounts")
          .update({
            stripe_customer_id: stripeCustomerId,
            billing_email: existingBilling.billing_email || customerEmail || null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingBilling.id);

        if (updateErr) {
          console.error("[stripe-checkout] Failed to persist stripe_customer_id:", updateErr.message);
        }
      } else {
        // Assign the Free/lowest-tier active plan so no paid access is granted before webhook confirmation
        const { data: defaultPlanRow } = await auth.serviceClient
          .from("product_plans")
          .select("id, monthly_price_usd")
          .eq("is_active", true)
          .order("monthly_price_usd", { ascending: true })
          .order("sort_order", { ascending: true })
          .limit(1)
          .maybeSingle();

        const defaultPlanId = defaultPlanRow?.id || planId;
        if (defaultPlanId) {
          const isFreeDefault = defaultPlanRow && Number(defaultPlanRow.monthly_price_usd) === 0;
          const { error: upsertErr } = await auth.serviceClient
            .from("billing_accounts")
            .upsert(
              {
                organization_id: organizationId,
                plan_id: defaultPlanId,
                stripe_customer_id: stripeCustomerId,
                billing_email: customerEmail || null,
                billing_status: isFreeDefault ? "active" : "trialing",
                updated_at: new Date().toISOString(),
              },
              { onConflict: "organization_id" },
            );

          if (upsertErr) {
            console.error("[stripe-checkout] Failed to create billing_accounts row:", upsertErr.message);
          }
        }
      }
    }

    const automaticTax = isAutomaticTaxEnabled()
      ? { automatic_tax: { enabled: true } }
      : {};

    // 3. Create Checkout Session (NEVER pass payment_method_types — use dynamic payment methods)
    if (kind === "subscription" && planId && subscriptionPriceId) {
      const sessionParams: CheckoutSessionCreateParams = {
        mode: "subscription",
        customer: stripeCustomerId,
        line_items: [{ price: subscriptionPriceId, quantity: 1 }],
        allow_promotion_codes: true,
        client_reference_id: organizationId,
        metadata: {
          organization_id: organizationId,
          kind: "subscription",
          plan_id: planId,
          interval,
        },
        subscription_data: {
          metadata: {
            organization_id: organizationId,
            plan_id: planId,
            interval,
          },
        },
        success_url: `${origin}/owner/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/owner/billing?checkout=canceled`,
        integration_identifier: CHECKOUT_INTEGRATION_IDENTIFIER,
        ...automaticTax,
      };

      const session = await stripe.checkout.sessions.create(sessionParams);
      if (!session.url) {
        return errorResponse("Stripe não retornou URL de checkout.", 502, req);
      }

      return jsonResponse({ url: session.url, session_id: session.id }, 200, req);
    }

    if (kind === "credit_pack" && packId) {
      const pack = CREDIT_PACKS[packId];
      const envPriceId = Deno.env.get(pack.envPriceKey)?.trim() || null;

      const lineItem: CheckoutSessionCreateParams["line_items"] = envPriceId
        ? [{ price: envPriceId, quantity: 1 }]
        : [
            {
              price_data: {
                currency: "usd",
                unit_amount: pack.priceUsd * 100,
                product_data: {
                  name: pack.name,
                },
              },
              quantity: 1,
            },
          ];

      const sessionParams: CheckoutSessionCreateParams = {
        mode: "payment",
        customer: stripeCustomerId,
        line_items: lineItem,
        allow_promotion_codes: true,
        client_reference_id: organizationId,
        metadata: {
          organization_id: organizationId,
          kind: "credit_pack",
          pack_id: pack.id,
          credits: String(pack.credits),
        },
        payment_intent_data: {
          metadata: {
            organization_id: organizationId,
            kind: "credit_pack",
            pack_id: pack.id,
            credits: String(pack.credits),
          },
        },
        success_url: `${origin}/owner/billing?checkout=success&kind=credit_pack&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/owner/billing?checkout=canceled`,
        integration_identifier: CHECKOUT_INTEGRATION_IDENTIFIER,
        ...automaticTax,
      };

      const session = await stripe.checkout.sessions.create(sessionParams);
      if (!session.url) {
        return errorResponse("Stripe não retornou URL de checkout.", 502, req);
      }

      return jsonResponse({ url: session.url, session_id: session.id }, 200, req);
    }

    return errorResponse("Invalid checkout request", 400, req);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown Stripe error";
    console.error("[stripe-checkout] Checkout session creation failed:", message);
    return errorResponse("Não foi possível iniciar a sessão de checkout no Stripe.", 502, req);
  }
});
