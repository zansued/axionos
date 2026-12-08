/**
 * Embedding helpers for Project Brain nodes and Semantic Cache.
 *
 * Uses OpenAI `/v1/embeddings` (`text-embedding-3-small`, 768 dimensions) when
 * `OPENAI_API_KEY` is configured, and falls back immediately to deterministic
 * local `hashEmbedding` when absent or if the API call fails.
 * Embeddings are stored in `vector(768)` columns.
 */

import type { PipelineContext } from "./pipeline-helpers.ts";

const OPENAI_EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";
const EMBEDDING_MODEL = "text-embedding-3-small";
const EMBEDDING_DIMENSION = 768;
const EMBEDDING_TIMEOUT_MS = 15_000;
const MAX_INPUT_CHARS = 8000;

/**
 * Deterministic local hash-based embedding fallback (L2-normalized).
 */
export function hashEmbedding(text: string, dim = EMBEDDING_DIMENSION): number[] {
  const embedding = new Array<number>(dim).fill(0);
  const words = text.toLowerCase().split(/\W+/).filter((w) => w.length > 2);

  for (const word of words) {
    let hash = 0;
    for (let i = 0; i < word.length; i++) {
      hash = ((hash << 5) - hash + word.charCodeAt(i)) & 0xffffffff;
    }
    for (let d = 0; d < dim; d++) {
      const idx = ((hash >>> 0) + d * 31) % dim;
      embedding[idx] += Math.sin(hash + d) * 0.1;
    }
  }

  const norm = Math.sqrt(embedding.reduce((s, v) => s + v * v, 0)) || 1;
  return embedding.map((v) => v / norm);
}

async function generateEmbeddingWithMeta(
  text: string,
): Promise<{ embedding: number[]; model: string }> {
  const openaiKey = Deno.env.get("OPENAI_API_KEY")?.trim();
  if (!openaiKey) {
    return { embedding: hashEmbedding(text, EMBEDDING_DIMENSION), model: "hash-fallback" };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new DOMException(`Embedding request timed out after ${EMBEDDING_TIMEOUT_MS}ms`, "TimeoutError"));
  }, EMBEDDING_TIMEOUT_MS);

  try {
    const response = await fetch(OPENAI_EMBEDDINGS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: EMBEDDING_MODEL,
        input: text.slice(0, MAX_INPUT_CHARS),
        dimensions: EMBEDDING_DIMENSION,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errSnippet = (await response.text().catch(() => "")).slice(0, 200);
      console.warn(`[embeddings] OpenAI embeddings returned ${response.status}: ${errSnippet}`);
      return { embedding: hashEmbedding(text, EMBEDDING_DIMENSION), model: "hash-fallback" };
    }

    const data = await response.json();
    const vec = data?.data?.[0]?.embedding;
    if (
      Array.isArray(vec) &&
      vec.length === EMBEDDING_DIMENSION &&
      vec.every((v: unknown) => typeof v === "number" && Number.isFinite(v))
    ) {
      const norm = Math.sqrt(vec.reduce((s: number, v: number) => s + v * v, 0)) || 1;
      return {
        embedding: vec.map((v: number) => v / norm),
        model: EMBEDDING_MODEL,
      };
    }

    console.warn("[embeddings] Unexpected embedding payload shape, falling back to hashEmbedding");
  } catch (e) {
    console.warn("[embeddings] OpenAI embedding failed, using hashEmbedding fallback:", e);
  } finally {
    clearTimeout(timeoutId);
  }

  return { embedding: hashEmbedding(text, EMBEDDING_DIMENSION), model: "hash-fallback" };
}

/**
 * Generate a 768-dimensional normalized embedding vector for `text`.
 * Uses OpenAI `text-embedding-3-small` when `OPENAI_API_KEY` is configured,
 * otherwise falls back immediately to deterministic `hashEmbedding`.
 */
export async function generateEmbedding(
  text: string,
  _apiKey?: string,
): Promise<number[]> {
  const { embedding } = await generateEmbeddingWithMeta(text);
  return embedding;
}

/**
 * Generate and store embedding for a brain node.
 */
export async function embedBrainNode(
  ctx: PipelineContext,
  nodeId: string,
  text: string,
  _apiKey?: string,
): Promise<void> {
  const { embedding, model } = await generateEmbeddingWithMeta(text);

  // Format as pgvector string: [0.1,0.2,...]
  const vectorStr = `[${embedding.join(",")}]`;

  await ctx.serviceClient
    .from("project_brain_nodes")
    .update({
      embedding: vectorStr,
      embedding_model: model,
      embedded_at: new Date().toISOString(),
    } as any)
    .eq("id", nodeId);
}

/**
 * Batch embed all unembedded nodes for an initiative.
 */
export async function batchEmbedNodes(
  ctx: PipelineContext,
  apiKey = "",
  limit = 30,
): Promise<{ embedded: number; failed: number }> {
  const { data: nodes } = await ctx.serviceClient
    .rpc("get_unembedded_nodes", {
      p_initiative_id: ctx.initiativeId,
      p_limit: limit,
    });

  let embedded = 0, failed = 0;

  for (const node of (nodes || [])) {
    try {
      // Build text from node metadata + file info
      const parts = [
        `File: ${node.file_path || node.name}`,
        `Type: ${node.node_type}`,
      ];
      if (node.metadata && typeof node.metadata === "object") {
        const meta = node.metadata as Record<string, unknown>;
        if (meta.description) parts.push(`Description: ${meta.description}`);
        if (meta.exports) parts.push(`Exports: ${JSON.stringify(meta.exports)}`);
      }

      await embedBrainNode(ctx, node.id, parts.join("\n"), apiKey);
      embedded++;
    } catch (e) {
      console.warn(`[embeddings] Failed to embed node ${node.id}:`, e);
      failed++;
    }
  }

  return { embedded, failed };
}

/**
 * Semantic search: find brain nodes similar to a query.
 */
export async function semanticSearch(
  ctx: PipelineContext,
  queryText: string,
  apiKey = "",
  threshold = 0.4,
  limit = 10,
): Promise<Array<{
  id: string;
  name: string;
  file_path: string | null;
  node_type: string;
  similarity: number;
}>> {
  const embedding = await generateEmbedding(queryText, apiKey);
  const vectorStr = `[${embedding.join(",")}]`;

  const { data, error } = await ctx.serviceClient
    .rpc("match_brain_nodes", {
      query_embedding: vectorStr,
      match_initiative_id: ctx.initiativeId,
      match_threshold: threshold,
      match_count: limit,
    });

  if (error) {
    console.warn("[embeddings] Semantic search failed:", error);
    return [];
  }

  return (data || []).map((r: any) => ({
    id: r.id,
    name: r.name,
    file_path: r.file_path,
    node_type: r.node_type,
    similarity: r.similarity,
  }));
}
