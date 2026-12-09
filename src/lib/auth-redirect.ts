/**
 * Validates post-auth redirect paths to prevent open redirects.
 * Only relative internal paths beginning with a single `/` are permitted.
 */
export function isSafeRelativeRedirect(path: string | null | undefined): path is string {
  if (!path || typeof path !== "string") return false;
  const trimmed = path.trim();
  if (!trimmed.startsWith("/")) return false;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  return true;
}

export function resolvePostAuthRedirect(
  redirectParam: string | null | undefined,
  fallback = "/builder/projects"
): string {
  return isSafeRelativeRedirect(redirectParam) ? redirectParam.trim() : fallback;
}
