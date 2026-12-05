(function (root) {
  const UI_FLASH_EFFECTS_ENABLED = false;

  if (typeof document !== "undefined" && !UI_FLASH_EFFECTS_ENABLED) {
    document.documentElement.setAttribute("data-ui-flash", "off");
  }

  function uiFlashEffectsEnabled() {
    return UI_FLASH_EFFECTS_ENABLED;
  }

  function patternSymbol(mark) {
    if (mark === "!") return "▪";
    if (mark === "?") return "○";
    if (mark === "/") return "✕";
    return "·";
  }

  function scrambledWord(word) {
    const letters = String(word || "").toUpperCase().split("").filter(Boolean);
    for (let i = letters.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [letters[i], letters[j]] = [letters[j], letters[i]];
    }
    const result = letters.join("");
    if (result === String(word || "").toUpperCase() && letters.length > 1) {
      return scrambledWord(word);
    }
    return result;
  }

  function playHostAlert(kind) {
    try {
      const AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = kind === "critical" ? 880 : kind === "all-in" ? 660 : 520;
      gain.gain.value = 0.0001;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      osc.stop(ctx.currentTime + 0.26);
      window.setTimeout(() => ctx.close().catch(() => {}), 300);
    } catch (_error) {
      // Audio is optional.
    }
  }

  function renderLeaderboardList(container, entries, options = {}) {
    if (!container) return;
    container.replaceChildren();
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length) {
      const empty = document.createElement("li");
      empty.textContent = "No players yet.";
      container.appendChild(empty);
      return;
    }
    list.slice(0, options.limit || 20).forEach((entry, index) => {
      const item = document.createElement("li");
      const rank = document.createElement("span");
      rank.className = "leaderboard-rank";
      rank.textContent = `#${index + 1}`;
      const name = document.createElement("span");
      name.className = "leaderboard-name";
      const badges = document.createElement("span");
      badges.className = "leaderboard-badges";
      if (entry.isChampion) {
        const crown = document.createElement("span");
        crown.className = "leaderboard-badge leaderboard-badge--crown";
        crown.textContent = "♛";
        crown.title = "Reigning champion";
        badges.appendChild(crown);
      }
      if (entry.isAmbassador) {
        const gem = document.createElement("span");
        gem.className = "leaderboard-badge leaderboard-badge--ambassador";
        gem.textContent = "◆";
        gem.title = "Lingo Ambassador";
        badges.appendChild(gem);
      }
      name.append(badges, document.createTextNode(entry.displayName || "Player"));
      const balls = document.createElement("span");
      balls.className = "leaderboard-balls";
      balls.textContent = `${Number(entry.balls || 0)} balls`;
      item.append(rank, name, balls);
      container.appendChild(item);
    });
  }

  const WILLO_WIDTH = 780;
  const WILLO_TOP = 168;
  const WILLO_HEIGHT = Math.round(WILLO_WIDTH * (660 / 1102));
  const WILLO_WALK_MS = 3800;
  const WILLO_MOUTH_X = 0.88;
  const WILLO_MOUTH_Y = 0.34;

  function triggerBallsplosion(container, count) {
    if (!container) return;
    if (typeof container._communismClear === "function") {
      container._communismClear();
    }
    container.replaceChildren();
    const reduced = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.classList.toggle("is-reduced", reduced);
    container.classList.add("is-active");

    const topLine = document.createElement("p");
    topLine.className = "willo-banner willo-banner-top";
    topLine.textContent = "WILLO decrees communism";
    const bottomLine = document.createElement("p");
    bottomLine.className = "willo-banner willo-banner-line";
    bottomLine.textContent = "Enjoy, Ballsheviks!";
    container.append(topLine, bottomLine);

    const walk = document.createElement("div");
    walk.className = "willo-walk";
    walk.style.setProperty("--willo-width", `${WILLO_WIDTH}px`);
    walk.style.setProperty("--willo-top", `${WILLO_TOP}px`);
    walk.style.setProperty("--willo-height", `${WILLO_HEIGHT}px`);
    walk.style.setProperty("--willo-walk", `${WILLO_WALK_MS}ms`);
    const bob = document.createElement("div");
    bob.className = "willo-bob";
    [0, 1].forEach((frame) => {
      const stride = document.createElement("img");
      stride.className = `willo-stride ${frame === 0 ? "is-a" : "is-b"}`;
      stride.src = `/assets/willo-stride-${frame}.png`;
      stride.alt = frame === 0 ? "WILLO" : "";
      stride.draggable = false;
      bob.appendChild(stride);
    });
    walk.appendChild(bob);
    container.appendChild(walk);

    const total = Math.max(10, Math.min(Number(count) || 14, 18));
    const timers = [];
    const dogLeftAt = (elapsed) => {
      if (reduced) return (1920 - WILLO_WIDTH) / 2;
      const progress = Math.min(0.96, Math.max(0, elapsed / WILLO_WALK_MS));
      return -WILLO_WIDTH + progress * (1920 + WILLO_WIDTH);
    };
    for (let i = 0; i < total; i += 1) {
      const delay = reduced ? 80 : 520 + i * 170;
      timers.push(window.setTimeout(() => {
        if (!container.classList.contains("is-active")) return;
        const mouthX = dogLeftAt(delay) + WILLO_WIDTH * WILLO_MOUTH_X;
        const mouthY = WILLO_TOP + WILLO_HEIGHT * WILLO_MOUTH_Y;
        const targetX = Math.max(90, Math.min(1820, mouthX + 70 + (i % 4) * 86));
        const targetY = 820 + (i % 5) * 28;
        const ball = document.createElement("span");
        ball.className = "ballsplosion-ball";
        ball.style.left = `${Math.round(mouthX)}px`;
        ball.style.top = `${Math.round(mouthY)}px`;
        ball.style.setProperty("--dx", `${Math.round(targetX - mouthX)}px`);
        ball.style.setProperty("--dy", `${Math.round(targetY - mouthY)}px`);
        container.appendChild(ball);
      }, delay));
    }

    const done = window.setTimeout(() => {
      container.classList.remove("is-active", "is-reduced");
      container.replaceChildren();
      container._communismClear = null;
    }, reduced ? 1600 : 4700);

    container._communismClear = () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      window.clearTimeout(done);
    };
  }

  function renderBingoCallHistory(container, calls, latest) {
    if (!container) return;
    container.replaceChildren();
    const list = Array.isArray(calls) ? calls.slice(-12).reverse() : [];
    if (!list.length) {
      const empty = document.createElement("li");
      empty.textContent = "Waiting for calls…";
      container.appendChild(empty);
      return;
    }
    list.forEach((label) => {
      const item = document.createElement("li");
      item.textContent = label;
      if (label && label === latest) item.classList.add("is-latest");
      container.appendChild(item);
    });
  }

  function animateBingoCallBall(heroEl, label) {
    if (!heroEl) return;
    heroEl.hidden = false;
    heroEl.textContent = label || "—";
    heroEl.classList.remove("is-shrinking");
    void heroEl.offsetWidth;
    heroEl.classList.add("is-shrinking");
    window.setTimeout(() => {
      heroEl.classList.remove("is-shrinking");
    }, 900);
  }

  // Keep host / player / display timers on the server's clock. Device clocks
  // often disagree by seconds (or more); without an offset, the same deadline
  // ISO shows different remaining times on each screen.
  let clockOffsetMs = 0;

  function noteServerTime(serverNowIso) {
    const serverMs = Date.parse(serverNowIso || "");
    if (Number.isNaN(serverMs)) return clockOffsetMs;
    clockOffsetMs = serverMs - Date.now();
    return clockOffsetMs;
  }

  function syncedNowMs() {
    return Date.now() + clockOffsetMs;
  }

  function phaseEndsAtMs(state) {
    if (!state) return null;
    const endsMs = Date.parse(state.phaseEndsAtIso || "");
    if (!Number.isNaN(endsMs)) return endsMs;
    return null;
  }

  function graceSecondsFromState(state, fallback = 10) {
    const value = Number(state && state.allSubmittedGraceSeconds);
    if (Number.isFinite(value) && value > 0) return value;
    return fallback;
  }

  function secondsRemainingUntilDeadline(deadlineMs, maxSeconds) {
    if (deadlineMs == null || Number.isNaN(deadlineMs)) return null;
    const remaining = Math.floor((deadlineMs - syncedNowMs()) / 1000);
    const capped = Math.max(0, remaining);
    if (maxSeconds > 0) {
      return Math.min(maxSeconds, capped);
    }
    return capped;
  }

  function startLiveSync(options = {}) {
    const onUpdate = typeof options.onUpdate === "function" ? options.onUpdate : null;
    if (!onUpdate) {
      return function stopLiveSync() {};
    }
    const fallbackMs = Math.max(1500, Number(options.fallbackMs) || 4000);
    let closed = false;
    let source = null;
    let pollTimer = null;
    let refreshTimer = null;
    let lastUrl = "";

    function liveUrl() {
      if (typeof options.url === "function") return options.url() || "/api/live";
      if (options.url) return options.url;
      if (root.TypeoEvent && typeof root.TypeoEvent.withEventQuery === "function") {
        return root.TypeoEvent.withEventQuery("/api/live");
      }
      return "/api/live";
    }

    function requestRefresh() {
      if (closed || refreshTimer) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        Promise.resolve(onUpdate()).catch(() => {});
      }, 40);
    }

    function startFallbackPoll() {
      if (pollTimer) window.clearInterval(pollTimer);
      pollTimer = window.setInterval(requestRefresh, fallbackMs);
    }

    function connectStream() {
      if (closed || typeof root.EventSource === "undefined") return;
      const url = liveUrl();
      if (source && lastUrl === url && source.readyState !== 2) return;
      lastUrl = url;
      if (source) {
        source.close();
        source = null;
      }
      try {
        source = new root.EventSource(url);
      } catch (_error) {
        return;
      }
      source.onmessage = () => {
        requestRefresh();
      };
    }

    startFallbackPoll();
    connectStream();
    if (options.immediate !== false) {
      requestRefresh();
    }

    return function stopLiveSync() {
      closed = true;
      if (refreshTimer) window.clearTimeout(refreshTimer);
      if (pollTimer) window.clearInterval(pollTimer);
      if (source) source.close();
    };
  }

  root.TypeoShow = {
    patternSymbol,
    scrambledWord,
    playHostAlert,
    renderLeaderboardList,
    triggerBallsplosion,
    renderBingoCallHistory,
    animateBingoCallBall,
    uiFlashEffectsEnabled,
    noteServerTime,
    syncedNowMs,
    phaseEndsAtMs,
    graceSecondsFromState,
    secondsRemainingUntilDeadline,
    startLiveSync,
  };
})(typeof window !== "undefined" ? window : globalThis);
