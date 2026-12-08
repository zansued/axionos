import { useState } from "react";
import { AppLayout } from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import { Shield, ShieldAlert, AlertTriangle, Activity, Eye, FileCheck, Zap, Link2, Server, Brain } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import type { Database } from "@/integrations/supabase/types";

type ContinuityAssetRow = Database["public"]["Tables"]["continuity_assets"]["Row"];
type ContinuityPlanRow = Database["public"]["Tables"]["continuity_plans"]["Row"];
type ContinuityIncidentRow = Database["public"]["Tables"]["continuity_incidents"]["Row"];

type SelectedDetail =
  | { type: "asset"; item: ContinuityAssetRow }
  | { type: "plan"; item: ContinuityPlanRow }
  | { type: "incident"; item: ContinuityIncidentRow }
  | null;

function criticalityBadge(level: string) {
  if (level === "critical") return <Badge variant="destructive">Critical</Badge>;
  if (level === "high") return <Badge className="bg-orange-500/20 text-orange-400 border-orange-500/30">High</Badge>;
  if (level === "medium") return <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30">Medium</Badge>;
  return <Badge variant="secondary">Low</Badge>;
}

function statusBadge(status: string) {
  if (status === "active") return <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30">Active</Badge>;
  if (status === "open") return <Badge variant="destructive">Open</Badge>;
  if (status === "resolved") return <Badge variant="secondary">Resolved</Badge>;
  if (status === "draft") return <Badge variant="outline">Draft</Badge>;
  return <Badge variant="secondary">{status}</Badge>;
}

function assetTypeIcon(type: string) {
  const icons: Record<string, typeof Server> = { service: Server, process: Activity, memory: Brain, policy: FileCheck, integration: Link2 };
  const Icon = icons[type] ?? Zap;
  return <Icon className="h-4 w-4 text-muted-foreground" />;
}

export default function ResilienceContinuity() {
  const { currentOrg } = useOrg();
  const [selected, setSelected] = useState<SelectedDetail>(null);
  const orgId = currentOrg?.id;

  const { data: assetsData, isLoading: loadingAssets } = useQuery<ContinuityAssetRow[]>({
    queryKey: ["continuity-assets", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("continuity_assets")
        .select("*")
        .eq("organization_id", orgId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: plansData, isLoading: loadingPlans } = useQuery<ContinuityPlanRow[]>({
    queryKey: ["continuity-plans", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("continuity_plans")
        .select("*")
        .eq("organization_id", orgId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: incidentsData, isLoading: loadingIncidents } = useQuery<ContinuityIncidentRow[]>({
    queryKey: ["continuity-incidents", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("continuity_incidents")
        .select("*")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const assets = assetsData ?? [];
  const plans = plansData ?? [];
  const incidents = incidentsData ?? [];

  const criticalCount = assets.filter((a) => a.criticality_level === "critical").length;
  const activePlans = plans.filter((p) => p.plan_status === "active").length;
  const openIncidents = incidents.filter((i) => i.incident_status === "open").length;
  const uncoveredIncidents = incidents.filter(
    (i) => i.incident_status === "open" && !i.continuity_plan_id
  ).length;
  const coveragePercent =
    openIncidents > 0
      ? Math.round(((openIncidents - uncoveredIncidents) / openIncidents) * 100)
      : incidents.length > 0
      ? 100
      : null;

  return (
    <AppLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Resilience & Continuity Governance</h1>
          <p className="text-muted-foreground">Map fragilities, plan continuity, and govern institutional resilience.</p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <Card><CardContent className="pt-4 text-center">
            <Server className="h-5 w-5 mx-auto mb-1 text-muted-foreground" />
            <p className="text-2xl font-bold">{assets.length}</p>
            <p className="text-xs text-muted-foreground">Assets</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <ShieldAlert className="h-5 w-5 mx-auto mb-1 text-destructive" />
            <p className="text-2xl font-bold">{criticalCount}</p>
            <p className="text-xs text-muted-foreground">Critical</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <FileCheck className="h-5 w-5 mx-auto mb-1 text-emerald-400" />
            <p className="text-2xl font-bold">{activePlans}</p>
            <p className="text-xs text-muted-foreground">Active Plans</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <AlertTriangle className="h-5 w-5 mx-auto mb-1 text-amber-400" />
            <p className="text-2xl font-bold">{openIncidents}</p>
            <p className="text-xs text-muted-foreground">Open Incidents</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Zap className="h-5 w-5 mx-auto mb-1 text-destructive" />
            <p className="text-2xl font-bold">{uncoveredIncidents}</p>
            <p className="text-xs text-muted-foreground">Uncovered</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Shield className="h-5 w-5 mx-auto mb-1 text-primary" />
            <p className="text-lg font-bold">
              {coveragePercent !== null ? `${coveragePercent}%` : "—"}
            </p>
            <Progress value={coveragePercent ?? 0} className="mt-1 h-1.5" />
            <p className="text-xs text-muted-foreground mt-1">Coverage</p>
          </CardContent></Card>
        </div>

        <Tabs defaultValue="assets" className="space-y-4">
          <TabsList>
            <TabsTrigger value="assets">Critical Assets</TabsTrigger>
            <TabsTrigger value="plans">Continuity Plans</TabsTrigger>
            <TabsTrigger value="incidents">Incidents</TabsTrigger>
          </TabsList>

          <TabsContent value="assets">
            <Card>
              <CardHeader>
                <CardTitle>Critical Assets & Dependencies</CardTitle>
                <CardDescription>Services, processes, memory, policies, and integrations mapped by criticality</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingAssets ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading continuity assets...</p>
                ) : assets.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <Server className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No continuity assets mapped yet</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Services, processes, memory, and policy assets registered for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Code</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Domain</TableHead>
                        <TableHead>Criticality</TableHead>
                        <TableHead>Tier</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {assets.map((a) => (
                        <TableRow key={a.id}>
                          <TableCell>{assetTypeIcon(a.asset_type)}</TableCell>
                          <TableCell className="font-mono text-xs">{a.asset_code}</TableCell>
                          <TableCell className="text-sm">{a.asset_name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{a.domain}</TableCell>
                          <TableCell>{criticalityBadge(a.criticality_level)}</TableCell>
                          <TableCell className="text-xs">{a.continuity_tier}</TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm" onClick={() => setSelected({ type: "asset", item: a })}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="plans">
            <Card>
              <CardHeader>
                <CardTitle>Continuity Plans</CardTitle>
                <CardDescription>Fallback and recovery sequences by domain and disruption type</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingPlans ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading continuity plans...</p>
                ) : plans.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <FileCheck className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No continuity plans registered</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Fallback and recovery plans defined for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Domain</TableHead>
                        <TableHead>Disruption Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Summary</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {plans.map((p) => (
                        <TableRow key={p.id}>
                          <TableCell className="font-mono text-xs">{p.plan_code}</TableCell>
                          <TableCell className="text-xs">{p.domain}</TableCell>
                          <TableCell className="text-xs">{p.disruption_type}</TableCell>
                          <TableCell>{statusBadge(p.plan_status)}</TableCell>
                          <TableCell className="text-xs max-w-[300px] truncate">{p.plan_summary}</TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm" onClick={() => setSelected({ type: "plan", item: p })}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="incidents">
            <Card>
              <CardHeader>
                <CardTitle>Continuity Incidents</CardTitle>
                <CardDescription>Disruptions tracked and linked to continuity plans</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingIncidents ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading incidents...</p>
                ) : incidents.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <Shield className="h-7 w-7 text-emerald-500/50 mb-2" />
                    <p className="text-sm font-medium">No continuity incidents recorded</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Disruption events tracked for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Domain</TableHead>
                        <TableHead>Disruption</TableHead>
                        <TableHead>Severity</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Plan</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {incidents.map((i) => (
                        <TableRow key={i.id}>
                          <TableCell className="font-mono text-xs">{i.incident_code}</TableCell>
                          <TableCell className="text-xs">{i.domain}</TableCell>
                          <TableCell className="text-xs">{i.disruption_type}</TableCell>
                          <TableCell>{criticalityBadge(i.severity)}</TableCell>
                          <TableCell>{statusBadge(i.incident_status)}</TableCell>
                          <TableCell>
                            {i.continuity_plan_id
                              ? <Badge variant="secondary" className="gap-1"><Link2 className="h-3 w-3" />Linked</Badge>
                              : <Badge variant="destructive" className="gap-1"><AlertTriangle className="h-3 w-3" />None</Badge>
                            }
                          </TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm" onClick={() => setSelected({ type: "incident", item: i })}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </TableCell>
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
        <Sheet open={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(null); }}>
          <SheetContent className="sm:max-w-lg overflow-y-auto">
            {selected?.type === "asset" && (
              <>
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2">{assetTypeIcon(selected.item.asset_type)} {selected.item.asset_name}</SheetTitle>
                  <SheetDescription>Asset {selected.item.asset_code}</SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div><p className="text-xs text-muted-foreground mb-1">Domain</p><p className="text-sm">{selected.item.domain}</p></div>
                    <div><p className="text-xs text-muted-foreground mb-1">Criticality</p>{criticalityBadge(selected.item.criticality_level)}</div>
                    <div><p className="text-xs text-muted-foreground mb-1">Type</p><p className="text-sm capitalize">{selected.item.asset_type}</p></div>
                    <div><p className="text-xs text-muted-foreground mb-1">Continuity Tier</p><p className="text-sm">{selected.item.continuity_tier}</p></div>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Governance Note</p>
                    <p className="text-sm">This asset is classified as {selected.item.criticality_level} criticality. Disruptions require immediate response and an active continuity plan.</p>
                  </div>
                </div>
              </>
            )}
            {selected?.type === "plan" && (
              <>
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2"><FileCheck className="h-5 w-5" /> {selected.item.plan_code}</SheetTitle>
                  <SheetDescription>Continuity Plan — {selected.item.domain}</SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-4">
                  <div><p className="text-xs text-muted-foreground mb-1">Disruption Type</p><p className="text-sm">{selected.item.disruption_type}</p></div>
                  <div><p className="text-xs text-muted-foreground mb-1">Status</p>{statusBadge(selected.item.plan_status)}</div>
                  <div><p className="text-xs text-muted-foreground mb-1">Summary</p><p className="text-sm">{selected.item.plan_summary}</p></div>
                </div>
              </>
            )}
            {selected?.type === "incident" && (
              <>
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2"><AlertTriangle className="h-5 w-5" /> {selected.item.incident_code}</SheetTitle>
                  <SheetDescription>Incident — {selected.item.domain}</SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div><p className="text-xs text-muted-foreground mb-1">Severity</p>{criticalityBadge(selected.item.severity)}</div>
                    <div><p className="text-xs text-muted-foreground mb-1">Status</p>{statusBadge(selected.item.incident_status)}</div>
                  </div>
                  <div><p className="text-xs text-muted-foreground mb-1">Summary</p><p className="text-sm">{selected.item.incident_summary}</p></div>
                  <div><p className="text-xs text-muted-foreground mb-1">Continuity Plan</p>
                    {selected.item.continuity_plan_id
                      ? <Badge variant="secondary">Linked</Badge>
                      : <p className="text-sm text-destructive">No plan linked — maturity gap detected.</p>
                    }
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
