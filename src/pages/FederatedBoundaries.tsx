import { useState } from "react";
import { AppLayout } from "@/components/AppLayout";

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Shield, ShieldAlert, ArrowRightLeft, Eye, AlertTriangle, CheckCircle2, XCircle, Lock } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import type { Database } from "@/integrations/supabase/types";

type FederatedBoundaryRow = Database["public"]["Tables"]["federated_boundaries"]["Row"];
type FederatedTransferRow = Database["public"]["Tables"]["federated_transfer_events"]["Row"];
type BoundaryViolationRow = Database["public"]["Tables"]["boundary_violation_events"]["Row"];

function boundaryTypeBadge(type: string) {
  const variants: Record<string, { variant: "default" | "secondary" | "destructive" | "outline"; icon: typeof Shield }> = {
    hard: { variant: "destructive", icon: Lock },
    controlled: { variant: "default", icon: Shield },
    advisory: { variant: "secondary", icon: Eye },
    aggregate_only: { variant: "outline", icon: ArrowRightLeft },
  };
  const v = variants[type] ?? variants.controlled;
  const Icon = v.icon;
  return <Badge variant={v.variant} className="gap-1"><Icon className="h-3 w-3" />{type.replace("_", " ")}</Badge>;
}

function decisionBadge(decision: string) {
  if (decision === "allowed") return <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 gap-1"><CheckCircle2 className="h-3 w-3" />Allowed</Badge>;
  if (decision === "denied") return <Badge variant="destructive" className="gap-1"><XCircle className="h-3 w-3" />Denied</Badge>;
  if (decision === "transformed") return <Badge className="bg-blue-500/20 text-blue-400 border-blue-500/30 gap-1"><ArrowRightLeft className="h-3 w-3" />Transformed</Badge>;
  return <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30 gap-1"><AlertTriangle className="h-3 w-3" />Escalated</Badge>;
}

function severityBadge(severity: string) {
  if (severity === "critical") return <Badge variant="destructive">Critical</Badge>;
  if (severity === "high") return <Badge className="bg-orange-500/20 text-orange-400 border-orange-500/30">High</Badge>;
  if (severity === "moderate") return <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30">Moderate</Badge>;
  return <Badge variant="secondary">Low</Badge>;
}

export default function FederatedBoundaries() {
  const { currentOrg } = useOrg();
  const [selectedBoundary, setSelectedBoundary] = useState<FederatedBoundaryRow | null>(null);
  const orgId = currentOrg?.id;

  const { data: boundariesData, isLoading: loadingBoundaries } = useQuery<FederatedBoundaryRow[]>({
    queryKey: ["federated-boundaries", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("federated_boundaries")
        .select("*")
        .eq("organization_id", orgId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: transfersData, isLoading: loadingTransfers } = useQuery<FederatedTransferRow[]>({
    queryKey: ["federated-transfers", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("federated_transfer_events")
        .select("*")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const { data: violationsData, isLoading: loadingViolations } = useQuery<BoundaryViolationRow[]>({
    queryKey: ["boundary-violations", orgId],
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("boundary_violation_events")
        .select("*")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: Boolean(orgId),
  });

  const boundaries = boundariesData ?? [];
  const transfers = transfersData ?? [];
  const violations = violationsData ?? [];

  const stats = {
    total: boundaries.length,
    hard: boundaries.filter((b) => b.boundary_type === "hard").length,
    allowed: transfers.filter((t) => t.transfer_decision === "allowed").length,
    denied: transfers.filter((t) => t.transfer_decision === "denied").length,
    transformed: transfers.filter((t) => t.transfer_decision === "transformed").length,
    violations: violations.length,
  };

  return (
    <AppLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Federated Intelligence Boundaries</h1>
          <p className="text-muted-foreground">Control what crosses boundaries, at what level, with which restrictions and under which guarantees.</p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <Card><CardContent className="pt-4 text-center">
            <Shield className="h-5 w-5 mx-auto mb-1 text-muted-foreground" />
            <p className="text-2xl font-bold">{stats.total}</p>
            <p className="text-xs text-muted-foreground">Boundaries</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <Lock className="h-5 w-5 mx-auto mb-1 text-destructive" />
            <p className="text-2xl font-bold">{stats.hard}</p>
            <p className="text-xs text-muted-foreground">Hard</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <CheckCircle2 className="h-5 w-5 mx-auto mb-1 text-emerald-400" />
            <p className="text-2xl font-bold">{stats.allowed}</p>
            <p className="text-xs text-muted-foreground">Allowed</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <XCircle className="h-5 w-5 mx-auto mb-1 text-destructive" />
            <p className="text-2xl font-bold">{stats.denied}</p>
            <p className="text-xs text-muted-foreground">Denied</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <ArrowRightLeft className="h-5 w-5 mx-auto mb-1 text-blue-400" />
            <p className="text-2xl font-bold">{stats.transformed}</p>
            <p className="text-xs text-muted-foreground">Transformed</p>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <ShieldAlert className="h-5 w-5 mx-auto mb-1 text-amber-400" />
            <p className="text-2xl font-bold">{stats.violations}</p>
            <p className="text-xs text-muted-foreground">Violations</p>
          </CardContent></Card>
        </div>

        <Tabs defaultValue="boundaries" className="space-y-4">
          <TabsList>
            <TabsTrigger value="boundaries">Boundary Map</TabsTrigger>
            <TabsTrigger value="transfers">Transfer Decisions</TabsTrigger>
            <TabsTrigger value="violations">Violations</TabsTrigger>
          </TabsList>

          {/* Boundaries Tab */}
          <TabsContent value="boundaries">
            <Card>
              <CardHeader>
                <CardTitle>Federated Boundaries</CardTitle>
                <CardDescription>Source → Target boundaries with type and governance posture</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingBoundaries ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading boundaries...</p>
                ) : boundaries.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <Shield className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No federated boundaries configured</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Boundaries created for this organization will appear here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead>Target</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {boundaries.map((b) => (
                        <TableRow key={b.id}>
                          <TableCell className="font-mono text-xs">{b.boundary_code}</TableCell>
                          <TableCell className="text-xs">{b.source_scope}</TableCell>
                          <TableCell className="text-xs">{b.target_scope}</TableCell>
                          <TableCell>{boundaryTypeBadge(b.boundary_type)}</TableCell>
                          <TableCell><Badge variant={b.boundary_status === "active" ? "default" : "secondary"}>{b.boundary_status}</Badge></TableCell>
                          <TableCell>
                            <Button variant="ghost" size="sm" onClick={() => setSelectedBoundary(b)}>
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

          {/* Transfers Tab */}
          <TabsContent value="transfers">
            <Card>
              <CardHeader>
                <CardTitle>Transfer Decision Log</CardTitle>
                <CardDescription>Recent signal transfer decisions with justifications</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingTransfers ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading transfer decisions...</p>
                ) : transfers.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <ArrowRightLeft className="h-7 w-7 text-muted-foreground/40 mb-2" />
                    <p className="text-sm font-medium">No transfer decisions recorded</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Cross-boundary signal transfer evaluations will be logged here.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Signal</TableHead>
                        <TableHead>From → To</TableHead>
                        <TableHead>Decision</TableHead>
                        <TableHead>Transformation</TableHead>
                        <TableHead>Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {transfers.map((t) => (
                        <TableRow key={t.id}>
                          <TableCell className="font-mono text-xs">{t.signal_type}</TableCell>
                          <TableCell className="text-xs">{t.source_entity} → {t.target_entity}</TableCell>
                          <TableCell>{decisionBadge(t.transfer_decision)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{t.transformation_type || "—"}</TableCell>
                          <TableCell className="text-xs max-w-[300px] truncate">{t.reason_summary}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Violations Tab */}
          <TabsContent value="violations">
            <Card>
              <CardHeader>
                <CardTitle>Boundary Violations</CardTitle>
                <CardDescription>Detected attempts to cross boundaries improperly</CardDescription>
              </CardHeader>
              <CardContent>
                {loadingViolations ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">Loading violations...</p>
                ) : violations.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <CheckCircle2 className="h-7 w-7 text-emerald-500/50 mb-2" />
                    <p className="text-sm font-medium">No boundary violations detected</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      This organization has zero recorded boundary violation events.
                    </p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>Severity</TableHead>
                        <TableHead>Summary</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {violations.map((v) => (
                        <TableRow key={v.id}>
                          <TableCell className="font-mono text-xs">{v.violation_type}</TableCell>
                          <TableCell>{severityBadge(v.severity)}</TableCell>
                          <TableCell className="text-xs max-w-[400px]">{v.event_summary}</TableCell>
                          <TableCell>
                            {v.resolved_at
                              ? <Badge variant="secondary">Resolved</Badge>
                              : <Badge variant="destructive">Open</Badge>
                            }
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
        <Sheet open={Boolean(selectedBoundary)} onOpenChange={(open) => { if (!open) setSelectedBoundary(null); }}>
          <SheetContent className="sm:max-w-lg overflow-y-auto">
            {selectedBoundary && (
              <>
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2">
                    <Shield className="h-5 w-5" />
                    {selectedBoundary.boundary_code}
                  </SheetTitle>
                  <SheetDescription>{selectedBoundary.description || "No description provided."}</SheetDescription>
                </SheetHeader>
                <div className="mt-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-xs text-muted-foreground mb-1">Source Scope</p>
                      <p className="text-sm font-mono">{selectedBoundary.source_scope}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground mb-1">Target Scope</p>
                      <p className="text-sm font-mono">{selectedBoundary.target_scope}</p>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Boundary Type</p>
                    {boundaryTypeBadge(selectedBoundary.boundary_type)}
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">Governance Posture</p>
                    <p className="text-sm">
                      {selectedBoundary.boundary_type === "hard" && "All transfers blocked. No exceptions without boundary reclassification."}
                      {selectedBoundary.boundary_type === "controlled" && "Transfers allowed only with explicit policy. Default: deny."}
                      {selectedBoundary.boundary_type === "advisory" && "Transfers allowed with review. Signals are monitored for compliance."}
                      {selectedBoundary.boundary_type === "aggregate_only" && "Only aggregated/anonymized data may cross. Raw data prohibited."}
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
