import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  buildPreviewBundle,
  isSafePreviewUrl,
  type PreviewFile,
} from "@/lib/preview-bundler";
import {
  Monitor,
  Tablet,
  Smartphone,
  RotateCw,
  ExternalLink,
  Terminal,
  ChevronDown,
  ChevronUp,
  Trash2,
  Globe,
  Code2,
  AlertTriangle,
  XCircle,
} from "lucide-react";

export interface SandboxedPreviewProps {
  files: PreviewFile[];
  deployUrl?: string | null;
  projectTitle?: string;
}

type ViewportSize = "desktop" | "tablet" | "mobile";
type PreviewSource = "live" | "local";

interface PreviewConsoleEntry {
  id: string;
  level: "error" | "warn";
  message: string;
  timestamp: string;
}

const MAX_CONSOLE_ENTRIES = 50;

const VIEWPORT_WIDTH_CLASS: Record<ViewportSize, string> = {
  desktop: "w-full",
  tablet: "w-[768px]",
  mobile: "w-[375px]",
};

function isPreviewLogPayload(
  data: unknown
): data is { type: "axion-preview-log"; level?: unknown; message?: unknown } {
  if (typeof data !== "object" || data === null) return false;
  const candidate = data as Record<string, unknown>;
  return candidate.type === "axion-preview-log";
}

export function SandboxedPreview({
  files,
  deployUrl,
  projectTitle,
}: SandboxedPreviewProps) {
  const safeDeployUrl = useMemo(
    () => (isSafePreviewUrl(deployUrl) ? deployUrl!.trim() : null),
    [deployUrl]
  );

  const [viewport, setViewport] = useState<ViewportSize>("desktop");
  const [source, setSource] = useState<PreviewSource>(() =>
    safeDeployUrl ? "live" : "local"
  );
  const [iframeKey, setIframeKey] = useState(0);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleLogs, setConsoleLogs] = useState<PreviewConsoleEntry[]>([]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Sync source mode if deployUrl becomes unavailable
  const effectiveSource: PreviewSource =
    source === "live" && safeDeployUrl ? "live" : "local";

  const bundle = useMemo(
    () => buildPreviewBundle(files, projectTitle),
    [files, projectTitle]
  );

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isPreviewLogPayload(event.data)) return;

      // Reject messages coming from unrelated windows while permitting null source in synthetic tests
      if (
        event.source &&
        iframeRef.current?.contentWindow &&
        event.source !== iframeRef.current.contentWindow
      ) {
        return;
      }

      const level: "error" | "warn" =
        event.data.level === "warn" ? "warn" : "error";
      const rawMessage =
        typeof event.data.message === "string"
          ? event.data.message
          : String(event.data.message ?? "Preview runtime message");
      const message = rawMessage.slice(0, 500);

      const entry: PreviewConsoleEntry = {
        id:
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        level,
        message,
        timestamp: new Date().toLocaleTimeString(),
      };

      setConsoleLogs((prev) => [...prev.slice(-(MAX_CONSOLE_ENTRIES - 1)), entry]);
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, []);

  const handleReload = () => {
    setIframeKey((prev) => prev + 1);
  };

  const errorCount = consoleLogs.filter((entry) => entry.level === "error").length;
  const warnCount = consoleLogs.filter((entry) => entry.level === "warn").length;

  const modeBadgeLabel =
    effectiveSource === "live"
      ? "Deploy ao Vivo"
      : bundle.mode === "html"
        ? "HTML Sandbox"
        : bundle.mode === "react_spa"
          ? "SPA Blueprint"
          : "Vazio";

  return (
    <div className="flex flex-col gap-3">
      {/* Preview Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/40 bg-muted/20 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Viewport Switcher */}
          <div
            className="inline-flex items-center rounded-md border border-border/50 bg-background/70 p-0.5"
            role="group"
            aria-label="Tamanho da viewport"
          >
            <Button
              type="button"
              variant={viewport === "desktop" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setViewport("desktop")}
              title="Desktop (100%)"
              aria-label="Viewport desktop"
            >
              <Monitor className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Desktop</span>
            </Button>
            <Button
              type="button"
              variant={viewport === "tablet" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setViewport("tablet")}
              title="Tablet (768px)"
              aria-label="Viewport tablet"
            >
              <Tablet className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Tablet</span>
            </Button>
            <Button
              type="button"
              variant={viewport === "mobile" ? "secondary" : "ghost"}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setViewport("mobile")}
              title="Mobile (375px)"
              aria-label="Viewport mobile"
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Mobile</span>
            </Button>
          </div>

          {/* Source Toggle (only when safe deployUrl is present) */}
          {safeDeployUrl && (
            <div
              className="inline-flex items-center rounded-md border border-border/50 bg-background/70 p-0.5"
              role="group"
              aria-label="Fonte do preview"
            >
              <Button
                type="button"
                variant={effectiveSource === "live" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setSource("live")}
              >
                <Globe className="h-3.5 w-3.5" />
                Live
              </Button>
              <Button
                type="button"
                variant={effectiveSource === "local" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setSource("local")}
              >
                <Code2 className="h-3.5 w-3.5" />
                Sandbox Local
              </Button>
            </div>
          )}

          <Badge variant="secondary" className="text-[10px]">
            {modeBadgeLabel}
          </Badge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={handleReload}
            title="Recarregar preview"
          >
            <RotateCw className="h-3.5 w-3.5" />
            Recarregar
          </Button>

          {safeDeployUrl && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              asChild
            >
              <a
                href={safeDeployUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Abrir em nova aba
              </a>
            </Button>
          )}
        </div>
      </div>

      {/* Sandboxed Iframe Canvas */}
      <div className="w-full overflow-x-auto rounded-md border border-border/40 bg-muted/15 p-3">
        <div
          className={`${VIEWPORT_WIDTH_CLASS[viewport]} mx-auto max-w-full overflow-hidden rounded-md border border-border/50 bg-background shadow-sm transition-all duration-200`}
        >
          {effectiveSource === "live" && safeDeployUrl ? (
            <iframe
              key={`live-${iframeKey}`}
              ref={iframeRef}
              title={projectTitle ? `Live preview: ${projectTitle}` : "Live preview"}
              src={safeDeployUrl}
              sandbox="allow-scripts allow-forms allow-popups"
              referrerPolicy="no-referrer"
              className="block h-[480px] w-full border-0 bg-background"
            />
          ) : (
            <iframe
              key={`local-${iframeKey}`}
              ref={iframeRef}
              title={projectTitle ? `Sandboxed preview: ${projectTitle}` : "Sandboxed preview"}
              srcDoc={bundle.html}
              sandbox="allow-scripts"
              className="block h-[480px] w-full border-0 bg-background"
            />
          )}
        </div>
      </div>

      {/* Collapsible Console Errors Drawer */}
      <div className="rounded-md border border-border/40 bg-muted/10">
        <div className="flex items-center justify-between px-3 py-1.5">
          <button
            type="button"
            onClick={() => setConsoleOpen((prev) => !prev)}
            className="flex items-center gap-2 text-xs font-medium text-foreground/80 hover:text-foreground transition-colors"
            aria-expanded={consoleOpen}
          >
            <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
            <span>Console do Sandbox</span>
            {errorCount > 0 && (
              <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
                {errorCount} {errorCount === 1 ? "erro" : "erros"}
              </Badge>
            )}
            {warnCount > 0 && (
              <Badge
                variant="secondary"
                className="h-4 bg-amber-500/15 px-1.5 text-[10px] text-amber-400"
              >
                {warnCount} {warnCount === 1 ? "aviso" : "avisos"}
              </Badge>
            )}
            {consoleLogs.length === 0 && (
              <span className="text-[11px] font-normal text-muted-foreground">
                (sem erros)
              </span>
            )}
            {consoleOpen ? (
              <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </button>

          {consoleLogs.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setConsoleLogs([])}
            >
              <Trash2 className="h-3 w-3" />
              Limpar
            </Button>
          )}
        </div>

        {consoleOpen && (
          <div className="border-t border-border/30 bg-background/60">
            {consoleLogs.length === 0 ? (
              <p className="px-3 py-3 text-xs text-muted-foreground">
                Nenhum erro ou aviso capturado do iframe sandboxed.
              </p>
            ) : (
              <ScrollArea className="max-h-44">
                <div className="divide-y divide-border/20 p-2 font-mono text-[11px]">
                  {consoleLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start gap-2 py-1.5 first:pt-0 last:pb-0"
                    >
                      {entry.level === "warn" ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                      )}
                      <span className="shrink-0 text-muted-foreground">
                        [{entry.timestamp}]
                      </span>
                      <span
                        className={
                          entry.level === "warn"
                            ? "break-all text-amber-300"
                            : "break-all text-destructive"
                        }
                      >
                        {entry.message}
                      </span>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
