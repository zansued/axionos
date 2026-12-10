import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  clearPostAuthTarget,
  consumePostAuthTarget,
  rememberPostAuthTarget,
} from "@/lib/auth-redirect";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Google sign-in", () => {
  it("routes the Google provider through the managed sign-in helper", () => {
    const src = readRepoFile("src/contexts/AuthContext.tsx");
    expect(src).toContain('lovable.auth.signInWithOAuth("google"');
    // The broker must return to a public same-origin URL, never a protected route.
    expect(src).toContain("redirect_uri: window.location.origin");
    expect(src).not.toMatch(/redirect_uri:\s*`\$\{window\.location\.origin\}\$\{targetPath\}`/);
  });

  it("restores the intended destination once, and rejects unsafe ones", () => {
    rememberPostAuthTarget("/builder/projects");
    expect(consumePostAuthTarget()).toBe("/builder/projects");
    expect(consumePostAuthTarget()).toBeNull();

    rememberPostAuthTarget("//evil.example.com/x");
    expect(consumePostAuthTarget()).toBeNull();

    rememberPostAuthTarget("/owner/audit");
    clearPostAuthTarget();
    expect(consumePostAuthTarget()).toBeNull();
  });
});
