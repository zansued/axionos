// Organization Invitations & Team Membership Management Edge Function
// Phase 3C: Multi-tenant team invites (SHA-256 token_hash only), member enrichment & RBAC guardrails.

import { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import {
  authenticateWithRateLimit,
  requireOrgMembership,
  type OrgRole,
} from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";

const INVITABLE_ROLES = new Set<OrgRole>(["admin", "editor", "reviewer", "viewer"]);
const ALL_ROLES = new Set<OrgRole>(["owner", "admin", "editor", "reviewer", "viewer"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEND_TIMEOUT_MS = 8000;
const MEMBER_ENRICH_CONCURRENCY = 5;

const SAFE_INVITATION_COLUMNS =
  "id, organization_id, email, role, invited_by, status, expires_at, accepted_by, accepted_at, created_at";

const FALLBACK_APP_ORIGINS = [
  "https://axionos.com",
  "https://axionos.vercel.app",
  "https://synkraios.lovable.app",
  "https://id-preview--ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovable.app",
  "https://ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovableproject.com",
  "https://aios.techstorebrasil.com",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

interface InvitationRow {
  id: string;
  organization_id: string;
  email: string;
  role: OrgRole;
  invited_by: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  expires_at: string;
  accepted_by: string | null;
  accepted_at: string | null;
  created_at: string;
}

interface OrgMemberRow {
  id: string;
  organization_id: string;
  user_id: string;
  role: OrgRole;
  created_at: string;
  updated_at: string;
}

interface ProfileRow {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
}

interface EnrichedMember extends OrgMemberRow {
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
}

interface RequestPayload {
  action?: unknown;
  organization_id?: unknown;
  email?: unknown;
  role?: unknown;
  invitation_id?: unknown;
  token?: unknown;
  member_id?: unknown;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function resolveSafeAppOrigin(req: Request): string {
  const envOrigins = Deno.env.get("ALLOWED_ORIGINS");
  const allowed = envOrigins
    ? envOrigins
        .split(",")
        .map((o) => o.trim().replace(/\/+$/, ""))
        .filter(Boolean)
    : FALLBACK_APP_ORIGINS;

  const requestOrigin = req.headers.get("origin")?.trim().replace(/\/+$/, "");
  if (requestOrigin && allowed.includes(requestOrigin)) {
    return requestOrigin;
  }

  return allowed[0] || "https://axionos.com";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendInviteEmailBestEffort(params: {
  to: string;
  orgName: string;
  role: OrgRole;
  inviteUrl: string;
  inviterEmail?: string;
}): Promise<boolean> {
  const resendApiKey = Deno.env.get("RESEND_API_KEY")?.trim();
  if (!resendApiKey) {
    return false;
  }

  const fromEmail =
    Deno.env.get("RESEND_FROM_EMAIL")?.trim() || "AxionOS <noreply@axionos.com>";
  const safeOrg = escapeHtml(params.orgName);
  const safeRole = escapeHtml(params.role);
  const safeUrl = escapeHtml(params.inviteUrl);
  const safeInviter = params.inviterEmail ? escapeHtml(params.inviterEmail) : "um administrador";

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.to],
        subject: `Convite para participar de ${params.orgName} no AxionOS`,
        text: [
          `Você foi convidado por ${params.inviterEmail || "um administrador"} para participar da organização "${params.orgName}" como ${params.role}.`,
          "",
          `Acesse o link abaixo para aceitar o convite (válido por 7 dias):`,
          params.inviteUrl,
        ].join("\n"),
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111827;">
            <h2 style="margin: 0 0 12px; font-size: 20px;">Convite para ${safeOrg}</h2>
            <p style="margin: 0 0 16px; line-height: 1.5; color: #374151;">
              Você foi convidado por <strong>${safeInviter}</strong> para ingressar na organização
              <strong>${safeOrg}</strong> com o papel de <strong>${safeRole}</strong>.
            </p>
            <p style="margin: 0 0 24px;">
              <a href="${safeUrl}" style="display: inline-block; padding: 10px 18px; background: #00a3ff; color: #050507; text-decoration: none; font-weight: 600; border-radius: 6px;">
                Aceitar convite
              </a>
            </p>
            <p style="margin: 0; font-size: 12px; color: #6b7280;">
              Este link expira em 7 dias e só pode ser aceito pela conta associada a este e-mail.
            </p>
          </div>
        `,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      console.warn("Resend invite email failed:", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("Resend invite email error:", err instanceof Error ? err.message : String(err));
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function writeAuditLog(
  serviceClient: SupabaseClient,
  entry: {
    user_id: string;
    organization_id: string;
    action: string;
    entity_type: string;
    entity_id: string | null;
    message: string;
    severity?: "info" | "warning" | "error";
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    await serviceClient.from("audit_logs").insert({
      user_id: entry.user_id,
      organization_id: entry.organization_id,
      action: entry.action,
      category: "organization",
      entity_type: entry.entity_type,
      entity_id: entry.entity_id,
      message: entry.message,
      severity: entry.severity ?? "info",
      metadata: entry.metadata ?? null,
    });
  } catch (err) {
    console.error("Failed to write audit log:", err);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

async function countOrgOwners(
  serviceClient: SupabaseClient,
  organizationId: string
): Promise<number> {
  const { count, error } = await serviceClient
    .from("organization_members")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("role", "owner");

  if (error) {
    throw new Error("Failed to verify organization owner count");
  }
  return count ?? 0;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const corsRes = handleCors(req);
  if (corsRes) return corsRes;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const auth = await authenticateWithRateLimit(req, "org-invitations");
  if (auth instanceof Response) return auth;
  const { user, serviceClient } = auth;

  let body: RequestPayload;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return errorResponse("Invalid JSON payload", 400, req);
    }
    body = parsed as RequestPayload;
  } catch {
    return errorResponse("Invalid JSON payload", 400, req);
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";

  try {
    switch (action) {
      // ── 1. Create invitation ───────────────────────────────────────────────
      case "create": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
          allowedRoles: ["owner", "admin"],
          req,
        });
        if (denied) return denied;

        const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        if (!rawEmail || rawEmail.length > 254 || !EMAIL_REGEX.test(rawEmail)) {
          return errorResponse("Informe um endereço de e-mail válido.", 400, req);
        }

        const requestedRole =
          typeof body.role === "string" ? (body.role.trim().toLowerCase() as OrgRole) : "editor";
        if (!INVITABLE_ROLES.has(requestedRole)) {
          return errorResponse(
            "Papel inválido para convite. Papéis permitidos: admin, editor, reviewer ou viewer.",
            400,
            req
          );
        }

        // Revoke any stale pending invitation for the same org + email so only the latest link is active
        await serviceClient
          .from("organization_invitations")
          .update({ status: "revoked" })
          .eq("organization_id", organizationId)
          .eq("email", rawEmail)
          .eq("status", "pending");

        const rawToken = generateInviteToken();
        const tokenHash = await sha256Hex(rawToken);
        const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

        const { data: invitation, error: insertError } = await serviceClient
          .from("organization_invitations")
          .insert({
            organization_id: organizationId,
            email: rawEmail,
            role: requestedRole,
            token_hash: tokenHash,
            invited_by: user.id,
            status: "pending",
            expires_at: expiresAt,
          })
          .select(SAFE_INVITATION_COLUMNS)
          .single();

        if (insertError || !invitation) {
          console.error("Failed to create invitation:", insertError);
          return errorResponse("Não foi possível criar o convite.", 500, req);
        }

        const inviteRow = invitation as unknown as InvitationRow;
        const origin = resolveSafeAppOrigin(req);
        const inviteUrl = `${origin}/invite/${rawToken}`;

        const { data: orgData } = await serviceClient
          .from("organizations")
          .select("name")
          .eq("id", organizationId)
          .maybeSingle();

        const orgName =
          orgData && typeof orgData.name === "string" && orgData.name.trim()
            ? orgData.name.trim()
            : "Organização";

        const emailSent = await sendInviteEmailBestEffort({
          to: rawEmail,
          orgName,
          role: requestedRole,
          inviteUrl,
          inviterEmail: user.email,
        });

        await writeAuditLog(serviceClient, {
          user_id: user.id,
          organization_id: organizationId,
          action: "org_invitation_created",
          entity_type: "organization_invitations",
          entity_id: inviteRow.id,
          message: `Convite enviado para ${rawEmail} com papel ${requestedRole}`,
          metadata: {
            email: rawEmail,
            role: requestedRole,
            email_sent: emailSent,
            expires_at: expiresAt,
          },
        });

        return jsonResponse(
          {
            invitation: inviteRow,
            invite_url: inviteUrl,
            email_sent: emailSent,
          },
          200,
          req
        );
      }

      // ── 2. List invitations ────────────────────────────────────────────────
      case "list": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
          allowedRoles: ["owner", "admin"],
          req,
        });
        if (denied) return denied;

        const { data, error: listError } = await serviceClient
          .from("organization_invitations")
          .select(SAFE_INVITATION_COLUMNS)
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: false })
          .limit(100);

        if (listError) {
          console.error("Failed to list invitations:", listError);
          return errorResponse("Erro ao listar convites.", 500, req);
        }

        const nowMs = Date.now();
        const rows = ((data ?? []) as unknown as InvitationRow[]).map((inv) => {
          if (inv.status === "pending" && new Date(inv.expires_at).getTime() <= nowMs) {
            return { ...inv, status: "expired" as const };
          }
          return inv;
        });

        return jsonResponse({ invitations: rows }, 200, req);
      }

      // ── 3. Revoke invitation ───────────────────────────────────────────────
      case "revoke": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
          allowedRoles: ["owner", "admin"],
          req,
        });
        if (denied) return denied;

        if (!isValidUuid(body.invitation_id)) {
          return errorResponse("Valid invitation_id is required", 400, req);
        }

        const { data: revoked, error: revokeError } = await serviceClient
          .from("organization_invitations")
          .update({ status: "revoked" })
          .eq("id", body.invitation_id)
          .eq("organization_id", organizationId)
          .eq("status", "pending")
          .select(SAFE_INVITATION_COLUMNS)
          .maybeSingle();

        if (revokeError) {
          console.error("Failed to revoke invitation:", revokeError);
          return errorResponse("Erro ao revogar convite.", 500, req);
        }

        if (!revoked) {
          return errorResponse("Convite não encontrado ou já processado.", 404, req);
        }

        const revokedRow = revoked as unknown as InvitationRow;

        await writeAuditLog(serviceClient, {
          user_id: user.id,
          organization_id: organizationId,
          action: "org_invitation_revoked",
          entity_type: "organization_invitations",
          entity_id: revokedRow.id,
          message: `Convite revogado para ${revokedRow.email}`,
          metadata: { email: revokedRow.email, role: revokedRow.role },
        });

        return jsonResponse({ invitation: revokedRow }, 200, req);
      }

      // ── 4. List members (enriched with profile & email) ────────────────────
      case "list_members": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, { req });
        if (denied) return denied;

        const { data: membersData, error: membersError } = await serviceClient
          .from("organization_members")
          .select("id, organization_id, user_id, role, created_at, updated_at")
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: true });

        if (membersError) {
          console.error("Failed to list organization members:", membersError);
          return errorResponse("Erro ao listar membros da organização.", 500, req);
        }

        const rawMembers = (membersData ?? []) as unknown as OrgMemberRow[];
        if (rawMembers.length === 0) {
          return jsonResponse({ members: [] }, 200, req);
        }

        const userIds = rawMembers.map((m) => m.user_id);
        const { data: profilesData } = await serviceClient
          .from("profiles")
          .select("id, display_name, avatar_url")
          .in("id", userIds);

        const profileMap = new Map<string, ProfileRow>();
        for (const p of (profilesData ?? []) as unknown as ProfileRow[]) {
          profileMap.set(p.id, p);
        }

        const enrichedMembers = await mapWithConcurrency(
          rawMembers,
          MEMBER_ENRICH_CONCURRENCY,
          async (member): Promise<EnrichedMember> => {
            const profile = profileMap.get(member.user_id);
            let email: string | null = null;
            let metaName: string | null = null;
            let metaAvatar: string | null = null;

            try {
              const { data: authData } = await serviceClient.auth.admin.getUserById(member.user_id);
              const authUser = authData?.user;
              if (authUser) {
                email = authUser.email ?? null;
                const meta = (authUser.user_metadata ?? {}) as Record<string, unknown>;
                const candidateName = meta.full_name ?? meta.display_name ?? meta.name;
                if (typeof candidateName === "string" && candidateName.trim()) {
                  metaName = candidateName.trim();
                }
                if (typeof meta.avatar_url === "string" && meta.avatar_url.trim()) {
                  metaAvatar = meta.avatar_url.trim();
                }
              }
            } catch {
              // Fall back cleanly to profile data only
            }

            return {
              ...member,
              email,
              full_name: profile?.display_name?.trim() || metaName || null,
              avatar_url: profile?.avatar_url?.trim() || metaAvatar || null,
            };
          }
        );

        return jsonResponse({ members: enrichedMembers }, 200, req);
      }

      // ── 5. Accept invitation ───────────────────────────────────────────────
      case "accept": {
        const rawToken = typeof body.token === "string" ? body.token.trim() : "";
        if (rawToken.length < 16 || rawToken.length > 256) {
          return errorResponse("Token de convite inválido.", 400, req);
        }

        const userEmail = user.email?.trim().toLowerCase();
        if (!userEmail) {
          return errorResponse(
            "Sua conta não possui um e-mail associado para aceitar este convite.",
            400,
            req
          );
        }

        const tokenHash = await sha256Hex(rawToken);
        const { data: inviteData, error: inviteLookupError } = await serviceClient
          .from("organization_invitations")
          .select(SAFE_INVITATION_COLUMNS)
          .eq("token_hash", tokenHash)
          .maybeSingle();

        if (inviteLookupError) {
          console.error("Failed to lookup invite:", inviteLookupError);
          return errorResponse("Erro ao validar convite.", 500, req);
        }

        if (!inviteData) {
          return errorResponse("Convite inválido ou não encontrado.", 404, req);
        }

        const invite = inviteData as unknown as InvitationRow;

        if (invite.status === "accepted") {
          return errorResponse("Este convite já foi utilizado.", 409, req);
        }
        if (invite.status === "revoked") {
          return errorResponse("Este convite foi revogado por um administrador.", 410, req);
        }
        if (invite.status !== "pending") {
          return errorResponse("Este convite não está mais ativo.", 410, req);
        }

        if (new Date(invite.expires_at).getTime() <= Date.now()) {
          await serviceClient
            .from("organization_invitations")
            .update({ status: "expired" })
            .eq("id", invite.id)
            .eq("status", "pending");
          return errorResponse(
            "Este convite expirou. Solicite um novo convite ao administrador.",
            410,
            req
          );
        }

        // Strict case-insensitive email match prevents hijacking forwarded invite links
        if (userEmail !== invite.email.trim().toLowerCase()) {
          return errorResponse(
            "Este convite foi emitido para outro endereço de e-mail. Entre com a conta convidada para aceitá-lo.",
            403,
            req
          );
        }

        if (!INVITABLE_ROLES.has(invite.role)) {
          return errorResponse("Papel do convite inválido.", 400, req);
        }

        const acceptedAt = new Date().toISOString();

        // Atomically claim the pending invitation before granting membership
        const { data: claimed, error: claimError } = await serviceClient
          .from("organization_invitations")
          .update({
            status: "accepted",
            accepted_by: user.id,
            accepted_at: acceptedAt,
          })
          .eq("id", invite.id)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();

        if (claimError || !claimed) {
          return errorResponse("Este convite já foi processado.", 409, req);
        }

        // Check existing membership so an existing owner is never downgraded
        const { data: existingMember } = await serviceClient
          .from("organization_members")
          .select("id, role")
          .eq("organization_id", invite.organization_id)
          .eq("user_id", user.id)
          .maybeSingle();

        let effectiveRole: OrgRole = invite.role;

        if (existingMember) {
          const currentRole = existingMember.role as OrgRole;
          if (currentRole === "owner") {
            effectiveRole = "owner";
          } else {
            const { error: updateMemberError } = await serviceClient
              .from("organization_members")
              .update({ role: invite.role })
              .eq("id", existingMember.id)
              .eq("organization_id", invite.organization_id);

            if (updateMemberError) {
              await serviceClient
                .from("organization_invitations")
                .update({ status: "pending", accepted_by: null, accepted_at: null })
                .eq("id", invite.id);
              console.error("Failed to update membership on invite accept:", updateMemberError);
              return errorResponse("Erro ao atualizar sua associação à organização.", 500, req);
            }
          }
        } else {
          const { error: insertMemberError } = await serviceClient
            .from("organization_members")
            .insert({
              organization_id: invite.organization_id,
              user_id: user.id,
              role: invite.role,
            });

          if (insertMemberError) {
            await serviceClient
              .from("organization_invitations")
              .update({ status: "pending", accepted_by: null, accepted_at: null })
              .eq("id", invite.id);
            console.error("Failed to insert membership on invite accept:", insertMemberError);
            return errorResponse("Erro ao adicionar você à organização.", 500, req);
          }
        }

        const { data: orgData } = await serviceClient
          .from("organizations")
          .select("name")
          .eq("id", invite.organization_id)
          .maybeSingle();

        await writeAuditLog(serviceClient, {
          user_id: user.id,
          organization_id: invite.organization_id,
          action: "org_invitation_accepted",
          entity_type: "organization_invitations",
          entity_id: invite.id,
          message: `${userEmail} aceitou o convite com papel ${effectiveRole}`,
          metadata: {
            email: userEmail,
            role: effectiveRole,
            invitation_id: invite.id,
          },
        });

        return jsonResponse(
          {
            organization_id: invite.organization_id,
            organization_name:
              orgData && typeof orgData.name === "string" ? orgData.name : null,
            role: effectiveRole,
          },
          200,
          req
        );
      }

      // ── 6. Update member role ──────────────────────────────────────────────
      case "update_role": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
          allowedRoles: ["owner", "admin"],
          req,
        });
        if (denied) return denied;

        if (!isValidUuid(body.member_id)) {
          return errorResponse("Valid member_id is required", 400, req);
        }

        const nextRole =
          typeof body.role === "string" ? (body.role.trim().toLowerCase() as OrgRole) : null;
        if (!nextRole || !ALL_ROLES.has(nextRole)) {
          return errorResponse("Papel inválido.", 400, req);
        }

        const [callerRes, targetRes] = await Promise.all([
          serviceClient
            .from("organization_members")
            .select("id, role")
            .eq("organization_id", organizationId)
            .eq("user_id", user.id)
            .maybeSingle(),
          serviceClient
            .from("organization_members")
            .select("id, organization_id, user_id, role, created_at, updated_at")
            .eq("id", body.member_id)
            .eq("organization_id", organizationId)
            .maybeSingle(),
        ]);

        const callerRole = callerRes.data?.role as OrgRole | undefined;
        const targetMember = targetRes.data as unknown as OrgMemberRow | null;

        if (!callerRole) {
          return errorResponse("Organization access denied", 403, req);
        }
        if (!targetMember) {
          return errorResponse("Membro não encontrado nesta organização.", 404, req);
        }

        if (targetMember.role === "owner" && callerRole !== "owner") {
          return errorResponse(
            "Apenas um proprietário (owner) pode alterar o papel de outro proprietário.",
            403,
            req
          );
        }

        if (nextRole === "owner" && callerRole !== "owner") {
          return errorResponse(
            "Apenas um proprietário (owner) pode promover membros para owner.",
            403,
            req
          );
        }

        if (targetMember.role === "owner" && nextRole !== "owner") {
          const ownerCount = await countOrgOwners(serviceClient, organizationId);
          if (ownerCount <= 1) {
            return errorResponse(
              "Não é possível rebaixar o último proprietário (owner) da organização.",
              400,
              req
            );
          }
        }

        const { data: updated, error: updateError } = await serviceClient
          .from("organization_members")
          .update({ role: nextRole })
          .eq("id", targetMember.id)
          .eq("organization_id", organizationId)
          .select("id, organization_id, user_id, role, created_at, updated_at")
          .single();

        if (updateError || !updated) {
          console.error("Failed to update member role:", updateError);
          return errorResponse("Erro ao atualizar papel do membro.", 500, req);
        }

        await writeAuditLog(serviceClient, {
          user_id: user.id,
          organization_id: organizationId,
          action: "org_member_role_updated",
          entity_type: "organization_members",
          entity_id: targetMember.id,
          message: `Papel do membro alterado de ${targetMember.role} para ${nextRole}`,
          metadata: {
            target_user_id: targetMember.user_id,
            previous_role: targetMember.role,
            new_role: nextRole,
          },
        });

        return jsonResponse({ member: updated }, 200, req);
      }

      // ── 7. Remove member ───────────────────────────────────────────────────
      case "remove_member": {
        const organizationId = typeof body.organization_id === "string" ? body.organization_id : "";
        const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
          allowedRoles: ["owner", "admin"],
          req,
        });
        if (denied) return denied;

        if (!isValidUuid(body.member_id)) {
          return errorResponse("Valid member_id is required", 400, req);
        }

        const [callerRes, targetRes] = await Promise.all([
          serviceClient
            .from("organization_members")
            .select("id, role")
            .eq("organization_id", organizationId)
            .eq("user_id", user.id)
            .maybeSingle(),
          serviceClient
            .from("organization_members")
            .select("id, organization_id, user_id, role, created_at, updated_at")
            .eq("id", body.member_id)
            .eq("organization_id", organizationId)
            .maybeSingle(),
        ]);

        const callerRole = callerRes.data?.role as OrgRole | undefined;
        const targetMember = targetRes.data as unknown as OrgMemberRow | null;

        if (!callerRole) {
          return errorResponse("Organization access denied", 403, req);
        }
        if (!targetMember) {
          return errorResponse("Membro não encontrado nesta organização.", 404, req);
        }

        if (targetMember.role === "owner" && callerRole !== "owner") {
          return errorResponse(
            "Apenas um proprietário (owner) pode remover outro proprietário.",
            403,
            req
          );
        }

        if (targetMember.role === "owner") {
          const ownerCount = await countOrgOwners(serviceClient, organizationId);
          if (ownerCount <= 1) {
            return errorResponse(
              "Não é possível remover o último proprietário (owner) da organização.",
              400,
              req
            );
          }
        }

        const { error: deleteError } = await serviceClient
          .from("organization_members")
          .delete()
          .eq("id", targetMember.id)
          .eq("organization_id", organizationId);

        if (deleteError) {
          console.error("Failed to remove member:", deleteError);
          return errorResponse("Erro ao remover membro.", 500, req);
        }

        await writeAuditLog(serviceClient, {
          user_id: user.id,
          organization_id: organizationId,
          action: "org_member_removed",
          entity_type: "organization_members",
          entity_id: targetMember.id,
          message: `Membro (${targetMember.role}) removido da organização`,
          severity: "warning",
          metadata: {
            target_user_id: targetMember.user_id,
            removed_role: targetMember.role,
          },
        });

        return jsonResponse({ removed: true, member_id: targetMember.id }, 200, req);
      }

      default:
        return errorResponse(
          "Ação inválida. Use: create, list, revoke, list_members, accept, update_role ou remove_member.",
          400,
          req
        );
    }
  } catch (err) {
    console.error("org-invitations unhandled error:", err);
    return errorResponse("Erro interno ao processar operação de organização.", 500, req);
  }
});
