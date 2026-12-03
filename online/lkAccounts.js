/**
 * Optional bridge to the shared Liquid Kourage account.
 * Lingo stores scrypt hashes as "salt:hash". The shared service stores "scrypt:salt:hash".
 * When LK_ACCOUNTS_URL, LK_ACCOUNTS_SERVICE_KEY, or LK_JWT_SECRET is missing, this does nothing.
 */

const crypto = require("crypto");

const COOKIE_NAME = "lk_player";

function currentEnv() {
  return {
    url: String(process.env.LK_ACCOUNTS_URL || "").trim().replace(/\/$/, ""),
    serviceKey: String(process.env.LK_ACCOUNTS_SERVICE_KEY || "").trim(),
    jwtSecret: String(process.env.LK_JWT_SECRET || "").trim(),
    cookieDomain: String(process.env.LK_COOKIE_DOMAIN || "").trim(),
  };
}

function isEnabled(source) {
  const env = source || currentEnv();
  return Boolean(env.url && env.serviceKey && env.jwtSecret);
}

function toSharedHash(stored) {
  const value = String(stored || "");
  if (/^scrypt:[0-9a-f]+:[0-9a-f]+$/i.test(value)) return value;
  if (/^[0-9a-f]+:[0-9a-f]+$/i.test(value)) return `scrypt:${value}`;
  return "";
}

function toLingoHash(stored) {
  const shared = toSharedHash(stored);
  return shared ? shared.slice("scrypt:".length) : "";
}

function hashesMatch(localHash, remoteHash) {
  const left = toSharedHash(localHash);
  const right = toSharedHash(remoteHash);
  if (!left || !right || left.length !== right.length) return false;
  return crypto.timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function interpretUpsert(body) {
  if (!body || body.conflict || !body.exchangeCode || !body.user || !body.user.id) return null;
  return {
    exchangeCode: String(body.exchangeCode),
    accountId: String(body.user.id),
  };
}

function planLink({ localByLkId, localByEmail, remote }) {
  if (!remote || !remote.id || !remote.email || !remote.passwordHash) return { action: "refuse" };
  if (localByLkId && localByLkId.id != null) return { action: "use", playerId: localByLkId.id };
  if (localByEmail && localByEmail.id != null) {
    if (hashesMatch(localByEmail.password_hash, remote.passwordHash)) {
      return { action: "link", playerId: localByEmail.id, lkAccountId: String(remote.id) };
    }
    return { action: "refuse" };
  }
  return {
    action: "create",
    email: remote.email,
    passwordHash: remote.passwordHash,
    displayName: remote.displayName,
    lkAccountId: String(remote.id),
  };
}

function readLkCookie(req) {
  if (!req) return "";
  if (req.cookies && typeof req.cookies[COOKIE_NAME] === "string" && req.cookies[COOKIE_NAME]) {
    return req.cookies[COOKIE_NAME];
  }
  const header = req.headers && req.headers.cookie;
  if (!header || typeof header !== "string") return "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    if (part.slice(0, i).trim() !== COOKIE_NAME) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

function identityIdFromToken(token, secret) {
  if (!token || !secret) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest("base64url");
  const left = Buffer.from(parts[2]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!payload || payload.typ !== "lk-player" || typeof payload.sub !== "string") return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

function shortName(value) {
  const name = String(value || "").trim();
  return name ? name.slice(0, 40) : "";
}

async function serviceFetch(path, options) {
  const env = currentEnv();
  const response = await fetch(`${env.url}${path}`, {
    ...options,
    headers: {
      "X-LK-Service-Key": env.serviceKey,
      ...(options && options.body ? { "Content-Type": "application/json" } : {}),
      ...(options && options.headers),
    },
    signal: AbortSignal.timeout(4000),
  });
  return response;
}

async function publishFromLingoUser(user, { attach, password } = {}) {
  if (!isEnabled() || !user || !user.email || !user.password_hash || user.id == null) return null;
  const passwordHash = toSharedHash(user.password_hash);
  if (!passwordHash) return null;
  const response = await serviceFetch("/v1/internal/upsert", {
    method: "POST",
    body: JSON.stringify({
      email: user.email,
      passwordHash,
      displayName: shortName(user.profile_display_name || user.username),
      ...(typeof password === "string" && password ? { password } : {}),
    }),
  });
  if (!response.ok) return null;
  const parsed = interpretUpsert(await response.json());
  if (!parsed) return null;
  if (typeof attach === "function") await attach(user.id, parsed.accountId);
  return { accountsUrl: currentEnv().url, exchangeCode: parsed.exchangeCode, accountId: parsed.accountId };
}

async function pushPassword(user) {
  if (!isEnabled() || !user || !user.password_hash) return;
  const passwordHash = toSharedHash(user.password_hash);
  if (!passwordHash) return;
  if (user.lk_account_id) {
    await serviceFetch("/v1/internal/password", {
      method: "POST",
      body: JSON.stringify({ id: user.lk_account_id, passwordHash }),
    });
    return;
  }
  await publishFromLingoUser(user);
}

async function pushProfile(user) {
  if (!isEnabled() || !user || !user.lk_account_id) return;
  await serviceFetch("/v1/internal/profile", {
    method: "PATCH",
    body: JSON.stringify({
      id: user.lk_account_id,
      displayName: shortName(user.profile_display_name || user.username),
    }),
  });
}

async function fetchIdentity(id) {
  const response = await serviceFetch(`/v1/internal/identities/${encodeURIComponent(id)}`);
  if (!response.ok) return null;
  return response.json();
}

function clearSharedCookie(res) {
  if (!isEnabled() || !res || typeof res.append !== "function") return;
  const env = currentEnv();
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const domain = env.cookieDomain ? `; Domain=${env.cookieDomain}` : "";
  res.append("Set-Cookie", `lk_player=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}${domain}`);
}

module.exports = {
  isEnabled,
  toSharedHash,
  toLingoHash,
  hashesMatch,
  interpretUpsert,
  planLink,
  readLkCookie,
  identityIdFromToken,
  publishFromLingoUser,
  pushPassword,
  pushProfile,
  fetchIdentity,
  clearSharedCookie,
};
