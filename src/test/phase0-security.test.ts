import { describe, it, expect } from "vitest";
import {
  timingSafeEqual,
  isValidSecret,
  extractBearerToken,
  isValidUuid,
  isValidGitHubSegment,
  isValidGitHubPath,
  isValidSchemaName,
  assertSafeExternalUrl,
  assertGitHubApiUrl,
  isSamePlatformSupabaseUrl,
} from "../../supabase/functions/_shared/url-safety";
import {
  deriveCanonicalRole,
  canAccessSurface,
  canAccessRoute,
  getNavGroups,
} from "../lib/permissions";
import { escapeHtml, sanitizeCsvCell } from "../lib/export-utils";

describe("Phase 0 — Constant-time secret verification", () => {
  it("matches identical strings and rejects mismatches/different lengths", () => {
    expect(timingSafeEqual("super-secret-123", "super-secret-123")).toBe(true);
    expect(timingSafeEqual("super-secret-123", "super-secret-124")).toBe(false);
    expect(timingSafeEqual("short", "much-longer-secret")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
  });

  it("isValidSecret rejects null, undefined, and empty strings", () => {
    expect(isValidSecret("", "")).toBe(false);
    expect(isValidSecret(null, "secret")).toBe(false);
    expect(isValidSecret("secret", undefined)).toBe(false);
    expect(isValidSecret("secret", "")).toBe(false);
    expect(isValidSecret("wrong", "secret")).toBe(false);
    expect(isValidSecret("secret", "secret")).toBe(true);
  });

  it("extractBearerToken parses valid headers safely", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("Bearer   ")).toBeNull();
    expect(extractBearerToken("Basic abc123")).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
  });
});

describe("Phase 0 — SSRF & identifier validation", () => {
  it("accepts public HTTPS URLs", () => {
    const u = assertSafeExternalUrl("https://example.com/docs/intro");
    expect(u.hostname).toBe("example.com");
  });

  it("blocks HTTP, localhost, private IPs, cloud metadata, IPv6 loopback, and credentials", () => {
    const blocked = [
      "http://example.com",
      "https://localhost/admin",
      "https://sub.localhost/api",
      "https://service.internal/secret",
      "https://printer.local/",
      "https://127.0.0.1/",
      "https://127.0.0.2:8443/",
      "https://10.0.0.1/",
      "https://172.16.0.5/",
      "https://172.31.255.254/",
      "https://192.168.1.1/",
      "https://169.254.169.254/latest/meta-data/",
      "https://0.0.0.0/",
      "https://[::1]/",
      "https://[fe80::1]/",
      "https://[fc00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://user:pass@example.com/",
      "https://2130706433/",
      "not-a-url",
    ];
    for (const url of blocked) {
      expect(() => assertSafeExternalUrl(url), `should block ${url}`).toThrow();
    }
  });

  it("assertGitHubApiUrl allows only https://api.github.com", () => {
    expect(assertGitHubApiUrl("https://api.github.com/repos/org/app/actions/runs/1/logs").hostname).toBe(
      "api.github.com"
    );
    expect(() => assertGitHubApiUrl("https://evil.com/steal")).toThrow();
    expect(() => assertGitHubApiUrl("https://api.github.com.evil.com/x")).toThrow();
    expect(() => assertGitHubApiUrl("http://api.github.com/repos/a/b")).toThrow();
    expect(() => assertGitHubApiUrl("https://github.com/org/repo")).toThrow();
  });

  it("isSamePlatformSupabaseUrl prevents sending service_role key to foreign URLs", () => {
    const platform = "https://runyuhxgsezsezjypskr.supabase.co";
    expect(isSamePlatformSupabaseUrl(platform, platform)).toBe(true);
    expect(isSamePlatformSupabaseUrl(`${platform}/`, platform)).toBe(true);
    expect(isSamePlatformSupabaseUrl("https://attacker.com", platform)).toBe(false);
    expect(isSamePlatformSupabaseUrl("https://otherproj.supabase.co", platform)).toBe(false);
    expect(isSamePlatformSupabaseUrl("http://runyuhxgsezsezjypskr.supabase.co", platform)).toBe(false);
  });

  it("validates UUIDs, GitHub segments, file paths, and schema names", () => {
    expect(isValidUuid("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isValidUuid("preview")).toBe(false);
    expect(isValidUuid("org-1,id.neq.0")).toBe(false);

    expect(isValidGitHubSegment("axion-os_1")).toBe(true);
    expect(isValidGitHubSegment("..")).toBe(false);
    expect(isValidGitHubSegment("owner/../../users")).toBe(false);
    expect(isValidGitHubSegment("repo?foo=bar")).toBe(false);

    expect(isValidGitHubPath("src/components/Button.tsx")).toBe(true);
    expect(isValidGitHubPath("../secrets.env")).toBe(false);
    expect(isValidGitHubPath("/etc/passwd")).toBe(false);
    expect(isValidGitHubPath("src\\win.ts")).toBe(false);

    expect(isValidSchemaName("app_1a2b3c4d")).toBe(true);
    expect(isValidSchemaName("app_1234; DROP TABLE users;--")).toBe(false);
    expect(isValidSchemaName("public")).toBe(false);
  });
});

describe("Phase 0 — RBAC separation (tenant roles vs platform_admins)", () => {
  it("never maps tenant owner/admin to platform_admin without explicit platformRole", () => {
    expect(deriveCanonicalRole("owner")).toBe("tenant_owner");
    expect(deriveCanonicalRole("admin")).toBe("tenant_owner");
    expect(deriveCanonicalRole("editor")).toBe("operator");
    expect(deriveCanonicalRole("reviewer")).toBe("operator");
    expect(deriveCanonicalRole("viewer")).toBe("end_user");
    expect(deriveCanonicalRole(null)).toBe("end_user");
  });

  it("grants platform_admin / platform_reviewer only via explicit platformRole", () => {
    expect(deriveCanonicalRole("owner", "platform_admin")).toBe("platform_admin");
    expect(deriveCanonicalRole("viewer", "platform_reviewer")).toBe("platform_reviewer");
  });

  it("blocks tenant_owner from platform <P> routes while allowing workspace <W> routes", () => {
    expect(canAccessSurface("tenant_owner", "builder")).toBe(true);
    expect(canAccessSurface("tenant_owner", "workspace")).toBe(true);
    expect(canAccessSurface("tenant_owner", "platform")).toBe(false);

    expect(canAccessRoute("tenant_owner", "/builder/projects")).toBe(true);
    expect(canAccessRoute("tenant_owner", "/owner/billing")).toBe(true);
    expect(canAccessRoute("tenant_owner", "/owner/settings")).toBe(true);
    expect(canAccessRoute("tenant_owner", "/owner/system-intelligence")).toBe(false);
    expect(canAccessRoute("tenant_owner", "/owner/security-war-room")).toBe(false);
    expect(canAccessRoute("tenant_owner", "/owner/kernel-integrity")).toBe(false);

    expect(canAccessRoute("platform_admin", "/owner/system-intelligence")).toBe(true);
    expect(canAccessRoute("platform_reviewer", "/owner/kernel-integrity")).toBe(true);
    expect(canAccessRoute("operator", "/owner/billing")).toBe(false);
    expect(canAccessRoute("end_user", "/owner/settings")).toBe(false);
  });

  it("hides platform <P> items from tenant_owner sidebar navigation", () => {
    const tenantNav = getNavGroups("tenant_owner").owner;
    const adminNav = getNavGroups("platform_admin").owner;
    expect(tenantNav.length).toBeLessThan(adminNav.length);
    expect(tenantNav.some((i) => i.url === "/owner/security-war-room")).toBe(false);
    expect(tenantNav.some((i) => i.url === "/owner/system-intelligence")).toBe(false);
  });
});

describe("Phase 0 — Export XSS & CSV formula injection protection", () => {
  it("escapes HTML tags and quotes in PDF export", () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"
    );
    expect(escapeHtml("O'Reilly & Co")).toBe("O&#39;Reilly &amp; Co");
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });

  it("neutralizes spreadsheet formula prefixes in CSV cells", () => {
    expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
    expect(sanitizeCsvCell("+1+1")).toBe(`"'+1+1"`);
    expect(sanitizeCsvCell("-2+3")).toBe(`"'-2+3"`);
    expect(sanitizeCsvCell("@SUM(A1:A2)")).toBe(`"'@SUM(A1:A2)"`);
    expect(sanitizeCsvCell('normal "quoted"')).toBe(`"normal ""quoted"""`);
  });
});
