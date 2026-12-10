import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
} from "../../supabase/functions/_shared/token-crypto";
import { getRegistryEntry } from "@/lib/metrics/metric-registry";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 5 — Storefront, AES-256-GCM Encryption, Multi-Tenant Defense & Live Telemetry", () => {
  describe("AES-256-GCM token encryption at rest", () => {
    const testKey = "phase5-test-encryption-key-32bytes-minimum-material";

    it("round-trips secrets with fresh random IVs per call", async () => {
      const secret = "ghp_ExampleToken1234567890abcdefghijklmnop";
      const enc1 = await encryptSecret(secret, testKey);
      const enc2 = await encryptSecret(secret, testKey);

      expect(isEncryptedSecret(enc1)).toBe(true);
      expect(isEncryptedSecret(enc2)).toBe(true);
      expect(enc1).not.toBe(enc2); // fresh 96-bit IV every time
      expect(enc1).not.toContain(secret);

      expect(await decryptSecret(enc1, testKey)).toBe(secret);
      expect(await decryptSecret(enc2, testKey)).toBe(secret);
    });

    it("rejects tampered ciphertext or wrong key (GCM auth tag integrity)", async () => {
      const enc = await encryptSecret("ghp_SensitiveTokenValue999", testKey);
      const lastChar = enc.slice(-1) === "A" ? "B" : "A";
      const tampered = enc.slice(0, -1) + lastChar;

      await expect(decryptSecret(tampered, testKey)).rejects.toThrow();
      await expect(decryptSecret(enc, "wrong-decryption-key")).rejects.toThrow();
    });

    it("passes legacy plaintext tokens through transparently for zero-downtime migration", async () => {
      const legacy = "ghp_LegacyPlaintextTokenBeforeRotation";
      expect(isEncryptedSecret(legacy)).toBe(false);
      expect(await decryptSecret(legacy, testKey)).toBe(legacy);
      expect(await decryptSecret(null, testKey)).toBeNull();
    });

    it("routes manual PAT saves through github-oauth-connect save_pat (no direct client token writes)", () => {
      const connectionsSrc = readRepoFile("src/pages/Connections.tsx");
      expect(connectionsSrc).toContain('action: "save_pat"');
      expect(connectionsSrc).not.toMatch(/\.from\(\s*["']git_connections["']\s*\)\s*\.insert\(/);

      const detailSrc = readRepoFile("src/components/initiatives/InitiativeDetail.tsx");
      expect(detailSrc).toContain('action: "save_pat"');
      expect(detailSrc).not.toMatch(/\.from\(\s*["']git_connections["']\s*\)\s*\.update\(/);
    });
  });

  describe("Public storefront (/pricing & Landing) and safe plan view", () => {
    it("registers public /pricing route and safe public_product_plans SQL view without Stripe IDs", () => {
      const appSrc = readRepoFile("src/App.tsx");
      expect(appSrc).toContain('path="/pricing"');

      const dashSrc = readRepoFile("src/pages/Dashboard.tsx");
      expect(dashSrc).toContain("/pricing");
      expect(dashSrc).toContain("como-funciona");

      const sql = readRepoFile("supabase/migrations/20261210120000_phase5_storefront_and_security.sql")
        .replace(/--.*$/gm, "");
      expect(sql).toContain("CREATE OR REPLACE VIEW public.public_product_plans");
      expect(sql).not.toContain("stripe_price_id");
      expect(sql).not.toContain("stripe_product_id");
      expect(sql).toContain("GRANT SELECT ON TABLE public.public_product_plans TO anon, authenticated");
    });
  });

  describe("Live health telemetry & zero explicit 'any' across core commercial flow", () => {
    it("promotes system_latency and system_uptime to runtime_real via health-check", () => {
      expect(getRegistryEntry("system_latency")?.source).toBe("runtime_real");
      expect(getRegistryEntry("system_uptime")?.source).toBe("runtime_real");
      const hookSrc = readRepoFile("src/hooks/useResolvedMetrics.ts");
      expect(hookSrc).toContain("health-check");
    });

    it("has zero explicit 'any' across all 12 core user-facing commercial files", () => {
      const coreFiles = [
        "src/pages/Dashboard.tsx",
        "src/pages/Pricing.tsx",
        "src/pages/Auth.tsx",
        "src/pages/Billing.tsx",
        "src/pages/Connections.tsx",
        "src/pages/Delivery.tsx",
        "src/pages/OrgSettings.tsx",
        "src/pages/Runtime.tsx",
        "src/pages/Initiatives.tsx",
        "src/components/initiatives/InitiativeDetail.tsx",
        "src/components/initiatives/InitiativeCodePreview.tsx",
        "src/contexts/PipelineContext.tsx",
      ];
      const anyRegex = /:\s*any\b|\bas\s+any\b|<any>/;
      for (const f of coreFiles) {
        expect(readRepoFile(f), `Explicit 'any' found in ${f}`).not.toMatch(anyRegex);
      }
    });
  });

  describe("Defense-in-depth multi-tenant scoping across the 28 hardened endpoints", () => {
    it("scopes every org-table .update()/.delete() by organization_id", () => {
      const types = readRepoFile("src/integrations/supabase/types.ts");
      const orgTables = new Set<string>();
      for (const m of types.matchAll(/^\s{6}([a-z0-9_]+): \{\s*Row: \{([\s\S]*?)\n\s{8}\}/gm)) {
        if (m[2].includes("organization_id:")) orgTables.add(m[1]);
      }

      const hardenedEndpoints = [
        "supabase/functions/agent-routing/index.ts",
        "supabase/functions/analyze-artifact/index.ts",
        "supabase/functions/architecture-change-planning/index.ts",
        "supabase/functions/architecture-rollout-sandbox/index.ts",
        "supabase/functions/architecture-simulation/index.ts",
        "supabase/functions/benchmark-governance/index.ts",
        "supabase/functions/canon-evolution-control/index.ts",
        "supabase/functions/canon-ingestion-agent/index.ts",
        "supabase/functions/canon-learning/index.ts",
        "supabase/functions/canon-poisoning-prevention/index.ts",
        "supabase/functions/discovery-architecture/index.ts",
        "supabase/functions/engineering-advisor/index.ts",
        "supabase/functions/error-pattern-library-engine/index.ts",
        "supabase/functions/execution-policy-engine/index.ts",
        "supabase/functions/execution-strategy-evolution/index.ts",
        "supabase/functions/generate-planning-content/index.ts",
        "supabase/functions/initiative-simulation-engine/index.ts",
        "supabase/functions/learning-extraction-engine/index.ts",
        "supabase/functions/marketplace-outcomes/index.ts",
        "supabase/functions/outcome-based-autonomy/index.ts",
        "supabase/functions/pilot-marketplace/index.ts",
        "supabase/functions/pipeline-reconciler/index.ts",
        "supabase/functions/platform-self-calibration/index.ts",
        "supabase/functions/platform-self-stabilization/index.ts",
        "supabase/functions/rework-artifact/index.ts",
        "supabase/functions/skill-extraction-engine/index.ts",
        "supabase/functions/tenant-doctrine-engine/index.ts",
        "supabase/functions/tenant-policy-engine/index.ts",
      ];

      const unscopedRe =
        /\.from\(\s*["']([a-z0-9_]+)["']\s*\)\s*\.(?:update|delete)\([^)]*\)\s*\.eq\(\s*["']id["']\s*,[^)]+\)(?![\s\S]{0,120}\.(?:eq|is)\(\s*["']organization_id["'])/g;

      for (const file of hardenedEndpoints) {
        const src = readRepoFile(file);
        const bad: string[] = [];
        for (const m of src.matchAll(unscopedRe)) {
          if (orgTables.has(m[1])) bad.push(m[1]);
        }
        expect(bad, `Unscoped mutation in ${file}`).toEqual([]);
      }
    });
  });
});
