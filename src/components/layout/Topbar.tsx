/**
 * Topbar — Sticky top bar with breadcrumbs, page title, search, and notifications.
 * Derives title/description/breadcrumbs from centralized route registry.
 */

import { useLocation, Link, useNavigate } from "react-router-dom";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Search, Bell, ChevronRight, CheckCheck, Loader2 } from "lucide-react";
import { getRouteEntry, getBreadcrumbs } from "@/lib/routes";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { usePipeline } from "@/contexts/PipelineContext";
import { useI18n } from "@/contexts/I18nContext";
import { LanguageToggle } from "@/components/LanguageToggle";
import { OrgWorkspaceSwitcher } from "@/components/OrgWorkspaceSwitcher";

interface TopbarProps {
  compact?: boolean;
}

export function Topbar({ compact = false }: TopbarProps) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { setCommandOpen } = useWorkspace();
  const { events, unreadCount, markAllRead, running } = usePipeline();
  const { t } = useI18n();

  const entry = getRouteEntry(pathname);
  const breadcrumbs = getBreadcrumbs(pathname);
  const activeRuns = Object.entries(running);
  const description = entry?.descriptionKey ? t(entry.descriptionKey) : entry?.description;

  return (
    <header className="h-12 flex items-center border-b border-border/50 px-3 shrink-0 bg-card/30 backdrop-blur-sm sticky top-0 z-30">
      <SidebarTrigger className="mr-3 md:hidden" />

      <div className="flex items-center gap-2 mr-auto min-w-0">
        {/* Breadcrumbs */}
        {breadcrumbs.length > 0 && (
          <nav className="flex items-center gap-1 text-[11px] min-w-0" aria-label="breadcrumb">
            {breadcrumbs.map((crumb, i) => {
              const isLast = i === breadcrumbs.length - 1;
              const crumbEntry = getRouteEntry(crumb.path);
              const label =
                isLast && entry?.titleKey
                  ? t(entry.titleKey)
                  : crumbEntry?.titleKey
                    ? t(crumbEntry.titleKey)
                    : crumb.label;
              return (
                <span key={`${crumb.path}-${i}`} className="flex items-center gap-1 min-w-0">
                  {i > 0 && <ChevronRight className="h-3 w-3 text-muted-foreground/40 shrink-0" />}
                  {isLast ? (
                    <span className="font-medium text-foreground truncate">{label}</span>
                  ) : (
                    <Link
                      to={crumb.path}
                      className="text-muted-foreground/60 hover:text-foreground transition-colors truncate"
                    >
                      {label}
                    </Link>
                  )}
                </span>
              );
            })}
          </nav>
        )}

        {/* Page description */}
        {!compact && description && (
          <span className="text-[10px] text-muted-foreground/40 hidden lg:inline ml-2 font-mono tracking-wide truncate">
            {description}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1">
        <OrgWorkspaceSwitcher />
        <LanguageToggle compact />
        <Button
          variant="ghost"
          size="icon"
          aria-label="Abrir busca rápida (Ctrl+K)"
          title="Busca rápida (Ctrl+K)"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          onClick={() => setCommandOpen(true)}
        >
          <Search className="h-3.5 w-3.5" />
        </Button>

        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("notifications.title")}
              title={t("notifications.title")}
              className="h-8 w-8 text-muted-foreground hover:text-foreground relative"
            >
              <Bell className="h-3.5 w-3.5" />
              {(unreadCount > 0 || activeRuns.length > 0) && (
                <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-0">
            <div className="flex items-center justify-between px-3 py-2 border-b border-border/50">
              <span className="text-xs font-semibold">{t("notifications.title")}</span>
              {unreadCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[10px] gap-1 text-muted-foreground"
                  onClick={markAllRead}
                >
                  <CheckCheck className="h-3 w-3" />
                  Marcar lidas
                </Button>
              )}
            </div>
            <ScrollArea className="max-h-72">
              <div className="p-2 space-y-1">
                {activeRuns.map(([initId, st]) => (
                  <button
                    key={`run-${initId}`}
                    type="button"
                    onClick={() => navigate(`/builder/projects/${initId}`)}
                    className="w-full text-left rounded-md px-2.5 py-2 text-xs bg-primary/10 hover:bg-primary/15 transition-colors flex items-center gap-2"
                  >
                    <Loader2 className="h-3 w-3 animate-spin text-primary shrink-0" />
                    <span className="truncate">
                      {t("notifications.running")}: <strong>{st}</strong>
                    </span>
                  </button>
                ))}
                {events.length === 0 && activeRuns.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-6">
                    {t("notifications.empty")}
                  </p>
                ) : (
                  events.slice(0, 20).map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => navigate(`/builder/projects/${ev.initiativeId}`)}
                      className={`w-full text-left rounded-md px-2.5 py-2 text-xs hover:bg-muted/60 transition-colors ${
                        ev.read ? "text-muted-foreground" : "bg-muted/30 text-foreground font-medium"
                      }`}
                    >
                      <p className="line-clamp-2 leading-snug">{ev.label}</p>
                      <span className="text-[10px] text-muted-foreground/70 font-mono">
                        {ev.stage} · {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </ScrollArea>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}
