/**
 * Semantic Cache Engine — AI Efficiency Layer
 *
 * Tenant-scoped vector-based cache that avoids redundant LLM calls.
 * Checks exact SHA-256 hash before generating an embedding via
 * `embedding-helpers.ts`, then returns a cached response if similarity > 0.92.
 */

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { generateEmbedding } from "./embedding-helpers.ts";

export interface CacheHit {
  hit: true;
  response: string;
  similarity: number;
  cacheId: string;
  tokensSaved: number;
}

export interface CacheMiss {
  hit: false;
  promptHash: string;
  embedding: number[];
}

export type CacheResult = CacheHit | CacheMiss;

const SIMILARITY_THRESHOLD = 0.92;

let cachedServiceClient: SupabaseClient | null = null;

/**
 * Generate a collision-resistant SHA-256 hash for a prompt string.
 */
async function hashPrompt(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256_${hex}`;
}

/**
 * Get module-level singleton Supabase service client for cache operations.
 */
function getServiceClient(): SupabaseClient {
  if (!cachedServiceClient) {
    cachedServiceClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
  }
  return cachedServiceClient;
}

/**
 * Look up the semantic cache for a similar prompt.
 *
 * @returns CacheHit if found with similarity > threshold, CacheMiss otherwise.
 */
export async function lookupCache(
  prompt: string,
  stage: string,
  apiKey: string,
  orgId?: string,
  threshold = SIMILARITY_THRESHOLD,
): Promise<CacheResult> {
  // Never serve or cross-pollinate cached LLM outputs without explicit tenant scoping
  if (!orgId) {
    return { hit: false, promptHash: "", embedding: [] };
  }

  const promptHash = await hashPrompt(prompt);
  const client = getServiceClient();

  // First try tenant-scoped exact hash match (before paying for embedding generation)
  const { data: exactMatch } = await client
    .from("ai_prompt_cache")
    .select("id, response, model_used, tokens_saved, hit_count")
    .eq("organization_id", orgId)
    .eq("stage", stage)
    .eq("prompt_hash", promptHash)
    .gt("expires_at", new Date().toISOString())
    .limit(1)
    .maybeSingle();

  if (exactMatch) {
    const nextHits = (typeof exactMatch.hit_count === "number" ? exactMatch.hit_count : 0) + 1;
    await client
      .from("ai_prompt_cache")
      .update({ hit_count: nextHits } as any)
      .eq("id", exactMatch.id)
      .eq("organization_id", orgId);

    return {
      hit: true,
      response: exactMatch.response,
      similarity: 1.0,
      cacheId: exactMatch.id,
      tokensSaved: exactMatch.tokens_saved || 0,
    };
  }

  const embedding = await generateEmbedding(prompt, apiKey);
  const vectorStr = `[${embedding.join(",")}]`;

  // Tenant-scoped vector similarity search
  const { data: matches } = await client.rpc("match_prompt_cache", {
    query_embedding: vectorStr,
    match_threshold: threshold,
    match_stage: stage,
    match_org_id: orgId,
  });

  if (matches && matches.length > 0) {
    const best = matches[0];
    const { data: row } = await client
      .from("ai_prompt_cache")
      .select("hit_count, tokens_saved")
      .eq("id", best.id)
      .eq("organization_id", orgId)
      .maybeSingle();
    const nextHits = (typeof row?.hit_count === "number" ? row.hit_count : 0) + 1;
    const tokensSaved =
      typeof row?.tokens_saved === "number"
        ? row.tokens_saved
        : (typeof best.tokens_saved === "number" ? best.tokens_saved : 0);

    await client
      .from("ai_prompt_cache")
      .update({ hit_count: nextHits } as any)
      .eq("id", best.id)
      .eq("organization_id", orgId);

    return {
      hit: true,
      response: best.response,
      similarity: best.similarity,
      cacheId: best.id,
      tokensSaved,
    };
  }

  return { hit: false, promptHash, embedding };
}

/**
 * Store a response in the semantic cache (requires explicit orgId for tenant isolation).
 */
export async function storeInCache(
  promptHash: string,
  embedding: number[],
  response: string,
  stage: string,
  modelUsed: string,
  tokensUsed: number,
  orgId?: string,
  initiativeId?: string,
): Promise<void> {
  if (!orgId || !promptHash || !embedding.length) return;
  const client = getServiceClient();
  const vectorStr = `[${embedding.join(",")}]`;

  await client.from("ai_prompt_cache").insert({
    prompt_hash: promptHash,
    embedding: vectorStr,
    response,
    stage,
    model_used: modelUsed,
    tokens_saved: tokensUsed,
    organization_id: orgId,
    initiative_id: initiativeId,
  } as any);
}

/**
 * Clean up expired cache entries.
 */
export async function cleanExpiredCache(): Promise<number> {
  const client = getServiceClient();
  const { data } = await client
    .from("ai_prompt_cache")
    .delete()
    .lt("expires_at", new Date().toISOString())
    .select("id");

  return data?.length || 0;
}
