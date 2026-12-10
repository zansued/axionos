import { handleCors, corsHeaders, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership, SYSTEM_USER_ID } from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import { callAI } from "../_shared/ai-client.ts";

/**
 * generate-planning-content — Background Job Pattern
 *
 * Uses EdgeRuntime.waitUntil() to process AI in background.
 * Uses callAI (non-streaming) instead of callAIRaw to avoid SSE parsing issues.
 * The client polls the planning_sessions table for updates.
 */

Deno.serve(async (req) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  try {
    const auth = await authenticateWithRateLimit(req, "generate-planning-content");
    if (auth instanceof Response) return auth;
    const { user, serviceClient } = auth;

    const { title, type, existingPrd, sessionId } = await req.json();

    if (!isValidUuid(sessionId)) {
      return errorResponse("Valid sessionId is required", 400, req);
    }

    if (type !== "prd" && type !== "architecture") {
      return errorResponse("Invalid type. Use 'prd' or 'architecture'.", 400, req);
    }

    const { data: session, error: sessionErr } = await serviceClient
      .from("planning_sessions")
      .select("organization_id, user_id")
      .eq("id", sessionId)
      .maybeSingle();

    if (sessionErr || !session) {
      return notFoundOrForbiddenResponse("Planning session", req);
    }

    if (session.organization_id) {
      const denied = await requireOrgMembership(serviceClient, user.id, session.organization_id, {
        allowedRoles: ["owner", "admin", "editor"],
        req,
      });
      if (denied) return denied;
    } else if (user.id !== SYSTEM_USER_ID && session.user_id !== user.id) {
      return notFoundOrForbiddenResponse("Planning session", req);
    }

    const apiKey = Deno.env.get("LOVABLE_API_KEY") || "";

    // Mark session as generating
    const fieldName = type === "prd" ? "prd_content" : "architecture_content";
    const updateSessionField = async (value: string) => {
      if (session.organization_id) {
        await serviceClient
          .from("planning_sessions")
          .update({ [fieldName]: value })
          .eq("id", sessionId)
          .eq("organization_id", session.organization_id);
      } else {
        await serviceClient
          .from("planning_sessions")
          .update({ [fieldName]: value })
          .eq("id", sessionId)
          .is("organization_id", null)
          .eq("user_id", session.user_id);
      }
    };

    await updateSessionField("⏳ Gerando...");

    // Build prompt
    let prompt: string;

    if (type === "prd") {
      prompt = `Você é um Analista de Produto sênior. Crie um PRD completo e detalhado em português brasileiro usando markdown para: "${title}"

Inclua as seguintes seções:
## Visão Geral
## Problema a Resolver
## Personas e Casos de Uso
## Requisitos Funcionais
## Requisitos Não-Funcionais
## Critérios de Aceite
## Métricas de Sucesso
## Riscos e Mitigações`;
    } else {
      prompt = `Você é um Arquiteto de Software sênior. Crie um documento de arquitetura técnica completo em português brasileiro usando markdown.

Projeto: "${title}"
${existingPrd ? `\nPRD existente:\n${existingPrd.slice(0, 3000)}` : ""}

Inclua:
## Stack Tecnológica
## Arquitetura do Sistema
## Componentes Principais
## Modelo de Dados
## APIs e Integrações
## Fluxos de Dados
## Segurança
## Escalabilidade e Performance
## Plano de Deploy`;
    }

    // Background processing — return immediately, generate in background
    const backgroundTask = (async () => {
      try {
        console.log(`[generate-planning-content] Starting ${type} for session ${sessionId}`);
        
        const content = await callAI(apiKey, prompt, `planning-${type}`);

        // Save final content to DB
        await updateSessionField(content || "⚠️ Geração vazia");

        console.log(`[generate-planning-content] ${type} generated for session ${sessionId} (${content.length} chars)`);
      } catch (e) {
        console.error("[generate-planning-content] Background error:", e);
        await updateSessionField(`❌ Erro: ${e instanceof Error ? e.message : "desconhecido"}`);
      }
    })();

    // Use EdgeRuntime.waitUntil to process in background
    // @ts-ignore EdgeRuntime is available in Supabase Edge Functions
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) {
      // @ts-ignore
      EdgeRuntime.waitUntil(backgroundTask);
    } else {
      // Fallback: await directly
      await backgroundTask;
    }

    return jsonResponse({ status: "generating", sessionId, field: fieldName });
  } catch (e) {
    console.error("generate-planning-content error:", e);
    return errorResponse(e instanceof Error ? e.message : "Erro desconhecido");
  }
});
