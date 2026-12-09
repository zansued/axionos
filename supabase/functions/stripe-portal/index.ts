import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership } from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import { createStripeClient, resolveSafeAppOrigin } from "../_shared/stripe-client.ts";

interface PortalRequestBody {
  organization_id?: unknown;
  origin?: unknown;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const auth = await authenticateWithRateLimit(req, "stripe-portal");
  if (auth instanceof Response) return auth;

  let body: PortalRequestBody;
  try {
    body = (await req.json()) as PortalRequestBody;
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

  const stripe = createStripeClient();
  if (!stripe) {
    return errorResponse(
      "Stripe não configurado no servidor. Defina a variável STRIPE_API_KEY.",
      503,
      req,
    );
  }

  try {
    const { data: billing, error: billingErr } = await auth.serviceClient
      .from("billing_accounts")
      .select("stripe_customer_id")
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (billingErr) {
      console.error("[stripe-portal] Failed to load billing_accounts:", billingErr.message);
      return errorResponse("Erro ao consultar dados de faturamento.", 500, req);
    }

    const stripeCustomerId =
      billing && typeof billing.stripe_customer_id === "string"
        ? billing.stripe_customer_id.trim()
        : "";

    if (!stripeCustomerId) {
      return errorResponse(
        "Nenhuma assinatura Stripe vinculada a esta organização.",
        400,
        req,
      );
    }

    const requestedOrigin = typeof body.origin === "string" ? body.origin : undefined;
    const origin = resolveSafeAppOrigin(req, requestedOrigin);

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: `${origin}/owner/billing`,
    });

    if (!portalSession.url) {
      return errorResponse("Stripe não retornou URL do portal do cliente.", 502, req);
    }

    return jsonResponse({ url: portalSession.url }, 200, req);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown Stripe error";
    console.error("[stripe-portal] Billing portal session creation failed:", message);
    return errorResponse("Não foi possível abrir o Portal do Cliente Stripe.", 502, req);
  }
});
