/** A failed ingestion must never be persisted as a successful empty run. */
export function getCanonSyncStatus(found: number, lifecycleState: string): "failed" | "completed" | "completed_empty" {
  if (lifecycleState === "failed") return "failed";
  return found > 0 ? "completed" : "completed_empty";
}