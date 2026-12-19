const crypto = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { Pool } = require("pg");
const { countAvailableWords, countWords, isFiveLetterWord, isLegalWord, normalizeWordInput, normalizeWordList, pickRandomWords, seedWordsTable } = require("./words");
const {
  DEFAULT_EVENT_CODE,
  displayJoinCode,
  formatEventCode,
  joinPlayUrl,
  loadEventCodeBlocklist,
  normalizeEventCodeInput,
  pickRandomEventCode,
  validateEventCode,
} = require("./event-codes");
const {
  REHEARSAL_BOT_COUNT,
  clearRehearsalBots,
  getRehearsalStatus,
  seedRehearsalBots,
  submitRehearsalBotGuesses,
} = require("./rehearsal-bots");
const {
  generateCallSheet,
  createGameId,
  callsMade,
  calledNumbersFromSheet,
  hasBingoLine,
  generateBingoCard,
  evaluateBingoClaim,
  bingoAchievedWithinBudget,
} = require("./bingo-logic");
const playerAccounts = require("./player-accounts");
const showRecap = require("./show-recap");
const shotCall = require("./shot-calls");
const lkAccounts = require("./lkAccounts");
require("dotenv").config();

const QRCode = require("qrcode");

function resolveDatabaseUrl() {
  const direct = [
    process.env.DATABASE_URL,
    process.env.DATABASE_PRIVATE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRESQL_URL,
  ]
    .map((value) => String(value || "").trim())
    .find(Boolean);
  if (direct) {
    return direct;
  }

  const user = process.env.PGUSER || process.env.POSTGRES_USER;
  const password = process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD;
  const host = process.env.PGHOST || process.env.POSTGRES_HOST;
  const port = process.env.PGPORT || process.env.POSTGRES_PORT || "5432";
  const database = process.env.PGDATABASE || process.env.POSTGRES_DB;
  if (user && password && host && database) {
    return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
  }

  return "";
}

const app = express();
app.set("trust proxy", 1);
const port = Number(process.env.PORT || 3000);
const adminKey = String(process.env.LINGO_ADMIN_KEY || "").trim();
const databaseUrl = resolveDatabaseUrl();
const defaultChampion = String(process.env.LINGO_CHAMPION || "").trim();
const LINGO_AMBASSADOR_ALIASES = new Set(
  String(process.env.LINGO_AMBASSADOR || "jeewee")
    .split(",")
    .map((alias) => alias.trim().toLowerCase())
    .filter(Boolean),
);
const LINGO_VILLAIN_ALIASES = new Set(
  String(process.env.LINGO_VILLAIN || "brokenbuzzer,broken_buzzer,broken buzzer")
    .split(",")
    .map((alias) => alias.trim().toLowerCase())
    .filter(Boolean),
);
const DEFAULT_PLAY_SITE_URL = "https://lingo.liquidkourage.com";

if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL is required. On Railway, open your web service → Variables → add a reference to the Postgres plugin's DATABASE_URL (or DATABASE_PRIVATE_URL).",
  );
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: databaseUrl.includes("localhost") ? false : { rejectUnauthorized: false },
});

const eventContext = new AsyncLocalStorage();

function normalizeEventCode(value) {
  return formatEventCode(value);
}

function currentEventCode() {
  return eventContext.getStore()?.eventCode || DEFAULT_EVENT_CODE;
}

function runWithEventCode(eventCode, fn) {
  return eventContext.run({ eventCode: normalizeEventCode(eventCode) }, fn);
}

function resolveEventCodeFromRequest(req) {
  return normalizeEventCode(
    req.get("x-lingo-event-code")
    || req.query.join
    || req.query.code
    || req.query.event
    || req.query.eventCode
    || req.body?.join
    || req.body?.code
    || req.body?.eventCode
    || req.body?.event,
  );
}

function attachEventContext(req, res, next) {
  try {
    runWithEventCode(resolveEventCodeFromRequest(req), next);
  } catch (error) {
    const creatingEvent = req.method === "POST"
      && String(req.path || "").includes("create-event");
    if (creatingEvent) {
      runWithEventCode(DEFAULT_EVENT_CODE, next);
      return;
    }
    res.status(400).json({ ok: false, error: error.message });
  }
}

async function createEventRow(eventCode, client = pool) {
  const code = await validateEventCode(client, eventCode, { allowDefault: false });
  const existing = await client.query(
    "select 1 from app_state where event_code = $1",
    [code],
  );
  if (existing.rowCount) {
    throw new Error("Event code already in use. Pick another.");
  }

  const sessionId = `session_${Date.now()}`;
  const idResult = await client.query("select coalesce(max(id), 0) + 1 as next_id from app_state");
  const nextId = Number(idResult.rows[0]?.next_id || 1);
  const result = await client.query(
    `insert into app_state (
       id,
       event_code,
       version,
       mode,
       phase,
       session_id,
       round_number,
       current_word,
       answer_revealed,
       ball_multiplier,
       balls_remaining,
       guess_window_seconds,
       results_window_seconds,
       host_note
     ) values ($1, $2, 1, 'lingo', 'idle', $3, 0, '', false, 1, 0, $4, $5, '')
     returning *`,
    [nextId, code, sessionId, DEFAULT_GUESS_WINDOW_SECONDS, DEFAULT_RESULTS_WINDOW_SECONDS],
  );
  return result.rows[0];
}

const staticDir = path.join(__dirname, "public");
const schemaPath = path.join(__dirname, "db", "schema.sql");
const HOST_WORD_SUGGESTION_COUNT = 100;
const HOST_PLANNED_ROUNDS_DEFAULT = 8;
const HOST_PLANNED_ROUNDS_MIN = 1;
const HOST_PLANNED_ROUNDS_MAX = 20;
/** @deprecated Use planned rounds / word slots. Kept as alias for the default slot count. */
const HOST_WORD_QUEUE_MAX = HOST_PLANNED_ROUNDS_DEFAULT;
const HOST_BROADCAST_MAX_LENGTH = 200;
const PROFILE_DISPLAY_NAME_MAX_LENGTH = 40;
const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const SCRAMBLE_WORD_LENGTH = 8;
const SCRAMBLE_ANSWERS = [
  "TYPEOING",
  "GAMEWORD",
  "SHOWTIME",
  "LIQUIDKO",
  "WORDPLAY",
  "BALLPARK",
  "GUESSTWO",
  "FINALEON",
];
const ALL_SUBMITTED_GRACE_SECONDS = 10;
const MAX_GUESS_HISTORY_WINDOWS = 12;
const ABANDONED_SESSION_IDLE_MS = 60 * 60 * 1000;
const MIN_GUESS_WINDOW_SECONDS = 30;
const DEFAULT_GUESS_WINDOW_SECONDS = 100;
const MIN_RESULTS_WINDOW_SECONDS = 15;
const DEFAULT_RESULTS_WINDOW_SECONDS = 20;
const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_LENGTH = 24;
const MIN_PASSWORD_LENGTH = 6;
const USERNAME_PATTERN = /^[a-zA-Z0-9_]+$/;
let rehearsalAutoSubmitEnabled = false;
let appReady = false;
let shuttingDown = false;
let httpServer = null;
let timerTickHandle = null;
let rehearsalTickHandle = null;
const SHUTDOWN_FORCE_MS = 20000;
const liveClients = new Map();
const liveNotifyTimers = new Map();

function notifyLive(eventCode = currentEventCode()) {
  const clients = liveClients.get(eventCode);
  if (!clients || !clients.size) return;
  const payload = `data: ${JSON.stringify({ t: "u", at: Date.now() })}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch (_error) {
      clients.delete(res);
    }
  }
}

function queueLiveNotify(client = pool, eventCode = currentEventCode()) {
  if (client && client !== pool) {
    client.__liveDirty = true;
    if (liveNotifyTimers.has(eventCode)) return;
    liveNotifyTimers.set(
      eventCode,
      setTimeout(() => {
        liveNotifyTimers.delete(eventCode);
        notifyLive(eventCode);
      }, 40),
    );
    return;
  }
  notifyLive(eventCode);
}

function flushLiveNotify(client = pool, eventCode = currentEventCode()) {
  if (client && client !== pool) {
    client.__liveDirty = false;
  }
  const pending = liveNotifyTimers.get(eventCode);
  if (pending) {
    clearTimeout(pending);
    liveNotifyTimers.delete(eventCode);
  }
  notifyLive(eventCode);
}

function closeLiveClients() {
  for (const clients of liveClients.values()) {
    for (const res of clients) {
      try {
        res.end();
      } catch (_error) {
        // Client already gone.
      }
    }
  }
  liveClients.clear();
}

function rehearsalDeps() {
  return {
    listPlayers,
    normalizeDisplayName,
    normalizePlayerKey,
    isLegalWord,
    maybeAutoRevealIfAllSubmitted,
    getState,
  };
}

async function runRehearsalBotSubmissions(client = pool) {
  const db = client === pool ? await pool.connect() : client;
  const releaseAfter = client === pool;
  try {
    await db.query("begin");
    const state = await getState(db);
    const result = await submitRehearsalBotGuesses({
      ...rehearsalDeps(),
      state,
      client: db,
    });
    await db.query("commit");
    if (result && (result.submitted > 0 || result.autoRevealTriggered)) {
      flushLiveNotify(db);
    }
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    if (releaseAfter) db.release();
  }
}

app.use(express.json());

app.use((req, res, next) => {
  if (req.method !== "GET") {
    next();
    return;
  }
  const htmlPaths = new Set(["/", "/host", "/display", "/rehearsal"]);
  if (htmlPaths.has(req.path) || req.path.endsWith(".html")) {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
  }
  next();
});

app.use(express.static(staticDir));

function nowIso() {
  return new Date().toISOString();
}

function normalizedPlayerCardLayout(_value) {
  return "portrait";
}

function windowOpenedAtIso() {
  // Keep millisecond precision so host/player/display deadlines match the
  // server advance clock instead of drifting up to ~1s from second flooring.
  return nowIso();
}

function phaseEndsAtIsoForState(row) {
  if (!row || Boolean(row.timer_paused)) return null;
  const phase = String(row.phase || "idle");
  if (phase === "guessing") {
    if (!row.guess_window_opened_at) return null;
    const openedMs = new Date(row.guess_window_opened_at).getTime();
    const totalSec = Number(row.guess_window_seconds || 0);
    if (Number.isNaN(openedMs) || !totalSec) return null;
    let endMs = openedMs + totalSec * 1000;
    if (row.all_players_submitted_at) {
      const graceStartMs = new Date(row.all_players_submitted_at).getTime();
      if (!Number.isNaN(graceStartMs)) {
        endMs = Math.min(endMs, graceStartMs + ALL_SUBMITTED_GRACE_SECONDS * 1000);
      }
    }
    return new Date(endMs).toISOString();
  }
  if (phase === "results") {
    if (!row.results_window_opened_at) return null;
    const openedMs = new Date(row.results_window_opened_at).getTime();
    const totalSec = Number(row.results_window_seconds || 0);
    if (Number.isNaN(openedMs) || !totalSec) return null;
    return new Date(openedMs + totalSec * 1000).toISOString();
  }
  return null;
}

function normalizeDisplayName(displayName) {
  return String(displayName || "").trim();
}

function normalizePlayerKey(displayName) {
  return normalizeDisplayName(displayName).replace(/[^a-zA-Z0-9]/g, "_").toLowerCase() || "player";
}

function normalizeUsername(username) {
  return String(username || "").trim();
}

function normalizedUsernameKey(username) {
  return normalizeUsername(username).toLowerCase();
}

function validateUsername(username) {
  const value = normalizeUsername(username);
  if (value.length < MIN_USERNAME_LENGTH || value.length > MAX_USERNAME_LENGTH) {
    throw new Error(`Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters.`);
  }
  if (!USERNAME_PATTERN.test(value)) {
    throw new Error("Username may only use letters, numbers, and underscores.");
  }
  return value;
}

function validatePassword(password) {
  const value = String(password || "");
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  return value;
}

function validateProfileDisplayName(displayName) {
  const value = normalizeDisplayName(displayName);
  if (!value) {
    throw new Error("Display name is required.");
  }
  if (value.length > PROFILE_DISPLAY_NAME_MAX_LENGTH) {
    throw new Error(`Display name must be ${PROFILE_DISPLAY_NAME_MAX_LENGTH} characters or fewer.`);
  }
  return value;
}

function userProfileDisplayName(user) {
  const profile = normalizeDisplayName(user?.profile_display_name);
  if (profile) return profile;
  return normalizeDisplayName(user?.username);
}

function serializeUserPublic(user) {
  return {
    username: user.username,
    authToken: user.auth_token,
    profileDisplayName: userProfileDisplayName(user),
    email: String(user.email || "").trim(),
    emailVerified: Boolean(user.email_verified),
  };
}

function pickScrambleWord() {
  const index = Math.floor(Math.random() * SCRAMBLE_ANSWERS.length);
  return SCRAMBLE_ANSWERS[index] || "TYPEOING";
}

function buildLeaderboardEntries(players) {
  return (Array.isArray(players) ? players : [])
    .map((player) => ({
      displayName: player.displayName,
      balls: Number(player.balls || 0),
      isChampion: Boolean(player.isChampion),
      isAmbassador: isAmbassadorPlayer(player.displayName),
      isVillain: isVillainPlayer(player.displayName),
      isSolved: Boolean(player.isSolved),
    }))
    .sort((left, right) => {
      if (right.balls !== left.balls) return right.balls - left.balls;
      return String(left.displayName).localeCompare(String(right.displayName));
    });
}

function buildUnsubmittedPlayerNames(state, players) {
  const phase = String(state.phase || "idle");
  if (phase !== "guessing" && phase !== "results") {
    return [];
  }
  const round = Number(state.round_number || 0);
  return (Array.isArray(players) ? players : [])
    .filter((player) => {
      if (player.solvedCurrentWord || player.isSolved) return false;
      if (Number(player.roundNumber) !== round) return true;
      return !player.hasSubmitted;
    })
    .map((player) => player.displayName)
    .filter(Boolean);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  const [salt, expectedHex] = String(storedHash || "").split(":");
  if (!salt || !expectedHex) return false;
  const actualHex = crypto.scryptSync(String(password), salt, 64).toString("hex");
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function newAuthToken() {
  return crypto.randomUUID();
}

async function getUserByAuthToken(authToken, client = pool) {
  const token = normalizePlayerToken(authToken);
  if (!token) return null;
  const result = await client.query(
    `select *
     from users
     where auth_token = $1`,
    [token],
  );
  return result.rows[0] || null;
}

async function findUserByLogin(identifier, client = pool) {
  const raw = String(identifier || "").trim();
  if (!raw) return null;
  if (raw.includes("@")) {
    const email = playerAccounts.normalizeEmail(raw);
    if (!playerAccounts.isValidEmail(email)) return null;
    const result = await client.query(
      `select * from users where lower(email) = $1`,
      [email],
    );
    return result.rows[0] || null;
  }
  if (raw.length < MIN_USERNAME_LENGTH || raw.length > MAX_USERNAME_LENGTH) return null;
  if (!USERNAME_PATTERN.test(raw)) return null;
  const result = await client.query(
    `select * from users where normalized_username = $1`,
    [normalizedUsernameKey(raw)],
  );
  return result.rows[0] || null;
}

async function allocateUsernameForEmail(email, client) {
  const local = email.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "");
  let base = local.slice(0, 16);
  if (base.length < MIN_USERNAME_LENGTH) {
    base = `p${base}`.padEnd(MIN_USERNAME_LENGTH, "x").slice(0, MAX_USERNAME_LENGTH);
  }
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = attempt === 0
      ? base
      : `${base.slice(0, 12)}${crypto.randomBytes(2).toString("hex")}`.slice(0, MAX_USERNAME_LENGTH);
    const existing = await client.query(
      `select id from users where normalized_username = $1`,
      [candidate.toLowerCase()],
    );
    if (!existing.rows.length) {
      return candidate;
    }
  }
  throw new Error("Could not create that account. Try again.");
}

function displayNameFromEmail(email) {
  const local = email.split("@")[0].replace(/[._+-]+/g, " ").trim();
  return local.slice(0, PROFILE_DISPLAY_NAME_MAX_LENGTH) || "Player";
}

async function getPlayerByUserId(sessionId, userId, client = pool) {
  const result = await client.query(
    `select *
     from players
     where session_id = $1
       and user_id = $2`,
    [sessionId, userId],
  );
  return result.rows[0] || null;
}

async function createUserAccount(username, password, client = pool) {
  const normalized = validateUsername(username);
  const normalizedKey = normalizedUsernameKey(normalized);
  validatePassword(password);
  const existing = await client.query(
    `select id from users where normalized_username = $1`,
    [normalizedKey],
  );
  if (existing.rows.length) {
    throw new Error("That username is already taken.");
  }
  const authToken = newAuthToken();
  const result = await client.query(
    `insert into users (username, normalized_username, password_hash, auth_token, profile_display_name, updated_at)
     values ($1, $2, $3, $4, $1, now())
     returning *`,
    [normalized, normalizedKey, hashPassword(password), authToken],
  );
  return result.rows[0];
}

async function createEmailAccount({ email, password, displayName }, client = pool) {
  const normalizedEmail = playerAccounts.normalizeEmail(email);
  if (!playerAccounts.isValidEmail(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }
  validatePassword(password);
  const profileName = displayName
    ? validateProfileDisplayName(displayName)
    : validateProfileDisplayName(displayNameFromEmail(normalizedEmail));
  const taken = await client.query(
    `select id from users where lower(email) = $1 and email <> ''`,
    [normalizedEmail],
  );
  if (taken.rows.length) {
    throw new Error("An account with this email already exists.");
  }
  const username = await allocateUsernameForEmail(normalizedEmail, client);
  const authToken = newAuthToken();
  const result = await client.query(
    `insert into users (
       username, normalized_username, password_hash, auth_token,
       profile_display_name, email, updated_at
     )
     values ($1, $2, $3, $4, $5, $6, now())
     returning *`,
    [
      username,
      username.toLowerCase(),
      hashPassword(password),
      authToken,
      profileName,
      normalizedEmail,
    ],
  );
  return result.rows[0];
}

async function loginUserAccount(identifier, password, client = pool) {
  const raw = String(identifier || "").trim();
  if (!raw) {
    throw new Error("Email and password are required.");
  }
  validatePassword(password);
  let user = await findUserByLogin(raw, client);
  if (!user && raw.includes("@")) {
    const decision = await lkAccounts.evaluateLogin({
      email: raw,
      password,
      localOk: false,
      hasLocal: false,
      lkAccountId: null,
    });
    if (decision.action === "create") {
      return createUserFromSharedIdentity({
        email: decision.identity.email,
        passwordHash: decision.identity.passwordHash,
        displayName: decision.identity.displayName,
        lkAccountId: decision.identity.id,
      }, client);
    }
    throw new Error(decision.message || "Invalid email or password.");
  }
  if (!user) {
    throw new Error("Invalid email or password.");
  }
  const localOk = verifyPassword(password, user.password_hash);
  const decision = await lkAccounts.evaluateLogin({
    email: user.email,
    password,
    localOk,
    hasLocal: true,
    lkAccountId: user.lk_account_id,
  });
  if (decision.action === "reject" || decision.action === "stale") {
    throw new Error(decision.message || "Invalid email or password.");
  }
  if (decision.action === "shared" && decision.identity) {
    const lingoHash = lkAccounts.toLingoHash(decision.identity.passwordHash);
    if (lingoHash) {
      await client.query(
        `update users
         set password_hash = $1,
             lk_account_id = $2,
             updated_at = now()
         where id = $3`,
        [lingoHash, decision.identity.id, user.id],
      );
    }
  }
  const authToken = newAuthToken();
  const result = await client.query(
    `update users
     set auth_token = $1,
         updated_at = now()
     where id = $2
     returning *`,
    [authToken, user.id],
  );
  return result.rows[0];
}

async function findUserByLkAccountId(lkAccountId, client = pool) {
  if (!lkAccountId) return null;
  const result = await client.query(
    `select * from users where lk_account_id = $1`,
    [lkAccountId],
  );
  return result.rows[0] || null;
}

async function attachLkAccountId(userId, lkAccountId, client = pool) {
  if (userId == null || !lkAccountId) return;
  await client.query(
    `update users
     set lk_account_id = $2,
         updated_at = now()
     where id = $1
       and (lk_account_id is null or lk_account_id = $2)`,
    [userId, lkAccountId],
  );
}

async function issueAuthToken(userId, client = pool) {
  const authToken = newAuthToken();
  const result = await client.query(
    `update users
     set auth_token = $1,
         updated_at = now()
     where id = $2
     returning *`,
    [authToken, userId],
  );
  return result.rows[0] || null;
}

async function createUserFromSharedIdentity({ email, passwordHash, displayName, lkAccountId }, client = pool) {
  const normalizedEmail = playerAccounts.normalizeEmail(email);
  if (!playerAccounts.isValidEmail(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }
  const lingoHash = lkAccounts.toLingoHash(passwordHash);
  if (!lingoHash) throw new Error("Shared account could not be linked.");
  let profileName;
  try {
    profileName = validateProfileDisplayName(displayName || displayNameFromEmail(normalizedEmail));
  } catch {
    profileName = validateProfileDisplayName(displayNameFromEmail(normalizedEmail));
  }
  const existing = await client.query(
    `select * from users where lower(email) = $1 and email <> ''`,
    [normalizedEmail],
  );
  if (existing.rows[0]) {
    if (!lkAccounts.hashesMatch(existing.rows[0].password_hash, passwordHash)) {
      throw new Error("Shared account could not be linked.");
    }
    await attachLkAccountId(existing.rows[0].id, lkAccountId, client);
    return issueAuthToken(existing.rows[0].id, client);
  }
  const username = await allocateUsernameForEmail(normalizedEmail, client);
  const authToken = newAuthToken();
  const result = await client.query(
    `insert into users (
       username, normalized_username, password_hash, auth_token,
       profile_display_name, email, lk_account_id, updated_at
     )
     values ($1, $2, $3, $4, $5, $6, $7, now())
     returning *`,
    [
      username,
      username.toLowerCase(),
      lingoHash,
      authToken,
      profileName,
      normalizedEmail,
      lkAccountId,
    ],
  );
  return result.rows[0];
}

async function adoptSharedAccount(req) {
  if (!lkAccounts.isEnabled()) return null;
  const identityId = lkAccounts.identityIdFromToken(
    lkAccounts.readLkCookie(req),
    process.env.LK_JWT_SECRET,
  );
  if (!identityId) return null;
  let remote = null;
  try {
    remote = await lkAccounts.fetchIdentity(identityId);
  } catch (error) {
    console.error("lk adopt:", error && error.message ? error.message : error);
    return null;
  }
  const localByLkId = await findUserByLkAccountId(identityId);
  const localByEmail = localByLkId ? null : await findUserByLogin(remote && remote.email);
  const plan = lkAccounts.planLink({ localByLkId, localByEmail, remote });
  if (plan.action === "refuse") return null;
  if (plan.action === "use") return issueAuthToken(plan.playerId);
  if (plan.action === "link") {
    await attachLkAccountId(plan.playerId, plan.lkAccountId);
    return issueAuthToken(plan.playerId);
  }
  if (plan.action === "create") return createUserFromSharedIdentity(plan);
  return null;
}

async function publishLingoLogin(user, password) {
  try {
    return await lkAccounts.publishFromLingoUser(user, {
      password,
      attach: (userId, accountId) => attachLkAccountId(userId, accountId),
    });
  } catch (error) {
    console.error("lk login:", error && error.message ? error.message : error);
    return null;
  }
}

function sharedLoginPayload(linked) {
  if (!linked) return {};
  return { lkAccountsUrl: linked.accountsUrl, lkExchange: linked.exchangeCode };
}

async function publicAccountResponse(user, client = pool) {
  const career = await playerAccounts.loadCareer(client, user.id);
  return {
    user: serializeUserPublic(user),
    ...career,
    ...(lkAccounts.isEnabled() ? { lkBridge: true } : {}),
  };
}

async function assignSeatClientId(sessionId, playerId, clientId, client) {
  const cid = playerAccounts.normalizeClientId(clientId);
  if (!cid) return;
  await client.query(
    `update players
     set client_id = null,
         updated_at = now()
     where session_id = $1
       and client_id = $2
       and id <> $3`,
    [sessionId, cid, playerId],
  );
  await client.query(
    `update players
     set client_id = $1,
         updated_at = now()
     where id = $2`,
    [cid, playerId],
  );
}

async function getPlayerByClientId(sessionId, clientId, client = pool) {
  const cid = playerAccounts.normalizeClientId(clientId);
  if (!cid) return null;
  const result = await client.query(
    `select *
     from players
     where session_id = $1
       and client_id = $2`,
    [sessionId, cid],
  );
  return result.rows[0] || null;
}

async function logoutUserAccount(authToken, client = pool) {
  await client.query(
    `update users
     set auth_token = null,
         updated_at = now()
     where auth_token = $1`,
    [normalizePlayerToken(authToken)],
  );
}

async function upsertLobbyPlayerForUser(sessionId, user, client = pool, clientId = null) {
  const userId = Number(user.id);
  const displayName = userProfileDisplayName(user);
  const normalized = normalizePlayerKey(displayName);
  const cid = playerAccounts.normalizeClientId(clientId);

  const existingByUser = await getPlayerByUserId(sessionId, userId, client);
  if (existingByUser) {
    const revived = await client.query(
      `update players
       set away_at = null,
           updated_at = now()
       where id = $1
       returning *`,
      [existingByUser.id],
    );
    if (cid) {
      await client.query(
        `delete from players
         where session_id = $1
           and client_id = $2
           and user_id is null
           and id <> $3`,
        [sessionId, cid, existingByUser.id],
      );
    }
    await assignSeatClientId(sessionId, existingByUser.id, cid, client);
    await playerAccounts.recordShowJoin(client, userId, sessionId);
    return ensurePlayerToken(revived.rows[0], client);
  }

  if (cid) {
    const guestSeat = await getPlayerByClientId(sessionId, cid, client);
    if (guestSeat && !guestSeat.user_id) {
      const updated = await client.query(
        `update players
         set user_id = $1,
             away_at = null,
             updated_at = now()
         where id = $2
         returning *`,
        [userId, guestSeat.id],
      );
      await playerAccounts.recordShowJoin(client, userId, sessionId);
      return ensurePlayerToken(updated.rows[0], client);
    }
  }

  const conflict = await client.query(
    `select id
     from players
     where session_id = $1
       and normalized_display_name = $2
       and (user_id is null or user_id <> $3)`,
    [sessionId, normalized, userId],
  );
  if (conflict.rows.length) {
    throw new Error("That name is already taken in this session.");
  }

  const result = await client.query(
    `insert into players (
       session_id,
       display_name,
       normalized_display_name,
       player_token,
       user_id,
       client_id,
       updated_at
     )
     values ($1, $2, $3, $4, $5, $6, now())
     returning *`,
    [sessionId, displayName, normalized, newPlayerToken(), userId, cid],
  );
  await playerAccounts.recordShowJoin(client, userId, sessionId);
  return ensurePlayerToken(result.rows[0], client);
}

async function resolvePlayerForAuth(sessionId, authToken, client = pool) {
  const user = await getUserByAuthToken(authToken, client);
  if (!user) {
    throw new Error("Sign in to continue.");
  }
  const row = await getPlayerByUserId(sessionId, user.id, client);
  if (!row) {
    throw new Error("Join the game on this device first.");
  }
  return { user, row };
}

function getLingoResultPattern(targetWord, guess) {
  const target = normalizeWordInput(targetWord);
  const attempt = normalizeWordInput(guess);

  if (!isFiveLetterWord(target) || !isFiveLetterWord(attempt)) {
    return "";
  }
  if (target === attempt) {
    return "!!!!!";
  }

  const targetChars = target.split("");
  const guessChars = attempt.split("");
  const result = new Array(5).fill("/");

  for (let index = 0; index < 5; index += 1) {
    if (targetChars[index] === guessChars[index]) {
      result[index] = "!";
      targetChars[index] = null;
      guessChars[index] = null;
    }
  }

  for (let index = 0; index < 5; index += 1) {
    if (!guessChars[index]) {
      continue;
    }

    const matchIndex = targetChars.indexOf(guessChars[index]);
    if (matchIndex !== -1) {
      result[index] = "?";
      targetChars[matchIndex] = null;
    }
  }

  return result.join("");
}

function getEffectiveChampion(state) {
  const fromState = String(state.champion_display_name || "").trim();
  if (fromState) return fromState;
  return defaultChampion;
}

function isChampionPlayer(displayName, state) {
  const champion = getEffectiveChampion(state);
  if (!champion || !displayName) return false;
  const raw = String(displayName).trim().toLowerCase();
  const champ = String(champion).trim().toLowerCase();
  if (raw === champ) return true;
  return normalizePlayerKey(displayName) === normalizePlayerKey(champion);
}

function isAmbassadorPlayer(displayName) {
  const raw = String(displayName || "").trim().toLowerCase();
  if (!raw) return false;
  if (LINGO_AMBASSADOR_ALIASES.has(raw)) return true;
  return LINGO_AMBASSADOR_ALIASES.has(normalizePlayerKey(displayName));
}

function isVillainPlayer(displayName) {
  const raw = String(displayName || "").trim().toLowerCase();
  if (!raw) return false;
  if (LINGO_VILLAIN_ALIASES.has(raw)) return true;
  return LINGO_VILLAIN_ALIASES.has(normalizePlayerKey(displayName));
}

function uniqueStakesInOrder(stakes) {
  const seen = new Set();
  const result = [];
  for (const raw of stakes) {
    const stake = Number(raw);
    if (stake > 0 && !seen.has(stake)) {
      seen.add(stake);
      result.push(stake);
    }
  }
  return result;
}

function parseRoundBallStakesPreserveOrder(state) {
  const raw = state?.round_ball_stakes ?? state?.roundBallStakes ?? [];
  let stakes = [];
  if (Array.isArray(raw)) {
    stakes = raw
      .map((value) => {
        if (value && typeof value === "object") {
          return Number(value.stake ?? value.ballStake ?? 0);
        }
        return Number(value);
      })
      .filter((value) => value > 0);
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        stakes = parsed
          .map((value) => {
            if (value && typeof value === "object") {
              return Number(value.stake ?? value.ballStake ?? 0);
            }
            return Number(value);
          })
          .filter((value) => value > 0);
      }
    } catch (_error) {
      return [];
    }
  }
  return stakes;
}

function parseRoundBallStakes(state) {
  return uniqueStakesInOrder(parseRoundBallStakesPreserveOrder(state));
}

function parseRoundGuessWindows(state) {
  return parseRoundBallStakesPreserveOrder(state).map((stake, index) => ({
    seq: index + 1,
    stake,
  }));
}

function isGuessWindowClosed(windowSeq, state) {
  const current = Number(state.guess_window_seq || 0);
  const phase = String(state.phase || "idle");
  if (windowSeq < current) return true;
  if (windowSeq === current) {
    return phase === "results" || phase === "ended";
  }
  return false;
}

function parseWordListFromState(value) {
  if (Array.isArray(value)) return normalizeWordList(value);
  if (typeof value === "string") {
    try {
      return normalizeWordList(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

function clampPlannedRounds(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return HOST_PLANNED_ROUNDS_DEFAULT;
  return Math.min(HOST_PLANNED_ROUNDS_MAX, Math.max(HOST_PLANNED_ROUNDS_MIN, n));
}

function parseRawWordArray(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeWordInput(item));
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((item) => normalizeWordInput(item)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function slotWordOrEmpty(value) {
  const word = normalizeWordInput(value);
  return isFiveLetterWord(word) ? word : "";
}

function parseWordSlotsFromState(queueValue, plannedRounds, historyValue = []) {
  const planned = clampPlannedRounds(plannedRounds);
  const raw = parseRawWordArray(queueValue);
  const hasExplicitEmpties = raw.some((word) => word === "");
  const looksLegacyCompact = !hasExplicitEmpties
    && raw.length > 0
    && raw.length < planned
    && raw.every((word) => isFiveLetterWord(word));

  if (looksLegacyCompact) {
    const history = parseWordHistoryFromState(historyValue);
    const upcoming = normalizeWordList(raw).filter((word) => !history.includes(word));
    const merged = [...history, ...upcoming];
    return Array.from({ length: planned }, (_, index) => slotWordOrEmpty(merged[index] || ""));
  }

  return Array.from({ length: planned }, (_, index) => slotWordOrEmpty(raw[index] || ""));
}

function wordSlotsFromAppState(state = {}) {
  return parseWordSlotsFromState(
    state.host_word_queue ?? state.wordQueue,
    state.planned_rounds ?? state.plannedRounds,
    state.host_word_history ?? state.wordHistory,
  );
}

function filledWordSlots(slots) {
  return (Array.isArray(slots) ? slots : []).filter((word) => isFiveLetterWord(word));
}

/** Compact non-empty list — used where callers still expect a queue of filled words only. */
function parseWordQueueFromState(value, plannedRounds = HOST_PLANNED_ROUNDS_DEFAULT) {
  return filledWordSlots(parseWordSlotsFromState(value, plannedRounds));
}

function parseWordHistoryFromState(value) {
  return parseWordListFromState(value);
}

function nextWordSlotIndex(state) {
  const roundNumber = Number(state.round_number || state.roundNumber || 0);
  const phase = String(state.phase || "idle");
  if (roundNumber <= 0) return 0;
  if (phase === "ended") return roundNumber;
  return Math.max(0, roundNumber - 1);
}

function wordSlotLockReason(state, index) {
  const slots = wordSlotsFromAppState(state);
  if (index < 0 || index >= slots.length) {
    return "That round slot does not exist.";
  }
  const roundNumber = Number(state.round_number || state.roundNumber || 0);
  const phase = String(state.phase || "idle");
  const round = index + 1;
  if (roundNumber <= 0) return "";
  if (round < roundNumber) return "That round already played.";
  if (round === roundNumber && (phase === "guessing" || phase === "results")) {
    return "Cannot change the word during an active round.";
  }
  if (round === roundNumber && phase === "ended") {
    return "That round already played.";
  }
  return "";
}

async function listGlobalHostWordBans(client = pool) {
  const result = await client.query(
    `select word from host_word_bans order by word asc`,
  );
  return normalizeWordList(result.rows.map((row) => row.word));
}

async function addGlobalHostWordBan(word, client = pool) {
  const normalized = normalizeWordInput(word);
  if (!isFiveLetterWord(normalized)) {
    return;
  }
  await client.query(
    `insert into host_word_bans (word)
     values ($1)
     on conflict (word) do nothing`,
    [normalized],
  );
}

async function removeGlobalHostWordBan(word, client = pool) {
  const normalized = normalizeWordInput(word);
  if (!isFiveLetterWord(normalized)) {
    return;
  }
  await client.query(
    `delete from host_word_bans where word = $1`,
    [normalized],
  );
}

async function migrateEventExclusionsToGlobalBans(client = pool) {
  const result = await client.query(`select host_word_exclusions from app_state`);
  for (const row of result.rows) {
    for (const word of parseWordListFromState(row.host_word_exclusions)) {
      await addGlobalHostWordBan(word, client);
    }
  }
}

async function hostWordPoolExclusions(state, client = pool) {
  const globalBans = await listGlobalHostWordBans(client);
  const slots = wordSlotsFromAppState(state);
  return normalizeWordList([
    ...globalBans,
    ...parseWordListFromState(state.host_word_exclusions),
    ...parseWordHistoryFromState(state.host_word_history),
    ...filledWordSlots(slots),
  ]);
}

function buildWordQueueAdvancePatch(state) {
  const completed = normalizeWordInput(state.current_word || "");
  if (!completed) {
    return {};
  }

  const history = parseWordHistoryFromState(state.host_word_history);
  if (!history.includes(completed)) {
    history.push(completed);
  }

  const slots = wordSlotsFromAppState(state);
  const nextIndex = Number(state.round_number || 0);
  const nextWord = slotWordOrEmpty(slots[nextIndex] || "");

  return {
    host_word_history: history,
    current_word: nextWord,
  };
}

function endRoundPatch(state) {
  return endCurrentWordPatch();
}

function wordQueueAdvancePatchForStartRound(state) {
  if (state.phase !== "ended" || !state.answer_revealed) {
    return {};
  }
  return buildWordQueueAdvancePatch(state);
}

async function buildHostWordSuggestions(exclusions, count = HOST_WORD_SUGGESTION_COUNT, client = pool) {
  return pickRandomWords(client, count, exclusions);
}

async function resetHostWordPool(state = {}, client = pool) {
  const planned = clampPlannedRounds(state.planned_rounds);
  const exclusions = await hostWordPoolExclusions({
    ...state,
    host_word_queue: Array.from({ length: planned }, () => ""),
    host_word_history: [],
  }, client);
  const suggestions = await buildHostWordSuggestions(
    exclusions,
    HOST_WORD_SUGGESTION_COUNT,
    client,
  );
  return {
    host_word_suggestions: suggestions,
    host_word_queue: Array.from({ length: planned }, () => ""),
    host_word_history: [],
  };
}

async function ensureHostWordPool(state, client = pool) {
  const exclusions = await hostWordPoolExclusions(state, client);
  const exclusionSet = new Set(exclusions);
  const currentSuggestions = parseWordListFromState(state.host_word_suggestions);
  const filteredSuggestions = currentSuggestions.filter((word) => !exclusionSet.has(word));
  if (filteredSuggestions.length > 0) {
    if (filteredSuggestions.length !== currentSuggestions.length) {
      return updateState({
        host_word_suggestions: filteredSuggestions,
      }, client);
    }
    return state;
  }

  const nextSuggestions = await buildHostWordSuggestions(exclusions, HOST_WORD_SUGGESTION_COUNT, client);
  if (!nextSuggestions.length) return state;

  return updateState({
    host_word_suggestions: nextSuggestions,
  }, client);
}

async function enrichStateWithWordPool(state, client = pool) {
  const globalBans = await listGlobalHostWordBans(client);
  const exclusions = await hostWordPoolExclusions({
    host_word_exclusions: state.wordExclusions,
    host_word_history: state.wordHistory,
    host_word_queue: state.wordQueue,
  }, client);
  return {
    ...state,
    wordExclusions: globalBans,
    availableWordCount: await countAvailableWords(client, exclusions),
  };
}

function computeWindowRemainingSeconds(openedAt, windowSeconds) {
  const total = Number(windowSeconds || 0);
  if (!openedAt || !total) return null;
  const openedMs = new Date(openedAt).getTime();
  if (Number.isNaN(openedMs)) return null;
  const end = openedMs + total * 1000;
  const remaining = Math.max(0, Math.floor((end - Date.now()) / 1000));
  return Math.min(total, remaining);
}

function capTimerRemainingSeconds(remaining, windowSeconds) {
  const total = Number(windowSeconds || 0);
  const value = Math.max(0, Number(remaining || 0));
  if (!total) return value;
  return Math.min(total, value);
}

function configuredGuessWindowSeconds(stored) {
  const value = Number(stored || 0);
  if (Number.isFinite(value) && value >= 60) {
    return Math.floor(value);
  }
  return DEFAULT_GUESS_WINDOW_SECONDS;
}

function configuredResultsWindowSeconds(stored) {
  const value = Number(stored || 0);
  if (Number.isFinite(value) && value >= MIN_RESULTS_WINDOW_SECONDS) {
    return Math.floor(value);
  }
  return DEFAULT_RESULTS_WINDOW_SECONDS;
}

function normalizedGuessWindowSeconds(value, fallback = DEFAULT_GUESS_WINDOW_SECONDS) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed >= MIN_GUESS_WINDOW_SECONDS) {
    return Math.floor(parsed);
  }
  return configuredGuessWindowSeconds(fallback);
}

function normalizedResultsWindowSeconds(value, fallback = DEFAULT_RESULTS_WINDOW_SECONDS) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed >= MIN_RESULTS_WINDOW_SECONDS) {
    return Math.floor(parsed);
  }
  return configuredResultsWindowSeconds(fallback);
}

function windowOpenedAtForRemaining(windowSeconds, remainingSeconds) {
  const total = Number(windowSeconds || 0);
  const remaining = Math.max(0, Number(remainingSeconds || 0));
  if (!total) return windowOpenedAtIso();
  const elapsed = Math.max(0, total - remaining);
  return new Date(Date.now() - elapsed * 1000).toISOString();
}

function timerRemainingForState(row) {
  if (!row) return { guessWindowRemainingSeconds: null, resultsWindowRemainingSeconds: null };
  const phase = String(row.phase || "idle");
  const timerPaused = Boolean(row.timer_paused);

  if (timerPaused && row.timer_paused_remaining_seconds != null) {
    const frozen = capTimerRemainingSeconds(
      row.timer_paused_remaining_seconds,
      phase === "guessing" ? row.guess_window_seconds : row.results_window_seconds,
    );
    return {
      guessWindowRemainingSeconds: phase === "guessing" ? frozen : null,
      resultsWindowRemainingSeconds: phase === "results" ? frozen : null,
    };
  }

  return {
    guessWindowRemainingSeconds: phase === "guessing"
      ? effectiveGuessWindowRemaining(row)
      : null,
    resultsWindowRemainingSeconds: phase === "results"
      ? computeWindowRemainingSeconds(row.results_window_opened_at, row.results_window_seconds)
      : null,
  };
}

function windowExpired(openedAt, windowSeconds, timerPaused = false) {
  if (timerPaused) return false;
  if (!openedAt || !windowSeconds) return false;
  const openedMs = new Date(openedAt).getTime();
  if (Number.isNaN(openedMs)) return false;
  return Date.now() >= openedMs + Number(windowSeconds) * 1000;
}

function clearTimerPausePatch() {
  return {
    timer_paused: false,
    timer_paused_remaining_seconds: null,
  };
}

function clearAllSubmittedGracePatch() {
  return {
    all_players_submitted_at: null,
  };
}

function endCurrentWordPatch() {
  return {
    phase: "ended",
    answer_revealed: true,
    balls_remaining: 0,
    ...clearTimerPausePatch(),
    ...clearAllSubmittedGracePatch(),
  };
}

async function hasPlayersWhoCanStillGuess(state, client = pool) {
  const players = await listPlayers(state.session_id, client);
  return players.some((player) => !player.away && !player.solvedCurrentWord);
}

function newPlayerToken() {
  return crypto.randomUUID();
}

function normalizePlayerToken(playerToken) {
  return String(playerToken || "").trim();
}

function allSubmittedGraceExpired(state) {
  if (!state?.all_players_submitted_at) return false;
  const startMs = new Date(state.all_players_submitted_at).getTime();
  if (Number.isNaN(startMs)) return false;
  return Date.now() >= startMs + ALL_SUBMITTED_GRACE_SECONDS * 1000;
}

function effectiveGuessWindowRemaining(row) {
  const base = computeWindowRemainingSeconds(row.guess_window_opened_at, row.guess_window_seconds);
  if (base == null || !row.all_players_submitted_at) return base;
  const startMs = new Date(row.all_players_submitted_at).getTime();
  if (Number.isNaN(startMs)) return base;
  const graceRemaining = Math.max(
    0,
    ALL_SUBMITTED_GRACE_SECONDS - Math.floor((Date.now() - startMs) / 1000),
  );
  return Math.min(base, graceRemaining);
}

async function getPlayerByToken(sessionId, playerToken, client = pool) {
  const token = normalizePlayerToken(playerToken);
  if (!token) return null;
  const result = await client.query(
    `select *
     from players
     where session_id = $1
       and player_token = $2`,
    [sessionId, token],
  );
  return result.rows[0] || null;
}

async function ensurePlayerToken(row, client = pool) {
  if (row.player_token) return row;
  const token = newPlayerToken();
  const result = await client.query(
    `update players
     set player_token = $1,
         updated_at = now()
     where id = $2
     returning *`,
    [token, row.id],
  );
  return result.rows[0];
}

async function claimGuestSeat(sessionId, displayName, existing, client, clientId) {
  const normalized = normalizePlayerKey(displayName);
  if (existing.user_id) {
    throw new Error("This phone is already in the game on an account. Log in to rejoin.");
  }
  const conflict = await client.query(
    `select id
     from players
     where session_id = $1
       and normalized_display_name = $2
       and id <> $3`,
    [sessionId, normalized, existing.id],
  );
  if (conflict.rows.length) {
    throw new Error("That name is already taken.");
  }
  const updated = await client.query(
    `update players
     set display_name = $1,
         normalized_display_name = $2,
         away_at = null,
         updated_at = now()
     where id = $3
     returning *`,
    [displayName, normalized, existing.id],
  );
  await assignSeatClientId(sessionId, updated.rows[0].id, clientId, client);
  return ensurePlayerToken(updated.rows[0], client);
}

async function upsertLobbyPlayer(sessionId, displayName, playerToken, client = pool, clientId = null) {
  const normalized = normalizePlayerKey(displayName);
  const token = normalizePlayerToken(playerToken);
  const cid = playerAccounts.normalizeClientId(clientId);

  if (token) {
    const existing = await getPlayerByToken(sessionId, token, client);
    if (existing) {
      return claimGuestSeat(sessionId, displayName, existing, client, cid);
    }
  }

  if (cid) {
    const byClient = await getPlayerByClientId(sessionId, cid, client);
    if (byClient) {
      return claimGuestSeat(sessionId, displayName, byClient, client, cid);
    }
  }

  const existingByName = await client.query(
    `select id, player_token
     from players
     where session_id = $1
       and normalized_display_name = $2`,
    [sessionId, normalized],
  );
  if (existingByName.rows.length) {
    const parked = await client.query(
      `select *
       from players
       where id = $1`,
      [existingByName.rows[0].id],
    );
    const row = parked.rows[0];
    if (row?.away_at && !row.user_id) {
      return claimGuestSeat(sessionId, displayName, row, client, cid);
    }
    if (row?.away_at && row.user_id) {
      throw new Error("This phone is already in the game on an account. Log in to rejoin.");
    }
    throw new Error("That name is already taken.");
  }

  const result = await client.query(
    `insert into players (
       session_id,
       display_name,
       normalized_display_name,
       player_token,
       client_id,
       updated_at
     )
     values ($1, $2, $3, $4, $5, now())
     returning *`,
    [sessionId, displayName, normalized, newPlayerToken(), cid],
  );
  const row = result.rows[0];
  return ensurePlayerToken(row, client);
}

function serializePlayerIdentity(row) {
  return {
    id: Number(row.id),
    displayName: row.display_name,
    playerToken: row.player_token,
    balls: Number(row.balls || 0),
  };
}

function findPlayerByDisplayName(players, displayName) {
  const key = normalizePlayerKey(displayName);
  return players.find(
    (player) => player.normalizedDisplayName === key
      || String(player.displayName || "").trim().toLowerCase() === String(displayName || "").trim().toLowerCase(),
  ) || null;
}

async function playerHasPerfectSolveForRound(state, player, client = pool) {
  if (Number(player.roundNumber || 0) !== Number(state.round_number || 0)) {
    return false;
  }
  const guess = normalizeWordInput(player.currentGuess || "");
  if (!guess) {
    return false;
  }
  if (!(await isLegalWord(client, guess))) {
    return false;
  }
  return getLingoResultPattern(state.current_word, guess) === "!!!!!";
}

async function allActivePlayersSubmitted(state, client = pool) {
  const players = (await listPlayers(state.session_id, client)).filter((player) => !player.away);
  const round = Number(state.round_number || 0);
  const awaiting = [];
  for (const player of players) {
    // Skip players who already solved this word in an earlier window (continue-round).
    // In-window perfect guesses still count as submitted — do not skip them here.
    if (player.solvedCurrentWord) {
      continue;
    }
    awaiting.push(player);
  }
  if (!awaiting.length) return false;
  return awaiting.every(
    (player) => Number(player.roundNumber) === round && !!player.currentGuess,
  );
}

function seedPublicLetterMask(word) {
  const normalized = normalizeWordInput(word);
  if (!isFiveLetterWord(normalized)) return "";
  return `${normalized.charAt(0).toUpperCase()}....`;
}

function normalizePublicLetterMask(mask, word) {
  const normalized = normalizeWordInput(word);
  if (!isFiveLetterWord(normalized)) return "";
  const seed = seedPublicLetterMask(normalized);
  const raw = String(mask || "").toUpperCase();
  if (raw.length !== 5 || raw.charAt(0) !== seed.charAt(0)) {
    return seed;
  }
  const chars = seed.split("");
  for (let index = 1; index < 5; index += 1) {
    const letter = raw.charAt(index);
    if (letter === normalized.charAt(index)) {
      chars[index] = letter;
    }
  }
  return chars.join("");
}

function letterCounts(value) {
  const counts = new Map();
  for (const letter of String(value || "")) {
    if (!/[A-Z]/.test(letter)) continue;
    counts.set(letter, (counts.get(letter) || 0) + 1);
  }
  return counts;
}

function serializeLetterCounts(counts) {
  return [...counts.keys()]
    .sort()
    .map((letter) => letter.repeat(counts.get(letter) || 0))
    .join("");
}

function markedCopyCount(entry, letter) {
  if (!entry) return 0;
  let count = 0;
  for (let index = 0; index < 5; index += 1) {
    if (entry.guess.charAt(index) !== letter) continue;
    const mark = entry.pattern.charAt(index);
    if (mark === "!" || mark === "?") count += 1;
  }
  return count;
}

function guessLetterMarks(entry, letter) {
  const result = { used: false, present: false, allAbsent: false };
  if (!entry) return result;
  let allAbsent = true;
  for (let index = 0; index < 5; index += 1) {
    if (entry.guess.charAt(index) !== letter) continue;
    result.used = true;
    const mark = entry.pattern.charAt(index);
    if (mark === "!" || mark === "?") {
      result.present = true;
      allAbsent = false;
    } else if (mark !== "/") {
      allAbsent = false;
    }
  }
  result.allAbsent = result.used && allAbsent;
  return result;
}

/**
 * Progressive venue hints (after all-submitted grace / results):
 * - mask: green lock in a tile when every cohort member has ! there
 * - known letters: copies every cohort member has as ! or ?
 * A green tile absorbs one confirmed copy. The tray keeps a letter only while
 * the room has confirmed more copies than the mask is already showing.
 * Absent letters are ones every cohort member has used with only gray marks.
 * Counts and absent letters stick for the current word across guess windows.
 */
async function syncPublicWordHints(state, client = pool) {
  const word = normalizeWordInput(state.current_word);
  if (!isFiveLetterWord(word)) {
    if (
      String(state.public_letter_mask || "")
      || String(state.public_known_letters || "")
      || String(state.public_absent_letters || "")
    ) {
      await client.query(
        `update app_state
         set public_letter_mask = '',
             public_known_letters = '',
             public_absent_letters = '',
             updated_at = now()
         where event_code = $1`,
        [currentEventCode()],
      );
      state.public_letter_mask = "";
      state.public_known_letters = "";
      state.public_absent_letters = "";
    }
    return { mask: "", knownLetters: "", absentLetters: "" };
  }

  let mask = normalizePublicLetterMask(state.public_letter_mask, word);
  let knownLetters = String(state.public_known_letters || "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
  // Drop stale bank letters that aren't in the current word. Keep repeats:
  // each repeat is one copy the room has confirmed.
  knownLetters = [...knownLetters].filter((letter) => word.includes(letter)).join("");
  let absentLetters = [...new Set(
    String(state.public_absent_letters || "").toUpperCase().replace(/[^A-Z]/g, "").split(""),
  )].filter((letter) => letter && !word.includes(letter)).sort().join("");

  const phase = String(state.phase || "idle");
  const canExpand = phase === "results"
    || phase === "ended"
    || (phase === "guessing" && allSubmittedGraceExpired(state));

  if (canExpand) {
    const round = Number(state.round_number || 0);
    // A locked guess still counts after someone steps away. An empty away
    // seat must not veto the room's letter agreement.
    const players = (await listPlayers(state.session_id, client)).filter((player) => (
      !player.away || (Number(player.roundNumber) === round && !!player.currentGuess)
    ));
    const awaiting = players.filter((player) => !player.solvedCurrentWord);
    const cohort = awaiting.length
      ? awaiting
      : players.filter(
        (player) => Number(player.roundNumber) === round && !!player.currentGuess,
      );

    if (cohort.length) {
      const scored = [];
      for (const player of cohort) {
        const submitted = Number(player.roundNumber) === round && !!player.currentGuess;
        if (!submitted) {
          scored.push(null);
          continue;
        }
        const guess = normalizeWordInput(player.currentGuess);
        if (!(await isLegalWord(client, guess))) {
          scored.push(null);
          continue;
        }
        const pattern = getLingoResultPattern(word, guess);
        if (pattern.length !== 5) {
          scored.push(null);
          continue;
        }
        scored.push({ guess, pattern });
      }

      const chars = mask.split("");
      for (let index = 1; index < 5; index += 1) {
        if (chars[index] === word.charAt(index)) continue;
        const allGreen = scored.every(
          (entry) => entry && entry.pattern.charAt(index) === "!",
        );
        if (allGreen) {
          chars[index] = word.charAt(index);
        }
      }
      mask = chars.join("");

      const counts = letterCounts(knownLetters);
      for (const letter of new Set(word.split(""))) {
        let confirmed = Infinity;
        for (const entry of scored) {
          if (!entry) {
            confirmed = 0;
            break;
          }
          confirmed = Math.min(confirmed, markedCopyCount(entry, letter));
        }
        if (!Number.isFinite(confirmed)) confirmed = 0;
        const next = Math.max(counts.get(letter) || 0, confirmed);
        if (next > 0) counts.set(letter, next);
        else counts.delete(letter);
      }
      knownLetters = serializeLetterCounts(counts);

      const absentSet = new Set(absentLetters.split("").filter(Boolean));
      const candidates = new Set(absentSet);
      for (const entry of scored) {
        if (!entry) continue;
        for (const letter of entry.guess) candidates.add(letter);
      }
      const blocked = scored.some((entry) => !entry);
      for (const letter of candidates) {
        if (word.includes(letter)) {
          absentSet.delete(letter);
          continue;
        }
        let provedPresent = false;
        let allAbsent = scored.length > 0;
        for (const entry of scored) {
          if (!entry) {
            allAbsent = false;
            continue;
          }
          const marks = guessLetterMarks(entry, letter);
          if (marks.present) provedPresent = true;
          if (!marks.used || !marks.allAbsent) allAbsent = false;
        }
        if (provedPresent) absentSet.delete(letter);
        else if (!blocked && allAbsent) absentSet.add(letter);
      }
      absentLetters = [...absentSet].sort().join("");
    }
  }

  // A green tile absorbs one confirmed copy. The chip stays only for copies
  // the whole room has marked beyond those tiles.
  const counts = letterCounts(knownLetters);
  const bankLetters = [...counts.keys()].sort().filter((letter) => {
    const inMask = [...mask].filter((ch) => ch === letter).length;
    return (counts.get(letter) || 0) > inMask;
  }).join("");

  if (
    mask !== String(state.public_letter_mask || "")
    || knownLetters !== String(state.public_known_letters || "")
    || absentLetters !== String(state.public_absent_letters || "")
  ) {
    await client.query(
      `update app_state
       set public_letter_mask = $1,
           public_known_letters = $2,
           public_absent_letters = $3,
           updated_at = now()
       where event_code = $4`,
      [mask, knownLetters, absentLetters, currentEventCode()],
    );
    state.public_letter_mask = mask;
    state.public_known_letters = knownLetters;
    state.public_absent_letters = absentLetters;
  }

  return { mask, knownLetters: bankLetters, absentLetters };
}

async function freezeGuessSubmissionFeedback(state, client = pool) {
  // Lock rows so a concurrent submit cannot change guess under a stale pattern write.
  const submissions = await client.query(
    `select id, guess, player_id
     from guess_submissions
     where session_id = $1
       and round_number = $2
     for update`,
    [state.session_id, state.round_number],
  );

  for (const row of submissions.rows) {
    const feedback = await getGuessFeedback(state, row.guess, client);
    await client.query(
      `update guess_submissions
       set result_pattern = $1,
           result_label = $2,
           is_official = false
       where id = $3`,
      [feedback.pattern, feedback.resultLabel, row.id],
    );
  }

  const players = await listPlayers(state.session_id, client);
  for (const player of players) {
    const officialGuess = Number(player.roundNumber) === Number(state.round_number)
      ? normalizeWordInput(player.currentGuess)
      : "";
    if (!officialGuess) continue;

    await client.query(
      `update guess_submissions
       set is_official = (guess = $4)
       where session_id = $1
         and player_id = $2
         and round_number = $3`,
      [state.session_id, player.id, state.round_number, officialGuess],
    );
  }
}

async function performRevealResults(client) {
  const currentState = await getStateForUpdate(client);
  if (currentState.phase !== "guessing") {
    throw new Error("Results can only be revealed during the guessing phase.");
  }
  await freezeGuessSubmissionFeedback(currentState, client);
  const scoringPatch = await applyRevealResultsScoring(currentState, client);
  return updateState(scoringPatch, client);
}

async function performContinueRound(client, guessWindowSeconds) {
  const state = await getState(client);
  if (state.phase !== "results") {
    throw new Error("Guessing can only continue from the results phase.");
  }
  const multiplier = Number(state.ball_multiplier || 1);
  const balls = Number(state.balls_remaining || 0);
  if (state.answer_revealed || balls < 2 * multiplier) {
    throw new Error("The round cannot continue in the current state.");
  }
  if (!(await hasPlayersWhoCanStillGuess(state, client))) {
    return updateState(endRoundPatch(state), client);
  }
  const continueStake = Number(state.balls_remaining || 0);
  const nextWindowSeq = Number(state.guess_window_seq || 0) + 1;
  const roundBallStakes = [...parseRoundBallStakesPreserveOrder(state), continueStake];

  const nextState = await updateState({
    phase: "guessing",
    guess_window_opened_at: windowOpenedAtIso(),
    guess_window_seconds: normalizedGuessWindowSeconds(
      guessWindowSeconds,
      state.guess_window_seconds,
    ),
    first_solver_player_id: null,
    blind_solve_balls: 0,
    guess_window_seq: nextWindowSeq,
    round_ball_stakes: roundBallStakes,
    ...clearTimerPausePatch(),
    ...clearAllSubmittedGracePatch(),
  }, client);
  await clearSessionGuesses(nextState.session_id, client);
  return nextState;
}

async function syncAllSubmittedGrace(state, client) {
  if (state.phase !== "guessing") {
    if (state.all_players_submitted_at) {
      return updateState(clearAllSubmittedGracePatch(), client);
    }
    return state;
  }

  const allIn = await allActivePlayersSubmitted(state, client);
  if (!allIn) {
    if (state.all_players_submitted_at) {
      return updateState(clearAllSubmittedGracePatch(), client);
    }
    return state;
  }

  if (!state.all_players_submitted_at) {
    return updateState({ all_players_submitted_at: windowOpenedAtIso() }, client);
  }

  if (allSubmittedGraceExpired(state)) {
    return performRevealResults(client);
  }

  return state;
}

async function maybeAutoRevealIfAllSubmitted(state, client) {
  return syncAllSubmittedGrace(state, client);
}

async function maybeExpireAbandonedSession(state, client = pool, options = {}) {
  const forceIfEmpty = Boolean(options.forceIfEmpty);
  if (!state || state.phase === "idle") {
    return state;
  }
  const players = await listPlayers(state.session_id, client);
  const updatedAt = state.updated_at ? new Date(state.updated_at).getTime() : 0;
  if (players.length === 0) {
    if (!forceIfEmpty && updatedAt && Date.now() - updatedAt < ABANDONED_SESSION_IDLE_MS) {
      return state;
    }
  } else {
    const lastActivityAt = Math.max(
      updatedAt,
      ...players.map((player) => {
        const playerUpdated = player.updatedAtIso ? new Date(player.updatedAtIso).getTime() : 0;
        const playerCreated = player.createdAtIso ? new Date(player.createdAtIso).getTime() : 0;
        return Math.max(playerUpdated, playerCreated);
      }),
    );
    if (!lastActivityAt || Date.now() - lastActivityAt < ABANDONED_SESSION_IDLE_MS) {
      return state;
    }
  }
  return updateState({
    mode: "lingo",
    phase: "idle",
    round_number: 0,
    current_word: "",
    answer_revealed: false,
    balls_remaining: 0,
    ball_multiplier: 1,
    guess_window_opened_at: null,
    results_window_opened_at: null,
    first_solver_player_id: null,
    blind_solve_balls: 0,
    timer_paused: false,
    timer_paused_remaining_seconds: null,
    round_ball_stakes: [],
    guess_window_seq: 0,
    all_players_submitted_at: null,
    host_broadcast: "",
    leaderboard_visible: false,
    ...clearTimerPausePatch(),
    ...clearAllSubmittedGracePatch(),
  }, client);
}

async function maybeAdvanceTimedPhase(client = pool) {
  const db = client === pool ? await pool.connect() : client;
  const releaseAfter = client === pool;
  try {
    await db.query("begin");
    let state = await getState(db);
    state = await maybeExpireAbandonedSession(state, db);

    if (state.phase === "guessing") {
      state = await syncAllSubmittedGrace(state, db);
      if (state.phase === "guessing"
        && state.all_players_submitted_at
        && allSubmittedGraceExpired(state)
        && await allActivePlayersSubmitted(state, db)) {
        state = await performRevealResults(db);
      } else if (state.phase === "guessing"
        && state.all_players_submitted_at
        && allSubmittedGraceExpired(state)) {
        state = await updateState(clearAllSubmittedGracePatch(), db);
      } else if (state.phase === "guessing"
        && windowExpired(state.guess_window_opened_at, state.guess_window_seconds, state.timer_paused)) {
        if (await hasPlayersWhoCanStillGuess(state, db)) {
          state = await performRevealResults(db);
        } else {
          state = await updateState(endRoundPatch(state), db);
        }
      }
    } else if (state.phase === "results"
      && windowExpired(state.results_window_opened_at, state.results_window_seconds, state.timer_paused)) {
      const multiplier = Number(state.ball_multiplier || 1);
      const balls = Number(state.balls_remaining || 0);
      if (!state.answer_revealed && balls >= 2 * multiplier) {
        state = await performContinueRound(
          db,
          configuredGuessWindowSeconds(state.guess_window_seconds),
        );
      } else if (!state.answer_revealed) {
        state = await updateState(endRoundPatch(state), db);
      }
    }

    await db.query("commit");
    if (db.__liveDirty) {
      flushLiveNotify(db);
    }
    return state;
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    if (releaseAfter) db.release();
  }
}

function formatPatternFeedback(pattern) {
  if (pattern === "!!!!!") return "Perfect solve!";
  if (!pattern) return "";
  return pattern
    .split("")
    .map((mark) => (mark === "!" ? "▪" : mark === "?" ? "○" : "✕"))
    .join(" ");
}

function shouldRevealGuessFeedback(phase) {
  return phase === "results" || phase === "ended";
}

async function getGuessFeedback(state, guess, client = pool) {
  const normalized = normalizeWordInput(guess);
  if (!normalized) {
    return { pattern: "", resultLabel: "" };
  }
  if (!(await isLegalWord(client, normalized))) {
    return { pattern: "", resultLabel: "Not a word…" };
  }
  const pattern = getLingoResultPattern(state.current_word, normalized);
  return {
    pattern,
    resultLabel: formatPatternFeedback(pattern),
  };
}

function isPerfectSolveEntry(entry) {
  return entry?.pattern === "!!!!!" || entry?.resultLabel === "Perfect solve!";
}

function trimHistoryAfterSolve(history) {
  const solveIndex = history.findIndex((entry) => isPerfectSolveEntry(entry));
  if (solveIndex === -1) {
    return history;
  }
  return history.slice(0, solveIndex + 1);
}

function historyAlreadySolved(history) {
  return history.some((entry) => isPerfectSolveEntry(entry));
}

async function listViewerGuessHistory(playerId, state, client = pool, options = {}) {
  const round = Number(state.round_number || 0);
  if (!playerId || !round) return [];

  const result = await client.query(
    `select guess, result_pattern, result_label, is_official, ball_stake, guess_window_seq
     from guess_submissions
     where session_id = $1
       and player_id = $2
       and round_number = $3
     order by guess_window_seq asc, submitted_at asc, id asc`,
    [state.session_id, playerId, round],
  );

  const phase = String(state.phase || "idle");
  const reveal = options.hostMode || shouldRevealGuessFeedback(phase);
  const windows = parseRoundGuessWindows(state);
  const submissionBySeq = new Map();
  const legacyEntries = [];

  for (const row of result.rows) {
    const guess = normalizeWordInput(row.guess);
    if (!guess) continue;

    let pattern = String(row.result_pattern || "");
    let resultLabel = String(row.result_label || "");

    // Prefer the frozen pattern for this guess. Recomputing against current_word
    // would mis-color old guesses if the next word is staged before Start Round.
    if (!pattern && reveal) {
      const feedback = await getGuessFeedback(state, guess, client);
      pattern = feedback.pattern;
      resultLabel = feedback.resultLabel;
    } else if (!pattern && phase === "guessing" && options.hostMode) {
      resultLabel = "Pending";
    }

    const ballStake = Number(row.ball_stake || 0);
    const entry = {
      guess,
      pattern,
      resultLabel,
      isOfficial: Boolean(row.is_official),
      ballStake,
      guessWindowSeq: Number(row.guess_window_seq || 0),
      status: resultLabel === "Not a word…" ? "invalid" : "guess",
    };
    const windowSeq = Number(row.guess_window_seq || 0);
    if (windowSeq > 0) {
      submissionBySeq.set(windowSeq, entry);
    } else {
      legacyEntries.push(entry);
    }
  }

  if (windows.length) {
    const visibleWindows = windows.length > MAX_GUESS_HISTORY_WINDOWS
      ? windows.slice(-MAX_GUESS_HISTORY_WINDOWS)
      : windows;
    const history = [];
    visibleWindows.forEach(({ seq, stake }) => {
      if (historyAlreadySolved(history)) {
        return;
      }
      const existing = submissionBySeq.get(seq);
      if (existing) {
        history.push(existing);
        return;
      }
      if (!isGuessWindowClosed(seq, state)) {
        return;
      }
      history.push({
        guess: "",
        pattern: "",
        resultLabel: "No guess",
        isOfficial: false,
        ballStake: stake,
        guessWindowSeq: seq,
        status: "missed",
      });
    });

    submissionBySeq.forEach((entry, seq) => {
      if (historyAlreadySolved(history)) {
        return;
      }
      if (!windows.some((window) => window.seq === seq)) {
        history.push(entry);
      }
    });

    return trimHistoryAfterSolve(history);
  }

  if (legacyEntries.length) {
    return trimHistoryAfterSolve(legacyEntries);
  }

  return trimHistoryAfterSolve([...submissionBySeq.values()]);
}

async function playerSubmittedCurrentWindow(state, player, client = pool) {
  const round = Number(state.round_number || 0);
  const windowSeq = Number(state.guess_window_seq || 0);
  if (!round || !windowSeq) return false;
  if (Number(player.roundNumber || 0) !== round || !player.currentGuess) {
    return false;
  }
  const result = await client.query(
    `select 1
     from guess_submissions
     where session_id = $1
       and player_id = $2
       and round_number = $3
       and guess_window_seq = $4
     limit 1`,
    [state.session_id, player.id, round, windowSeq],
  );
  return result.rows.length > 0;
}

async function buildViewerContext(displayName, playerToken, state, client = pool, options = {}) {
  const normalized = normalizeDisplayName(displayName);
  const token = normalizePlayerToken(playerToken);
  const authToken = normalizePlayerToken(options.authToken);
  let accountUser = null;

  let player = null;
  let sessionValid = false;
  let seatHeld = false;
  const rememberSeat = (row) => {
    if (!row) return;
    seatHeld = true;
    if (row.away_at) return;
    player = {
      id: row.id,
      displayName: row.display_name,
      normalizedDisplayName: row.normalized_display_name,
      currentGuess: row.current_guess,
      roundNumber: row.round_number,
      balls: Number(row.balls || 0),
      solvedCurrentWord: Boolean(row.solved_current_word),
      lobbyCipher: sanitizeLobbyCipher(row.lobby_cipher),
      lobbyAcronym: String(row.lobby_acronym || ""),
    };
    sessionValid = true;
  };
  if (authToken) {
    accountUser = await getUserByAuthToken(authToken, client);
    if (accountUser) {
      rememberSeat(await getPlayerByUserId(state.session_id, accountUser.id, client));
    }
  }
  if (!seatHeld && token) {
    rememberSeat(await getPlayerByToken(state.session_id, token, client));
  }

  if (!player && normalized) {
    const players = await listPlayers(state.session_id, client);
    const named = findPlayerByDisplayName(players, normalized);
    if (named && !named.away) {
      player = named;
    }
  }

  if (!token && !normalized && !accountUser) return null;
  const phase = String(state.phase || "idle");
  const round = Number(state.round_number || 0);

  if (!player) {
    return {
      found: false,
      sessionValid: false,
      seatHeld,
      accountSignedIn: Boolean(accountUser),
      accountUsername: accountUser ? userProfileDisplayName(accountUser) : "",
      displayName: accountUser ? userProfileDisplayName(accountUser) : normalized,
      balls: 0,
      lockedIn: false,
      resultPattern: "",
      roundGuess: "",
      resultLabel: "",
      guessHistory: [],
      isSolved: false,
      isChampion: false,
    };
  }

  const submitted = phase === "guessing"
    ? await playerSubmittedCurrentWindow(state, player, client)
    : Number(player.roundNumber) === round && !!player.currentGuess;
  const guess = submitted ? normalizeWordInput(player.currentGuess) : "";
  let resultPattern = "";
  let resultLabel = "";

  if (shouldRevealGuessFeedback(phase) && submitted) {
    const feedback = await getGuessFeedback(state, guess, client);
    resultPattern = feedback.pattern;
    resultLabel = feedback.resultLabel;
  }

  const guessHistory = await listViewerGuessHistory(player.id, state, client);

  let roundGuess = submitted ? guess : "";
  let viewerResultPattern = shouldRevealGuessFeedback(phase) ? resultPattern : "";
  let viewerResultLabel = resultLabel;

  if (!roundGuess && shouldRevealGuessFeedback(phase) && guessHistory.length) {
    const officialEntry = guessHistory.find((entry) => entry.isOfficial && entry.guess)
      || [...guessHistory].reverse().find((entry) => entry.guess && entry.status !== "missed");
    if (officialEntry) {
      roundGuess = officialEntry.guess;
      if (officialEntry.pattern) {
        viewerResultPattern = officialEntry.pattern;
        viewerResultLabel = officialEntry.resultLabel;
      } else {
        const feedback = await getGuessFeedback(state, roundGuess, client);
        viewerResultPattern = feedback.pattern;
        viewerResultLabel = feedback.resultLabel;
      }
    }
  }

  return {
    found: true,
    sessionValid,
    seatHeld,
    accountSignedIn: Boolean(accountUser),
    accountUsername: accountUser ? userProfileDisplayName(accountUser) : "",
    id: player.id,
    displayName: player.displayName,
    balls: Number(player.balls || 0),
    lockedIn: phase === "guessing" && submitted && !player.solvedCurrentWord,
    resultPattern: viewerResultPattern,
    roundGuess,
    resultLabel: viewerResultLabel,
    guessHistory,
    isSolved: Boolean(player.solvedCurrentWord),
    isChampion: isChampionPlayer(player.displayName, state),
    lobbyCipher: sanitizeLobbyCipher(player.lobbyCipher),
    lobbyAcronym: String(player.lobbyAcronym || ""),
  };
}

const HOST_MESSAGE_MAX_LENGTH = 160;
const HOST_MESSAGE_QUEUE_MAX = 12;

function buildRevealFanfareKey(state) {
  const phase = String(state.phase || "idle");
  if (phase !== "results" && phase !== "ended") {
    return "";
  }
  const round = Number(state.round_number || state.roundNumber || 0);
  const seq = Number(state.guess_window_seq || state.guessWindowSeq || 0);
  return `${round}:${seq}`;
}

function buildCorrectGuessWinners(players) {
  return (Array.isArray(players) ? players : [])
    .filter((player) => player.isWinner && player.resultPattern === "!!!!!")
    .map((player) => ({
      id: player.id,
      displayName: player.displayName,
    }));
}

async function insertHostMessage(sessionId, displayName, message, client = pool) {
  const text = String(message || "").trim().slice(0, HOST_MESSAGE_MAX_LENGTH);
  if (!text) {
    throw new Error("Message is required.");
  }
  await client.query(
    `insert into host_messages (session_id, display_name, message)
     values ($1, $2, $3)`,
    [sessionId, displayName, text],
  );
  await client.query(
    `delete from host_messages
     where session_id = $1
       and id not in (
         select id
         from host_messages
         where session_id = $1
         order by created_at desc
         limit $2
       )`,
    [sessionId, HOST_MESSAGE_QUEUE_MAX],
  );
}

async function listHostMessages(sessionId, client = pool) {
  const result = await client.query(
    `select id, display_name, message, created_at
     from host_messages
     where session_id = $1
     order by created_at asc
     limit $2`,
    [sessionId, HOST_MESSAGE_QUEUE_MAX],
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    displayName: row.display_name,
    message: row.message,
    createdAtIso: new Date(row.created_at).toISOString(),
  }));
}

async function dismissHostMessage(sessionId, messageId, client = pool) {
  await client.query(
    `delete from host_messages
     where session_id = $1
       and id = $2`,
    [sessionId, messageId],
  );
}

async function getLatestBingoGameForSession(sessionId, client = pool) {
  const result = await client.query(
    `select *
     from bingo_games
     where session_id = $1
     order by created_at desc
     limit 1`,
    [sessionId],
  );
  return result.rows[0] || null;
}

function computeBingoPlayerStatus(playerRow, bingoRow) {
  if (!playerRow || !bingoRow) {
    return null;
  }

  const ballsEarned = Number(playerRow.balls || 0);
  const callSheet = Array.isArray(bingoRow.call_sheet) ? bingoRow.call_sheet : [];
  const callIndex = Number(bingoRow.call_index ?? -1);
  const made = callsMade(callIndex);
  const { grid } = generateBingoCard(bingoRow.id, playerRow.display_name);
  const called = calledNumbersFromSheet(callSheet, callIndex);
  const hasLine = hasBingoLine(grid, called);
  const earnedBingoInBudget = bingoAchievedWithinBudget(
    callSheet,
    callIndex,
    ballsEarned,
    grid,
  );
  const budgetRemaining = Math.max(0, ballsEarned - made);
  const hasWinner = Boolean(bingoRow.winner_display_name);
  const isWinner = hasWinner
    && String(bingoRow.winner_display_name).toLowerCase()
      === String(playerRow.display_name).toLowerCase();
  const canClaim = earnedBingoInBudget && !hasWinner;

  let status = "watching";
  let statusLabel = "Watching";
  if (isWinner) {
    status = "winner";
    statusLabel = "Winner";
  } else if (ballsEarned < 1) {
    status = "no-balls";
    statusLabel = "No balls";
  } else if (hasWinner) {
    status = "beaten";
    statusLabel = "Out";
  } else if (canClaim) {
    status = "can-claim";
    statusLabel = "Can claim";
  } else if (hasLine && !earnedBingoInBudget) {
    status = "late";
    statusLabel = "Late line";
  } else if (made >= ballsEarned && !earnedBingoInBudget) {
    status = "out";
    statusLabel = "Out of budget";
  } else if (budgetRemaining === 0) {
    status = "last-call";
    statusLabel = "Last call";
  }

  return {
    ballsEarned,
    callsMade: made,
    budgetRemaining,
    hasLine,
    earnedBingoInBudget,
    canClaim,
    isWinner,
    status,
    statusLabel,
  };
}

function summarizeBingoPlayerStatuses(statuses) {
  const summary = {
    total: statuses.length,
    noBalls: 0,
    watching: 0,
    canClaim: 0,
    out: 0,
    winner: 0,
  };

  for (const status of statuses) {
    if (!status) continue;
    if (status.status === "no-balls") summary.noBalls += 1;
    if (status.status === "watching" || status.status === "last-call") summary.watching += 1;
    if (status.status === "can-claim") summary.canClaim += 1;
    if (status.status === "out" || status.status === "late" || status.status === "beaten") {
      summary.out += 1;
    }
    if (status.status === "winner") summary.winner += 1;
  }

  return summary;
}

async function listBingoPlayerStatuses(sessionId, bingoRow, client = pool) {
  const players = (await listPlayers(sessionId, client)).filter((player) => !player.away);
  return players.map((player) => ({
    playerId: Number(player.id),
    displayName: player.displayName,
    bingo: computeBingoPlayerStatus({
      display_name: player.displayName,
      balls: player.balls,
    }, bingoRow),
  }));
}

async function applyWordSlotsPatch(state, words, client = pool) {
  const planned = clampPlannedRounds(state.planned_rounds);
  const incoming = Array.isArray(words) ? words : [];
  const slots = Array.from({ length: planned }, (_, index) => slotWordOrEmpty(incoming[index] || ""));
  const history = parseWordHistoryFromState(state.host_word_history);
  const roundNumber = Number(state.round_number || 0);
  const phase = String(state.phase || "idle");
  const seen = new Set();

  for (let index = 0; index < slots.length; index += 1) {
    const word = slots[index];
    if (!word) continue;
    if (seen.has(word)) {
      throw new Error(`Duplicate word "${word}" in the round list.`);
    }
    seen.add(word);
    if (!(await isLegalWord(client, word))) {
      throw new Error(`"${word}" is not a legal 5-letter Scrabble word.`);
    }
    const round = index + 1;
    const alreadyPlayedSlot = round < roundNumber
      || (round === roundNumber && phase === "ended");
    if (!alreadyPlayedSlot && history.includes(word)) {
      throw new Error(`"${word}" was already played this session.`);
    }
  }

  const patch = {
    host_word_queue: slots,
    planned_rounds: planned,
  };
  const nextIndex = nextWordSlotIndex(state);
  const nextWord = slots[nextIndex] || "";
  const currentWord = normalizeWordInput(state.current_word);
  if (!(state.phase === "ended" && state.answer_revealed)) {
    if (!currentWord || currentWord !== nextWord) {
      patch.current_word = nextWord;
    }
  }
  return patch;
}

/** @deprecated Prefer applyWordSlotsPatch — kept for older callers that pass compact lists. */
async function applyWordQueuePatch(state, words, client = pool) {
  const planned = clampPlannedRounds(state.planned_rounds);
  const incoming = Array.isArray(words) ? words : [];
  const hasEmpties = incoming.some((item) => String(item || "").trim() === "");
  const compact = normalizeWordList(incoming);
  if (compact.length && compact.length <= planned && !hasEmpties) {
    // Treat as filling from slot 0 for legacy paste-style payloads.
    const legacySlots = Array.from({ length: planned }, (_, index) => compact[index] || "");
    return applyWordSlotsPatch(state, legacySlots, client);
  }
  return applyWordSlotsPatch(state, words, client);
}

async function buildPublicStatePayload(state, displayName, playerToken, client = pool, options = {}) {
  const metrics = await getPublicMetrics(state.session_id, state.round_number, client);
  const {
    mask: publicLetterMask,
    knownLetters: publicKnownLetters,
    absentLetters: publicAbsentLetters,
  } = await syncPublicWordHints(state, client);
  const players = await getPublicDisplayPlayers(state, client);
  const viewer = await buildViewerContext(displayName, playerToken, state, client, options);
  const bingoRow = await getLatestBingoGameForSession(state.session_id, client);
  const revealFanfareKey = buildRevealFanfareKey(state);
  const correctGuessWinners = buildCorrectGuessWinners(players);
  const leaderboard = buildLeaderboardEntries(players);
  const unsubmittedPlayers = buildUnsubmittedPlayerNames(state, players);
  const publicState = serializePublicState(state);
  const shots = await shotCall.present(client, state, viewer?.found ? viewer.id : null);
  if (viewer) {
    viewer.shotCall = shots.mine;
    viewer.shotCallNote = shots.note;
    viewer.canCallShot = Boolean(shots.canCall && viewer.sessionValid && !viewer.isSolved);
    viewer.canStakeBall = Boolean(shots.canStake && viewer.sessionValid && !viewer.isSolved);
  }
  return {
    ...publicState,
    shotCallBanner: shots.banner,
    shotCallShow: shots.show || null,
    shotCalls: shots.calls,
    publicLetterMask: publicLetterMask || publicState.publicFirstLetter || "",
    publicFirstLetter: publicLetterMask || publicState.publicFirstLetter || "",
    publicKnownLetters,
    publicAbsentLetters,
    ...metrics,
    players,
    viewer,
    lobbyAcronymWinner: await lobbyAcronymWinnerView(state, client),
    bingo: bingoRow ? serializeBingoPublicState(bingoRow) : null,
    revealFanfareKey,
    correctGuessWinners,
    leaderboard,
    unsubmittedPlayers,
  };
}

function requireAdmin(req, res, next) {
  const provided = String(req.get("x-lingo-admin-key") || "").trim();
  if (!adminKey || provided !== adminKey) {
    res.status(401).json({ ok: false, error: "Invalid admin key." });
    return;
  }
  next();
}

async function ensureSchema() {
  const sql = fs.readFileSync(schemaPath, "utf8");
  await pool.query(sql);
  await loadEventCodeBlocklist();
  await migrateEventExclusionsToGlobalBans();
  const totalWords = await countWords(pool);
  if (totalWords === 0) {
    await seedWordsTable(pool);
  }
}

function serializeState(row) {
  if (!row) return null;
  return {
    eventCode: row.event_code || DEFAULT_EVENT_CODE,
    joinCode: displayJoinCode(row.event_code || DEFAULT_EVENT_CODE),
    version: row.version,
    mode: row.mode,
    phase: row.phase,
    sessionId: row.session_id,
    roundNumber: row.round_number,
    currentWord: row.current_word,
    answerRevealed: row.answer_revealed,
    ballMultiplier: row.ball_multiplier,
    ballsRemaining: row.balls_remaining,
    guessWindowSeconds: configuredGuessWindowSeconds(row.guess_window_seconds),
    resultsWindowSeconds: configuredResultsWindowSeconds(row.results_window_seconds),
    hostNote: row.host_note,
    hostBroadcast: String(row.host_broadcast || ""),
    leaderboardVisible: Boolean(row.leaderboard_visible),
    playerCardLayout: normalizedPlayerCardLayout(row.player_card_layout),
    awardAllBallsSeq: Number(row.award_all_balls_seq || 0),
    awardAllBallsCount: Math.max(1, Math.min(5, Math.round(Number(row.award_all_balls_count) || 1))),
    shotCallBalls: shotCall.normalizeShotStake(row.shot_call_balls),
    blindSolveBalls: Math.max(0, Math.round(Number(row.blind_solve_balls) || 0)),
    lobbyAcronymWinnerId: row.lobby_acronym_winner_id ? Number(row.lobby_acronym_winner_id) : null,
    scrambleWord: String(row.scramble_word || ""),
    championDisplayName: getEffectiveChampion(row),
    firstSolverPlayerId: row.first_solver_player_id ? Number(row.first_solver_player_id) : null,
    wordSuggestions: parseWordListFromState(row.host_word_suggestions),
    wordExclusions: parseWordListFromState(row.host_word_exclusions),
    plannedRounds: clampPlannedRounds(row.planned_rounds),
    wordQueue: wordSlotsFromAppState(row),
    wordHistory: parseWordHistoryFromState(row.host_word_history),
    guessWindowOpenedAtIso: row.guess_window_opened_at ? new Date(row.guess_window_opened_at).toISOString() : null,
    resultsWindowOpenedAtIso: row.results_window_opened_at ? new Date(row.results_window_opened_at).toISOString() : null,
    timerPaused: Boolean(row.timer_paused),
    timerPausedRemainingSeconds: row.timer_paused_remaining_seconds != null
      ? Number(row.timer_paused_remaining_seconds)
      : null,
    roundBallStakes: parseRoundBallStakesPreserveOrder(row),
    guessWindowSeq: Number(row.guess_window_seq || 0),
    allPlayersSubmittedAtIso: row.all_players_submitted_at
      ? new Date(row.all_players_submitted_at).toISOString()
      : null,
    allSubmittedGraceSeconds: ALL_SUBMITTED_GRACE_SECONDS,
    rejectIllegalWords: Boolean(row.reject_illegal_words),
    phaseEndsAtIso: phaseEndsAtIsoForState(row),
    serverNowIso: nowIso(),
    ...timerRemainingForState(row),
    updatedAtIso: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

function serializePublicState(row) {
  const state = serializeState(row);
  if (!state) return null;
  const publicFirstLetter = state.currentWord ? `${state.currentWord.charAt(0).toUpperCase()}....` : "";
  return {
    ...state,
    publicFirstLetter,
    playSiteUrl: playPageUrl(state.eventCode),
    playSiteBaseUrl: `${getPlaySiteUrl()}/play`,
    joinPlayUrl: playPageUrl(state.eventCode),
    revealedWord: state.answerRevealed ? state.currentWord : "",
    currentWord: state.answerRevealed ? state.currentWord : "",
  };
}

async function getState(client = pool) {
  const eventCode = currentEventCode();
  const result = await client.query("select * from app_state where event_code = $1", [eventCode]);
  if (!result.rows[0]) {
    throw new Error(`Unknown join code "${eventCode}". Check the code on the venue screen.`);
  }
  return result.rows[0];
}

/** Lock the event row so reveal and submit-guess cannot interleave mid-transaction. */
async function getStateForUpdate(client = pool) {
  const eventCode = currentEventCode();
  const result = await client.query(
    "select * from app_state where event_code = $1 for update",
    [eventCode],
  );
  if (!result.rows[0]) {
    throw new Error(`Unknown join code "${eventCode}". Check the code on the venue screen.`);
  }
  return result.rows[0];
}

async function updateState(patch, client = pool) {
  const state = await getState(client);
  const next = {
    ...state,
    ...patch,
  };

  function patchOrState(key, fallback = null) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      return patch[key] ?? fallback;
    }
    return state[key] ?? fallback;
  }

  const params = [
    next.version,
    next.mode,
    next.phase,
    next.session_id,
    next.round_number,
    next.current_word,
    next.answer_revealed,
    next.ball_multiplier,
    next.balls_remaining,
    next.guess_window_seconds,
    next.results_window_seconds,
    next.host_note,
    next.guess_window_opened_at || null,
    next.results_window_opened_at || null,
    Boolean(next.timer_paused),
    patchOrState("timer_paused_remaining_seconds"),
    patchOrState("champion_display_name", ""),
    patchOrState("first_solver_player_id"),
    JSON.stringify(parseWordListFromState(next.host_word_suggestions ?? state.host_word_suggestions)),
    JSON.stringify(parseWordListFromState(next.host_word_exclusions ?? state.host_word_exclusions)),
    JSON.stringify(wordSlotsFromAppState({
      ...next,
      host_word_queue: next.host_word_queue ?? state.host_word_queue,
      planned_rounds: next.planned_rounds ?? state.planned_rounds,
      host_word_history: next.host_word_history ?? state.host_word_history,
    })),
    JSON.stringify(parseWordHistoryFromState(next.host_word_history ?? state.host_word_history)),
    JSON.stringify(parseRoundBallStakesPreserveOrder(next)),
    patchOrState("all_players_submitted_at"),
    Number(next.guess_window_seq ?? state.guess_window_seq ?? 0),
    String(patchOrState("host_broadcast", "")),
    Boolean(patchOrState("leaderboard_visible", false)),
    Number(patchOrState("award_all_balls_seq", 0)),
    String(patchOrState("scramble_word", "")),
    clampPlannedRounds(next.planned_rounds ?? state.planned_rounds),
    currentEventCode(),
  ];

  const result = await client.query(
    `update app_state
     set version = $1,
         mode = $2,
         phase = $3,
         session_id = $4,
         round_number = $5,
         current_word = $6,
         answer_revealed = $7,
         ball_multiplier = $8,
         balls_remaining = $9,
         guess_window_seconds = $10,
         results_window_seconds = $11,
         host_note = $12,
         guess_window_opened_at = $13,
         results_window_opened_at = $14,
         timer_paused = $15,
         timer_paused_remaining_seconds = $16,
         champion_display_name = $17,
         first_solver_player_id = $18,
         host_word_suggestions = $19::jsonb,
         host_word_exclusions = $20::jsonb,
         host_word_queue = $21::jsonb,
         host_word_history = $22::jsonb,
         round_ball_stakes = $23::jsonb,
         all_players_submitted_at = $24,
         guess_window_seq = $25,
         host_broadcast = $26,
         leaderboard_visible = $27,
         award_all_balls_seq = $28,
         scramble_word = $29,
         planned_rounds = $30,
         updated_at = now()
     where event_code = $31
     returning *`,
    params
  );

  let updated = result.rows[0];
  queueLiveNotify(client);
  if (Object.prototype.hasOwnProperty.call(patch, "reject_illegal_words")) {
    const flagResult = await client.query(
      `update app_state
       set reject_illegal_words = $1,
           updated_at = now()
       where event_code = $2
       returning *`,
      [Boolean(patch.reject_illegal_words), currentEventCode()],
    );
    updated = flagResult.rows[0] || updated;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "blind_solve_balls")) {
    const blindBalls = Math.max(0, Math.round(Number(patch.blind_solve_balls) || 0));
    const blindResult = await client.query(
      `update app_state
       set blind_solve_balls = $1,
           updated_at = now()
       where event_code = $2
       returning *`,
      [blindBalls, currentEventCode()],
    );
    updated = blindResult.rows[0] || updated;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "lobby_acronym_winner_id")) {
    const winnerId = Number(patch.lobby_acronym_winner_id);
    const winnerResult = await client.query(
      `update app_state
       set lobby_acronym_winner_id = $1,
           updated_at = now()
       where event_code = $2
       returning *`,
      [Number.isFinite(winnerId) && winnerId > 0 ? winnerId : null, currentEventCode()],
    );
    updated = winnerResult.rows[0] || updated;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "shot_call_balls")) {
    const stakeResult = await client.query(
      `update app_state
       set shot_call_balls = $1,
           updated_at = now()
       where event_code = $2
       returning *`,
      [shotCall.normalizeShotStake(patch.shot_call_balls), currentEventCode()],
    );
    updated = stakeResult.rows[0] || updated;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "current_word")) {
    const previousWord = normalizeWordInput(state.current_word);
    const nextWord = normalizeWordInput(updated.current_word);
    if (previousWord !== nextWord) {
      const mask = seedPublicLetterMask(nextWord);
      const maskResult = await client.query(
        `update app_state
         set public_letter_mask = $1,
             public_known_letters = '',
             public_absent_letters = '',
             updated_at = now()
         where event_code = $2
         returning *`,
        [mask, currentEventCode()],
      );
      return maskResult.rows[0];
    }
  }

  return updated;
}

async function listPlayers(sessionId, client = pool) {
  const result = await client.query(
    `select p.*,
            (
              select count(*)
              from guess_submissions gs
              where gs.player_id = p.id
            ) as submission_count
     from players p
     where p.session_id = $1
     order by p.display_name asc`,
    [sessionId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    displayName: row.display_name,
    normalizedDisplayName: row.normalized_display_name,
    currentGuess: row.current_guess,
    roundNumber: row.round_number,
    firstLetter: row.first_letter,
    submittedAtIso: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
    createdAtIso: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAtIso: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    submissionCount: Number(row.submission_count || 0),
    balls: Number(row.balls || 0),
    solvedCurrentWord: Boolean(row.solved_current_word),
    lobbyCipher: sanitizeLobbyCipher(row.lobby_cipher),
    lobbyAcronym: String(row.lobby_acronym || ""),
    away: Boolean(row.away_at),
    userId: row.user_id ? Number(row.user_id) : null,
  }));
}

async function getPublicMetrics(sessionId, roundNumber, client = pool) {
  const result = await client.query(
    `select
       count(*)::int as player_count,
       count(*) filter (
         where round_number = $2
           and (
             current_guess <> ''
             or solved_current_word = true
           )
       )::int as submitted_this_round
     from players
     where session_id = $1
       and away_at is null`,
    [sessionId, roundNumber]
  );

  return {
    playerCount: Number(result.rows[0]?.player_count || 0),
    submittedThisRound: Number(result.rows[0]?.submitted_this_round || 0),
  };
}

async function resetWordProgress(sessionId, client = pool) {
  await client.query(
    `update players
     set solved_current_word = false,
         updated_at = now()
     where session_id = $1`,
    [sessionId]
  );
}

async function applyRevealResultsScoring(state, client) {
  const multiplier = Number(state.ball_multiplier || 1);
  let ballsRemaining = Number(state.balls_remaining || 0);
  const stakeAtReveal = ballsRemaining;
  const lastGuessWasTwoBall = ballsRemaining === 2 * multiplier;

  const players = await listPlayers(state.session_id, client);
  const hadSolverBeforeReveal = players.some((player) => player.solvedCurrentWord);
  const submittedPlayers = players
    .filter((player) => Number(player.roundNumber) === Number(state.round_number) && player.currentGuess)
    .sort((left, right) => new Date(left.submittedAtIso || 0) - new Date(right.submittedAtIso || 0));

  let someoneNewlySolved = false;
  let firstSolverId = null;
  const solverNames = [];
  await shotCall.settle(client, state);

  for (const player of submittedPlayers) {
    const guess = normalizeWordInput(player.currentGuess);
    if (!(await isLegalWord(client, guess))) {
      continue;
    }

    const pattern = getLingoResultPattern(state.current_word, guess);
    if (pattern !== "!!!!!") {
      continue;
    }
    if (player.solvedCurrentWord) {
      continue;
    }

    someoneNewlySolved = true;
    await client.query(
      `update players
       set balls = balls + $1,
           solved_current_word = true,
           updated_at = now()
       where id = $2`,
      [stakeAtReveal, player.id]
    );
    await playerAccounts.recordSolve(client, {
      userId: player.userId,
      sessionId: state.session_id,
      roundNumber: state.round_number,
      displayName: player.displayName,
      word: state.current_word,
      balls: stakeAtReveal,
    });
    await showRecap.noteSolve(client, {
      eventCode: currentEventCode(),
      sessionId: state.session_id,
      id: player.id,
      displayName: player.displayName,
      balls: Number(player.balls || 0) + stakeAtReveal,
      signedIn: Boolean(player.userId),
    });
    solverNames.push(player.displayName);

    if (!firstSolverId) {
      firstSolverId = player.id;
    }
  }

  await showRecap.noteRound(client, {
    eventCode: currentEventCode(),
    sessionId: state.session_id,
    roundNumber: state.round_number,
    word: state.current_word,
    solvers: solverNames,
  });

  // Opening window is 5 + 1 bonus (6). Strip the bonus after the first reveal;
  // stay at 5 until someone solves, then drop by 1 per solve down to 2.
  if (ballsRemaining === 6 * multiplier) {
    ballsRemaining = someoneNewlySolved
      ? 4 * multiplier
      : 5 * multiplier;
  } else if (hadSolverBeforeReveal || someoneNewlySolved) {
    ballsRemaining -= multiplier;
  }

  const refreshedPlayers = (await listPlayers(state.session_id, client)).filter((player) => !player.away);
  const everyoneSolved = refreshedPlayers.length > 0
    && refreshedPlayers.every((player) => player.solvedCurrentWord);

  const patch = {
    balls_remaining: Math.max(0, ballsRemaining),
    results_window_opened_at: windowOpenedAtIso(),
    first_solver_player_id: firstSolverId,
    blind_solve_balls: someoneNewlySolved && stakeAtReveal === 6 * multiplier ? stakeAtReveal : 0,
    ...clearTimerPausePatch(),
    ...clearAllSubmittedGracePatch(),
  };

  if (lastGuessWasTwoBall || everyoneSolved) {
    Object.assign(patch, endRoundPatch(state));
  } else {
    patch.phase = "results";
  }

  return patch;
}

async function serializePublicDisplayPlayer(player, state, client = pool, context = {}) {
  const currentRound = Number(state.round_number || 0);
  const phase = String(state.phase || "idle");
  const windowSubmission = context.windowSubmission || null;
  const useWindowSubmission = (phase === "results" || phase === "ended") && windowSubmission;

  let submittedThisRound = Number(player.roundNumber || 0) === currentRound && !!player.currentGuess;
  let guess = submittedThisRound ? normalizeWordInput(player.currentGuess) : "";

  if (useWindowSubmission) {
    submittedThisRound = Boolean(windowSubmission.guess);
    guess = submittedThisRound ? normalizeWordInput(windowSubmission.guess) : "";
  }

  const balls = Number(player.balls || 0);
  const solvedCurrentWord = Boolean(player.solvedCurrentWord);
  const isChampion = isChampionPlayer(player.displayName, state);
  const isFirstSolver = Number(state.first_solver_player_id || 0) === Number(player.id)
    && (phase === "results" || phase === "ended");

  let guessIsLegal = true;
  if (guess) {
    guessIsLegal = await isLegalWord(client, guess);
  }

  let resultPattern = "";
  if (useWindowSubmission && windowSubmission.result_label === "Not a word…") {
    guessIsLegal = false;
  }
  if (useWindowSubmission && windowSubmission.result_pattern) {
    // Use the freeze from reveal time — never re-score against a newly staged word.
    resultPattern = String(windowSubmission.result_pattern);
  } else if (guess && guessIsLegal) {
    resultPattern = getLingoResultPattern(state.current_word, guess);
  }

  let status = "waiting";
  let statusText = "Waiting for guess";
  let cardTone = "default";

  const revealedPerfect = submittedThisRound && guess && guessIsLegal && resultPattern === "!!!!!";
  const confirmedSolve = solvedCurrentWord;

  if (phase === "guessing") {
    if (confirmedSolve) {
      status = "solved";
      statusText = "Congratulations!";
      cardTone = "solved";
    } else if (submittedThisRound) {
      status = "locked";
      statusText = "Locked in";
    }
  } else if (phase === "results" || phase === "ended") {
    if (confirmedSolve || revealedPerfect) {
      status = "solved";
      statusText = "Congratulations!";
      cardTone = "solved";
    } else if (!submittedThisRound) {
      statusText = "No guess this round";
    } else if (!guessIsLegal) {
      status = "invalid";
      statusText = "Not a word…";
      cardTone = "invalid";
    } else {
      status = "resolved";
      statusText = "Round result";
    }
  }

  return {
    id: player.id,
    displayName: player.displayName,
    balls,
    isChampion,
    solvedCurrentWord,
    isFirstSolver,
    hasSubmitted: submittedThisRound,
    guessIsLegal,
    status,
    statusText,
    cardTone,
    resultPattern: (phase === "results" || phase === "ended") && guessIsLegal ? resultPattern : "",
    isWinner: (phase === "results" || phase === "ended") && (confirmedSolve || revealedPerfect),
    submissionCount: Number(player.submissionCount || 0),
    submittedAtIso: player.submittedAtIso,
    joinedAtIso: player.createdAtIso || player.updatedAtIso || null,
    lobbyCipher: sanitizeLobbyCipher(player.lobbyCipher),
  };
}

async function loadDisplayPlayerSubmissionContext(state, client = pool) {
  const phase = String(state.phase || "idle");
  const round = Number(state.round_number || 0);
  const windowSeq = Number(state.guess_window_seq || 0);
  const windowSubmissions = new Map();

  if ((phase === "results" || phase === "ended") && round && windowSeq) {
    const result = await client.query(
      `select player_id, guess, result_pattern, result_label, guess_window_seq
       from guess_submissions
       where session_id = $1
         and round_number = $2`,
      [state.session_id, round],
    );
    for (const row of result.rows) {
      const playerId = Number(row.player_id);
      if (Number(row.guess_window_seq || 0) === windowSeq) {
        windowSubmissions.set(playerId, row);
      }
    }
  }

  return { windowSubmissions };
}

async function getPublicDisplayPlayers(state, client = pool) {
  const players = (await listPlayers(state.session_id, client)).filter((player) => !player.away);
  const { windowSubmissions } = await loadDisplayPlayerSubmissionContext(state, client);
  return Promise.all(players.map((player) => serializePublicDisplayPlayer(player, state, client, {
    windowSubmission: windowSubmissions.get(Number(player.id)) || null,
  })));
}

const LOBBY_CIPHER_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function sanitizeLobbyCipher(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5);
}

function randomLobbyCipherLetter() {
  return LOBBY_CIPHER_LETTERS[Math.floor(Math.random() * LOBBY_CIPHER_LETTERS.length)];
}

async function clearSessionGuesses(sessionId, client = pool) {
  await client.query(
    `update players
     set current_guess = '',
         round_number = 0,
         submitted_at = null,
         lobby_cipher = '',
         lobby_acronym = '',
         updated_at = now()
     where session_id = $1`,
    [sessionId]
  );
  await client.query(
    `update app_state
     set lobby_acronym_winner_id = null,
         updated_at = now()
     where session_id = $1`,
    [sessionId]
  );
}

function lobbyAcronymInitial(word) {
  const match = String(word || "").match(/[A-Za-z]/);
  return match ? match[0].toUpperCase() : "";
}

function lobbyAcronymWords(value) {
  return String(value || "").trim().split(/\s+/).filter(Boolean);
}

function cleanLobbyAcronym(value) {
  return lobbyAcronymWords(value).slice(0, 5).map((word) => word.slice(0, 18)).join(" ").slice(0, 100);
}

function lobbyAcronymError(phrase, letters) {
  const cipher = sanitizeLobbyCipher(letters);
  if (cipher.length !== 5) return "Catch all five letters first.";
  const words = lobbyAcronymWords(phrase);
  if (!words.length) return "";
  if (words.length !== 5) return "Use five words, one for each letter.";
  for (let index = 0; index < 5; index += 1) {
    if (lobbyAcronymInitial(words[index]) !== cipher[index]) {
      return `Word ${index + 1} needs to start with ${cipher[index]}.`;
    }
  }
  return "";
}

function lobbyAcronymMatches(phrase, letters) {
  return lobbyAcronymError(phrase, letters) === "" && lobbyAcronymWords(phrase).length === 5;
}

async function shiftPlayerBalls(client, sessionId, playerId, delta) {
  const amount = Math.trunc(Number(delta) || 0);
  if (!amount) return;
  const existing = await client.query(
    `select id, balls, user_id, display_name
     from players
     where id = $1
       and session_id = $2
     for update`,
    [playerId, sessionId],
  );
  const seat = existing.rows[0];
  if (!seat) return;
  const nextBalls = Math.round(Number(seat.balls) || 0) + amount;
  const careerDelta = playerAccounts.ballDelta(seat.balls, nextBalls);
  await client.query(
    `update players
     set balls = $1,
         updated_at = now()
     where id = $2
       and session_id = $3`,
    [nextBalls, seat.id, sessionId],
  );
  if (seat.user_id && careerDelta) {
    await playerAccounts.adjustBallsEarned(client, seat.user_id, careerDelta);
  }
  await showRecap.syncPlayers(client, {
    eventCode: currentEventCode(),
    sessionId,
    players: [{
      id: seat.id,
      displayName: seat.display_name,
      balls: nextBalls,
      signedIn: Boolean(seat.user_id),
    }],
  });
}

async function lobbyAcronymWinnerView(state, client) {
  const winnerId = Number(state.lobby_acronym_winner_id || 0);
  if (!winnerId || String(state.phase || "idle") !== "idle") return null;
  const result = await client.query(
    `select display_name, lobby_cipher, lobby_acronym
     from players
     where id = $1
       and session_id = $2
       and away_at is null`,
    [winnerId, state.session_id],
  );
  const row = result.rows[0];
  if (!row || !lobbyAcronymMatches(row.lobby_acronym, row.lobby_cipher)) return null;
  return {
    displayName: row.display_name,
    letters: sanitizeLobbyCipher(row.lobby_cipher),
    acronym: String(row.lobby_acronym || ""),
  };
}

async function clearSessionPlayers(sessionId, client = pool) {
  await client.query(
    `delete from players
     where session_id = $1`,
    [sessionId],
  );
}

function getPlaySiteUrl() {
  const configured = String(process.env.PLAY_SITE_URL || DEFAULT_PLAY_SITE_URL).trim();
  return (configured || DEFAULT_PLAY_SITE_URL).replace(/\/$/, "");
}

function playPageUrl(eventCode = currentEventCode()) {
  return joinPlayUrl(`${getPlaySiteUrl()}/play`, eventCode);
}

app.use("/api", attachEventContext);

app.get("/api/play-qr", async (req, res) => {
  try {
    const url = playPageUrl(resolveEventCodeFromRequest(req));
    const png = await QRCode.toBuffer(url, {
      type: "png",
      width: 400,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#58e8ff", light: "#061428" },
    });
    res.type("png");
    res.set("Cache-Control", "public, max-age=3600");
    res.send(png);
  } catch (error) {
    console.error("play-qr", error);
    res.status(500).end();
  }
});

app.get("/health/live", (_req, res) => {
  if (shuttingDown) {
    res.status(503).json({ ok: false, status: "draining" });
    return;
  }
  res.json({ ok: true });
});

app.get("/health", async (_req, res) => {
  if (!appReady) {
    res.status(503).json({ ok: false, error: "Starting" });
    return;
  }
  try {
    await pool.query("select 1");
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

function normalizePairCode(value) {
  const code = String(value || "").trim();
  if (!/^\d{4}$/.test(code)) {
    throw new Error("The pair code is 4 digits.");
  }
  return code;
}

async function pickDisplayPairCode(client = pool) {
  const used = await client.query("select pair_code from display_pairs");
  const taken = new Set(used.rows.map((row) => String(row.pair_code || "").trim()));
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
    if (!taken.has(code)) return code;
  }
  throw new Error("No pair codes left.");
}

app.post("/api/public/display-pair", async (req, res) => {
  try {
    const raw = String(req.body?.pairCode || "").trim();
    let pairCode = "";
    if (raw) {
      pairCode = normalizePairCode(raw);
      await pool.query(
        `insert into display_pairs (pair_code)
         values ($1)
         on conflict (pair_code) do nothing`,
        [pairCode],
      );
    } else {
      pairCode = await pickDisplayPairCode();
      await pool.query(
        "insert into display_pairs (pair_code) values ($1)",
        [pairCode],
      );
    }
    const attachRaw = String(req.body?.eventCode || "").trim().toLowerCase();
    if (/^[a-z]{5}$/.test(attachRaw)) {
      const game = await pool.query(
        "select event_code from app_state where event_code = $1",
        [attachRaw],
      );
      if (game.rows[0]) {
        await pool.query(
          `update display_pairs
           set event_code = $1
           where pair_code = $2
             and (event_code is null or btrim(event_code) = '')`,
          [attachRaw, pairCode],
        );
      }
    }
    const existing = await pool.query(
      "select pair_code, event_code from display_pairs where pair_code = $1",
      [pairCode],
    );
    const eventCode = String(existing.rows[0]?.event_code || "").trim().toLowerCase();
    const linked = /^[a-z]{5}$/.test(eventCode) ? eventCode : "";
    res.json({
      ok: true,
      pairCode,
      eventCode: linked || null,
      joinCode: linked ? displayJoinCode(linked) : "",
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/display-room", async (req, res) => {
  try {
    const raw = String(req.body?.eventCode || "").trim();
    if (!raw) {
      res.status(400).json({ ok: false, error: "This screen is not paired to a game yet." });
      return;
    }
    const requested = normalizeEventCode(raw);
    if (!requested || requested === DEFAULT_EVENT_CODE) {
      res.status(400).json({ ok: false, error: "Join code must be exactly 5 letters." });
      return;
    }
    const existing = await pool.query(
      "select event_code from app_state where event_code = $1",
      [requested],
    );
    if (!existing.rows[0]) {
      res.status(404).json({
        ok: false,
        error: "No game uses that join code. Set it on the host first.",
      });
      return;
    }
    const code = existing.rows[0].event_code;
    res.json({
      ok: true,
      created: false,
      eventCode: code,
      joinCode: displayJoinCode(code),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/public-state", async (req, res) => {
  try {
    const state = await maybeAdvanceTimedPhase();
    const displayName = normalizeDisplayName(req.query.displayName);
    const playerToken = normalizePlayerToken(req.query.playerToken);
    const authToken = normalizePlayerToken(req.query.authToken);
    res.json({
      ok: true,
      state: await buildPublicStatePayload(state, displayName, playerToken, pool, { authToken }),
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/live", (req, res) => {
  const eventCode = currentEventCode();
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }
  if (res.socket) {
    res.socket.setTimeout(0);
    if (typeof res.socket.setNoDelay === "function") {
      res.socket.setNoDelay(true);
    }
  }
  res.write("retry: 1500\n\n");
  res.write(": connected\n\n");

  let clients = liveClients.get(eventCode);
  if (!clients) {
    clients = new Set();
    liveClients.set(eventCode, clients);
  }
  clients.add(res);

  const ping = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch (_error) {
      clearInterval(ping);
    }
  }, 15000);

  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

app.get("/api/public/me", async (req, res) => {
  try {
    const authToken = normalizePlayerToken(req.query.authToken);
    const user = await getUserByAuthToken(authToken);
    if (!user) {
      res.status(401).json({ ok: false, error: "Not signed in." });
      return;
    }
    res.json({
      ok: true,
      ...(await publicAccountResponse(user)),
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/update-profile", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  const profileDisplayName = validateProfileDisplayName(req.body.profileDisplayName);
  const requestedEmail = playerAccounts.normalizeEmail(req.body.email);
  const db = await pool.connect();
  try {
    await db.query("begin");
    const user = await getUserByAuthToken(authToken, db);
    if (!user) {
      throw new Error("Sign in to update your profile.");
    }
    let email = String(user.email || "").trim().toLowerCase();
    if (!email && requestedEmail) {
      if (!playerAccounts.isValidEmail(requestedEmail)) {
        throw new Error("Enter a valid email address.");
      }
      const taken = await db.query(
        `select id from users where lower(email) = $1 and id <> $2`,
        [requestedEmail, user.id],
      );
      if (taken.rows.length) {
        throw new Error("An account with this email already exists.");
      }
      email = requestedEmail;
    }
    const result = await db.query(
      `update users
       set profile_display_name = $1,
           email = $2,
           updated_at = now()
       where id = $3
       returning *`,
      [profileDisplayName, email, user.id],
    );
    const updated = result.rows[0];
    await db.query("commit");
    try {
      await lkAccounts.pushProfile(updated);
    } catch (linkErr) {
      console.error("lk profile:", linkErr && linkErr.message ? linkErr.message : linkErr);
    }
    res.json({
      ok: true,
      ...(await publicAccountResponse(updated)),
    });
  } catch (error) {
    await db.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    db.release();
  }
});

app.post("/api/public/change-password", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  const currentPassword = String(req.body.currentPassword || "");
  const newPassword = validatePassword(req.body.newPassword);
  try {
    const user = await getUserByAuthToken(authToken);
    if (!user || !verifyPassword(currentPassword, user.password_hash)) {
      throw new Error("Current password is incorrect.");
    }
    const passwordHash = hashPassword(newPassword);
    await pool.query(
      `update users
       set password_hash = $1,
           updated_at = now()
       where id = $2`,
      [passwordHash, user.id],
    );
    let shared = false;
    try {
      const synced = await lkAccounts.syncChangedPassword(
        { ...user, password_hash: passwordHash },
        currentPassword,
      );
      shared = synced.shared;
      if (synced.id) await attachLkAccountId(user.id, synced.id);
    } catch (linkErr) {
      console.error("lk password:", linkErr && linkErr.message ? linkErr.message : linkErr);
    }
    res.json({
      ok: true,
      ...(lkAccounts.isEnabled() ? { lkBridge: true } : {}),
      message: shared
        ? "Password updated for all Liquid Kourage games."
        : "Password updated.",
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/request-password-reset", async (req, res) => {
  const identifier = String(req.body.email || req.body.username || "").trim();
  if (!identifier) {
    res.status(400).json({ ok: false, error: "Enter the email on the account." });
    return;
  }
  try {
    const user = await findUserByLogin(identifier);
    if (!user) {
      res.json({ ok: true, message: "If that account exists, a reset token was created." });
      return;
    }
    const token = crypto.randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS);
    await pool.query(
      `update users
       set password_reset_token = $1,
           password_reset_expires_at = $2,
           updated_at = now()
       where id = $3`,
      [token, expiresAt, user.id],
    );
    res.json({
      ok: true,
      resetToken: token,
      expiresAtIso: expiresAt.toISOString(),
      message: "Use this reset token on the password reset form within one hour.",
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/reset-password", async (req, res) => {
  const token = String(req.body.resetToken || "").trim();
  const newPassword = validatePassword(req.body.newPassword);
  if (!token) {
    res.status(400).json({ ok: false, error: "Reset token is required." });
    return;
  }
  try {
    const result = await pool.query(
      `select *
       from users
       where password_reset_token = $1
         and password_reset_expires_at > now()`,
      [token],
    );
    const user = result.rows[0];
    if (!user) {
      throw new Error("Reset token is invalid or expired.");
    }
    const passwordHash = hashPassword(newPassword);
    await pool.query(
      `update users
       set password_hash = $1,
           password_reset_token = null,
           password_reset_expires_at = null,
           updated_at = now()
       where id = $2`,
      [passwordHash, user.id],
    );
    try {
      await lkAccounts.pushPassword({ ...user, password_hash: passwordHash });
    } catch (linkErr) {
      console.error("lk password:", linkErr && linkErr.message ? linkErr.message : linkErr);
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/request-email-verification", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  try {
    const user = await getUserByAuthToken(authToken);
    if (!user) {
      throw new Error("Sign in first.");
    }
    const email = String(user.email || "").trim();
    if (!email) {
      throw new Error("Add an email address to your profile first.");
    }
    const token = crypto.randomBytes(16).toString("hex");
    res.json({
      ok: true,
      verificationToken: token,
      message: "Email delivery is not wired yet. Save this token for manual verification during beta.",
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/verify-email", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  try {
    const user = await getUserByAuthToken(authToken);
    if (!user) {
      throw new Error("Sign in first.");
    }
    if (!String(user.email || "").trim()) {
      throw new Error("Add an email address to your profile first.");
    }
    const result = await pool.query(
      `update users
       set email_verified = true,
           updated_at = now()
       where id = $1
       returning *`,
      [user.id],
    );
    res.json({ ok: true, user: serializeUserPublic(result.rows[0]) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/register", async (req, res) => {
  const email = String(req.body.email || "").trim();
  const displayName = normalizeDisplayName(req.body.displayName);
  const password = String(req.body.password || "");
  const username = normalizeUsername(req.body.username);
  try {
    const user = email
      ? await createEmailAccount({ email, password, displayName })
      : await createUserAccount(username, password);
    const linked = email ? await publishLingoLogin(user, password) : null;
    res.json({
      ok: true,
      ...(await publicAccountResponse(user)),
      ...sharedLoginPayload(linked),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/login", async (req, res) => {
  const identifier = String(req.body.email || req.body.username || "").trim();
  const password = String(req.body.password || "");
  try {
    const user = await loginUserAccount(identifier, password);
    const linked = String(user.email || "").trim() ? await publishLingoLogin(user, password) : null;
    res.json({
      ok: true,
      ...(await publicAccountResponse(user)),
      ...sharedLoginPayload(linked),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/public/logout", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  try {
    await logoutUserAccount(authToken);
    lkAccounts.clearSharedCookie(res);
    res.json({ ok: true, ...(lkAccounts.isEnabled() ? { lkAccountsUrl: String(process.env.LK_ACCOUNTS_URL || "").trim().replace(/\/$/, "") } : {}) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/public/lk-config", (_req, res) => {
  res.set("Cache-Control", "no-store");
  const url = lkAccounts.isEnabled()
    ? String(process.env.LK_ACCOUNTS_URL || "").trim().replace(/\/$/, "")
    : "";
  res.json({ lkAccountsUrl: url });
});

app.post("/api/public/lk-bridge", async (req, res) => {
  try {
    const authToken = normalizePlayerToken(req.body && req.body.authToken);
    if (!authToken || !lkAccounts.isEnabled()) return res.json({ ok: true });
    const user = await getUserByAuthToken(authToken);
    if (!user || !String(user.email || "").trim()) return res.json({ ok: true });
    const linked = await lkAccounts.publishFromLingoUser(user, {
      attach: (userId, accountId) => attachLkAccountId(userId, accountId),
    });
    if (!linked) return res.json({ ok: true });
    return res.json({
      ok: true,
      lkAccountsUrl: linked.accountsUrl,
      lkExchange: linked.exchangeCode,
    });
  } catch (error) {
    console.error("lk bridge:", error && error.message ? error.message : error);
    return res.json({ ok: true });
  }
});

app.post("/api/public/lk-adopt", async (req, res) => {
  try {
    const user = await adoptSharedAccount(req);
    if (!user) return res.json({ ok: true, user: null });
    res.json({
      ok: true,
      ...(await publicAccountResponse(user)),
    });
  } catch (error) {
    console.error("lk adopt:", error && error.message ? error.message : error);
    res.json({ ok: true, user: null });
  }
});

app.post("/api/public/join", async (req, res) => {
  const authToken = normalizePlayerToken(req.body.authToken);
  const displayName = normalizeDisplayName(req.body.displayName);
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const clientId = playerAccounts.normalizeClientId(req.body.clientId);

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getState(client);
    let player;
    if (authToken) {
      const user = await getUserByAuthToken(authToken, client);
      if (!user) {
        throw new Error("Sign in to join the game.");
      }
      player = await upsertLobbyPlayerForUser(state.session_id, user, client, clientId);
    } else {
      if (!displayName) {
        throw new Error("Enter a display name or sign in to join the game.");
      }
      if (displayName.length > 40) {
        throw new Error("User name must be 40 characters or fewer.");
      }
      player = await upsertLobbyPlayer(state.session_id, displayName, playerToken, client, clientId);
    }
    await client.query("commit");
    flushLiveNotify(client);

    const nextState = await maybeAdvanceTimedPhase();
    const identity = serializePlayerIdentity(player);
    res.json({
      ok: true,
      player: identity,
      publicState: await buildPublicStatePayload(
        nextState,
        identity.displayName,
        identity.playerToken,
        pool,
        { authToken },
      ),
    });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/host-message", async (req, res) => {
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const authToken = normalizePlayerToken(req.body.authToken);
  const message = String(req.body.message || "").trim();
  if (!playerToken && !authToken) {
    res.status(400).json({ ok: false, error: "Join the game first." });
    return;
  }
  if (!message) {
    res.status(400).json({ ok: false, error: "Message is required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getState(client);
    let player;
    if (authToken) {
      ({ row: player } = await resolvePlayerForAuth(state.session_id, authToken, client));
    } else {
      player = await getPlayerByToken(state.session_id, playerToken, client);
      if (!player) {
        throw new Error("Join the game on this device before messaging the host.");
      }
    }
    if (player.away_at) {
      throw new Error("Join the game first.");
    }
    await insertHostMessage(state.session_id, player.display_name, message, client);
    await client.query("commit");
    flushLiveNotify(client);
    res.json({ ok: true });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/lobby-cipher", async (req, res) => {
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const authToken = normalizePlayerToken(req.body.authToken);
  const action = String(req.body.action || "").trim();
  if (!playerToken && !authToken) {
    res.status(400).json({ ok: false, error: "Join the game first." });
    return;
  }
  if (action !== "lock" && action !== "reset") {
    res.status(400).json({ ok: false, error: "Choose freeze or reset." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getState(client);
    if (String(state.phase || "idle") !== "idle") {
      throw new Error("The game has already started.");
    }
    await client.query(
      `select lobby_acronym_winner_id
       from app_state
       where session_id = $1
       for update`,
      [state.session_id],
    );
    let player;
    if (authToken) {
      ({ row: player } = await resolvePlayerForAuth(state.session_id, authToken, client));
    } else {
      player = await getPlayerByToken(state.session_id, playerToken, client);
      if (!player) {
        throw new Error("Join the game on this device first.");
      }
    }
    if (player.away_at) {
      throw new Error("Join the game first.");
    }
    let locked = sanitizeLobbyCipher(player.lobby_cipher);
    if (action === "reset") {
      locked = "";
    } else if (locked.length < 5) {
      const requested = sanitizeLobbyCipher(req.body.letter).slice(0, 1);
      locked += requested || randomLobbyCipherLetter();
    }
    let acronym = String(player.lobby_acronym || "");
    if (!lobbyAcronymMatches(acronym, locked)) {
      if (Number(state.lobby_acronym_winner_id) === Number(player.id)) {
        await shiftPlayerBalls(client, state.session_id, player.id, -1);
        await client.query(
          `update app_state
           set lobby_acronym_winner_id = null,
               updated_at = now()
           where session_id = $1`,
          [state.session_id],
        );
      }
      acronym = "";
    }
    await client.query(
      `update players
       set lobby_cipher = $1,
           lobby_acronym = $2,
           updated_at = now()
       where id = $3
         and session_id = $4`,
      [locked, acronym, player.id, state.session_id],
    );
    await client.query("commit");
    flushLiveNotify(client);
    const fresh = await getState();
    const publicState = await buildPublicStatePayload(
      fresh,
      player.display_name,
      player.player_token,
      pool,
      { authToken },
    );
    res.json({ ok: true, lobbyCipher: locked, publicState });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/lobby-acronym", async (req, res) => {
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const authToken = normalizePlayerToken(req.body.authToken);
  if (!playerToken && !authToken) {
    res.status(400).json({ ok: false, error: "Join the game first." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getState(client);
    if (String(state.phase || "idle") !== "idle") {
      throw new Error("The game has already started.");
    }
    await client.query(
      `select lobby_acronym_winner_id
       from app_state
       where session_id = $1
       for update`,
      [state.session_id],
    );
    let player;
    if (authToken) {
      ({ row: player } = await resolvePlayerForAuth(state.session_id, authToken, client));
    } else {
      player = await getPlayerByToken(state.session_id, playerToken, client);
      if (!player) {
        throw new Error("Join the game on this device first.");
      }
    }
    if (player.away_at) {
      throw new Error("Join the game first.");
    }
    const letters = sanitizeLobbyCipher(player.lobby_cipher);
    const cleaned = cleanLobbyAcronym(req.body.phrase);
    const problem = lobbyAcronymError(cleaned, letters);
    if (problem) throw new Error(problem);
    const phrase = lobbyAcronymMatches(cleaned, letters) ? cleaned : "";
    if (phrase !== String(player.lobby_acronym || "") && Number(state.lobby_acronym_winner_id) === Number(player.id)) {
      await shiftPlayerBalls(client, state.session_id, player.id, -1);
      await client.query(
        `update app_state
         set lobby_acronym_winner_id = null,
             updated_at = now()
         where session_id = $1`,
        [state.session_id],
      );
    }
    await client.query(
      `update players
       set lobby_acronym = $1,
           updated_at = now()
       where id = $2
         and session_id = $3`,
      [phrase, player.id, state.session_id],
    );
    await client.query("commit");
    flushLiveNotify(client);
    const fresh = await getState();
    const publicState = await buildPublicStatePayload(
      fresh,
      player.display_name,
      player.player_token,
      pool,
      { authToken },
    );
    res.json({ ok: true, lobbyAcronym: phrase, publicState });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/leave", async (req, res) => {
  const displayName = normalizeDisplayName(req.body.displayName);
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const authToken = normalizePlayerToken(req.body.authToken);
  if (!playerToken && !authToken) {
    res.status(400).json({ ok: false, error: "Sign in to leave the game." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getState(client);
    let player;
    if (authToken) {
      ({ row: player } = await resolvePlayerForAuth(state.session_id, authToken, client));
    } else {
      player = await getPlayerByToken(state.session_id, playerToken, client);
      if (!player) {
        throw new Error("Player session not found. Re-join the game.");
      }
    }
    await client.query(
      `update players
       set away_at = now(),
           updated_at = now()
       where id = $1
         and session_id = $2`,
      [player.id, state.session_id],
    );
    await client.query("commit");
    flushLiveNotify(client);

    const nextState = await maybeAdvanceTimedPhase();
    res.json({
      ok: true,
      publicState: await buildPublicStatePayload(
        nextState,
        player.display_name,
        player.player_token,
        pool,
        { authToken },
      ),
    });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/check-guess", async (req, res) => {
  try {
    const guess = normalizeWordInput(req.body?.guess);
    if (!isFiveLetterWord(guess)) {
      res.json({ ok: true, legal: false, enforced: false, complete: false });
      return;
    }
    const state = await getState();
    if (!state.reject_illegal_words) {
      res.json({ ok: true, legal: true, enforced: false });
      return;
    }
    const legal = await isLegalWord(pool, guess);
    res.json({ ok: true, legal, enforced: true });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

async function publicPlayerRow(state, body, client) {
  const authToken = normalizePlayerToken(body.authToken);
  const playerToken = normalizePlayerToken(body.playerToken);
  if (!authToken && !playerToken) {
    throw new Error("Sign in and join the game first.");
  }
  const playerRow = authToken
    ? (await resolvePlayerForAuth(state.session_id, authToken, client)).row
    : await getPlayerByToken(state.session_id, playerToken, client);
  if (!playerRow) throw new Error("Player session not found. Re-join the game.");
  if (playerRow.away_at) throw new Error("Join the game first.");
  return { playerRow, authToken };
}

async function respondWithPublicState(res, client, playerRow, authToken) {
  await client.query("commit");
  flushLiveNotify(client);
  const identity = serializePlayerIdentity(await ensurePlayerToken(playerRow, pool));
  const live = await getState();
  res.json({
    ok: true,
    publicState: await buildPublicStatePayload(
      live,
      identity.displayName,
      identity.playerToken,
      pool,
      { authToken },
    ),
  });
}

app.post("/api/public/shot-call", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getStateForUpdate(client);
    const { playerRow, authToken } = await publicPlayerRow(state, req.body || {}, client);
    await shotCall.place(client, state, playerRow, req.body?.word, req.body?.stake);
    let nextState = await getState(client);
    nextState = await maybeAutoRevealIfAllSubmitted(nextState, client);
    await client.query("commit");
    flushLiveNotify(client);
    const identity = serializePlayerIdentity(await ensurePlayerToken(playerRow, pool));
    res.json({
      ok: true,
      publicState: await buildPublicStatePayload(
        nextState,
        identity.displayName,
        identity.playerToken,
        pool,
        { authToken },
      ),
    });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/shot-call/doubt", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getStateForUpdate(client);
    const { playerRow, authToken } = await publicPlayerRow(state, req.body || {}, client);
    await shotCall.doubt(client, state, playerRow, req.body?.shotCallId);
    await respondWithPublicState(res, client, playerRow, authToken);
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/shot-call/cancel", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const state = await getStateForUpdate(client);
    const { playerRow, authToken } = await publicPlayerRow(state, req.body || {}, client);
    await shotCall.cancel(client, state, playerRow);
    await respondWithPublicState(res, client, playerRow, authToken);
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.post("/api/public/submit-guess", async (req, res) => {
  const displayName = normalizeDisplayName(req.body.displayName);
  const playerToken = normalizePlayerToken(req.body.playerToken);
  const authToken = normalizePlayerToken(req.body.authToken);
  const guess = normalizeWordInput(req.body.guess);

  if (!playerToken && !authToken) {
    res.status(400).json({ ok: false, error: "Sign in and join the game first." });
    return;
  }
  if (!isFiveLetterWord(guess)) {
    res.status(400).json({ ok: false, error: "Guess must be exactly 5 letters." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");

    // Serialize against reveal so we never amend a guess under a half-frozen pattern.
    const state = await getStateForUpdate(client);
    if (state.phase !== "guessing") {
      throw new Error("Guesses are only accepted during the guessing phase.");
    }
    if (!state.current_word) {
      throw new Error("The host has not set a word yet.");
    }

    const playerRow = authToken
      ? (await resolvePlayerForAuth(state.session_id, authToken, client)).row
      : await getPlayerByToken(state.session_id, playerToken, client);
    if (!playerRow) {
      throw new Error("Player session not found. Re-join the game.");
    }
    if (playerRow.away_at) {
      throw new Error("Join the game first.");
    }
    const lockedShot = await shotCall.lockedWord(client, state, playerRow.id);
    if (lockedShot && lockedShot !== guess) {
      throw new Error("Your shot call is locked.");
    }
    if (displayName
      && normalizePlayerKey(displayName) !== playerRow.normalized_display_name) {
      throw new Error("Display name does not match your player session.");
    }

    if (playerRow.solved_current_word
      || await playerHasPerfectSolveForRound(state, playerRow, client)) {
      throw new Error("You already solved this word for the round.");
    }

    if (state.reject_illegal_words && !(await isLegalWord(client, guess))) {
      const alreadyThisGuess = normalizeWordInput(playerRow.current_guess) === guess
        && Number(playerRow.round_number) === Number(state.round_number);
      if (!alreadyThisGuess) {
        throw new Error("Not a word. You can't submit that.");
      }
    }

    const upsertResult = await client.query(
      `update players
       set current_guess = $1,
           round_number = $2,
           first_letter = $3,
           submitted_at = now(),
           updated_at = now()
       where id = $4
       returning *`,
      [
        guess,
        state.round_number,
        guess.charAt(0).toUpperCase(),
        playerRow.id,
      ],
    );

    const player = upsertResult.rows[0];

    const ballStake = Number(state.balls_remaining || 0);
    const windowSeq = Number(state.guess_window_seq || 0);
    const lastSubmission = await client.query(
      `select id, guess, ball_stake, guess_window_seq
       from guess_submissions
       where session_id = $1
         and player_id = $2
         and round_number = $3
       order by submitted_at desc, id desc
       limit 1
       for update`,
      [state.session_id, player.id, state.round_number],
    );
    const lastRow = lastSubmission.rows[0];
    const lastGuess = lastRow ? normalizeWordInput(lastRow.guess) : "";
    const guessChanged = lastGuess !== guess;

    if (guessChanged) {
      if (lastRow && Number(lastRow.guess_window_seq || 0) === windowSeq) {
        await client.query(
          `update guess_submissions
           set guess = $1,
               submitted_at = now(),
               result_pattern = '',
               result_label = '',
               is_official = false
           where id = $2`,
          [guess, lastRow.id],
        );
      } else {
        await client.query(
          `insert into guess_submissions (
             session_id,
             player_id,
             round_number,
             guess,
             ball_stake,
             guess_window_seq,
             submitted_at
           )
           values ($1, $2, $3, $4, $5, $6, now())`,
          [
            state.session_id,
            player.id,
            state.round_number,
            guess,
            ballStake,
            windowSeq,
          ],
        );
        await playerAccounts.recordGuess(client, {
          userId: player.user_id,
          sessionId: state.session_id,
          roundNumber: state.round_number,
          displayName: player.display_name,
        });
        await showRecap.noteGuess(client, {
          eventCode: currentEventCode(),
          sessionId: state.session_id,
          id: player.id,
          displayName: player.display_name,
          balls: player.balls,
          signedIn: Boolean(player.user_id),
        });
      }
    }

    const solvedNow = await isLegalWord(client, guess)
      && getLingoResultPattern(state.current_word, guess) === "!!!!!";

    let nextState = await getState(client);
    // Changing a guess during the all-in grace restarts the 10s window so
    // auto-reveal cannot lock an in-progress amendment.
    if (guessChanged && nextState.all_players_submitted_at) {
      nextState = await updateState({ all_players_submitted_at: windowOpenedAtIso() }, client);
    }
    nextState = await maybeAutoRevealIfAllSubmitted(nextState, client);

    await client.query("commit");
    flushLiveNotify(client);

    const identity = serializePlayerIdentity(await ensurePlayerToken(player, client));
    res.json({
      ok: true,
      solvedNow,
      player: {
        ...identity,
        currentGuess: player.current_guess,
        roundNumber: player.round_number,
        submittedAtIso: player.submitted_at ? new Date(player.submitted_at).toISOString() : nowIso(),
      },
      publicState: await buildPublicStatePayload(
        nextState,
        identity.displayName,
        identity.playerToken,
        pool,
        { authToken },
      ),
    });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.get("/api/admin/state", requireAdmin, async (_req, res) => {
  try {
    let state = await maybeAdvanceTimedPhase();
    state = await ensureHostWordPool(state);
    const players = await getPublicDisplayPlayers(state);
    const serialized = await enrichStateWithWordPool(serializeState(state));
    const shots = await shotCall.present(pool, state, null);
    serialized.shotCallBanner = shots.banner;
    const bingoRow = await getLatestBingoGameForSession(state.session_id);
    res.json({
      ok: true,
      state: {
        ...serialized,
        revealFanfareKey: buildRevealFanfareKey(state),
        correctGuessWinners: buildCorrectGuessWinners(players),
        hostMessages: await listHostMessages(state.session_id),
        leaderboard: buildLeaderboardEntries(players),
        unsubmittedPlayers: buildUnsubmittedPlayerNames(state, players),
        bingo: bingoRow ? serializeBingoPublicState(bingoRow) : null,
      },
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/players", requireAdmin, async (_req, res) => {
  try {
    const state = await getState();
    const players = (await listPlayers(state.session_id)).filter((player) => !player.away);
    const bingoRow = state.mode === "bingo"
      ? await getLatestBingoGameForSession(state.session_id)
      : null;
    const playersWithHistory = await Promise.all(players.map(async (player) => ({
      ...player,
      guessHistory: await listViewerGuessHistory(player.id, state, pool, { hostMode: true }),
      bingo: bingoRow
        ? computeBingoPlayerStatus({
          display_name: player.displayName,
          balls: player.balls,
        }, bingoRow)
        : null,
    })));
    const bingoStatuses = playersWithHistory
      .map((player) => player.bingo)
      .filter(Boolean);
    res.json({
      ok: true,
      state: {
        session: serializeState(state),
        players: playersWithHistory,
        bingo: bingoRow ? {
          ...serializeBingoPublicState(bingoRow),
          summary: summarizeBingoPlayerStatuses(bingoStatuses),
        } : null,
      },
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

async function buildLiveShowSnapshot(state, client = pool) {
  const players = await listPlayers(state.session_id, client);
  const bingo = await getLatestBingoGameForSession(state.session_id, client);
  return {
    eventCode: currentEventCode(),
    sessionId: state.session_id,
    roundNumber: state.round_number,
    currentWord: state.current_word,
    wordHistory: parseWordHistoryFromState(state.host_word_history),
    bingoWinner: bingo?.winner_display_name || "",
    players: players.map((player) => ({
      id: player.id,
      displayName: player.displayName,
      balls: player.balls,
      signedIn: Boolean(player.userId),
    })),
  };
}

function communismBallCount(body) {
  if (body == null || body.balls == null || body.balls === "") return 1;
  const count = Math.round(Number(body.balls));
  if (!Number.isFinite(count) || count < 1 || count > 5) {
    throw new Error("Communism can award 1 to 5 balls.");
  }
  return count;
}

async function handleAdminAction(action, body) {
  if (action === "create-event") {
    let code = "";
    if (body.eventCode) {
      code = await validateEventCode(pool, body.eventCode, { allowDefault: false });
    } else {
      code = await pickRandomEventCode(pool);
    }
    return serializeState(await createEventRow(code));
  }

  const state = await getState();
  const word = normalizeWordInput(body.word);

  switch (action) {
    case "state":
      return serializeState(state);
    case "create-session": {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await showRecap.closeOpenShow(client, await buildLiveShowSnapshot(state, client));
        const wordPool = await resetHostWordPool(state, client);
        const nextState = await updateState({
          version: 1,
          mode: "lingo",
          phase: "idle",
          session_id: `session_${Date.now()}`,
          lobby_acronym_winner_id: null,
          round_number: 0,
          current_word: "",
          answer_revealed: false,
          ball_multiplier: 1,
          balls_remaining: 0,
          guess_window_seconds: DEFAULT_GUESS_WINDOW_SECONDS,
          results_window_seconds: DEFAULT_RESULTS_WINDOW_SECONDS,
          host_note: "",
          guess_window_opened_at: null,
          results_window_opened_at: null,
          first_solver_player_id: null,
    blind_solve_balls: 0,
          timer_paused: false,
          timer_paused_remaining_seconds: null,
          round_ball_stakes: [],
          guess_window_seq: 0,
          all_players_submitted_at: null,
          host_broadcast: "",
          leaderboard_visible: false,
          award_all_balls_seq: 0,
          scramble_word: pickScrambleWord(),
          ...wordPool,
        }, client);
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "set-word": {
      if (word && !isFiveLetterWord(word)) {
        throw new Error("Word must be exactly 5 letters.");
      }
      if (word && !(await isLegalWord(pool, word))) {
        throw new Error("Word must be a legal 5-letter Scrabble word.");
      }
      if (word && (state.phase === "guessing" || state.phase === "results")) {
        throw new Error("Cannot change the word during an active round.");
      }
      const slots = wordSlotsFromAppState(state);
      const slotIndex = nextWordSlotIndex(state);
      const lockReason = wordSlotLockReason(state, slotIndex);
      // Staging the next word after reveal is allowed even though that slot's
      // prior round is locked — nextWordSlotIndex points at the upcoming slot.
      if (lockReason && !(state.phase === "ended" && state.answer_revealed)) {
        throw new Error(lockReason);
      }
      if (word) {
        const duplicateIndex = slots.findIndex((item, index) => item === word && index !== slotIndex);
        if (duplicateIndex >= 0) {
          throw new Error(`"${word}" is already assigned to round ${duplicateIndex + 1}.`);
        }
      }
      if (slotIndex >= 0 && slotIndex < slots.length) {
        slots[slotIndex] = word || "";
      }
      // While the venue still shows the completed word + old guess colors, only
      // stage the next word in the slots. Replacing current_word early flips the
      // first-letter tiles / letter stats before Start Round clears guesses.
      if (word && state.phase === "ended" && state.answer_revealed) {
        const patch = {
          host_word_queue: slots,
        };
        if (body.hostNote !== undefined) {
          patch.host_note = String(body.hostNote || "");
        }
        return serializeState(await updateState(patch));
      }
      const patch = {
        current_word: word,
        answer_revealed: false,
        host_word_queue: slots,
      };
      if (body.hostNote !== undefined) {
        patch.host_note = String(body.hostNote || "");
      }
      return serializeState(await updateState(patch));
    }
    case "start-round": {
      const queueAdvance = wordQueueAdvancePatchForStartRound(state);
      const stateAfterQueue = { ...state, ...queueAdvance };
      const nextRound = Number(state.round_number || 0) + 1;
      const slots = wordSlotsFromAppState(stateAfterQueue);
      let activeWord = normalizeWordInput(stateAfterQueue.current_word);
      if (!activeWord) {
        activeWord = slotWordOrEmpty(slots[nextRound - 1] || "");
      }
      if (!activeWord) {
        throw new Error(`Set a word for round ${nextRound} before starting.`);
      }
      if (slots[nextRound - 1] !== activeWord) {
        slots[nextRound - 1] = activeWord;
        queueAdvance.host_word_queue = slots;
      }
      const multiplier = Number(state.ball_multiplier || 1);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const openingStake = 6 * multiplier;
        const startPatch = {
          ...queueAdvance,
          mode: "lingo",
          phase: "guessing",
          round_number: nextRound,
          answer_revealed: false,
          balls_remaining: openingStake,
          guess_window_seq: 1,
          round_ball_stakes: [openingStake],
          ...(nextRound > 1 || state.phase === "idle" ? { host_broadcast: "" } : {}),
          guess_window_seconds: normalizedGuessWindowSeconds(
            body.guessWindowSeconds,
            state.guess_window_seconds,
          ),
          results_window_seconds: normalizedResultsWindowSeconds(
            body.resultsWindowSeconds,
            state.results_window_seconds,
          ),
          guess_window_opened_at: windowOpenedAtIso(),
          first_solver_player_id: null,
    blind_solve_balls: 0,
          ...clearTimerPausePatch(),
          ...clearAllSubmittedGracePatch(),
        };
        if (!normalizeWordInput(stateAfterQueue.current_word)) {
          startPatch.current_word = activeWord;
        }
        const nextState = await updateState(startPatch, client);
        await clearSessionGuesses(nextState.session_id, client);
        await resetWordProgress(nextState.session_id, client);
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "reveal-results": {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const nextState = await performRevealResults(client);
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "continue-round": {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const nextState = await performContinueRound(
          client,
          normalizedGuessWindowSeconds(body.guessWindowSeconds, state.guess_window_seconds),
        );
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "toggle-double-balls":
      return serializeState(await updateState({
        ball_multiplier: Number(state.ball_multiplier || 1) === 2 ? 1 : 2,
      }));
    case "set-balls": {
      const balls = Number(body.ballsRemaining);
      if (!Number.isFinite(balls) || balls < 0) {
        throw new Error("ballsRemaining must be a non-negative number.");
      }
      return serializeState(await updateState({
        balls_remaining: balls,
      }));
    }
    case "set-timers": {
      return serializeState(await updateState({
        guess_window_seconds: normalizedGuessWindowSeconds(body.guessWindowSeconds),
        results_window_seconds: normalizedResultsWindowSeconds(body.resultsWindowSeconds),
      }));
    }
    case "set-reject-illegal-words": {
      return serializeState(await updateState({
        reject_illegal_words: Boolean(body.rejectIllegalWords),
      }));
    }
    case "refresh-word-suggestions": {
      const exclusions = await hostWordPoolExclusions(state);
      const exclusionSet = new Set(exclusions);
      const count = Math.max(1, Number(body.count) || HOST_WORD_SUGGESTION_COUNT);
      const suggestions = (await buildHostWordSuggestions(exclusions, count))
        .filter((word) => !exclusionSet.has(word));
      if (!suggestions.length) {
        throw new Error("No words left in the host pool.");
      }
      return serializeState(await updateState({
        host_word_suggestions: suggestions,
      }));
    }
    case "exclude-word": {
      const excludedWord = normalizeWordInput(body.word);
      if (!isFiveLetterWord(excludedWord)) {
        throw new Error("Word must be exactly 5 letters.");
      }
      await addGlobalHostWordBan(excludedWord);
      const suggestions = parseWordListFromState(state.host_word_suggestions)
        .filter((item) => item !== excludedWord);
      return serializeState(await updateState({
        host_word_suggestions: suggestions,
      }));
    }
    case "unexclude-word": {
      const restoredWord = normalizeWordInput(body.word);
      if (!isFiveLetterWord(restoredWord)) {
        throw new Error("Word must be exactly 5 letters.");
      }
      await removeGlobalHostWordBan(restoredWord);
      return serializeState(await getState());
    }
    case "add-to-word-queue": {
      const word = normalizeWordInput(body.word);
      if (!isFiveLetterWord(word)) {
        throw new Error("Word must be exactly 5 letters.");
      }
      if (!(await isLegalWord(pool, word))) {
        throw new Error("Word must be a legal 5-letter Scrabble word.");
      }
      const slots = wordSlotsFromAppState(state);
      if (slots.includes(word)) {
        throw new Error("Word is already in the round list.");
      }
      const history = parseWordHistoryFromState(state.host_word_history);
      if (history.includes(word)) {
        throw new Error("Word was already played this session.");
      }
      const preferredIndex = Number.isFinite(Number(body.index))
        ? Math.floor(Number(body.index))
        : nextWordSlotIndex(state);
      let slotIndex = -1;
      if (
        preferredIndex >= 0
        && preferredIndex < slots.length
        && !slots[preferredIndex]
        && !wordSlotLockReason(state, preferredIndex)
      ) {
        slotIndex = preferredIndex;
      } else {
        for (let index = 0; index < slots.length; index += 1) {
          if (!slots[index] && !wordSlotLockReason(state, index)) {
            slotIndex = index;
            break;
          }
        }
      }
      if (slotIndex < 0) {
        throw new Error("No empty round slots left.");
      }
      slots[slotIndex] = word;
      const patch = { host_word_queue: slots };
      if (
        slotIndex === nextWordSlotIndex(state)
        && !(state.phase === "ended" && state.answer_revealed)
      ) {
        patch.current_word = word;
      }
      return serializeState(await updateState(patch));
    }
    case "set-word-slot": {
      const index = Math.floor(Number(body.index));
      const slots = wordSlotsFromAppState(state);
      const lockReason = wordSlotLockReason(state, index);
      if (lockReason) {
        throw new Error(lockReason);
      }
      const rawWord = body.word == null ? "" : body.word;
      const word = rawWord === "" ? "" : normalizeWordInput(rawWord);
      if (word) {
        if (!isFiveLetterWord(word)) {
          throw new Error("Word must be exactly 5 letters.");
        }
        if (!(await isLegalWord(pool, word))) {
          throw new Error("Word must be a legal 5-letter Scrabble word.");
        }
        const duplicateIndex = slots.findIndex((item, slotIndex) => item === word && slotIndex !== index);
        if (duplicateIndex >= 0) {
          throw new Error(`"${word}" is already assigned to round ${duplicateIndex + 1}.`);
        }
        const history = parseWordHistoryFromState(state.host_word_history);
        if (history.includes(word)) {
          throw new Error("Word was already played this session.");
        }
      }
      slots[index] = word;
      const patch = { host_word_queue: slots };
      if (
        index === nextWordSlotIndex(state)
        && !(state.phase === "ended" && state.answer_revealed)
      ) {
        patch.current_word = word;
        if (word) {
          patch.answer_revealed = false;
        }
      }
      return serializeState(await updateState(patch));
    }
    case "set-planned-rounds": {
      const planned = clampPlannedRounds(body.plannedRounds ?? body.planned_rounds);
      const roundNumber = Number(state.round_number || 0);
      if (planned < roundNumber) {
        throw new Error(`Need at least ${roundNumber} rounds — that many have already started.`);
      }
      const currentSlots = wordSlotsFromAppState(state);
      const slots = Array.from({ length: planned }, (_, index) => currentSlots[index] || "");
      return serializeState(await updateState({
        planned_rounds: planned,
        host_word_queue: slots,
      }));
    }
    case "remove-from-word-queue": {
      const word = normalizeWordInput(body.word);
      const slots = wordSlotsFromAppState(state);
      const index = Number.isFinite(Number(body.index))
        ? Math.floor(Number(body.index))
        : slots.findIndex((item) => item === word);
      if (index < 0 || index >= slots.length) {
        return serializeState(state);
      }
      const lockReason = wordSlotLockReason(state, index);
      if (lockReason) {
        throw new Error(lockReason);
      }
      slots[index] = "";
      const patch = { host_word_queue: slots };
      if (
        index === nextWordSlotIndex(state)
        && !(state.phase === "ended" && state.answer_revealed)
      ) {
        patch.current_word = "";
      }
      return serializeState(await updateState(patch));
    }
    case "set-word-queue": {
      const patch = await applyWordSlotsPatch(state, body.words || []);
      if (state.phase === "ended" && state.answer_revealed) {
        delete patch.current_word;
      }
      return serializeState(await updateState(patch));
    }
    case "set-champion":
      return serializeState(await updateState({
        champion_display_name: normalizeDisplayName(body.championDisplayName),
      }));
    case "set-host-note":
      return serializeState(await updateState({
        host_note: String(body.hostNote || ""),
      }));
    case "set-host-broadcast":
      return serializeState(await updateState({
        host_broadcast: String(body.hostBroadcast || "").trim().slice(0, HOST_BROADCAST_MAX_LENGTH),
      }));
    case "set-leaderboard-visible":
      return serializeState(await updateState({
        leaderboard_visible: Boolean(body.visible),
      }));
    case "set-player-card-layout": {
      const layout = normalizedPlayerCardLayout(body.layout);
      const result = await pool.query(
        `update app_state
         set player_card_layout = $1,
             updated_at = now()
         where event_code = $2
         returning *`,
        [layout, currentEventCode()],
      );
      if (!result.rows[0]) {
        throw new Error("Could not update card layout.");
      }
      notifyLive();
      return serializeState(result.rows[0]);
    }
    case "regenerate-scramble-word":
      return serializeState(await updateState({
        scramble_word: pickScrambleWord(),
      }));
    case "remove-player": {
      const playerId = Number(body.playerId);
      if (!Number.isFinite(playerId) || playerId <= 0) {
        throw new Error("playerId is required.");
      }
      await pool.query(
        `delete from players
         where id = $1
           and session_id = $2`,
        [playerId, state.session_id]
      );
      return serializeState(await getState());
    }
    case "award-lobby-acronym": {
      const playerId = Number(body.playerId);
      if (!Number.isFinite(playerId) || playerId <= 0) {
        throw new Error("playerId is required.");
      }
      if (String(state.phase || "idle") !== "idle") {
        throw new Error("The bonus ball is only for the waiting room.");
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        const locked = await client.query(
          `select lobby_acronym_winner_id
           from app_state
           where event_code = $1
           for update`,
          [currentEventCode()],
        );
        const seat = await client.query(
          `select id, lobby_cipher, lobby_acronym
           from players
           where id = $1
             and session_id = $2
             and away_at is null
           for update`,
          [playerId, state.session_id],
        );
        const player = seat.rows[0];
        if (!player || !lobbyAcronymMatches(player.lobby_acronym, player.lobby_cipher)) {
          throw new Error("That player does not have a phrase for their letters.");
        }
        const previousId = Number(locked.rows[0]?.lobby_acronym_winner_id || 0);
        if (previousId !== playerId) {
          if (previousId) {
            await shiftPlayerBalls(client, state.session_id, previousId, -1);
          }
          await shiftPlayerBalls(client, state.session_id, playerId, 1);
          await client.query(
            `update app_state
             set lobby_acronym_winner_id = $1,
                 updated_at = now()
             where event_code = $2`,
            [playerId, currentEventCode()],
          );
        }
        await client.query("commit");
        notifyLive();
        return serializeState(await getState());
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "set-player-balls": {
      const playerId = Number(body.playerId);
      const balls = Number(body.balls);
      if (!Number.isFinite(playerId) || playerId <= 0) {
        throw new Error("playerId is required.");
      }
      if (!Number.isFinite(balls)) {
        throw new Error("balls must be a whole number.");
      }
      const nextBalls = Math.round(balls);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const existing = await client.query(
          `select id, balls, user_id, display_name
           from players
           where id = $1
             and session_id = $2
           for update`,
          [playerId, state.session_id],
        );
        const seat = existing.rows[0];
        if (!seat) {
          throw new Error("Player not found.");
        }
        const delta = playerAccounts.ballDelta(seat.balls, nextBalls);
        await client.query(
          `update players
           set balls = $1,
               updated_at = now()
           where id = $2
             and session_id = $3`,
          [nextBalls, playerId, state.session_id],
        );
        if (seat.user_id && delta) {
          await playerAccounts.adjustBallsEarned(client, seat.user_id, delta);
        }
        await showRecap.syncPlayers(client, {
          eventCode: currentEventCode(),
          sessionId: state.session_id,
          players: [{
            id: seat.id,
            displayName: seat.display_name,
            balls: nextBalls,
            signedIn: Boolean(seat.user_id),
          }],
        });
        await client.query("commit");
        notifyLive();
        return serializeState(await getState());
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "set-shot-call-balls": {
      const balls = shotCall.normalizeShotStake(body.balls);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const nextState = await updateState({ shot_call_balls: balls }, client);
        await client.query(
          `update shot_calls c
           set ball_stake = $1
           where c.session_id = $2
             and c.settled_at is null
             and not exists (
               select 1 from shot_call_doubts d where d.shot_call_id = c.id
             )`,
          [balls, nextState.session_id],
        );
        await client.query("commit");
        notifyLive();
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "award-all-balls": {
      const balls = communismBallCount(body);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const updated = await client.query(
          `update players
           set balls = balls + $1,
               updated_at = now()
           where session_id = $2
           returning id, user_id, display_name, balls`,
          [balls, state.session_id],
        );
        for (const seat of updated.rows) {
          if (!seat.user_id) continue;
          await playerAccounts.adjustBallsEarned(client, seat.user_id, balls);
        }
        await client.query(
          `update app_state
           set award_all_balls_count = $1
           where event_code = $2`,
          [balls, currentEventCode()],
        );
        await showRecap.syncPlayers(client, {
          eventCode: currentEventCode(),
          sessionId: state.session_id,
          players: updated.rows.map((seat) => ({
            id: seat.id,
            displayName: seat.display_name,
            balls: seat.balls,
            signedIn: Boolean(seat.user_id),
          })),
        });
        const nextState = await updateState({
          award_all_balls_seq: Number(state.award_all_balls_seq || 0) + 1,
        }, client);
        await client.query("commit");
        notifyLive();
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "toggle-timer-pause": {
      if (state.phase !== "guessing" && state.phase !== "results") {
        throw new Error("Timer can only be paused during guessing or results.");
      }
      if (state.timer_paused) {
        const remaining = Math.max(0, Number(state.timer_paused_remaining_seconds || 0));
        if (state.phase === "guessing") {
          const guessWindowSeconds = configuredGuessWindowSeconds(state.guess_window_seconds);
          return serializeState(await updateState({
            ...clearTimerPausePatch(),
            guess_window_seconds: guessWindowSeconds,
            guess_window_opened_at: windowOpenedAtForRemaining(guessWindowSeconds, remaining),
          }));
        }
        const resultsWindowSeconds = configuredResultsWindowSeconds(state.results_window_seconds);
        return serializeState(await updateState({
          ...clearTimerPausePatch(),
          results_window_seconds: resultsWindowSeconds,
          results_window_opened_at: windowOpenedAtForRemaining(resultsWindowSeconds, remaining),
        }));
      }

      let remaining = 0;
      if (state.phase === "guessing") {
        remaining = computeWindowRemainingSeconds(
          state.guess_window_opened_at,
          state.guess_window_seconds,
        );
      } else {
        remaining = computeWindowRemainingSeconds(
          state.results_window_opened_at,
          state.results_window_seconds,
        );
      }
      if (remaining == null) {
        throw new Error("Timer is not running.");
      }
      return serializeState(await updateState({
        timer_paused: true,
        timer_paused_remaining_seconds: remaining,
      }));
    }
    case "reveal-answer": {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const locked = await getStateForUpdate(client);
        await shotCall.settle(client, locked);
        const nextState = await updateState({
          ...endRoundPatch(locked),
          ...clearTimerPausePatch(),
        }, client);
        await client.query("commit");
        notifyLive();
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "dismiss-host-message": {
      const messageId = Number(body.messageId);
      if (!Number.isFinite(messageId) || messageId <= 0) {
        throw new Error("messageId is required.");
      }
      await dismissHostMessage(state.session_id, messageId);
      const nextState = await getState();
      const players = await getPublicDisplayPlayers(nextState);
      return {
        ...serializeState(nextState),
        revealFanfareKey: buildRevealFanfareKey(nextState),
        correctGuessWinners: buildCorrectGuessWinners(players),
        hostMessages: await listHostMessages(nextState.session_id),
      };
    }
    case "reset-round": {
      if (state.phase === "idle" && Number(state.round_number || 0) === 0) {
        throw new Error("No active round to reset.");
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        await clearSessionGuesses(state.session_id, client);
        await resetWordProgress(state.session_id, client);
        await client.query(
          `delete from guess_submissions
           where session_id = $1`,
          [state.session_id],
        );
        await shotCall.clearSession(client, state.session_id);
        const nextState = await updateState({
          mode: "lingo",
          phase: "idle",
          round_number: 0,
          current_word: "",
          answer_revealed: false,
          balls_remaining: 0,
          guess_window_opened_at: null,
          results_window_opened_at: null,
          first_solver_player_id: null,
    blind_solve_balls: 0,
          round_ball_stakes: [],
          guess_window_seq: 0,
          all_players_submitted_at: null,
          ...clearTimerPausePatch(),
        }, client);
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    case "reset-session": {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await showRecap.closeOpenShow(client, await buildLiveShowSnapshot(state, client));
        const wordPool = await resetHostWordPool(state, client);
        await clearSessionPlayers(state.session_id, client);
        await client.query(`delete from host_messages where session_id = $1`, [state.session_id]);
        const nextState = await updateState({
          mode: "lingo",
          phase: "idle",
          session_id: `session_${Date.now()}`,
          lobby_acronym_winner_id: null,
          round_number: 0,
          current_word: "",
          answer_revealed: false,
          ball_multiplier: 1,
          balls_remaining: 0,
          guess_window_seconds: DEFAULT_GUESS_WINDOW_SECONDS,
          results_window_seconds: DEFAULT_RESULTS_WINDOW_SECONDS,
          host_note: "",
          guess_window_opened_at: null,
          results_window_opened_at: null,
          first_solver_player_id: null,
    blind_solve_balls: 0,
          timer_paused: false,
          timer_paused_remaining_seconds: null,
          round_ball_stakes: [],
          guess_window_seq: 0,
          all_players_submitted_at: null,
          host_broadcast: "",
          leaderboard_visible: false,
          award_all_balls_seq: 0,
          scramble_word: pickScrambleWord(),
          ...wordPool,
        }, client);
        await client.query("commit");
        return serializeState(nextState);
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    }
    default:
      throw new Error(`Unknown admin action: ${action}`);
  }
}

app.get("/api/admin/rehearsal", requireAdmin, async (_req, res) => {
  try {
    const state = await getState();
    res.json({
      ok: true,
      autoSubmit: rehearsalAutoSubmitEnabled,
      status: await getRehearsalStatus(state, listPlayers, pool),
      state: serializeState(state),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/rehearsal/:command", requireAdmin, async (req, res) => {
  const body = req.body || {};
  try {
    switch (req.params.command) {
      case "setup": {
        const client = await pool.connect();
        try {
          await client.query("begin");
          let state = await getState(client);
          if (state.phase !== "idle") {
            if (!body.forceReset) {
              throw new Error("Session must be idle. Use force reset on setup or hard reset first.");
            }
            await clearRehearsalBots(state.session_id, client);
            const seated = await client.query(
              `select id, user_id, balls, display_name
               from players
               where session_id = $1
               for update`,
              [state.session_id],
            );
            await client.query(
              `update players
               set balls = 0,
                   solved_current_word = false,
                   current_guess = '',
                   submitted_at = null,
                   updated_at = now()
               where session_id = $1`,
              [state.session_id],
            );
            for (const seat of seated.rows) {
              const delta = playerAccounts.ballDelta(seat.balls, 0);
              if (seat.user_id && delta) {
                await playerAccounts.adjustBallsEarned(client, seat.user_id, delta);
              }
            }
            await showRecap.syncPlayers(client, {
              eventCode: currentEventCode(),
              sessionId: state.session_id,
              players: seated.rows.map((seat) => ({
                id: seat.id,
                displayName: seat.display_name,
                balls: 0,
                signedIn: Boolean(seat.user_id),
              })),
            });
            state = await updateState({
              phase: "idle",
              round_number: 0,
              current_word: "",
              answer_revealed: false,
              balls_remaining: 0,
              guess_window_opened_at: null,
              results_window_opened_at: null,
              first_solver_player_id: null,
    blind_solve_balls: 0,
              ...clearTimerPausePatch(),
            }, client);
          }

          const bots = await seedRehearsalBots(state.session_id, upsertLobbyPlayer, client);
          const [word] = await pickRandomWords(client, 1);
          if (!word) {
            throw new Error("No legal words available for rehearsal.");
          }
          state = await updateState({
            current_word: word,
            answer_revealed: false,
            host_note: `Rehearsal — ${REHEARSAL_BOT_COUNT} virtual players`,
          }, client);

          if (body.startRound) {
            const multiplier = Number(state.ball_multiplier || 1);
            const openingStake = 6 * multiplier;
            state = await updateState({
              phase: "guessing",
              round_number: 1,
              answer_revealed: false,
              balls_remaining: openingStake,
              guess_window_seq: 1,
              round_ball_stakes: [openingStake],
              guess_window_seconds: normalizedGuessWindowSeconds(
                body.guessWindowSeconds,
                state.guess_window_seconds,
              ),
              results_window_seconds: normalizedResultsWindowSeconds(
                body.resultsWindowSeconds,
                state.results_window_seconds,
              ),
              guess_window_opened_at: windowOpenedAtIso(),
              first_solver_player_id: null,
    blind_solve_balls: 0,
              ...clearTimerPausePatch(),
              ...clearAllSubmittedGracePatch(),
            }, client);
            await clearSessionGuesses(state.session_id, client);
            await resetWordProgress(state.session_id, client);
          }

          await client.query("commit");
          flushLiveNotify(client);
          if (body.autoSubmit !== false) {
            rehearsalAutoSubmitEnabled = true;
          }
          if (state.phase === "guessing") {
            await runRehearsalBotSubmissions();
          }
          const finalState = await getState();
          res.json({
            ok: true,
            autoSubmit: rehearsalAutoSubmitEnabled,
            bots,
            word,
            status: await getRehearsalStatus(finalState, listPlayers, pool),
            state: await enrichStateWithWordPool(finalState),
          });
        } catch (error) {
          await client.query("rollback");
          throw error;
        } finally {
          client.release();
        }
        return;
      }
      case "submit-guesses": {
        const result = await runRehearsalBotSubmissions();
        const state = await getState();
        res.json({
          ok: true,
          result,
          status: await getRehearsalStatus(state, listPlayers, pool),
          state: await enrichStateWithWordPool(state),
        });
        return;
      }
      case "clear": {
        const state = await getState();
        if (state.phase !== "idle") {
          throw new Error("Clear rehearsal bots only while idle.");
        }
        await clearRehearsalBots(state.session_id, pool);
        rehearsalAutoSubmitEnabled = false;
        notifyLive();
        const nextState = await getState();
        res.json({
          ok: true,
          autoSubmit: false,
          status: await getRehearsalStatus(nextState, listPlayers, pool),
          state: await enrichStateWithWordPool(nextState),
        });
        return;
      }
      case "auto": {
        rehearsalAutoSubmitEnabled = Boolean(body.enabled);
        const state = await getState();
        if (rehearsalAutoSubmitEnabled && state.phase === "guessing") {
          await runRehearsalBotSubmissions();
        }
        res.json({
          ok: true,
          autoSubmit: rehearsalAutoSubmitEnabled,
          status: await getRehearsalStatus(await getState(), listPlayers, pool),
          state: await enrichStateWithWordPool(await getState()),
        });
        return;
      }
      default:
        throw new Error(`Unknown rehearsal command: ${req.params.command}`);
    }
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/pair-display", requireAdmin, async (req, res) => {
  try {
    const pairCode = normalizePairCode(req.body?.pairCode);
    const eventCode = currentEventCode();
    if (!eventCode || eventCode === DEFAULT_EVENT_CODE) {
      res.status(400).json({ ok: false, error: "Set a 5-letter join code first." });
      return;
    }
    const updated = await pool.query(
      `update display_pairs
       set event_code = $1
       where pair_code = $2
       returning pair_code`,
      [eventCode, pairCode],
    );
    if (!updated.rows[0]) {
      res.status(404).json({ ok: false, error: "No venue screen is showing that pair code." });
      return;
    }
    res.json({
      ok: true,
      pairCode,
      eventCode,
      joinCode: displayJoinCode(eventCode),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/shows", requireAdmin, async (_req, res) => {
  try {
    const state = await getState();
    await showRecap.captureLiveShow(pool, await buildLiveShowSnapshot(state, pool));
    const shows = await showRecap.listShows(pool);
    res.json({ ok: true, shows });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/:action", requireAdmin, async (req, res) => {
  try {
    const state = await handleAdminAction(req.params.action, req.body || {});
    const enriched = await enrichStateWithWordPool(state);
    const live = await getState();
    const shots = await shotCall.present(pool, live, null);
    enriched.shotCallBanner = shots.banner;
    res.json({ ok: true, state: enriched });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

function serializeBingoPublicState(row) {
  const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
  const callIndex = Number(row.call_index ?? -1);
  const current = callIndex >= 0 ? callSheet[callIndex] : null;
  const called = callIndex >= 0 ? callSheet.slice(0, callIndex + 1) : [];
  return {
    gameId: row.id,
    callIndex,
    callsMade: callsMade(callIndex),
    lastCall: current?.label || null,
    called: called.map((entry) => entry.label),
    calledNumbers: called.map((entry) => entry.number),
    winnerDisplayName: row.winner_display_name || "",
    hasWinner: Boolean(row.winner_display_name),
    totalCalls: callSheet.length,
  };
}

async function getBingoGameRow(gameId, client = pool) {
  const result = await client.query(
    `select *
     from bingo_games
     where id = $1`,
    [String(gameId || "").trim()],
  );
  return result.rows[0] || null;
}

async function startBingoGameForSession(sessionId, client = pool) {
  const gameId = createGameId();
  const callSheet = generateCallSheet(gameId);
  await client.query(
    `insert into bingo_games (id, session_id, call_sheet, call_index, winner_display_name)
     values ($1, $2, $3::jsonb, -1, '')`,
    [gameId, sessionId, JSON.stringify(callSheet)],
  );
  return getBingoGameRow(gameId, client);
}

async function advanceBingoGame(gameId, action, client = pool) {
  const row = await getBingoGameRow(gameId, client);
  if (!row) {
    throw new Error("Bingo game not found.");
  }
  if (row.winner_display_name) {
    throw new Error("This bingo game already has a winner.");
  }

  const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
  let callIndex = Number(row.call_index ?? -1);

  if (action === "next") {
    if (callIndex >= callSheet.length - 1) {
      throw new Error("All balls have already been called.");
    }
    callIndex += 1;
  } else if (action === "prev") {
    if (callIndex < 0) {
      throw new Error("No calls to undo yet.");
    }
    callIndex -= 1;
  } else if (action === "reset") {
    callIndex = -1;
  } else {
    throw new Error("Unknown bingo call action.");
  }

  const updated = await client.query(
    `update bingo_games
     set call_index = $1,
         updated_at = now()
     where id = $2
     returning *`,
    [callIndex, gameId],
  );
  return updated.rows[0];
}

app.post("/api/admin/bingo/start", requireAdmin, async (_req, res) => {
  try {
    const state = await getState();
    const row = await startBingoGameForSession(state.session_id);
    await updateState({ mode: "bingo" });
    const publicState = serializeBingoPublicState(row);
    const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
    res.json({
      ok: true,
      bingo: {
        ...publicState,
        callOrder: callSheet.map((entry) => entry.label),
      },
      playerUrl: `${getPlaySiteUrl()}/bingo?game=${encodeURIComponent(publicState.gameId)}`,
      hostCallsUrl: `${getPlaySiteUrl()}/bingo/calls?game=${encodeURIComponent(publicState.gameId)}`,
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/bingo/advance", requireAdmin, async (req, res) => {
  try {
    const gameId = String(req.body.gameId || "").trim();
    const action = String(req.body.action || "next").trim();
    if (!gameId) {
      throw new Error("gameId is required.");
    }
    const row = await advanceBingoGame(gameId, action);
    notifyLive();
    const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
    res.json({
      ok: true,
      bingo: {
        ...serializeBingoPublicState(row),
        callOrder: callSheet.map((entry) => entry.label),
      },
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/bingo/state", requireAdmin, async (req, res) => {
  try {
    const gameId = String(req.query.game || req.query.gameId || "").trim();
    if (!gameId) {
      throw new Error("game is required.");
    }
    const row = await getBingoGameRow(gameId);
    if (!row) {
      res.status(404).json({ ok: false, error: "Bingo game not found." });
      return;
    }
    const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
    res.json({
      ok: true,
      bingo: {
        ...serializeBingoPublicState(row),
        callOrder: callSheet.map((entry) => entry.label),
      },
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/bingo/state", async (req, res) => {
  try {
    const gameId = String(req.query.game || req.query.gameId || "").trim();
    if (!gameId) {
      res.status(400).json({ ok: false, error: "game is required." });
      return;
    }
    const row = await getBingoGameRow(gameId);
    if (!row) {
      res.status(404).json({ ok: false, error: "Bingo game not found." });
      return;
    }
    res.json({ ok: true, bingo: serializeBingoPublicState(row) });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/admin/bingo/end", requireAdmin, async (_req, res) => {
  try {
    const state = await getState();
    const nextState = await updateState({
      mode: "lingo",
      phase: "idle",
      host_broadcast: "",
    });
    res.json({
      ok: true,
      state: serializeState(nextState),
      bingo: state.mode === "bingo"
        ? serializeBingoPublicState(await getLatestBingoGameForSession(state.session_id))
        : null,
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get("/api/admin/bingo/players", requireAdmin, async (req, res) => {
  try {
    const state = await getState();
    const gameId = String(req.query.game || req.query.gameId || "").trim();
    const bingoRow = gameId
      ? await getBingoGameRow(gameId)
      : await getLatestBingoGameForSession(state.session_id);
    if (!bingoRow) {
      res.status(404).json({ ok: false, error: "No active bingo game found." });
      return;
    }
    const players = await listBingoPlayerStatuses(state.session_id, bingoRow);
    const statuses = players.map((player) => player.bingo).filter(Boolean);
    res.json({
      ok: true,
      bingo: serializeBingoPublicState(bingoRow),
      summary: summarizeBingoPlayerStatuses(statuses),
      players,
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/bingo/player-state", async (req, res) => {
  try {
    const gameId = String(req.query.game || req.query.gameId || "").trim();
    const playerToken = normalizePlayerToken(req.query.playerToken);
    if (!gameId || !playerToken) {
      res.status(400).json({ ok: false, error: "game and playerToken are required." });
      return;
    }

    const row = await getBingoGameRow(gameId);
    if (!row) {
      res.status(404).json({ ok: false, error: "Bingo game not found." });
      return;
    }

    const playerRow = await getPlayerByToken(row.session_id, playerToken);
    if (!playerRow || playerRow.away_at) {
      res.status(404).json({ ok: false, error: "Join the TYPE-O game on this device first." });
      return;
    }

    const publicState = serializeBingoPublicState(row);
    const ballsEarned = Number(playerRow.balls || 0);
    const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
    const callIndex = Number(row.call_index ?? -1);
    const { grid } = generateBingoCard(gameId, playerRow.display_name);
    const called = calledNumbersFromSheet(callSheet, callIndex);
    const hasLine = hasBingoLine(grid, called);
    const made = callsMade(callIndex);
    const earnedBingoInBudget = bingoAchievedWithinBudget(
      callSheet,
      callIndex,
      ballsEarned,
      grid,
    );
    const isWinner = Boolean(row.winner_display_name)
      && String(row.winner_display_name).toLowerCase()
        === String(playerRow.display_name).toLowerCase();

    res.json({
      ok: true,
      bingo: publicState,
      player: {
        displayName: playerRow.display_name,
        ballsEarned,
        callsMade: made,
        hasLine,
        earnedBingoInBudget,
        canClaim: earnedBingoInBudget && !publicState.hasWinner,
        isWinner,
        budgetRemaining: Math.max(0, ballsEarned - made),
      },
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/bingo/claim", async (req, res) => {
  const gameId = String(req.body.gameId || req.body.game || "").trim();
  const playerToken = normalizePlayerToken(req.body.playerToken);
  if (!gameId || !playerToken) {
    res.status(400).json({ ok: false, error: "gameId and playerToken are required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");

    const locked = await client.query(
      `select *
       from bingo_games
       where id = $1
       for update`,
      [gameId],
    );
    const row = locked.rows[0];
    if (!row) {
      throw new Error("Bingo game not found.");
    }
    if (row.winner_display_name) {
      throw new Error(`${row.winner_display_name} already won this bingo game.`);
    }

    const playerRow = await getPlayerByToken(row.session_id, playerToken, client);
    if (!playerRow || playerRow.away_at) {
      throw new Error("Join the TYPE-O game on this device first.");
    }

    const callSheet = Array.isArray(row.call_sheet) ? row.call_sheet : [];
    const callIndex = Number(row.call_index ?? -1);
    const evaluation = evaluateBingoClaim({
      gameId,
      displayName: playerRow.display_name,
      callSheet,
      callIndex,
      ballsEarned: playerRow.balls,
    });
    if (!evaluation.ok) {
      throw new Error(evaluation.error);
    }

    const updated = await client.query(
      `update bingo_games
       set winner_player_id = $1,
           winner_display_name = $2,
           updated_at = now()
       where id = $3
       returning *`,
      [playerRow.id, playerRow.display_name, gameId],
    );
    const roundRow = await client.query(
      `select round_number
       from app_state
       where session_id = $1`,
      [row.session_id],
    );
    await playerAccounts.recordBingoWin(client, {
      userId: playerRow.user_id,
      sessionId: row.session_id,
      roundNumber: roundRow.rows[0]?.round_number,
      displayName: playerRow.display_name,
    });
    await showRecap.noteBingoWinner(client, {
      eventCode: currentEventCode(),
      sessionId: row.session_id,
      displayName: playerRow.display_name,
    });

    await client.query("commit");
    res.json({
      ok: true,
      winner: playerRow.display_name,
      bingo: serializeBingoPublicState(updated.rows[0]),
    });
  } catch (error) {
    await client.query("rollback");
    res.status(400).json({ ok: false, error: error.message });
  } finally {
    client.release();
  }
});

app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    next();
    return;
  }
  if (req.method !== "GET") {
    next();
    return;
  }
  const joinMatch = req.path.match(/^\/join\/([a-z]{5})$/i);
  if (joinMatch) {
    res.redirect(302, "/play");
    return;
  }
  const fileName = req.path === "/"
    ? "lobby.html"
    : req.path === "/play"
      ? "index.html"
      : req.path === "/host"
        ? "host.html"
        : req.path === "/display"
          ? "display.html"
          : req.path === "/rules"
            ? "rules.html"
            : req.path === "/rehearsal"
            ? "rehearsal.html"
            : req.path === "/bingo" || req.path === "/bingo.html"
              ? "bingo.html"
              : req.path === "/bingo/calls" || req.path === "/bingo-calls.html"
                ? "bingo-calls.html"
                : "index.html";
  res.sendFile(path.join(staticDir, fileName));
});

async function advanceAllTimedPhases() {
  const result = await pool.query("select event_code from app_state");
  for (const row of result.rows) {
    await runWithEventCode(row.event_code, () => maybeAdvanceTimedPhase());
  }
}

function startBackgroundTimers() {
  timerTickHandle = setInterval(() => {
    if (shuttingDown || !appReady) return;
    advanceAllTimedPhases().catch((error) => {
      if (!shuttingDown) {
        console.error("timer tick", error.message);
      }
    });
  }, 1000);
  rehearsalTickHandle = setInterval(() => {
    if (shuttingDown || !rehearsalAutoSubmitEnabled) return;
    runRehearsalBotSubmissions().catch((error) => {
      if (!shuttingDown) {
        console.error("rehearsal bots", error.message);
      }
    });
  }, 2500);
}

function stopBackgroundTimers() {
  if (timerTickHandle) {
    clearInterval(timerTickHandle);
    timerTickHandle = null;
  }
  if (rehearsalTickHandle) {
    clearInterval(rehearsalTickHandle);
    rehearsalTickHandle = null;
  }
}

async function bootstrapWithRetry(maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await ensureSchema();
      let state = await getState();
      state = await maybeExpireAbandonedSession(state, pool, { forceIfEmpty: true });
      const eventCount = await pool.query("select count(*)::int as count from app_state");
      const totalWords = await countWords(pool);
      appReady = true;
      console.log(
        `TYPE-O online app ready. Event: ${state.event_code}. Sessions: ${eventCount.rows[0]?.count || 0}. Words: ${totalWords}`,
      );
      return;
    } catch (error) {
      console.error(`Bootstrap attempt ${attempt}/${maxAttempts} failed:`, error.message);
      if (attempt >= maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  appReady = false;
  console.log(`${signal} received — shutting down gracefully`);

  stopBackgroundTimers();
  closeLiveClients();

  const forceExitTimer = setTimeout(() => {
    console.error("Forced shutdown after timeout");
    process.exit(1);
  }, SHUTDOWN_FORCE_MS);
  forceExitTimer.unref();

  try {
    if (httpServer) {
      await new Promise((resolve, reject) => {
        httpServer.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    await pool.end();
    clearTimeout(forceExitTimer);
    console.log("Shutdown complete");
    process.exit(0);
  } catch (error) {
    clearTimeout(forceExitTimer);
    console.error("Shutdown error:", error.message);
    process.exit(1);
  }
}

async function startServer() {
  process.on("SIGTERM", () => {
    shutdown("SIGTERM").catch((error) => {
      console.error("SIGTERM handler failed:", error.message);
      process.exit(1);
    });
  });
  process.on("SIGINT", () => {
    shutdown("SIGINT").catch((error) => {
      console.error("SIGINT handler failed:", error.message);
      process.exit(1);
    });
  });

  httpServer = app.listen(port, "0.0.0.0", () => {
    console.log(`Listening on http://0.0.0.0:${port}`);
  });

  await bootstrapWithRetry();
  startBackgroundTimers();
}

startServer().catch((error) => {
  console.error("Failed to start app:", error);
  process.exit(1);
});
