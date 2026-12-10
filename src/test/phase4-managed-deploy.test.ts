import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { validateTransition } from "../../supabase/functions/_shared/initiative-state-machine";
import {
  buildManagedProjectName,
  sanitizeBuildLogs,
} from "../../supabase/functions/_shared/contracts/deploy-provider.schema";
import { getAvailableActions } from "@/components/initiatives/pipeline-config";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 4 — Managed One-Click Deploy (Zero GitHub Required)", () => {
  describe("State machine direct deploy transitions", () => {
    it("allows ready_to_publish, validating, and build_repaired to transition directly to deploying", () => {
      expect(validateTransition("ready_to_publish", "deploying").allowed).toBe(true);
      expect(validateTransition("deploying", "deployed").allowed).toBe(true);
      expect(validateTransition("build_repaired", "deploying").allowed).toBe(true);
      expect(validateTransition("validating", "deploying").allowed).toBe(true);
      expect(validateTransition("deploy_failed", "repairing_build").allowed).toBe(true);
      expect(validateTransition("deployed", "deploying").allowed).toBe(true);
      // GitHub publish still requires repoUrl
      expect(validateTransition("ready_to_publish", "published").allowed).toBe(false);
      expect(
        validateTransition("ready_to_publish", "published", {
          repoUrl: "https://github.com/acme/demo",
        }).allowed
      ).toBe(true);
      // Terminal states remain strictly protected
      expect(validateTransition("archived", "deploying").allowed).toBe(false);
      expect(validateTransition("rejected", "deploying").allowed).toBe(false);
    });
  });

  describe("Vercel managed project naming & build log sanitization", () => {
    it("generates deterministic, DNS-safe managed project names <= 90 chars", () => {
      const name = buildManagedProjectName(
        "12345678-aaaa-bbbb-cccc-ddddeeeeffff",
        "Meu App Comercial Incrível!!",
        "98765432-1111-2222-3333-444455556666"
      );
      expect(name).toMatch(/^axion-[a-z0-9-]+$/);
      expect(name.length).toBeLessThanOrEqual(90);
      expect(name).toContain("12345678");
    });

    it("sanitizes secrets and classifies log levels from Vercel build events", () => {
      const logs = sanitizeBuildLogs([
        { created: 1700000001000, type: "stdout", payload: { text: "Installing dependencies..." } },
        {
          created: 1700000002000,
          type: "stderr",
          payload: {
            text: "Error: auth failed Authorization: Bearer super_secret_token_1234567890 sk_live_abcdefghijklmnopqrstuv ghp_1234567890abcdefghij1234567890abcd",
          },
        },
        { created: 1700000003000, type: "stdout", payload: { text: "warning: peer dep mismatch" } },
      ]);

      expect(logs).toHaveLength(3);
      expect(logs[0].level).toBe("info");
      expect(logs[1].level).toBe("error");
      expect(logs[1].text).not.toContain("super_secret_token_1234567890");
      expect(logs[1].text).not.toContain("sk_live_abcdefghijklmnopqrstuv");
      expect(logs[1].text).not.toContain("ghp_1234567890abcdefghij1234567890abcd");
      expect(logs[2].level).toBe("warn");
    });
  });

  describe("Frontend 1-click deploy primary action", () => {
    it("exposes 1-click managed deploy as primary action on ready_to_publish and keeps GitHub optional", () => {
      const actions = getAvailableActions("ready_to_publish");
      expect(actions[0]?.stage).toBe("deploy_vercel");
      expect(actions[0]?.variant).toBe("primary");
      const ghAction = actions.find((a) => a.stage === "publish");
      expect(ghAction).toBeDefined();
      expect(ghAction?.variant).toBe("outline");
    });
  });

  describe("Backend security, parity & additive SQL invariants", () => {
    it("registers all Edge Functions in supabase/config.toml with exact directory parity (255/255)", () => {
      const toml = readRepoFile("supabase/config.toml");
      const entries = [...toml.matchAll(/^\[functions\.([^\]]+)\]/gm)].map((m) => m[1]);
      const uniq = new Set(entries);
      const fnDirs = fs
        .readdirSync(path.join(ROOT, "supabase/functions"), { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() &&
            d.name !== "_shared" &&
            fs.existsSync(path.join(ROOT, "supabase/functions", d.name, "index.ts"))
        )
        .map((d) => d.name);

      expect(entries.length).toBe(uniq.size);
      expect(uniq.size).toBe(fnDirs.length);
      expect(uniq.has("deploy-status")).toBe(true);
      expect(uniq.has("github-oauth-connect")).toBe(true);
      expect(uniq.size).toBe(255);
    });

    it("enforces Vercel direct deploy, real polling, auto-repair cap, HMAC OAuth state, and additive SQL", () => {
      const provider = readRepoFile("supabase/functions/_shared/contracts/deploy-provider.schema.ts");
      expect(provider).toContain("deployDirect");
      expect(provider).toContain('target: "production"');
      expect(provider).toContain("ssoProtection: null");
      expect(provider).toContain("MANAGED_DEPLOY_DOMAIN");

      const engine = readRepoFile("supabase/functions/initiative-deploy-engine/index.ts");
      expect(engine).toContain("collectInitiativeBundle");
      expect(engine).toContain('"direct"');

      const statusFn = readRepoFile("supabase/functions/deploy-status/index.ts");
      expect(statusFn).toContain("getVercelDeploymentStatus");
      expect(statusFn).toContain("getVercelDeploymentBuildLogs");
      expect(statusFn).toContain("deploy_auto_repair_count");
      expect(statusFn).toContain("autonomous-build-repair");

      const repairFn = readRepoFile("supabase/functions/autonomous-build-repair/index.ts");
      expect(repairFn).toContain('mode === "direct"');
      expect(repairFn).toContain("redeploy_after_repair");

      const ghOauth = readRepoFile("supabase/functions/github-oauth-connect/index.ts");
      expect(ghOauth).toContain("HMAC");
      expect(ghOauth).toContain("timingSafeEqual");
      expect(ghOauth).toContain("list_targets");

      const sql = readRepoFile("supabase/migrations/20261209120000_phase4_managed_deploy.sql")
        .replace(/--.*$/gm, "");
      expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(sql).toContain("deploy_deployment_id");
      expect(sql).toContain("deploy_build_logs");
      expect(sql).toContain("deploy_auto_repair_count");
    });
  });
});
