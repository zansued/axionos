import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  Building2,
  Check,
  ChevronsUpDown,
  FolderOpen,
  Loader2,
  Plus,
  Settings,
} from "lucide-react";
import { toast } from "sonner";
import { useOrg } from "@/contexts/OrgContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function toSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function OrgWorkspaceSwitcher() {
  const navigate = useNavigate();
  const {
    organizations,
    currentOrg,
    workspaces,
    currentWorkspace,
    brandConfig,
    loading,
    setCurrentOrg,
    setCurrentWorkspace,
    createOrganization,
  } = useOrg();

  const [open, setOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgSlug, setOrgSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [logoError, setLogoError] = useState(false);

  if (loading && !currentOrg) {
    return (
      <div
        aria-hidden="true"
        className="h-8 w-36 rounded-md border border-border/40 bg-muted/30 animate-pulse"
      />
    );
  }

  if (!currentOrg) {
    return null;
  }

  const handleOpenCreateDialog = () => {
    setOpen(false);
    setOrgName("");
    setOrgSlug("");
    setSlugTouched(false);
    setDialogOpen(true);
  };

  const handleNameChange = (value: string) => {
    setOrgName(value);
    if (!slugTouched) {
      setOrgSlug(toSlug(value));
    }
  };

  const handleCreateOrg = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = orgName.trim();
    const cleanSlug = toSlug(orgSlug || cleanName);

    if (cleanName.length < 2) {
      toast.error("Informe um nome com pelo menos 2 caracteres.");
      return;
    }
    if (cleanSlug.length < 2) {
      toast.error("Informe um slug válido (letras minúsculas, números e hífens).");
      return;
    }

    setCreating(true);
    try {
      await createOrganization(cleanName, cleanSlug);
      toast.success(`Organização "${cleanName}" criada!`);
      setDialogOpen(false);
      setOrgName("");
      setOrgSlug("");
      setSlugTouched(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : "Não foi possível criar a organização.";
      toast.error(message);
    } finally {
      setCreating(false);
    }
  };

  const showCustomLogo = Boolean(brandConfig.logo_url) && !logoError;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Alternar organização e workspace"
            className="h-8 max-w-[210px] sm:max-w-[270px] gap-1.5 px-2.5 text-xs font-medium border-border/50 bg-card/50 hover:bg-muted/60 text-foreground"
          >
            {showCustomLogo ? (
              <img
                src={brandConfig.logo_url}
                alt=""
                onError={() => setLogoError(true)}
                className="h-3.5 w-3.5 rounded-sm object-contain shrink-0"
              />
            ) : (
              <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
            )}
            <span className="truncate max-w-[100px] sm:max-w-[125px]">{currentOrg.name}</span>
            {currentWorkspace && (
              <>
                <span className="text-muted-foreground/50 shrink-0">/</span>
                <span className="truncate max-w-[75px] sm:max-w-[100px] text-muted-foreground font-normal">
                  {currentWorkspace.name}
                </span>
              </>
            )}
            <ChevronsUpDown className="h-3 w-3 text-muted-foreground/70 shrink-0 ml-auto" />
          </Button>
        </PopoverTrigger>

        <PopoverContent align="end" className="w-72 p-0 border-border/60 bg-popover/95 backdrop-blur">
          <div className="px-3 py-2 border-b border-border/50">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Organizações
              </span>
              <span className="text-[10px] font-mono text-muted-foreground">
                {organizations.length}
              </span>
            </div>
          </div>

          <ScrollArea className={organizations.length > 5 ? "h-44" : "max-h-44"}>
            <div className="p-1.5 space-y-0.5">
              {organizations.map((org) => {
                const isSelected = org.id === currentOrg.id;
                return (
                  <button
                    key={org.id}
                    type="button"
                    onClick={() => {
                      if (!isSelected) {
                        setCurrentOrg(org);
                        setLogoError(false);
                        toast.success(`Organização alterada para ${org.name}`);
                      }
                      setOpen(false);
                    }}
                    className={`w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-primary/15 text-foreground font-medium"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }`}
                  >
                    <Building2
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isSelected ? "text-primary" : "text-muted-foreground/70"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate leading-tight">{org.name}</p>
                      <p className="truncate text-[10px] font-mono text-muted-foreground/70">
                        /{org.slug}
                      </p>
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                  </button>
                );
              })}
            </div>
          </ScrollArea>

          <Separator className="bg-border/50" />

          <div className="px-3 py-2 border-b border-border/50">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Workspaces
              </span>
              <span className="text-[10px] font-mono text-muted-foreground">
                {workspaces.length}
              </span>
            </div>
          </div>

          <ScrollArea className={workspaces.length > 5 ? "h-36" : "max-h-36"}>
            <div className="p-1.5 space-y-0.5">
              {workspaces.length === 0 ? (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                  Nenhum workspace nesta organização.
                </p>
              ) : (
                workspaces.map((ws) => {
                  const isActive = ws.id === currentWorkspace?.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        if (!isActive) {
                          setCurrentWorkspace(ws);
                          toast.success(`Workspace alterado para ${ws.name}`);
                        }
                        setOpen(false);
                      }}
                      className={`w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                        isActive
                          ? "bg-primary/15 text-foreground font-medium"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      }`}
                    >
                      <FolderOpen
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isActive ? "text-primary" : "text-muted-foreground/70"
                        }`}
                      />
                      <span className="truncate flex-1">{ws.name}</span>
                      {isActive && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </ScrollArea>

          <Separator className="bg-border/50" />

          <div className="p-1.5 space-y-0.5">
            <button
              type="button"
              onClick={handleOpenCreateDialog}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-muted/60 transition-colors"
            >
              <Plus className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Nova Organização</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate("/builder/settings");
              }}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
            >
              <Settings className="h-3.5 w-3.5 shrink-0" />
              <span>Configurações da Organização</span>
            </button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              Nova Organização
            </DialogTitle>
            <DialogDescription>
              Crie um novo tenant isolado com seu próprio workspace, membros e branding.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateOrg} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="switcher-org-name">Nome da organização</Label>
              <Input
                id="switcher-org-name"
                value={orgName}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="Ex.: Acme Studio"
                maxLength={80}
                required
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="switcher-org-slug">Slug identificador</Label>
              <Input
                id="switcher-org-slug"
                value={orgSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setOrgSlug(toSlug(e.target.value));
                }}
                placeholder="acme-studio"
                maxLength={48}
                required
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Usado em URLs internas e identificação do tenant.
              </p>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                disabled={creating}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={creating || !orgName.trim()}>
                {creating ? (
                  <>
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    Criando...
                  </>
                ) : (
                  <>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Criar Organização
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
