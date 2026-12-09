/**
 * Whitelabel brand theme validation, sanitization, and DOM application helpers.
 * Strictly validates HSL triplets and HTTPS logo URLs to prevent CSS injection and XSS/SSRF.
 */

export interface BrandConfig {
  app_name?: string;
  logo_url?: string;
  primary_hsl?: string;
  accent_hsl?: string;
  support_email?: string;
  custom_domain?: string;
  hide_powered_by?: boolean;
}

export interface BrandColorPreset {
  label: string;
  primary_hsl: string;
  accent_hsl: string;
}

export const DEFAULT_BRAND_TITLE = "AxionOS";

export const BRAND_COLOR_PRESETS: readonly BrandColorPreset[] = [
  { label: "Axion Blue", primary_hsl: "198 100% 50%", accent_hsl: "271 76% 53%" },
  { label: "Indigo Pulse", primary_hsl: "239 84% 67%", accent_hsl: "198 93% 60%" },
  { label: "Emerald Ops", primary_hsl: "160 84% 39%", accent_hsl: "198 100% 50%" },
  { label: "Violet Studio", primary_hsl: "271 76% 53%", accent_hsl: "327 100% 50%" },
  { label: "Rose Signal", primary_hsl: "347 77% 50%", accent_hsl: "24 95% 53%" },
  { label: "Amber Forge", primary_hsl: "38 92% 50%", accent_hsl: "198 100% 50%" },
] as const;

const HSL_TRIPLET_REGEX =
  /^(\d{1,3}(?:\.\d{1,2})?)\s+(\d{1,3}(?:\.\d{1,2})?)%\s+(\d{1,3}(?:\.\d{1,2})?)%$/;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const DOMAIN_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!clean.includes(":")) return false;
  if (clean === "::" || clean === "::1") return true;
  if (
    clean.startsWith("fe80:") ||
    clean.startsWith("fe9") ||
    clean.startsWith("fea") ||
    clean.startsWith("feb")
  ) {
    return true;
  }
  if (clean.startsWith("fc") || clean.startsWith("fd")) return true;
  if (clean.startsWith("ff")) return true;
  if (clean.startsWith("::ffff:")) {
    const mapped = clean.slice(7);
    if (isPrivateOrReservedIpv4(mapped)) return true;
    return /^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped);
  }
  return false;
}

/**
 * Strictly validate an HSL triplet like `"210 100% 52%"` with numeric bounds:
 * H in [0, 360], S in [0, 100]%, L in [0, 100]%. Rejects any CSS injection tokens.
 */
export function isValidHslTriplet(value: string): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  const match = HSL_TRIPLET_REGEX.exec(trimmed);
  if (!match) return false;

  const hue = Number(match[1]);
  const saturation = Number(match[2]);
  const lightness = Number(match[3]);

  return (
    Number.isFinite(hue) &&
    hue >= 0 &&
    hue <= 360 &&
    Number.isFinite(saturation) &&
    saturation >= 0 &&
    saturation <= 100 &&
    Number.isFinite(lightness) &&
    lightness >= 0 &&
    lightness <= 100
  );
}

/**
 * Strictly validate an external HTTPS logo URL.
 * Rejects javascript:, data:, http:, embedded credentials, loopback, and private/internal hosts.
 */
export function isSafeLogoUrl(url: string): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "metadata"
  ) {
    return false;
  }

  // Reject single-token decimal/octal/hex IP literals
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return false;
  }

  if (isPrivateOrReservedIpv4(host) || isPrivateOrReservedIpv6(host)) {
    return false;
  }

  // Require at least one dot for standard public hosts (or valid public IPv6)
  if (!host.includes(".") && !host.includes(":")) {
    return false;
  }

  return true;
}

function normalizeHslTriplet(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * Sanitize raw untrusted brand configuration into a safe `BrandConfig` object.
 */
export function parseBrandConfig(raw: unknown): BrandConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const result: BrandConfig = {};

  if (typeof input.app_name === "string") {
    const cleanName = stripControlChars(input.app_name).trim().slice(0, 80);
    if (cleanName.length > 0) {
      result.app_name = cleanName;
    }
  }

  if (typeof input.logo_url === "string") {
    const cleanUrl = input.logo_url.trim();
    if (cleanUrl && isSafeLogoUrl(cleanUrl)) {
      result.logo_url = cleanUrl;
    }
  }

  if (typeof input.primary_hsl === "string") {
    const normalized = normalizeHslTriplet(input.primary_hsl);
    if (isValidHslTriplet(normalized)) {
      result.primary_hsl = normalized;
    }
  }

  if (typeof input.accent_hsl === "string") {
    const normalized = normalizeHslTriplet(input.accent_hsl);
    if (isValidHslTriplet(normalized)) {
      result.accent_hsl = normalized;
    }
  }

  if (typeof input.support_email === "string") {
    const cleanEmail = input.support_email.trim().toLowerCase();
    if (cleanEmail.length <= 254 && EMAIL_REGEX.test(cleanEmail)) {
      result.support_email = cleanEmail;
    }
  }

  if (typeof input.custom_domain === "string") {
    const cleanDomain = input.custom_domain.trim().toLowerCase();
    if (
      cleanDomain.length <= 253 &&
      DOMAIN_REGEX.test(cleanDomain) &&
      !cleanDomain.endsWith(".localhost") &&
      !cleanDomain.endsWith(".local") &&
      !cleanDomain.endsWith(".internal")
    ) {
      result.custom_domain = cleanDomain;
    }
  }

  if (typeof input.hide_powered_by === "boolean") {
    result.hide_powered_by = input.hide_powered_by;
  }

  return result;
}

/**
 * Remove inline brand CSS overrides and restore default AxionOS document title.
 */
export function resetBrandTheme(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.removeProperty("--primary");
  root.style.removeProperty("--accent");
  root.style.removeProperty("--ring");
  root.style.removeProperty("--sidebar-primary");
  root.style.removeProperty("--sidebar-ring");
  document.title = DEFAULT_BRAND_TITLE;
}

/**
 * Apply validated whitelabel CSS custom properties and document title.
 * Passing `null` or empty values restores defaults cleanly.
 */
export function applyBrandTheme(config: BrandConfig | null): void {
  if (typeof document === "undefined") return;
  if (!config) {
    resetBrandTheme();
    return;
  }

  const safe = parseBrandConfig(config);
  const root = document.documentElement;

  if (safe.primary_hsl && isValidHslTriplet(safe.primary_hsl)) {
    root.style.setProperty("--primary", safe.primary_hsl);
    root.style.setProperty("--ring", safe.primary_hsl);
    root.style.setProperty("--sidebar-primary", safe.primary_hsl);
    root.style.setProperty("--sidebar-ring", safe.primary_hsl);
  } else {
    root.style.removeProperty("--primary");
    root.style.removeProperty("--ring");
    root.style.removeProperty("--sidebar-primary");
    root.style.removeProperty("--sidebar-ring");
  }

  if (safe.accent_hsl && isValidHslTriplet(safe.accent_hsl)) {
    root.style.setProperty("--accent", safe.accent_hsl);
  } else {
    root.style.removeProperty("--accent");
  }

  document.title = safe.app_name ? safe.app_name : DEFAULT_BRAND_TITLE;
}
