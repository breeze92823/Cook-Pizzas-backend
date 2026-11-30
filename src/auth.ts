import { API_URL, GAME_SLUG, VERIFY_TIMEOUT_MS } from "./constants.js";

// Server-side Bloxity identity (docs.bloxity.io "Server-side identity verification"): the client
// sends Legion.SDK.auth.getToken() in the join options, and only the API's answer decides who the
// player is. A missing token, a 401 or an unreachable API makes the player a guest; a client-sent
// id is never trusted.

export interface VerifiedUser {
  id: string; // permanent Bloxity account id (user._id)
  username: string;
  displayName: string;
  pfp: string;
  outfitKey: string;
}

type Verifier = (token: string) => Promise<VerifiedUser | null>;

async function verifyWithApi(token: string): Promise<VerifiedUser | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), VERIFY_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}/v1/auth/game-token/verify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ gameSlug: GAME_SLUG }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { valid?: boolean; user?: Record<string, unknown> };
    const u = body?.user;
    if (!body?.valid || !u || typeof u._id !== "string" || !u._id) return null;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    return { id: u._id, username: str(u.username), displayName: str(u.displayName), pfp: str(u.pfp), outfitKey: str(u.outfitKey) };
  } catch (err) {
    console.warn("[auth] token verification failed", (err as Error)?.message ?? err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let verifier: Verifier = verifyWithApi;

export function verifyToken(token: unknown): Promise<VerifiedUser | null> {
  if (typeof token !== "string" || token.length < 8 || token.length > 4096) return Promise.resolve(null);
  return verifier(token);
}

// Tests swap in a fake API.
export function setVerifierForTest(fn: Verifier | null) {
  verifier = fn ?? verifyWithApi;
}
