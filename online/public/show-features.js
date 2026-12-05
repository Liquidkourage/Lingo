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

  const WILLO_WIDTH = 700;
  const WILLO_HEIGHT = Math.round(WILLO_WIDTH * (660 / 1102));
  const BALL_SIZE = 48;

  function clampStage(min, max, value) {
    return Math.max(min, Math.min(max, value));
  }

  function stagePoint(el, stage) {
    const stageRect = stage.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const sx = stageRect.width / 1920 || 1;
    const sy = stageRect.height / 1080 || 1;
    return {
      x: (rect.left + rect.width / 2 - stageRect.left) / sx,
      y: (rect.top + rect.height / 2 - stageRect.top) / sy,
    };
  }

  function chaseTargets(container, count) {
    const stage = container.closest(".stage");
    const cards = stage
      ? [...stage.querySelectorAll(".player-board .player-card")].filter((card) => {
        const box = card.getBoundingClientRect();
        return box.width > 8 && box.height > 8;
      })
      : [];
    const targets = cards.map((card) => {
      const chip = card.querySelector(".player-balls") || card;
      const point = stagePoint(chip, stage);
      return {
        card,
        x: clampStage(56, 1864, point.x),
        y: clampStage(140, 1030, point.y),
      };
    });
    if (targets.length) return targets.sort((a, b) => a.x - b.x || a.y - b.y);
    const total = Math.max(8, Math.min(Number(count) || 12, 16));
    return Array.from({ length: total }, (_, index) => ({
      card: null,
      x: 160 + index * (1600 / Math.max(1, total - 1)),
      y: 900,
    }));
  }

  function triggerBallsplosion(container, count) {
    if (!container) return;
    if (typeof container._communismClear === "function") {
      container._communismClear();
    }
    container.replaceChildren();
    const reduced = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    container.classList.toggle("is-reduced", reduced);
    container.classList.toggle("is-chasing", !reduced);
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
    walk.style.setProperty("--willo-height", `${WILLO_HEIGHT}px`);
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

    const targets = chaseTargets(container, count);
    const balls = targets.map((target, index) => {
      const el = document.createElement("span");
      el.className = "chase-ball";
      container.appendChild(el);
      return {
        el,
        card: target.card,
        x: target.x,
        y: target.y,
        startX: -60 - (targets.length - 1 - index) * 70,
        laneY: clampStage(120, 1000, target.y - 78 + ((index % 3) - 1) * 16),
        dropping: false,
        dropStart: 0,
        settled: false,
        settleUntil: 0,
        done: false,
        caught: false,
        rotation: 0,
      };
    });

    let frame = 0;
    let finished = false;
    let noseX = -WILLO_WIDTH;
    let exitAt = 0;
    const started = performance.now();
    const safety = window.setTimeout(finish, reduced ? 1600 : 8000);

    function placeBall(ball, x, y, scale, opacity) {
      ball.el.style.opacity = String(opacity);
      ball.el.style.transform = `translate3d(${x - BALL_SIZE / 2}px, ${y - BALL_SIZE / 2}px, 0) rotate(${ball.rotation}deg) scale(${scale})`;
    }

    function finish() {
      if (finished) return;
      finished = true;
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(safety);
      balls.forEach((ball) => {
        if (ball.card) ball.card.classList.remove("is-ball-catch");
      });
      container.classList.remove("is-active", "is-reduced", "is-chasing");
      container.replaceChildren();
      container._communismClear = null;
    }

    if (reduced) {
      const left = (1920 - WILLO_WIDTH) / 2;
      const top = 280;
      walk.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      balls.forEach((ball) => {
        ball.rotation = 20;
        placeBall(ball, ball.x, ball.y, 0.7, 1);
        if (ball.card) ball.card.classList.add("is-ball-catch");
      });
      container._communismClear = finish;
      return;
    }

    function tick(now) {
      if (finished) return;
      const elapsed = now - started;
      let rolling = 0;
      let live = 0;
      let leadX = null;
      let packY = 780;
      balls.forEach((ball) => {
        if (ball.done) return;
        live += 1;
        const travel = 600 * Math.max(0, elapsed - 220) / 1000;
        const x = ball.startX + travel;
        if (!ball.dropping && x >= ball.x) {
          ball.dropping = true;
          ball.dropStart = now;
        }
        if (ball.dropping) {
          if (!ball.settled) {
            const progress = Math.min(1, (now - ball.dropStart) / 380);
            const ease = 1 - (1 - progress) ** 3;
            const y = ball.laneY + (ball.y - ball.laneY) * ease;
            ball.rotation += 24 * (1 - progress);
            placeBall(ball, ball.x, y, 1 - ease * 0.38, 1);
            if (progress >= 1) {
              ball.settled = true;
              ball.settleUntil = now + 700;
              if (!ball.caught) {
                ball.caught = true;
                const ring = document.createElement("span");
                ring.className = "chase-land";
                ring.style.left = `${ball.x}px`;
                ring.style.top = `${ball.y}px`;
                container.appendChild(ring);
                if (ball.card) ball.card.classList.add("is-ball-catch");
              }
            }
            return;
          }
          if (now < ball.settleUntil) {
            placeBall(ball, ball.x, ball.y, 0.58, 1);
            return;
          }
          ball.done = true;
          ball.el.style.opacity = "0";
          return;
        }
        const y = ball.laneY - Math.abs(Math.sin(x / 22)) * 18;
        ball.rotation = (x - ball.startX) * 8;
        placeBall(ball, x, y, 1, x < -10 ? 0 : 1);
        rolling += 1;
        if (x > -20) leadX = leadX == null ? x : Math.max(leadX, x);
        packY = y;
      });

      const aim = rolling
        ? (leadX == null ? -80 : leadX - 150) + Math.sin(elapsed / 95) * 160
        : (live ? 1760 : 2400);
      noseX += (aim - noseX) * (rolling ? 0.28 : 0.14);
      const hop = Math.abs(Math.sin(elapsed / 78)) * 110;
      const leapWave = Math.sin(elapsed / 540);
      const leap = leapWave > 0.62 ? ((leapWave - 0.62) / 0.38) ** 2 * 230 : 0;
      const ground = packY - WILLO_HEIGHT + 36;
      const top = Math.max(6, ground - hop - leap);
      const tilt = Math.sin(elapsed / 85) * 8;
      const bulk = 1 + Math.min(0.14, leap / 1800);
      walk.style.transform = `translate3d(${noseX - WILLO_WIDTH * 0.84}px, ${top}px, 0) rotate(${tilt}deg) scale(${bulk})`;

      if (!live) {
        if (!exitAt) exitAt = now;
        if (now - exitAt > 640) {
          finish();
          return;
        }
      }
      frame = window.requestAnimationFrame(tick);
    }

    container._communismClear = finish;
    frame = window.requestAnimationFrame(tick);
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
