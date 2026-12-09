import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import axionLogo from "@/assets/axion-logo.png";
import { KeyRound, CheckCircle2, ArrowLeft } from "lucide-react";

export default function ResetPassword() {
  const { updatePassword, session } = useAuth();
  const { locale } = useI18n();
  const { toast } = useToast();
  const navigate = useNavigate();
  const isPt = locale === "pt-BR";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      toast({
        variant: "destructive",
        title: isPt ? "Senha muito curta" : "Password too short",
        description: isPt
          ? "Use pelo menos 8 caracteres."
          : "Please choose at least 8 characters.",
      });
      return;
    }
    if (password !== confirm) {
      toast({
        variant: "destructive",
        title: isPt ? "As senhas não conferem" : "Passwords do not match",
      });
      return;
    }

    setSaving(true);
    try {
      await updatePassword(password);
      setDone(true);
      toast({
        title: isPt ? "Senha atualizada" : "Password updated",
        description: isPt
          ? "Sua nova senha já está ativa."
          : "Your new password is now active.",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro ao redefinir senha";
      toast({ variant: "destructive", title: isPt ? "Erro" : "Error", description: msg });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <img src={axionLogo} alt="AxionOS" className="h-12 w-12" />
          <h1 className="font-display text-2xl font-bold tracking-tight">AxionOS</h1>
        </div>

        <Card className="border-border/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <KeyRound className="h-5 w-5 text-primary" />
              {isPt ? "Definir nova senha" : "Set new password"}
            </CardTitle>
            <CardDescription>
              {isPt
                ? "Escolha uma senha forte com no mínimo 8 caracteres."
                : "Choose a strong password with at least 8 characters."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {done ? (
              <div className="space-y-4 text-center py-2">
                <CheckCircle2 className="mx-auto h-10 w-10 text-success" />
                <p className="text-sm text-muted-foreground">
                  {isPt ? "Senha redefinida com sucesso." : "Password reset successfully."}
                </p>
                <Button className="w-full" onClick={() => navigate("/builder/dashboard", { replace: true })}>
                  {isPt ? "Ir para o Dashboard" : "Go to Dashboard"}
                </Button>
              </div>
            ) : !session ? (
              <div className="space-y-4 text-center py-2">
                <p className="text-sm text-muted-foreground">
                  {isPt
                    ? "Link de recuperação inválido ou expirado. Solicite um novo link na tela de login."
                    : "Recovery link is invalid or expired. Request a new link from the login screen."}
                </p>
                <Button asChild variant="outline" className="w-full">
                  <Link to="/auth">
                    <ArrowLeft className="mr-2 h-4 w-4" />
                    {isPt ? "Voltar para o login" : "Back to login"}
                  </Link>
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="new-password">{isPt ? "Nova senha" : "New password"}</Label>
                  <Input
                    id="new-password"
                    type="password"
                    minLength={8}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirm-password">
                    {isPt ? "Confirmar nova senha" : "Confirm new password"}
                  </Label>
                  <Input
                    id="confirm-password"
                    type="password"
                    minLength={8}
                    required
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder="••••••••"
                  />
                </div>
                <Button type="submit" className="w-full" disabled={saving}>
                  {saving
                    ? isPt
                      ? "Salvando..."
                      : "Saving..."
                    : isPt
                      ? "Atualizar senha"
                      : "Update password"}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
