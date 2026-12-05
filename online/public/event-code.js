(function (global) {
  const STORAGE_KEY = "lingo_join_code";
  const LEGACY_STORAGE_KEY = "lingo_event_code";
  const DEFAULT_EVENT_CODE = "default";

  function normalizeJoinCode(value) {
    return String(value || "").trim().toLowerCase();
  }

  function isJoinCodeFormat(value) {
    const code = normalizeJoinCode(value);
    return code === DEFAULT_EVENT_CODE || /^\d{4}$/.test(code);
  }

  function resolveJoinCodeFromUrl() {
    const params = new URLSearchParams(global.location.search);
    const fromJoin = params.get("join") || params.get("code") || params.get("event");
    if (fromJoin && fromJoin.trim()) {
      return normalizeJoinCode(fromJoin);
    }
    const match = String(global.location.pathname || "").match(/^\/join\/(\d{4})$/);
    if (match) {
      return normalizeJoinCode(match[1]);
    }
    return "";
  }

  function forgetJoinCode() {
    try {
      global.localStorage.removeItem(STORAGE_KEY);
      global.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (_error) {
      // Ignore storage failures.
    }
  }

  function rememberJoinCode(code) {
    const normalized = normalizeJoinCode(code);
    if (!normalized || normalized === DEFAULT_EVENT_CODE) {
      return normalized;
    }
    try {
      global.localStorage.setItem(STORAGE_KEY, normalized);
      global.localStorage.setItem(LEGACY_STORAGE_KEY, normalized);
    } catch (_error) {
      // Ignore storage failures.
    }
    return normalized;
  }

  function storedJoinCode() {
    try {
      return normalizeJoinCode(
        global.localStorage.getItem(STORAGE_KEY)
        || global.localStorage.getItem(LEGACY_STORAGE_KEY),
      );
    } catch (_error) {
      return "";
    }
  }

  function hasExplicitJoinCode() {
    return Boolean(resolveJoinCodeFromUrl());
  }

  function stripJoinFromUrl() {
    try {
      const url = new URL(global.location.href);
      let changed = false;
      ["join", "code", "event", "eventCode"].forEach((key) => {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      });
      if (changed) {
        global.history.replaceState({}, "", url);
      }
    } catch (_error) {
      // Ignore browsers that block history updates.
    }
  }

  function currentEventCode() {
    const stored = storedJoinCode();
    if (stored && stored !== DEFAULT_EVENT_CODE && isJoinCodeFormat(stored)) {
      return stored;
    }
    return DEFAULT_EVENT_CODE;
  }

  function withJoinQuery(url, code = currentEventCode()) {
    const normalized = normalizeJoinCode(code);
    if (!normalized || normalized === DEFAULT_EVENT_CODE) {
      return url;
    }
    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}join=${encodeURIComponent(normalized)}`;
  }

  function withEventQuery(url) {
    return withJoinQuery(url);
  }

  function eventJson(body, code = currentEventCode()) {
    const normalized = normalizeJoinCode(code);
    if (!normalized || normalized === DEFAULT_EVENT_CODE) {
      return body || {};
    }
    return { ...(body || {}), join: normalized, eventCode: normalized };
  }

  function applyJoinCode(code) {
    const normalized = normalizeJoinCode(code);
    if (!isJoinCodeFormat(normalized)) {
      throw new Error("The public code is 4 digits.");
    }
    rememberJoinCode(normalized);
    stripJoinFromUrl();
    return normalized;
  }

  function formatJoinCodeDisplay(code = currentEventCode()) {
    const normalized = normalizeJoinCode(code);
    if (!normalized || normalized === DEFAULT_EVENT_CODE) {
      return "";
    }
    return /^\d{4}$/.test(normalized) ? normalized : normalized.toUpperCase();
  }

  global.TypeoEvent = {
    DEFAULT_EVENT_CODE,
    applyJoinCode,
    current: currentEventCode,
    eventJson,
    forgetJoinCode,
    formatJoinCodeDisplay,
    hasExplicitJoinCode,
    isJoinCodeFormat,
    rememberJoinCode,
    resolveJoinCodeFromUrl,
    storedJoinCode,
    withEventQuery,
    withJoinQuery,
  };
  stripJoinFromUrl();
})(window);
