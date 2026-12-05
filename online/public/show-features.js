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

  const COMMUNISM_DOG_WIDTH = 640;
  const COMMUNISM_DOG_TOP = 250;
  const COMMUNISM_DOG_HEIGHT = Math.round(COMMUNISM_DOG_WIDTH * (646 / 858));
  const COMMUNISM_WALK_MS = 3400;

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

    const walk = document.createElement("div");
    walk.className = "ballsplosion-dog-walk";
    walk.style.setProperty("--dog-width", `${COMMUNISM_DOG_WIDTH}px`);
    walk.style.setProperty("--dog-top", `${COMMUNISM_DOG_TOP}px`);
    const dog = document.createElement("img");
    dog.className = "ballsplosion-dog";
    dog.src = "/assets/communism-dog.png";
    dog.alt = "";
    dog.draggable = false;
    walk.appendChild(dog);
    container.appendChild(walk);

    const total = Math.max(12, Math.min(Number(count) || 16, 20));
    const timers = [];
    for (let i = 0; i < total; i += 1) {
      const delay = reduced ? 60 : 460 + i * 120;
      timers.push(window.setTimeout(() => {
        if (!container.classList.contains("is-active")) return;
        const progress = reduced
          ? 0.5
          : Math.min(0.94, delay / COMMUNISM_WALK_MS);
        const dogLeft = reduced
          ? (1920 - COMMUNISM_DOG_WIDTH) / 2
          : -COMMUNISM_DOG_WIDTH + progress * (1920 + COMMUNISM_DOG_WIDTH);
        const ball = document.createElement("span");
        ball.className = "ballsplosion-ball";
        ball.style.left = `${Math.round(dogLeft + COMMUNISM_DOG_WIDTH * 0.84)}px`;
        ball.style.top = `${Math.round(COMMUNISM_DOG_TOP + COMMUNISM_DOG_HEIGHT * 0.4)}px`;
        const toss = i % 3;
        const dx = toss === 0 ? 30 : toss === 1 ? 160 : -50;
        ball.style.setProperty("--dx", `${dx}px`);
        ball.style.setProperty("--dy", `${420 + (i % 4) * 36}px`);
        container.appendChild(ball);
      }, delay));
    }

    const done = window.setTimeout(() => {
      container.classList.remove("is-active", "is-reduced");
      container.replaceChildren();
      container._communismClear = null;
    }, reduced ? 1400 : 4600);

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
