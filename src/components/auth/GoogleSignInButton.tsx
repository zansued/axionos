import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "@/contexts/I18nContext";

/**
 * Google sign-in button built to Google's branding guidelines.
 *
 * The three themes below are Google's own required color sets. They are a
 * deliberate, documented exception to the "semantic tokens only" rule: Google
 * forbids filling this button with the app's brand color, so the exact hex
 * values are part of the contract, not a theming choice.
 */
export type GoogleSignInTheme = "light" | "dark" | "neutral";

const THEME_CLASSES: Record<GoogleSignInTheme, string> = {
  light: "border-[#747775] bg-[#FFFFFF] text-[#1F1F1F] hover:bg-[#F8F9FA]",
  dark: "border-[#8E918F] bg-[#131314] text-[#E3E3E3] hover:bg-[#1F1F20]",
  neutral: "border-transparent bg-[#F2F2F2] text-[#1F1F1F] hover:bg-[#E8E8E8]",
};

export interface GoogleSignInButtonProps {
  onClick: () => void;
  /** Pending state: keeps the label, disables the button. */
  loading?: boolean;
  disabled?: boolean;
  /** Match the surface the button sits on. Defaults to the app's dark auth surface. */
  theme?: GoogleSignInTheme;
  /** Override the label only when the screen has a stricter verb (sign-in only / sign-up only). */
  label?: string;
  className?: string;
}

function GoogleLogo({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function GoogleSignInButton({
  onClick,
  loading = false,
  disabled = false,
  theme = "dark",
  label,
  className,
}: GoogleSignInButtonProps) {
  const { locale } = useI18n();
  const text = label ?? (locale === "pt-BR" ? "Continuar com Google" : "Continue with Google");

  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        // 12px before the logo, 10px between logo and label, 12px after the label.
        "h-10 w-full gap-0 rounded-md pl-3 pr-3 font-google-sans text-[14px] font-medium leading-[20px] [&_svg]:size-[18px]",
        THEME_CLASSES[theme],
        className,
      )}
    >
      <GoogleLogo className="mr-[10px] h-[18px] w-[18px]" />
      {text}
    </Button>
  );
}
