import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  isValidHslTriplet,
  isSafeLogoUrl,
  parseBrandConfig,
} from "@/lib/brand-theme";
import {
  isSafeRelativeRedirect,
  resolvePostAuthRedirect,
} from "@/lib/auth-redirect";
import {
  isSafePreviewUrl,
  escapeScriptCloseTag,
  buildPreviewBundle,
} from "@/lib/preview-bundler";
import {
  resolveStageFunction,
  getNextChainedStage,
  TRANSITIONAL_STAGE_MAP,
} from "../../supabase/functions/_shared/pipeline-chain-map";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 3 — Commercial Foundation, Security & Multi-Tenant", () => {
  describe("Whitelabel Brand Theme sanitization", () => {
    it("accepts valid HSL triplets and rejects CSS injection or out-of-range values", () => {
      expect(isValidHslTriplet("210 100% 52%")).toBe(true);
      expect(isValidHslTriplet("0 0% 100%")).toBe(true);
      expect(isValidHslTriplet("360 50.5% 45.2%")).toBe(true);
      expect(isValidHslTriplet("361 50% 50%")).toBe(false);
      expect(isValidHslTriplet("210 101% 50%")).toBe(false);
      expect(isValidHslTriplet("210 100% 52%; background: url(evil)")).toBe(false);
      expect(isValidHslTriplet("red")).toBe(false);
    });

    it("accepts only safe public https logo URLs", () => {
      expect(isSafeLogoUrl("https://cdn.example.com/logo.png")).toBe(true);
      expect(isSafeLogoUrl("http://cdn.example.com/logo.png")).toBe(false);
      expect(isSafeLogoUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeLogoUrl("data:image/svg+xml,<svg/>")).toBe(false);
      expect(isSafeLogoUrl("https://127.0.0.1/logo.png")).toBe(false);
      expect(isSafeLogoUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
      expect(isSafeLogoUrl("https://localhost/logo.png")).toBe(false);
    });

    it("strips unsafe fields in parseBrandConfig", () => {
      const parsed = parseBrandConfig({
        app_name: "  Acme Builder  ",
        logo_url: "javascript:alert(1)",
        primary_hsl: "210 100% 52%",
        accent_hsl: "999 50% 50%",
        hide_powered_by: true,
      });
      expect(parsed.app_name).toBe("Acme Builder");
      expect(parsed.logo_url).toBeUndefined();
      expect(parsed.primary_hsl).toBe("210 100% 52%");
      expect(parsed.accent_hsl).toBeUndefined();
      expect(parsed.hide_powered_by).toBe(true);
    });
  });

  describe("Post-auth redirect validation", () => {
    it("allows only safe relative paths and blocks open redirects", () => {
      expect(isSafeRelativeRedirect("/invite/abc123")).toBe(true);
      expect(isSafeRelativeRedirect("/owner/billing?tab=plans")).toBe(true);
      expect(isSafeRelativeRedirect("//evil.com/phish")).toBe(false);
      expect(isSafeRelativeRedirect("https://evil.com")).toBe(false);
      expect(isSafeRelativeRedirect("/\\evil.com")).toBe(false);
      expect(isSafeRelativeRedirect("/javascript:alert(1)")).toBe(false);
      expect(isSafeRelativeRedirect("/ok\r\nSet-Cookie: a=b")).toBe(false);
      expect(resolvePostAuthRedirect("//evil.com", "/builder/projects")).toBe("/builder/projects");
      expect(resolvePostAuthRedirect("/invite/tok", "/builder/projects")).toBe("/invite/tok");
    });
  });

  describe("Sandboxed Live Preview bundler", () => {
    it("validates preview URLs strictly", () => {
      expect(isSafePreviewUrl("https://my-app.vercel.app")).toBe(true);
      expect(isSafePreviewUrl("http://localhost:5173")).toBe(true);
      expect(isSafePreviewUrl("javascript:alert(1)")).toBe(false);
      expect(isSafePreviewUrl("data:text/html,<h1>x</h1>")).toBe(false);
      expect(isSafePreviewUrl("http://example.com")).toBe(false);
    });

    it("escapes closing script tags to prevent HTML breakout", () => {
      expect(escapeScriptCloseTag("const s = '</SCRIPT><img src=x>';")).not.toMatch(/<\/script/i);
    });

    it("handles empty, static HTML inlining, and React SPA architecture summary", () => {
      expect(buildPreviewBundle([]).mode).toBe("empty");

      const htmlBundle = buildPreviewBundle([
        {
          file_path: "index.html",
          content: '<html><head><link rel="stylesheet" href="./styles.css"></head><body><h1>Hi</h1><script src="./app.js"></script></body></html>',
        },
        { file_path: "styles.css", content: "h1 { color: cyan; }" },
        { file_path: "app.js", content: "console.log('</script>');" },
      ]);
      expect(htmlBundle.mode).toBe("html");
      expect(htmlBundle.html).toContain("h1 { color: cyan; }");
      expect(htmlBundle.html).toContain("axion-preview-log");
      expect(htmlBundle.html).not.toContain("console.log('</script>');");

      const spaBundle = buildPreviewBundle(
        [
          { file_path: "package.json", content: '{"dependencies":{"react":"^18.3.1"}}' },
          { file_path: "src/App.tsx", content: '<Route path="/dashboard" element={<Dashboard />} />' },
          { file_path: "src/pages/Dashboard.tsx", content: "export default function Dashboard(){ return <div/>; }" },
        ],
        "Demo SaaS"
      );
      expect(spaBundle.mode).toBe("react_spa");
      expect(spaBundle.detectedPages.length).toBeGreaterThan(0);
      expect(spaBundle.html).toContain("Demo SaaS");
    });

    it("SandboxedPreview never grants allow-same-origin on generated srcDoc iframe", () => {
      const src = readRepoFile("src/components/initiatives/SandboxedPreview.tsx");
      expect(src).toContain('sandbox="allow-scripts"');
      expect(src).not.toContain("allow-same-origin");
    });
  });

  describe("Server-side AUTO_CHAIN map", () => {
    it("resolves canonical stages and blocks prototype pollution keys", () => {
      expect(resolveStageFunction("comprehension")).toBe("pipeline-comprehension");
      expect(resolveStageFunction("execution")).toBe("pipeline-execution-orchestrator");
      expect(resolveStageFunction("__proto__")).toBeNull();
      expect(resolveStageFunction("constructor")).toBeNull();

      expect(getNextChainedStage("comprehension")?.nextStage).toBe("architecture");
      expect(getNextChainedStage("planning")?.nextStage).toBe("execution");
      expect(getNextChainedStage("publish")).toBeNull();
      expect(TRANSITIONAL_STAGE_MAP.architecting).toBe("architecture");
    });
  });

  describe("Stripe, Invites, CI/CD, Migration & License invariants", () => {
    it("Stripe functions follow 2026-10-28.endive rules (no payment_method_types, RAK, integration_identifier)", () => {
      const client = readRepoFile("supabase/functions/_shared/stripe-client.ts");
      const checkout = readRepoFile("supabase/functions/stripe-checkout/index.ts");
      const portal = readRepoFile("supabase/functions/stripe-portal/index.ts");
      const webhook = readRepoFile("supabase/functions/subscription-webhook/index.ts");
      const enforcer = readRepoFile("supabase/functions/_shared/usage-limit-enforcer.ts");

      expect(client).toContain("2026-10-28.endive");
      expect(client).toContain('npm:stripe@23');
      expect(client).toContain("axionos_checkout_krmvtxqp");
      const stripJsComments = (code: string) =>
        code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      for (const src of [client, checkout, portal, webhook]) {
        const executable = stripJsComments(src);
        expect(executable).not.toContain("payment_method_types");
        expect(executable).not.toContain("stripe.api_key");
        expect(executable).not.toContain("esm.sh");
        expect(executable).not.toContain("deno.land");
      }

      // Mandatory lifecycle + risk-side events + idempotency
      for (const evt of [
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed",
        "customer.subscription.deleted",
        "invoice.paid",
        "invoice.payment_failed",
        "customer.updated",
        "charge.dispute.created",
        "charge.refunded",
        "radar.early_fraud_warning.created",
        "stripe_webhook_events",
      ]) {
        expect(webhook).toContain(evt);
      }

      expect(enforcer).toContain("BILLING_DISPUTED");
      expect(enforcer).toContain("bonus_credits");
    });

    it("org-invitations hashes tokens with SHA-256 and protects last owner", () => {
      const inv = readRepoFile("supabase/functions/org-invitations/index.ts");
      expect(inv).toContain("SHA-256");
      expect(inv).toContain("token_hash");
      expect(inv).toContain("toLowerCase()");
      expect(inv).toContain("owner");
    });

    it("registers all 253 unique Edge Functions in supabase/config.toml", () => {
      const toml = readRepoFile("supabase/config.toml");
      const entries = [...toml.matchAll(/^\[functions\.([^\]]+)\]/gm)].map((m) => m[1]);
      const uniq = new Set(entries);
      expect(entries.length).toBe(uniq.size);
      for (const fn of ["stripe-checkout", "stripe-portal", "org-invitations", "pipeline-chain-worker"]) {
        expect(uniq.has(fn)).toBe(true);
      }
      expect(uniq.size).toBeGreaterThanOrEqual(253);
    });

    it("has valid vercel.json CSP, CI workflow, additive SQL migration, and proprietary LICENSE", () => {
      const vercel = JSON.parse(readRepoFile("vercel.json")) as {
        headers: Array<{ headers: Array<{ key: string; value: string }> }>;
      };
      const csp = vercel.headers[0].headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
      expect(csp).toContain("https://*.stripe.com");
      expect(csp).toContain("frame-src");
      expect(csp).toContain("https://checkout.stripe.com");

      const ci = readRepoFile(".github/workflows/ci.yml");
      expect(ci).toContain("bun run type-check");
      expect(ci).toContain("bunx eslint . --quiet");
      expect(ci).toContain("bun run test");
      expect(ci).toContain("bun run build");
      expect(ci).toContain("lint-edge-imports.sh");

      const sql = readRepoFile("supabase/migrations/20261208180000_phase3_commercial_foundation.sql");
      const sqlStatements = sql.replace(/--.*$/gm, "");
      expect(sqlStatements).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.stripe_webhook_events");
      expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.organization_invitations");
      expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.pipeline_chain_queue");

      const license = readRepoFile("LICENSE");
      expect(license).toContain("Proprietary Commercial License");
      expect(license).toContain("All Rights Reserved");
      expect(license).not.toContain("MIT License");
    });
  });
});
