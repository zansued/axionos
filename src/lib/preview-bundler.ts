/**
 * Pure client-side preview bundler for AxionOS Sandboxed Live Preview.
 * Zero external CDN dependencies, zero `eval`, strictly HTML-escaped.
 */

export interface PreviewFile {
  file_path: string;
  content: string;
  language?: string | null;
}

export interface PreviewBundleResult {
  mode: "html" | "react_spa" | "empty";
  html: string;
  detectedPages: string[];
  entryFile: string | null;
  fileCount: number;
}

interface CssToken {
  name: string;
  value: string;
  swatchColor: string | null;
}

/**
 * Validate whether a URL is safe to load in a preview iframe or external tab.
 * Accepts ONLY `https://` URLs (or `http://localhost` / `http://127.0.0.1` for local dev).
 * Rejects `javascript:`, `data:`, `blob:`, `file:`, embedded credentials, and remote `http://`.
 */
export function isSafePreviewUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) return false;

  if (parsed.protocol === "https:") {
    return true;
  }

  if (parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }

  return false;
}

/**
 * Neutralize closing `</script` tags (case-insensitive) inside inline JS to prevent HTML breakout.
 */
export function escapeScriptCloseTag(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

function escapeStyleCloseTag(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .trim();
}

function resolveRelativePath(baseFilePath: string, targetRef: string): string | null {
  const cleaned = targetRef.split(/[?#]/)[0].trim();
  if (!cleaned) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(cleaned)) {
    return null;
  }

  const baseNorm = normalizePath(baseFilePath);
  const baseParts = cleaned.startsWith("/")
    ? []
    : baseNorm.split("/").slice(0, -1);

  const relParts = cleaned.replace(/^\/+/, "").split("/");
  const resolved: string[] = [...baseParts];

  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(part);
    }
  }

  return resolved.join("/");
}

/**
 * Small zero-dependency console & error bridge script injected into sandboxed previews.
 * Posts `{ type: "axion-preview-log", level: "error" | "warn", message }` to parent.
 */
const CONSOLE_BRIDGE_SCRIPT = `<script>
(function(){
  try {
    function serialize(args) {
      var parts = [];
      for (var i = 0; i < args.length; i++) {
        var item = args[i];
        if (item instanceof Error) {
          parts.push(item.stack || item.message || String(item));
        } else if (typeof item === "object" && item !== null) {
          try { parts.push(JSON.stringify(item)); } catch (_) { parts.push(String(item)); }
        } else {
          parts.push(String(item));
        }
      }
      return parts.join(" ").slice(0, 1000);
    }
    function emit(level, message) {
      try {
        window.parent.postMessage({
          type: "axion-preview-log",
          level: level === "warn" ? "warn" : "error",
          message: String(message || "Unknown preview error").slice(0, 1000)
        }, "*");
      } catch (_) {}
    }
    var origError = console.error;
    var origWarn = console.warn;
    console.error = function() {
      emit("error", serialize(arguments));
      if (typeof origError === "function") return origError.apply(console, arguments);
    };
    console.warn = function() {
      emit("warn", serialize(arguments));
      if (typeof origWarn === "function") return origWarn.apply(console, arguments);
    };
    window.addEventListener("error", function(ev) {
      var loc = ev.filename ? " (" + ev.filename + ":" + ev.lineno + ")" : "";
      emit("error", (ev.message || "Uncaught runtime error") + loc);
    });
    window.addEventListener("unhandledrejection", function(ev) {
      var reason = ev.reason;
      var msg = reason instanceof Error ? (reason.message || String(reason)) : String(reason || "Unhandled Promise rejection");
      emit("error", "Unhandled rejection: " + msg);
    });
  } catch (_) {}
})();
</script>`;

function injectBridgeIntoHtml(html: string): string {
  const headOpenMatch = html.match(/<head\b[^>]*>/i);
  if (headOpenMatch && headOpenMatch.index !== undefined) {
    const insertPos = headOpenMatch.index + headOpenMatch[0].length;
    return `${html.slice(0, insertPos)}\n${CONSOLE_BRIDGE_SCRIPT}\n${html.slice(insertPos)}`;
  }

  const htmlOpenMatch = html.match(/<html\b[^>]*>/i);
  if (htmlOpenMatch && htmlOpenMatch.index !== undefined) {
    const insertPos = htmlOpenMatch.index + htmlOpenMatch[0].length;
    return `${html.slice(0, insertPos)}\n<head>${CONSOLE_BRIDGE_SCRIPT}</head>\n${html.slice(insertPos)}`;
  }

  return `${CONSOLE_BRIDGE_SCRIPT}\n${html}`;
}

function buildEmptyHtml(projectTitle?: string): string {
  const title = escapeHtml(projectTitle?.trim() || "AxionOS Preview");
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0b0f19;
      color: #e2e8f0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      max-width: 440px;
      width: 100%;
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: rgba(15, 23, 42, 0.85);
      border-radius: 14px;
      padding: 28px 24px;
      text-align: center;
    }
    h1 { font-size: 16px; font-weight: 600; margin-bottom: 8px; color: #f8fafc; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Nenhum arquivo disponível para preview</h1>
    <p>Execute a etapa de geração de código do pipeline para visualizar os artefatos de ${title} em sandbox isolado.</p>
  </div>
</body>
</html>`;
}

function hasReactInPackageJson(files: PreviewFile[]): boolean {
  for (const file of files) {
    const norm = normalizePath(file.file_path).toLowerCase();
    if (norm === "package.json" || norm.endsWith("/package.json")) {
      try {
        const parsed: unknown = JSON.parse(file.content);
        if (parsed && typeof parsed === "object") {
          const pkg = parsed as Record<string, unknown>;
          const deps =
            pkg.dependencies && typeof pkg.dependencies === "object"
              ? (pkg.dependencies as Record<string, unknown>)
              : {};
          const devDeps =
            pkg.devDependencies && typeof pkg.devDependencies === "object"
              ? (pkg.devDependencies as Record<string, unknown>)
              : {};
          if ("react" in deps || "react-dom" in deps || "react" in devDeps || "react-dom" in devDeps) {
            return true;
          }
        }
      } catch {
        if (/"react(?:-dom)?"\s*:/.test(file.content)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isReactSpaProject(files: PreviewFile[]): boolean {
  for (const file of files) {
    const lower = normalizePath(file.file_path).toLowerCase();
    if (lower.endsWith(".tsx") || lower.endsWith(".jsx")) {
      return true;
    }
    if (/(^|\/)vite\.config\.(ts|js|mjs|cjs)$/.test(lower)) {
      return true;
    }
  }
  return hasReactInPackageJson(files);
}

function findEntryHtmlFile(files: PreviewFile[]): PreviewFile | null {
  const htmlFiles = files.filter((f) => {
    const lower = normalizePath(f.file_path).toLowerCase();
    return lower.endsWith(".html") || lower.endsWith(".htm");
  });
  if (htmlFiles.length === 0) return null;

  const exactRoot = htmlFiles.find((f) => normalizePath(f.file_path).toLowerCase() === "index.html");
  if (exactRoot) return exactRoot;

  const publicRoot = htmlFiles.find((f) => normalizePath(f.file_path).toLowerCase() === "public/index.html");
  if (publicRoot) return publicRoot;

  const anyIndex = htmlFiles
    .filter((f) => normalizePath(f.file_path).toLowerCase().endsWith("/index.html"))
    .sort((a, b) => a.file_path.split("/").length - b.file_path.split("/").length)[0];
  if (anyIndex) return anyIndex;

  return htmlFiles[0];
}

function buildStaticHtmlBundle(files: PreviewFile[], entryHtmlFile: PreviewFile): PreviewBundleResult {
  const fileMap = new Map<string, PreviewFile>();
  const lowerFileMap = new Map<string, PreviewFile>();

  for (const file of files) {
    const norm = normalizePath(file.file_path);
    if (!norm) continue;
    fileMap.set(norm, file);
    lowerFileMap.set(norm.toLowerCase(), file);
  }

  const lookupFile = (basePath: string, ref: string): PreviewFile | null => {
    const resolved = resolveRelativePath(basePath, ref);
    if (!resolved) return null;
    return fileMap.get(resolved) ?? lowerFileMap.get(resolved.toLowerCase()) ?? null;
  };

  let html = entryHtmlFile.content;

  // Inline relative <link rel="stylesheet" href="..."> tags (supports attributes in any order)
  html = html.replace(/<link\b([^>]*?)\/?>/gi, (fullTag, attrs: string) => {
    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const relVal = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase();
    if (!relVal.split(/\s+/).includes("stylesheet")) {
      return fullTag;
    }

    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2];
    if (!href) return fullTag;

    const matched = lookupFile(entryHtmlFile.file_path, href);
    if (!matched) return fullTag;

    return `<style data-inlined-from="${escapeHtml(href)}">\n${escapeStyleCloseTag(matched.content)}\n</style>`;
  });

  // Inline relative <script src="..."></script> tags
  html = html.replace(
    /<script\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*)>\s*<\/script>/gi,
    (fullTag, beforeAttrs: string, doubleSrc: string | undefined, singleSrc: string | undefined, afterAttrs: string) => {
      const src = doubleSrc ?? singleSrc;
      if (!src) return fullTag;

      const matched = lookupFile(entryHtmlFile.file_path, src);
      if (!matched) return fullTag;

      const combinedAttrs = `${beforeAttrs} ${afterAttrs}`;
      const typeMatch = combinedAttrs.match(/\btype\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const typeVal = typeMatch?.[1] ?? typeMatch?.[2];
      const typeAttr =
        typeVal && /^[a-zA-Z0-9/+.-]+$/.test(typeVal) ? ` type="${typeVal}"` : "";

      return `<script${typeAttr} data-inlined-from="${escapeHtml(src)}">\n${escapeScriptCloseTag(matched.content)}\n</script>`;
    }
  );

  html = injectBridgeIntoHtml(html);

  const detectedPages = files
    .map((f) => normalizePath(f.file_path))
    .filter((p) => {
      const lower = p.toLowerCase();
      return lower.endsWith(".html") || lower.endsWith(".htm");
    });

  return {
    mode: "html",
    html,
    detectedPages,
    entryFile: entryHtmlFile.file_path,
    fileCount: files.length,
  };
}

function sanitizeSwatchColor(rawValue: string): string | null {
  const value = rawValue.trim();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) {
    return value;
  }
  if (/^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/]+\s*\)$/i.test(value)) {
    return value;
  }
  // Tailwind/shadcn HSL triplet convention e.g. "222.2 84% 4.9%"
  if (/^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%(?:\s*\/\s*[\d.%]+)?$/.test(value)) {
    return `hsl(${value})`;
  }
  return null;
}

function extractCssTokens(files: PreviewFile[]): CssToken[] {
  const seen = new Set<string>();
  const tokens: CssToken[] = [];

  const cssFiles = files.filter((f) => {
    const lower = normalizePath(f.file_path).toLowerCase();
    return lower.endsWith(".css") || lower.endsWith(".scss");
  });

  for (const file of cssFiles) {
    const regex = /(--[a-zA-Z0-9_-]{2,40})\s*:\s*([^;{}\n]{1,60});/g;
    let match: RegExpExecArray | null = regex.exec(file.content);
    while (match !== null) {
      const name = match[1].trim();
      const value = match[2].trim();
      if (!seen.has(name) && !value.includes("url(") && !value.includes("expression(")) {
        seen.add(name);
        tokens.push({
          name,
          value,
          swatchColor: sanitizeSwatchColor(value),
        });
        if (tokens.length >= 16) return tokens;
      }
      match = regex.exec(file.content);
    }
  }

  return tokens;
}

function extractReactRoutes(files: PreviewFile[]): string[] {
  const routes = new Set<string>();
  const routerFiles = files.filter((f) => {
    const lower = normalizePath(f.file_path).toLowerCase();
    return (
      /(^|\/)(app|routes?|router)\.(tsx|jsx|ts|js)$/.test(lower) ||
      f.content.includes("<Route") ||
      f.content.includes("createBrowserRouter")
    );
  });

  for (const file of routerFiles) {
    const jsxRouteRegex = /<Route\b[^>]*\bpath\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
    let match: RegExpExecArray | null = jsxRouteRegex.exec(file.content);
    while (match !== null) {
      const routePath = (match[1] ?? match[2] ?? "").trim();
      if (routePath && routePath.length <= 120) {
        routes.add(routePath);
      }
      match = jsxRouteRegex.exec(file.content);
    }

    const objRouteRegex = /\bpath\s*:\s*(?:"(\/[^"]*)"|'(\/[^']*)')/g;
    let objMatch: RegExpExecArray | null = objRouteRegex.exec(file.content);
    while (objMatch !== null) {
      const routePath = (objMatch[1] ?? objMatch[2] ?? "").trim();
      if (routePath && routePath.length <= 120) {
        routes.add(routePath);
      }
      objMatch = objRouteRegex.exec(file.content);
    }
  }

  return Array.from(routes);
}

function extractPackageDependencies(files: PreviewFile[]): string[] {
  const pkgFile = files.find((f) => {
    const lower = normalizePath(f.file_path).toLowerCase();
    return lower === "package.json" || lower.endsWith("/package.json");
  });
  if (!pkgFile) return [];

  try {
    const parsed: unknown = JSON.parse(pkgFile.content);
    if (!parsed || typeof parsed !== "object") return [];
    const deps = (parsed as Record<string, unknown>).dependencies;
    if (!deps || typeof deps !== "object") return [];
    return Object.keys(deps as Record<string, unknown>).slice(0, 14);
  } catch {
    return [];
  }
}

function buildReactSpaBundle(files: PreviewFile[], projectTitle?: string): PreviewBundleResult {
  const normalizedFiles = files.map((f) => ({
    ...f,
    normPath: normalizePath(f.file_path),
  }));

  const entryCandidate =
    normalizedFiles.find((f) => /(^|\/)src\/app\.(tsx|jsx)$/i.test(f.normPath)) ??
    normalizedFiles.find((f) => /(^|\/)src\/main\.(tsx|jsx)$/i.test(f.normPath)) ??
    normalizedFiles.find((f) => f.normPath.toLowerCase() === "index.html") ??
    normalizedFiles.find((f) => /\.(tsx|jsx)$/i.test(f.normPath)) ??
    normalizedFiles[0] ??
    null;

  const pageFiles = normalizedFiles
    .filter((f) => {
      const lower = f.normPath.toLowerCase();
      const isTest = lower.includes(".test.") || lower.includes(".spec.");
      return (
        !isTest &&
        /(^|\/)(pages|views)\/.*\.(tsx|jsx|ts|js)$/.test(lower)
      );
    })
    .map((f) => f.normPath);

  const routes = extractReactRoutes(files);

  const detectedPagesSet = new Set<string>();
  for (const r of routes) detectedPagesSet.add(r);
  for (const p of pageFiles) detectedPagesSet.add(p);
  const detectedPages = Array.from(detectedPagesSet);

  const componentFiles = normalizedFiles
    .filter((f) => {
      const lower = f.normPath.toLowerCase();
      return (
        !lower.includes(".test.") &&
        !lower.includes(".spec.") &&
        /(^|\/)components\/.*\.(tsx|jsx)$/.test(lower)
      );
    })
    .map((f) => f.normPath);

  const hookFiles = normalizedFiles
    .filter((f) => /(^|\/)hooks\/.*\.(ts|tsx|js|jsx)$/i.test(f.normPath))
    .map((f) => f.normPath);

  const backendFiles = normalizedFiles
    .filter((f) => {
      const lower = f.normPath.toLowerCase();
      return lower.endsWith(".sql") || lower.includes("supabase/functions/") || lower.includes("/api/");
    })
    .map((f) => f.normPath);

  const cssTokens = extractCssTokens(files);
  const dependencies = extractPackageDependencies(files);

  // Build top-level folder distribution
  const folderCounts = new Map<string, number>();
  for (const f of normalizedFiles) {
    const parts = f.normPath.split("/");
    const key = parts.length > 1 ? `${parts[0]}/${parts.length > 2 ? `${parts[1]}/` : ""}` : "(raiz)";
    folderCounts.set(key, (folderCounts.get(key) ?? 0) + 1);
  }
  const topFolders = Array.from(folderCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  const safeTitle = escapeHtml(projectTitle?.trim() || "Aplicação React SPA");

  const pagesHtml =
    detectedPages.length > 0
      ? detectedPages
          .slice(0, 20)
          .map((item) => {
            const isRoute = item.startsWith("/");
            const badge = isRoute ? "Rota" : "Tela";
            return `<div class="screen-item">
              <span class="pill ${isRoute ? "pill-route" : "pill-page"}">${badge}</span>
              <span class="mono truncate">${escapeHtml(item)}</span>
            </div>`;
          })
          .join("")
      : `<div class="empty-note">Nenhuma rota explícita em <code>src/App.tsx</code> ou <code>src/pages/*</code> detectada ainda.</div>`;

  const componentsHtml =
    componentFiles.length > 0
      ? componentFiles
          .slice(0, 18)
          .map((comp) => {
            const name = comp.split("/").pop() ?? comp;
            return `<span class="chip mono" title="${escapeHtml(comp)}">${escapeHtml(name)}</span>`;
          })
          .join("")
      : `<span class="empty-note">Nenhum componente em <code>src/components/*</code> detectado.</span>`;

  const tokensHtml =
    cssTokens.length > 0
      ? cssTokens
          .map((token) => {
            const swatch = token.swatchColor
              ? `<span class="swatch" style="background:${escapeHtml(token.swatchColor)}"></span>`
              : `<span class="swatch swatch-generic"></span>`;
            return `<div class="token-row">
              ${swatch}
              <div class="token-meta">
                <div class="mono token-name">${escapeHtml(token.name)}</div>
                <div class="mono token-val">${escapeHtml(token.value)}</div>
              </div>
            </div>`;
          })
          .join("")
      : `<div class="empty-note">Nenhum CSS custom property (<code>--token</code>) encontrado nos estilos.</div>`;

  const foldersHtml = topFolders
    .map(
      ([folder, count]) =>
        `<div class="folder-row"><span class="mono">${escapeHtml(folder)}</span><span class="count-badge">${count}</span></div>`
    )
    .join("");

  const depsHtml =
    dependencies.length > 0
      ? `<div class="deps-wrap">${dependencies
          .map((dep) => `<span class="dep-chip mono">${escapeHtml(dep)}</span>`)
          .join("")}</div>`
      : "";

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — Architecture Preview</title>
  ${CONSOLE_BRIDGE_SCRIPT}
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: radial-gradient(circle at top right, rgba(59,130,246,0.12), transparent 45%), #090d16;
      color: #e2e8f0;
      padding: 20px;
      line-height: 1.45;
      min-height: 100vh;
    }
    .container { max-width: 960px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    .hero {
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: linear-gradient(135deg, rgba(15, 23, 42, 0.95), rgba(30, 41, 59, 0.72));
      border-radius: 14px;
      padding: 18px 20px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .hero-title { font-size: 18px; font-weight: 700; color: #f8fafc; letter-spacing: -0.01em; }
    .hero-sub { font-size: 12px; color: #94a3b8; margin-top: 4px; }
    .badge-spa {
      font-size: 11px; font-weight: 600; color: #93c5fd;
      background: rgba(59, 130, 246, 0.16); border: 1px solid rgba(59, 130, 246, 0.35);
      padding: 4px 10px; border-radius: 999px; white-space: nowrap;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 10px;
    }
    .stat {
      border: 1px solid rgba(148, 163, 184, 0.16);
      background: rgba(15, 23, 42, 0.75);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .stat-val { font-size: 20px; font-weight: 700; color: #f8fafc; }
    .stat-label { font-size: 11px; color: #94a3b8; margin-top: 2px; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 14px;
    }
    .panel {
      border: 1px solid rgba(148, 163, 184, 0.18);
      background: rgba(15, 23, 42, 0.78);
      border-radius: 12px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .panel-title {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #cbd5e1;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .screen-list, .folder-list, .token-list { display: flex; flex-direction: column; gap: 6px; }
    .screen-item, .folder-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 8px;
      background: rgba(30, 41, 59, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.1);
      font-size: 12px;
    }
    .screen-item { justify-content: flex-start; }
    .pill {
      font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 5px; flex-shrink: 0;
    }
    .pill-route { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; }
    .pill-page { background: rgba(99, 102, 241, 0.2); color: #a5b4fc; }
    .chips-wrap, .deps-wrap { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      font-size: 11px; padding: 4px 8px; border-radius: 6px;
      background: rgba(30, 41, 59, 0.75); border: 1px solid rgba(148, 163, 184, 0.16); color: #cbd5e1;
    }
    .dep-chip {
      font-size: 10px; padding: 2px 7px; border-radius: 999px;
      background: rgba(56, 189, 248, 0.12); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.25);
    }
    .token-row {
      display: flex; align-items: center; gap: 8px;
      padding: 5px 8px; border-radius: 8px; background: rgba(30, 41, 59, 0.45);
    }
    .swatch {
      width: 18px; height: 18px; border-radius: 5px; flex-shrink: 0;
      border: 1px solid rgba(255, 255, 255, 0.22);
    }
    .swatch-generic { background: linear-gradient(135deg, #334155, #1e293b); }
    .token-meta { min-width: 0; flex: 1; }
    .token-name { font-size: 11px; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .token-val { font-size: 10px; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count-badge {
      font-size: 11px; font-weight: 600; color: #94a3b8;
      background: rgba(15, 23, 42, 0.8); padding: 1px 7px; border-radius: 999px;
    }
    .callout {
      border: 1px solid rgba(59, 130, 246, 0.35);
      background: rgba(30, 58, 138, 0.2);
      border-radius: 12px;
      padding: 14px 16px;
      font-size: 12px;
      color: #dbeafe;
    }
    .callout strong { color: #ffffff; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .empty-note { font-size: 12px; color: #94a3b8; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      background: rgba(15, 23, 42, 0.8); padding: 1px 5px; border-radius: 4px; font-size: 11px;
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="hero">
      <div>
        <div class="hero-title">${safeTitle}</div>
        <div class="hero-sub">Mapa arquitetural isolado (React / TypeScript SPA) · Entrypoint: <span class="mono">${escapeHtml(entryCandidate?.normPath ?? "N/A")}</span></div>
      </div>
      <span class="badge-spa">React SPA Blueprint</span>
    </header>

    <section class="stats">
      <div class="stat"><div class="stat-val">${files.length}</div><div class="stat-label">Arquivos gerados</div></div>
      <div class="stat"><div class="stat-val">${detectedPages.length}</div><div class="stat-label">Telas &amp; Rotas</div></div>
      <div class="stat"><div class="stat-val">${componentFiles.length}</div><div class="stat-label">Componentes UI</div></div>
      <div class="stat"><div class="stat-val">${hookFiles.length}</div><div class="stat-label">Hooks</div></div>
      <div class="stat"><div class="stat-val">${backendFiles.length}</div><div class="stat-label">SQL / API / Edge</div></div>
    </section>

    <section class="grid">
      <div class="panel">
        <div class="panel-title"><span>Mapa de Telas &amp; Rotas</span><span class="count-badge">${detectedPages.length}</span></div>
        <div class="screen-list">${pagesHtml}</div>
      </div>

      <div class="panel">
        <div class="panel-title"><span>Estrutura do Projeto</span><span class="count-badge">${topFolders.length} grupos</span></div>
        <div class="folder-list">${foldersHtml}</div>
        ${depsHtml}
      </div>

      <div class="panel">
        <div class="panel-title"><span>Componentes Detectados</span><span class="count-badge">${componentFiles.length}</span></div>
        <div class="chips-wrap">${componentsHtml}</div>
      </div>

      <div class="panel">
        <div class="panel-title"><span>Design Tokens (CSS)</span><span class="count-badge">${cssTokens.length}</span></div>
        <div class="token-list">${tokensHtml}</div>
      </div>
    </section>

    <aside class="callout">
      <strong>Preview interativo completo:</strong> projetos React/Vite requerem etapa de build (<code>vite build</code>).
      Publique a iniciativa para visualizar o <strong>Deploy ao Vivo</strong> (<code>deploy_url</code>) diretamente neste painel ou use <strong>Download Projeto (.zip)</strong> para executar localmente com <code>npm install &amp;&amp; npm run dev</code>.
    </aside>
  </div>
</body>
</html>`;

  return {
    mode: "react_spa",
    html,
    detectedPages,
    entryFile: entryCandidate ? entryCandidate.file_path : null,
    fileCount: files.length,
  };
}

/**
 * Build a sandbox-ready preview bundle from generated initiative files.
 */
export function buildPreviewBundle(
  files: PreviewFile[],
  projectTitle?: string
): PreviewBundleResult {
  if (!Array.isArray(files) || files.length === 0) {
    return {
      mode: "empty",
      html: buildEmptyHtml(projectTitle),
      detectedPages: [],
      entryFile: null,
      fileCount: 0,
    };
  }

  if (isReactSpaProject(files)) {
    return buildReactSpaBundle(files, projectTitle);
  }

  const entryHtmlFile = findEntryHtmlFile(files);
  if (entryHtmlFile) {
    return buildStaticHtmlBundle(files, entryHtmlFile);
  }

  return buildReactSpaBundle(files, projectTitle);
}
