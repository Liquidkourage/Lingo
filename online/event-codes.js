const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const blocklistFilePath = path.join(__dirname, "data", "event-code-blocklist.txt");
const DEFAULT_EVENT_CODE = "default";

const RESERVED_EVENT_CODES = new Set([
  DEFAULT_EVENT_CODE,
  "admin",
  "api",
  "bingo",
  "display",
  "health",
  "host",
  "join",
  "lobby",
  "play",
  "rehearsal",
  "rules",
]);

const INLINE_BLOCKED_EVENT_CODES = new Set([
  "admin",
  "bingo",
  "hosts",
  "plays",
  "rules",
  "words",
]);

let blockedEventCodes = new Set([...INLINE_BLOCKED_EVENT_CODES]);

function normalizeEventCodeInput(value) {
  const code = String(value || "").trim().toLowerCase();
  if (!code) {
    return DEFAULT_EVENT_CODE;
  }
  return code;
}

function isDefaultEventCode(code) {
  return normalizeEventCodeInput(code) === DEFAULT_EVENT_CODE;
}

function isEventCodeFormat(code) {
  const normalized = normalizeEventCodeInput(code);
  if (normalized === DEFAULT_EVENT_CODE) {
    return true;
  }
  return /^\d{4}$/.test(normalized);
}

function formatEventCode(code) {
  const normalized = normalizeEventCodeInput(code);
  if (normalized === DEFAULT_EVENT_CODE) {
    return normalized;
  }
  if (!/^\d{4}$/.test(normalized)) {
    throw new Error("The public code is 4 digits.");
  }
  return normalized;
}

function isBlockedEventCode(code) {
  return blockedEventCodes.has(normalizeEventCodeInput(code));
}

function isReservedEventCode(code) {
  return RESERVED_EVENT_CODES.has(normalizeEventCodeInput(code));
}

async function loadEventCodeBlocklist(filePath = blocklistFilePath) {
  try {
    const contents = await fs.readFile(filePath, "utf8");
    for (const line of String(contents || "").split(/\r?\n/)) {
      const word = normalizeEventCodeInput(line);
      if (/^[a-z]{5}$/.test(word)) {
        blockedEventCodes.add(word);
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  blockedEventCodes = new Set([
    ...blockedEventCodes,
    ...INLINE_BLOCKED_EVENT_CODES,
  ]);
}

async function validateEventCode(_db, code, options = {}) {
  const normalized = formatEventCode(code);
  if (normalized === DEFAULT_EVENT_CODE) {
    if (options.allowDefault === false) {
      throw new Error("Type a 4-digit public code.");
    }
    return normalized;
  }
  return normalized;
}

async function pickRandomEventCode(_db, client = _db) {
  const used = await client.query("select event_code from app_state");
  const taken = new Set(
    used.rows.map((row) => String(row.event_code || "").trim()).filter((code) => /^\d{4}$/.test(code)),
  );
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
    if (!taken.has(code)) {
      return code;
    }
  }
  throw new Error("No public codes left. Remove an old event.");
}

function joinPlayUrl(basePlayUrl) {
  return String(basePlayUrl || "").trim().replace(/\/$/, "") || "/play";
}

function displayJoinCode(eventCode) {
  const code = normalizeEventCodeInput(eventCode);
  if (!code || code === DEFAULT_EVENT_CODE) {
    return "";
  }
  return /^\d{4}$/.test(code) ? code : code.toUpperCase();
}

module.exports = {
  DEFAULT_EVENT_CODE,
  blocklistFilePath,
  displayJoinCode,
  formatEventCode,
  isBlockedEventCode,
  isDefaultEventCode,
  isEventCodeFormat,
  isReservedEventCode,
  joinPlayUrl,
  loadEventCodeBlocklist,
  normalizeEventCodeInput,
  pickRandomEventCode,
  validateEventCode,
};
