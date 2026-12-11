import { FunctionsHttpError } from "@supabase/supabase-js";

/** Preserve the server's actionable failure instead of the generic invocation message. */
export async function getIngestionError(error: unknown): Promise<Error> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body: unknown = await error.context.clone().json();
      if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
        return new Error(body.error);
      }
    } catch { /* Fall back to the original invocation error. */ }
  }
  return error instanceof Error ? error : new Error("Não foi possível concluir a ingestão.");
}