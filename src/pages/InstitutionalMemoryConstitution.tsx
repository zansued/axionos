import { useMemo, useState } from "react";
import { AppLayout } from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import { BookOpen, Shield, Eye, Brain, Archive, Clock, FileWarning, Star, Layers } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import type { Database } from "@/integrations/supabase/types";

type MemoryClassRow = Database["public"]["Tables"]["memory_asset_classes"]["Row"];
type MemoryAssetRow = Database["public"]["Tables"]["institutional_memory_assets"]["Row"];
type MemoryLossEventRow = Database["public"]["Tables"]["memory_loss_events"]["Row"];

function classTypeBadge(type: string) {
  const map: Record<string, { variant: "default" | "destructive" | "secondary" | "outline"; icon: typeof Shield }> = {
    critical: { variant: "destructive", icon: Shield },
    precedent: { variant: "default", icon: Star },
    operational: { variant: "secondary", icon: Layers },
    temporary: { variant: "outline", icon: Clock },
    disposable: { variant: "outline", icon: Archive },
    reconstructable: { variant: "secondary", icon: Brain },
  };
  const v = map[type] ?? map.operational;
  const Icon = v.icon;
  return <Badge variant={v.variant} className="gap-1"><Icon className="h-3 w-3" />{type}</Badge>;
}

function statusBadge(status: string) {
  if (status === "protected") return <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 gap-1"><Shield className="h-3 w-3" />Protected</Badge>;
  if (status === "active") return <Badge variant="default">Active</Badge>;
  if (status === "archived") return <Badge variant="secondary">Archived</Badge>;
  if (status === "expired") return <Badge variant="outline">Expired</Badge>;
  return <Badge variant="outline">{status}</Badge>;
}

function severityBadge(sev: string) {
  if (sev === "critical") return <Badge variant="destructive">Critical</Badge>;
  if (sev === "high") return <Badge className="bg-orange-500/20 text-orange-400 border-orange-500/30">High</Badge>;
  return <Badge variant="secondary">{sev}</Badge>;
}

function safeWeight(weight: number): number {
  return Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : 0;
}

export default function InstitutionalMemoryConstitution() {
  const { currentOrg } = useOrg();
  const [selectedAsset, setSelectedAsset] = useState<MemoryAssetRow | null>(null);
  const orgId = currentOrg?.id;

  const { data: classesData, isLoading: loadingClasses } = useQuery<MemoryClassRow[]>({
    queryKey: ["memory-classes", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("memory_asset_classes")
        .select("*")
        .eq("organization_id", orgId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: assetsData, isLoading: loadingAssets } = useQuery<MemoryAssetRow[]>({
    queryKey: ["memory-assets", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("institutional_memory_assets")
        .select("*")
        .eq("organization_id", orgId)
        .order("precedent_weight", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: lossData, isLoading: loadingLoss } = useQuery<MemoryLossEventRow[]>({
    queryKey: ["memory-loss-events", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("memory_loss_events")
        .select("*")
        .eq("organization_id", orgId)
        .is("resolved_at", null);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const classes = useMemo(() => classesData ?? [], [classesData]);
  const assets = assetsData ?? [];
  const lossEvents = lossData ?? [];

  const classTypeById = useMemo(
    () => new Map(classes.map((c) => [c.id, c.class_type])),
    [classes]
  );

  const resolveAssetClassType = (asset: MemoryAssetRow): string => {
    if (!asset.memory_class_id) return "operational";
    return classTypeById.get(asset.memory_class_id) ?? "operational";
  };

  const protectedCount = assets.filter(
    (a) => a.current_status === "protected" || safeWeight(a.precedent_weight) >= 0.7
  ).length;

  const expiringSoon = assets.filter((a) => {
    if (!a.retention_deadline) return false;
    const ms = new Date(a.retention_deadline).getTime();
    if (Number.isNaN(ms)) return false;
    const days = (ms - Date.now()) / (1000 * 60 * 60 * 24);
    return days > 0 && days < 30;
  }).length;

  const precedentCoverage =
    assets.length > 0 ? Math.round((protectedCount / assets.length) * 100) : null;

  return (
    <AppLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Institutional Memory Constitution</h1>
          <p className="text-muted-foreground">Govern what the institution must remember, may forget, and can reconstruct.</p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <Card><CardContent className="pt-4 text-center">
            <BookOpen className="h-5 w-5 mx-auto mb-1 text-muted-foreground" />
            <p className="text-2xl font-bold">{assets.length}</p>
            <p className="text-xs text-muted-foreground">Memory Assets</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Layers className="h-5 w-5 mx-auto mb-1 text-muted-foreground" />
            <p className="text-2xl font-bold">{classes.length}</p>
            <p className="text-xs text-muted-foreground">Classes</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Shield className="h-5 w-5 mx-auto mb-1 text-emerald-400" />
            <p className="text-2xl font-bold">{protectedCount}</p>
            <p className="text-xs text-muted-foreground">Protected</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Clock className="h-5 w-5 mx-auto mb-1 text-amber-400" />
            <p className="text-2xl font-bold">{expiringSoon}</p>
            <p className="text-xs text-muted-foreground">Expiring Soon</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <FileWarning className="h-5 w-5 mx-auto mb-1 text-destructive" />
            <p className="text-2xl font-bold">{lossEvents.length}</p>
            <p className="text-xs text-muted-foreground">Loss Events</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Star className="h-5 w-5 mx-auto mb-1 text-primary" />
            <p className="text-lg font-bold">
              {precedentCoverage !== null ? `${precedentCoverage}%` : "—"}
            </p>
            <Progress value={precedentCoverage ?? 0} className="mt-1 h-1.5" />
            <p className="text-xs text-muted-foreground mt-1">Precedent Coverage</p>
          </CardContent></Card>
        </div>

        <Tabs defaultValue="assets" className="space-y-4">
          <TabsList>
            <TabsTrigger value="assets">Memory Assets</TabsTrigger>
            <TabsTrigger value="classes">Class Matrix</TabsTrigger>
            <TabsTrigger value="loss">Loss Events</TabsTrigger>
          </TabsList>

          <TabsContent value="assets">
            <Card>
              <CardHeader>
                <CardTitle>Institutional Memory Assets</CardTitle>
                <CardDescription>Classified by constitutional importance, precedent weight, and retention posture</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingAssets ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading memory assets...</p>
                ) : assets.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <BookOpen className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No institutional memory assets yet</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Classified precedents, architecture decisions, and protected records for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead>Class</TableHead>
                        <TableHead>Precedent</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Domain</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {assets.map((a) => {
                        const weightPct = safeWeight(a.precedent_weight) * 100;
                        return (
                          <TableRow key={a.id}>
                            <TableCell className="font-mono text-xs">{a.memory_code}</TableCell>
                            <TableCell className="text-sm max-w-[250px] truncate">{a.title}</TableCell>
                            <TableCell>{classTypeBadge(resolveAssetClassType(a))}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <Progress value={weightPct} className="w-16 h-1.5" />
                                <span className="text-xs text-muted-foreground">{weightPct.toFixed(0)}%</span>
                              </div>
                            </TableCell>
                            <TableCell>{statusBadge(a.current_status)}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{a.domain}</TableCell>
                            <TableCell>
                              <Button variant="ghost" size="sm" onClick={() => setSelectedAsset(a)}>
                                <Eye className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="classes">
            <Card>
              <CardHeader>
                <CardTitle>Memory Class Matrix</CardTitle>
                <CardDescription>Constitutional classification with retention rules and governance controls</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingClasses ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading memory classes...</p>
                ) : classes.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <Layers className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No memory asset classes defined</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Retention and reconstruction classes configured for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Retention</TableHead>
                        <TableHead>Reconstruction</TableHead>
                        <TableHead>Deletion Review</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {classes.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell className="font-mono text-xs">{c.class_code}</TableCell>
                          <TableCell className="text-sm">{c.class_name}</TableCell>
                          <TableCell>{classTypeBadge(c.class_type)}</TableCell>
                          <TableCell><Badge variant="outline">{c.retention_level}</Badge></TableCell>
                          <TableCell>{c.reconstruction_required ? <Badge className="bg-blue-500/20 text-blue-400 border-blue-500/30">Required</Badge> : <span className="text-xs text-muted-foreground">Optional</span>}</TableCell>
                          <TableCell>{c.deletion_requires_review ? <Badge variant="destructive">Required</Badge> : <span className="text-xs text-muted-foreground">Not required</span>}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="loss">
            <Card>
              <CardHeader>
                <CardTitle>Memory Loss Events</CardTitle>
                <CardDescription>Detected loss, decay, fragmentation, or broken lineage</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingLoss ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading loss events...</p>
                ) : lossEvents.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <Shield className="h-7 w-7 text-emerald-500/50 mb-2" />
                    <p className="text-sm font-medium">No open memory loss events</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Unresolved lineage breaks, decay, or fragmentation events will be listed here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Severity</TableHead>
                        <TableHead>Summary</TableHead>
                        <TableHead>Recoverability</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {lossEvents.map((e) => (
                        <TableRow key={e.id}>
                          <TableCell className="font-mono text-xs">{e.loss_type}</TableCell>
                          <TableCell>{severityBadge(e.severity)}</TableCell>
                          <TableCell className="text-xs max-w-[350px]">{e.event_summary}</TableCell>
                          <TableCell><Badge variant="outline">{e.recoverability_level}</Badge></TableCell>
                          <TableCell>{e.resolved_at ? <Badge variant="secondary">Resolved</Badge> : <Badge variant="destructive">Open</Badge>}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Detail Sheet */}
        <Sheet open={Boolean(selectedAsset)} onOpenChange={(open) => { if (!open) setSelectedAsset(null); }}>
          <SheetContent className="sm:max-w-lg overflow-y-auto">
            {selectedAsset && (
              <>
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2">
                    <Brain className="h-5 w-5" />
                    {selectedAsset.title}
                  </SheetTitle>
                  <SheetDescription>Memory Asset {selectedAsset.memory_code}</SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-5">
                  <div className="grid grid-cols-2 gap-4">
                    <div><p className="text-xs text-muted-foreground mb-1">Class</p>{classTypeBadge(resolveAssetClassType(selectedAsset))}</div>
                    <div><p className="text-xs text-muted-foreground mb-1">Status</p>{statusBadge(selectedAsset.current_status)}</div>
                    <div><p className="text-xs text-muted-foreground mb-1">Domain</p><p className="text-sm">{selectedAsset.domain}</p></div>
                    <div><p className="text-xs text-muted-foreground mb-1">Sensitivity</p><Badge variant="outline">{selectedAsset.sensitivity_level}</Badge></div>
                  </div>

                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Precedent Weight</p>
                    <div className="flex items-center gap-3">
                      <Progress value={safeWeight(selectedAsset.precedent_weight) * 100} className="flex-1 h-2" />
                      <span className="text-sm font-medium">{(safeWeight(selectedAsset.precedent_weight) * 100).toFixed(0)}%</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {safeWeight(selectedAsset.precedent_weight) >= 0.7
                        ? "High precedent — informs institutional decision-making. Must be preserved."
                        : safeWeight(selectedAsset.precedent_weight) >= 0.3
                        ? "Moderate precedent — may be relevant for future reference."
                        : "Low precedent weight."
                      }
                    </p>
                  </div>

                  {selectedAsset.retention_deadline && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-1">Retention Deadline</p>
                      <p className="text-sm">{new Date(selectedAsset.retention_deadline).toLocaleDateString()}</p>
                    </div>
                  )}

                  <div className="rounded-lg border p-4 bg-muted/30">
                    <p className="text-xs font-medium mb-2">Governance Guidance</p>
                    <p className="text-xs text-muted-foreground">
                      {selectedAsset.current_status === "protected"
                        ? "This memory is constitutionally protected. Deletion blocked. Changes require audit trail."
                        : safeWeight(selectedAsset.precedent_weight) >= 0.7
                        ? "High-precedent memory. Deletion requires human review. Reconstruction paths should be maintained."
                        : "Standard governance applies per retention policy."
                      }
                    </p>
                  </div>
                </div>
              </>
            )}
          </SheetContent>
        </Sheet>
      </div>
    </AppLayout>
  );
}
