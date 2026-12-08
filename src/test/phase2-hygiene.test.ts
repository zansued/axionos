import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { getGroupedSidebarRoutes, getSidebarRoutes, getRouteEntry } from "@/lib/routes";
import { canAccessRoute, WORKSPACE_OWNER_PATHS } from "@/lib/permissions";
import { getRegistryEntry } from "@/lib/metrics/metric-registry";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Phase 2 — Sidebar RBAC, Navigation & Hygiene", () => {
  it("exposes /owner/billing and /owner/audit in owner sidebar routes", () => {
    const ownerSidebarPaths = new Set(getSidebarRoutes("owner").map((r) => r.path));
    expect(ownerSidebarPaths.has("/owner/billing")).toBe(true);
    expect(ownerSidebarPaths.has("/owner/audit")).toBe(true);
    expect(getRouteEntry("/owner/billing")?.titleKey).toBe("route.billing");
    expect(getRouteEntry("/owner/audit")?.titleKey).toBe("route.audit");
  });

  it("hides 100%-mock pages (SecurityWarRoom & ChangeTracking) from default sidebar", () => {
    const ownerSidebarPaths = new Set(getSidebarRoutes("owner").map((r) => r.path));
    expect(ownerSidebarPaths.has("/owner/security-war-room")).toBe(false);
    expect(ownerSidebarPaths.has("/owner/governance-application-tracking")).toBe(false);
  });

  it("filters ownerGroups so tenant_owner never sees platform <P> routes", () => {
    const filteredGroups = getGroupedSidebarRoutes("owner")
      .map(({ group, items }) => ({
        group,
        items: items.filter((r) => canAccessRoute("tenant_owner", r.path)),
      }))
      .filter(({ items }) => items.length > 0);

    const visiblePaths = filteredGroups.flatMap((g) => g.items.map((i) => i.path));
    expect(visiblePaths.length).toBeGreaterThan(0);
    expect(visiblePaths).toContain("/owner/billing");
    expect(visiblePaths).toContain("/owner/audit");

    for (const p of visiblePaths) {
      expect(WORKSPACE_OWNER_PATHS.has(p)).toBe(true);
    }
    expect(visiblePaths).not.toContain("/owner/system-health");
    expect(visiblePaths).not.toContain("/owner/security-intelligence");
  });

  it("AppSidebar uses canAccessRoute filter and has no setState inside useMemo", () => {
    const src = readRepoFile("src/components/AppSidebar.tsx");
    expect(src).toContain("canAccessRoute(canonicalRole, r.path)");
    expect(src).not.toMatch(/useMemo\(\(\) => \{\s*if \(hasActiveRoute && !isOpen\) setIsOpen/);
    expect(src).not.toMatch(/useMemo\(\(\) => \{\s*setActiveSurface\(routeSurface\)/);
  });

  it("legacy-redirects preserves :id and avoids double-hops", () => {
    const src = readRepoFile("src/routes/legacy-redirects.tsx");
    expect(src).toContain("LegacyProjectRedirect");
    expect(src).toContain('path="/project/:id" element={<LegacyProjectRedirect />}');
    expect(src).toContain('path="/builder/project/:id" element={<LegacyProjectRedirect />}');
    expect(src).toContain('path="/stories" element={<LegacyRedirect to="/builder/stories" />}');
    expect(src).toContain('path="/kanban" element={<LegacyRedirect to="/builder/kanban" />}');
    expect(src).toContain('path="/code" element={<LegacyRedirect to="/builder/code" />}');
    expect(src).toContain('path="/artifacts" element={<LegacyRedirect to="/builder/artifacts" />}');
    expect(src).toContain('path="/governance-overview" element={<LegacyRedirect to="/owner/governance-overview" />}');
    expect(src).toContain('path="/pending-approvals" element={<LegacyRedirect to="/owner/pending-approvals" />}');
    expect(src).toContain('path="/policy-controls" element={<LegacyRedirect to="/owner/policy-controls" />}');
  });

  it("promotes real pipeline metrics and eliminates fabricated dashboard values", () => {
    expect(getRegistryEntry("pipeline_errors")?.source).toBe("pipeline_real");
    expect(getRegistryEntry("pending_approvals")?.source).toBe("pipeline_real");
    expect(getRegistryEntry("pipeline_throughput_peak")?.source).toBe("pipeline_real");
    expect(getRegistryEntry("pipeline_throughput_avg")?.source).toBe("calculated");

    const hookSrc = readRepoFile("src/hooks/useResolvedMetrics.ts");
    expect(hookSrc).not.toContain("99.97%");
    expect(hookSrc).not.toContain("42ms");
    expect(hookSrc).not.toContain("3d ago");

    const runtimeSrc = readRepoFile("src/pages/Runtime.tsx");
    expect(runtimeSrc).not.toContain("#142");
    expect(runtimeSrc).not.toContain("99.97%");

    const productDashboardSrc = readRepoFile("src/hooks/useProductDashboard.ts");
    expect(productDashboardSrc).toContain("initiative_id");
    expect(productDashboardSrc).toContain("initiatives!inner(organization_id)");
    expect(productDashboardSrc).toContain("execution_orchestrator");
  });

  it("removes silent MOCK_* fallbacks from workspace governance pages", () => {
    for (const page of [
      "src/pages/FederatedBoundaries.tsx",
      "src/pages/InstitutionalMemoryConstitution.tsx",
      "src/pages/ResilienceContinuity.tsx",
    ]) {
      const src = readRepoFile(page);
      expect(src).not.toMatch(/\bMOCK_[A-Z_]+\b/);
    }
  });

  it("keeps optimized brand assets under 25 KB and removes legacy 2.35 MB SVGs", () => {
    expect(fs.existsSync(path.join(ROOT, "src/assets/axion-logo.svg"))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "public/favicon.svg"))).toBe(false);

    const logoBytes = fs.statSync(path.join(ROOT, "src/assets/axion-logo.png")).size;
    const favBytes = fs.statSync(path.join(ROOT, "public/favicon.png")).size;
    expect(logoBytes).toBeLessThan(20_000);
    expect(logoBytes + favBytes).toBeLessThan(25_600);
    expect(fs.existsSync(path.join(ROOT, "public/og-image.png"))).toBe(true);
  });

  it("enforces package.json, tsconfig strict mode, index.html, and backend follow-ups", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as {
      name: string;
      version: string;
      dependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("axionos");
    expect(pkg.version).toBe("0.2.0");
    expect(pkg.dependencies.motion).toBeUndefined();
    expect(fs.existsSync(path.join(ROOT, "bun.lockb"))).toBe(false);

    const tsconfig = JSON.parse(readRepoFile("tsconfig.app.json")) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(tsconfig.compilerOptions.strict).toBe(true);
    expect(tsconfig.compilerOptions.noImplicitAny).toBeUndefined();

    const html = readRepoFile("index.html");
    expect(html).not.toContain("storage.googleapis.com");
    expect(html).not.toContain("Lovable");
    expect(html).toContain("/og-image.png");

    const billing = readRepoFile("supabase/functions/_shared/billing-calculator.ts");
    expect(billing).toContain('"build_self_healing"');

    const consolidated = readRepoFile("supabase/functions/_shared/consolidated-worker-prototype.ts");
    expect(consolidated).toContain("abortSignal?: AbortSignal");
  });
});
