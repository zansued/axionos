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

const POST_AUTH_TARGET_KEY = "axion_post_auth_target";

/**
 * Remembers where the user wanted to go before a full-page OAuth redirect,
 * which always returns to the public origin and would otherwise drop the path.
 */
export function rememberPostAuthTarget(path: string): void {
  try {
    sessionStorage.setItem(POST_AUTH_TARGET_KEY, path);
  } catch {
    // Storage unavailable (private mode, quota): the default destination is used.
  }
}

/** Reads and clears the remembered destination, rejecting unsafe paths. */
export function consumePostAuthTarget(): string | null {
  try {
    const raw = sessionStorage.getItem(POST_AUTH_TARGET_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(POST_AUTH_TARGET_KEY);
    return isSafeRelativeRedirect(raw) ? raw.trim() : null;
  } catch {
    return null;
  }
}

/** Drops a destination that was never needed (sign-in finished in place, or failed). */
export function clearPostAuthTarget(): void {
  try {
    sessionStorage.removeItem(POST_AUTH_TARGET_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
