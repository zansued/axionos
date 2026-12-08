import { useI18n, type Locale } from "@/contexts/I18nContext";
import { Button } from "@/components/ui/button";
import { Languages } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const localeLabels: Record<Locale, string> = {
  "pt-BR": "🇧🇷 Português",
  "en-US": "🇺🇸 English",
};

export function LanguageToggle({ collapsed, compact }: { collapsed?: boolean; compact?: boolean }) {
  const { locale, setLocale } = useI18n();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label={locale === "pt-BR" ? "Alternar idioma" : "Switch language"}
            title={locale === "pt-BR" ? "Idioma: Português" : "Language: English"}
            className="h-8 px-2 gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
          >
            <Languages className="h-3.5 w-3.5 shrink-0" />
            <span>{locale === "pt-BR" ? "PT" : "EN"}</span>
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground">
            <Languages className="mr-2 h-4 w-4 shrink-0" />
            {!collapsed && (locale === "pt-BR" ? "🇧🇷 PT" : "🇺🇸 EN")}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={compact ? "bottom" : "right"} align="end">
        {(Object.keys(localeLabels) as Locale[]).map((l) => (
          <DropdownMenuItem
            key={l}
            onClick={() => setLocale(l)}
            className={locale === l ? "font-semibold" : ""}
          >
            {localeLabels[l]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
