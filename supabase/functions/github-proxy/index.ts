import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership } from "../_shared/auth.ts";
import { isValidUuid, isValidGitHubSegment, isValidGitHubPath } from "../_shared/url-safety.ts";
import { utf8ToBase64 } from "../_shared/text-encoding.ts";
import { decryptSecret } from "../_shared/token-crypto.ts";

const GITHUB_API = "https://api.github.com";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const auth = await authenticateWithRateLimit(req, "github-proxy");
    if (auth instanceof Response) return auth;
    const { user, serviceClient } = auth;

    const body = await req.json();
    const { action, connection_id, github_token, owner, repo, ...params } = body;

    let resolvedToken: string | undefined = github_token;
    let resolvedOwner: string | undefined = owner;
    let resolvedRepo: string | undefined = repo;
    let resolvedDefaultBranch: string | undefined;

    if (connection_id && !resolvedToken) {
      if (!isValidUuid(connection_id)) {
        return errorResponse("Invalid connection_id", 400, req);
      }

      const { data: conn, error: connErr } = await serviceClient
        .from("git_connections")
        .select("github_token, organization_id, repo_owner, repo_name, default_branch")
        .eq("id", connection_id)
        .maybeSingle();

      if (connErr || !conn) {
        return notFoundOrForbiddenResponse("Git connection", req);
      }

      const denied = await requireOrgMembership(serviceClient, user.id, conn.organization_id, {
        allowedRoles: ["owner", "admin", "editor"],
        req,
      });
      if (denied) return denied;

      resolvedToken = (await decryptSecret(conn.github_token)) ?? undefined;
      resolvedOwner = resolvedOwner || conn.repo_owner;
      resolvedRepo = resolvedRepo || conn.repo_name;
      resolvedDefaultBranch = conn.default_branch || undefined;
    }

    if (!resolvedToken) {
      return errorResponse("GitHub token is required", 400, req);
    }

    // owner and repo not required for create_repo
    if (action !== "create_repo") {
      if (!resolvedOwner || !resolvedRepo) {
        return errorResponse("owner and repo are required", 400, req);
      }
      if (!isValidGitHubSegment(resolvedOwner) || !isValidGitHubSegment(resolvedRepo)) {
        return errorResponse("Invalid GitHub owner or repo name", 400, req);
      }
    } else if (resolvedOwner && resolvedOwner !== "user" && !isValidGitHubSegment(resolvedOwner)) {
      return errorResponse("Invalid GitHub owner name", 400, req);
    }

    const ghHeaders = {
      Authorization: `Bearer ${resolvedToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    };

    let result: any;

    switch (action) {
      case "test_connection": {
        const resp = await fetch(`${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}`, { headers: ghHeaders });
        if (!resp.ok) throw new Error(`GitHub: ${resp.status} - Repo not found or no access`);
        const repoData = await resp.json();
        result = { 
          name: repoData.full_name, 
          default_branch: repoData.default_branch,
          private: repoData.private,
          permissions: repoData.permissions,
        };
        break;
      }

      case "list_branches": {
        const resp = await fetch(`${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/branches?per_page=30`, { headers: ghHeaders });
        if (!resp.ok) throw new Error(`GitHub: ${resp.status}`);
        result = await resp.json();
        break;
      }

      case "create_branch": {
        const { base_branch, new_branch } = params;
        if (!base_branch || !new_branch) throw new Error("base_branch and new_branch required");
        
        // Get base branch SHA
        const refResp = await fetch(
          `${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/git/ref/heads/${encodeURIComponent(String(base_branch))}`,
          { headers: ghHeaders }
        );
        if (!refResp.ok) throw new Error(`Base branch '${base_branch}' not found`);
        const refData = await refResp.json();
        const sha = refData.object.sha;

        // Create new branch
        const createResp = await fetch(`${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/git/refs`, {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify({ ref: `refs/heads/${new_branch}`, sha }),
        });
        if (!createResp.ok) {
          const err = await createResp.json();
          throw new Error(err.message || "Failed to create branch");
        }
        result = await createResp.json();
        break;
      }

      case "create_pr": {
        const { title, head, base, pr_body } = params;
        if (!title || !head || !base) throw new Error("title, head, base required");

        const prResp = await fetch(`${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/pulls`, {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify({ title, head, base, body: pr_body || "" }),
        });
        if (!prResp.ok) {
          const err = await prResp.json();
          throw new Error(err.message || "Failed to create PR");
        }
        result = await prResp.json();
        break;
      }

      case "list_prs": {
        const state = String(params.state || "open");
        const resp = await fetch(
          `${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/pulls?state=${encodeURIComponent(state)}&per_page=20`,
          { headers: ghHeaders }
        );
        if (!resp.ok) throw new Error(`GitHub: ${resp.status}`);
        result = await resp.json();
        break;
      }

      case "get_file": {
        const { path, ref } = params;
        if (!path || !isValidGitHubPath(path)) {
          return errorResponse("Valid repository-relative path is required", 400, req);
        }
        const encodedPath = path.trim().split("/").map(encodeURIComponent).join("/");
        const url = `${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/contents/${encodedPath}${ref ? `?ref=${encodeURIComponent(String(ref))}` : ""}`;
        const resp = await fetch(url, { headers: ghHeaders });
        if (!resp.ok) throw new Error(`File not found: ${path}`);
        result = await resp.json();
        break;
      }

      case "commit_file": {
        const { path, content, message, branch, sha: fileSha } = params;
        if (!path || typeof content !== "string" || !message) throw new Error("path, content, message required");
        if (!isValidGitHubPath(path)) {
          return errorResponse("Invalid repository-relative path", 400, req);
        }
        const encodedPath = path.trim().split("/").map(encodeURIComponent).join("/");
        const commitBody: any = {
          message,
          content: utf8ToBase64(content),
          branch: branch || resolvedDefaultBranch || "main",
        };
        if (fileSha) commitBody.sha = fileSha;

        const resp = await fetch(`${GITHUB_API}/repos/${resolvedOwner}/${resolvedRepo}/contents/${encodedPath}`, {
          method: "PUT",
          headers: ghHeaders,
          body: JSON.stringify(commitBody),
        });
        if (!resp.ok) {
          const err = await resp.json();
          throw new Error(err.message || "Failed to commit");
        }
        result = await resp.json();
        break;
      }

      case "create_repo": {
        const { name, description, is_private } = params;
        if (!name || !isValidGitHubSegment(name)) {
          return errorResponse("Valid repository name is required for create_repo", 400, req);
        }

        // Check if creating under an org or user
        // Try org first, fallback to user
        let createUrl = `${GITHUB_API}/user/repos`;
        const createBody: any = {
          name,
          description: description || "",
          private: is_private !== false,
          auto_init: true, // Creates with README so repo isn't empty
        };

        // If owner looks like an org (not the authenticated user), use org endpoint
        if (resolvedOwner && resolvedOwner !== "user") {
          // Check if owner is an org
          const orgCheck = await fetch(`${GITHUB_API}/orgs/${resolvedOwner}`, { headers: ghHeaders });
          if (orgCheck.ok) {
            createUrl = `${GITHUB_API}/orgs/${resolvedOwner}/repos`;
          } else {
            // It's a user account, use user/repos
            createBody.name = name;
          }
        }

        const resp = await fetch(createUrl, {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify(createBody),
        });
        if (!resp.ok) {
          const err = await resp.json();
          throw new Error(err.message || "Failed to create repository");
        }
        const repoData = await resp.json();
        result = {
          full_name: repoData.full_name,
          html_url: repoData.html_url,
          clone_url: repoData.clone_url,
          default_branch: repoData.default_branch,
          owner: repoData.owner?.login,
          name: repoData.name,
        };
        break;
      }

      default:
        throw new Error(`Unknown action: ${action}`);
    }

    return jsonResponse({ success: true, data: result }, 200, req);
  } catch (error: any) {
    console.error("GitHub proxy error:", error);
    return jsonResponse({ success: false, error: error.message }, 400, req);
  }
});
