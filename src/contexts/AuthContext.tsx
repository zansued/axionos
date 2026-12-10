import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import { User, Session } from "@supabase/supabase-js";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { setObservabilityUser } from "@/lib/observability";
import {
  clearPostAuthTarget,
  rememberPostAuthTarget,
  resolvePostAuthRedirect,
} from "@/lib/auth-redirect";

export type OAuthProvider = "github" | "google";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName?: string) => Promise<void>;
  signInWithOAuth: (provider: OAuthProvider, redirectPath?: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    // onAuthStateChange fires immediately with the current session on mount,
    // so we don't need a separate getSession() call.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        queryClient.clear();
      }
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
      // Enrich observability context
      setObservabilityUser(session?.user?.id);
    });
    return () => subscription.unsubscribe();
  }, [queryClient]);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  };

  const signUp = async (email: string, password: string, displayName?: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName } },
    });
    if (error) throw error;

    // Record LGPD/Terms consent best-effort when a session is immediately active
    if (data.user?.id && data.session) {
      await Promise.resolve(
        (
          supabase as unknown as {
            from: (table: string) => {
              insert: (rows: Record<string, unknown>[]) => PromiseLike<unknown>;
            };
          }
        )
          .from("user_consents")
          .insert([
            {
              user_id: data.user.id,
              consent_type: "terms_and_privacy",
              version: "2026-12",
              user_agent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 250) : null,
            },
          ])
      ).catch(() => undefined);
    }
  };

  const signInWithOAuth = async (provider: OAuthProvider, redirectPath?: string) => {
    const targetPath = resolvePostAuthRedirect(redirectPath, "/builder/projects");

    if (provider === "google") {
      // Managed sign-in must return to a public same-origin URL, so the intended
      // destination is remembered and restored once the session exists.
      rememberPostAuthTarget(targetPath);
      const result = await lovable.auth.signInWithOAuth("google", {
        redirect_uri: window.location.origin,
      });
      if (result.error) {
        clearPostAuthTarget();
        throw result.error;
      }
      if (result.redirected) return;
      // Session was set in place (popup flow): go straight to the destination.
      clearPostAuthTarget();
      navigate(targetPath, { replace: true });
      return;
    }

    const redirectTo = `${window.location.origin}${targetPath}`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo },
    });
    if (error) throw error;
  };

  const resetPassword = async (email: string) => {
    const redirectTo = `${window.location.origin}/reset-password`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw error;
  };

  const updatePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  };

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    queryClient.clear();
    if (error) throw error;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        signIn,
        signUp,
        signInWithOAuth,
        resetPassword,
        updatePassword,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
