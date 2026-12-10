/**
 * AES-256-GCM Secret Encryption Helper — Phase 5B
 *
 * Pure Web Crypto API module (works identically in Deno Edge Functions and Node/Vitest).
 * Envelope format: `enc:v1:<base64url_12byte_iv>:<base64url_ciphertext_with_gcm_tag>`
 *
 * Backward-compatibility guarantees:
 *  - `encryptSecret`: if `TOKEN_ENCRYPTION_KEY` is configured (or passed explicitly),
 *    encrypts with a fresh cryptographic 96-bit IV per call. If no key is set yet,
 *    logs a one-time warning and returns plaintext so existing deployments do not break.
 *  - `decryptSecret`: if the stored value starts with `enc:v1:`, decrypts with AES-256-GCM
 *    (throwing on missing key or tampered ciphertext/tag). Legacy plaintext rows without
 *    the `enc:v1:` prefix pass through transparently until rotated via `encrypt_existing`.
 */

const ENVELOPE_PREFIX = "enc:v1:";
const IV_LENGTH_BYTES = 12;

let warnedMissingKey = false;

function readEnvKey(): string | null {
  try {
    const denoEnv = (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } })
      .Deno?.env;
    if (denoEnv?.get) {
      const val = denoEnv.get("TOKEN_ENCRYPTION_KEY")?.trim();
      if (val) return val;
    }
  } catch {
    // ignore in non-Deno runtimes
  }
  try {
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env;
    if (procEnv?.TOKEN_ENCRYPTION_KEY?.trim()) {
      return procEnv.TOKEN_ENCRYPTION_KEY.trim();
    }
  } catch {
    // ignore
  }
  return null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(rawKeyMaterial: string, usages: KeyUsage[]): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(rawKeyMaterial));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM", length: 256 }, false, usages);
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(ENVELOPE_PREFIX);
}

export async function encryptSecret(
  plaintext: string,
  explicitKey?: string
): Promise<string> {
  if (!plaintext) return plaintext;
  if (isEncryptedSecret(plaintext)) return plaintext;

  const keyMaterial = explicitKey?.trim() || readEnvKey();
  if (!keyMaterial) {
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      console.warn(
        "[token-crypto] TOKEN_ENCRYPTION_KEY not set — storing token without AES-256-GCM envelope. Configure TOKEN_ENCRYPTION_KEY in Secrets to enable encryption at rest."
      );
    }
    return plaintext;
  }

  const key = await deriveAesKey(keyMaterial, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  const cipherBytes = new Uint8Array(cipherBuffer);

  return `${ENVELOPE_PREFIX}${bytesToBase64Url(iv)}:${bytesToBase64Url(cipherBytes)}`;
}

export async function decryptSecret(
  stored: string | null | undefined,
  explicitKey?: string
): Promise<string | null> {
  if (!stored) return null;
  if (!isEncryptedSecret(stored)) {
    // Legacy plaintext token (backward-compatible read until rotated)
    return stored;
  }

  const keyMaterial = explicitKey?.trim() || readEnvKey();
  if (!keyMaterial) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY is required to decrypt encrypted git_connections tokens."
    );
  }

  const payload = stored.slice(ENVELOPE_PREFIX.length);
  const parts = payload.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Malformed encrypted token envelope.");
  }

  const iv = base64UrlToBytes(parts[0]);
  const cipherBytes = base64UrlToBytes(parts[1]);
  if (iv.length !== IV_LENGTH_BYTES || cipherBytes.length < 16) {
    throw new Error("Invalid encrypted token IV or ciphertext length.");
  }

  const key = await deriveAesKey(keyMaterial, ["decrypt"]);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as unknown as BufferSource },
    key,
    cipherBytes as unknown as BufferSource
  );
  return new TextDecoder().decode(plainBuffer);
}
