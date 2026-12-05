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

  const WILLO_W = 228;
  const WILLO_H = Math.round(WILLO_W * (670 / 1238));
  const BALL_SIZE = 46;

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

  function cardsOnScreen(container, count) {
    const stage = container.closest(".stage");
    const stageRect = stage ? stage.getBoundingClientRect() : null;
    const cards = stage
      ? [...stage.querySelectorAll(".player-board .player-card")].filter((card) => {
        const box = card.getBoundingClientRect();
        if (box.width < 8 || box.height < 8) return false;
        return box.right > stageRect.left + 4
          && box.left < stageRect.right - 4
          && box.bottom > stageRect.top + 4
          && box.top < stageRect.bottom - 4;
      })
      : [];
    const spots = cards.map((card) => {
      const stageRect = stage.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      const sy = stageRect.height / 1080 || 1;
      const point = stagePoint(card, stage);
      const top = (rect.top - stageRect.top) / sy;
      const height = rect.height / sy;
      return {
        card,
        x: clampStage(48, 1872, point.x),
        y: clampStage(120, 1040, point.y),
        top: clampStage(80, 1000, top),
        landY: clampStage(140, 1040, top + height * 0.7),
      };
    });
    if (!spots.length) {
      const total = Math.max(8, Math.min(Number(count) || 12, 16));
      return Array.from({ length: total }, (_, index) => ({
        card: null,
        row: 0,
        x: 160 + index * (1600 / Math.max(1, total - 1)),
        y: 900,
      }));
    }
    spots.sort((a, b) => a.x - b.x || a.y - b.y);
    spots.forEach((spot) => {
      spot.row = 0;
    });
    return spots;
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
    walk.style.setProperty("--willo-width", `${WILLO_W}px`);
    walk.style.setProperty("--willo-height", `${WILLO_H}px`);
    walk.style.width = `${WILLO_W}px`;
    walk.style.height = `${WILLO_H}px`;
    walk.style.transformOrigin = "center bottom";
    const turn = document.createElement("div");
    turn.className = "willo-turn";
    const poses = {};
    [
      ["hop", "/assets/willo-hop.png?v=5", "WILLO"],
      ["drop", "/assets/willo-drop.png?v=5", ""],
    ].forEach(([name, src, alt]) => {
      const img = document.createElement("img");
      img.className = "willo-pose";
      img.dataset.pose = name;
      img.src = src;
      img.alt = alt;
      img.draggable = false;
      turn.appendChild(img);
      poses[name] = img;
    });
    walk.appendChild(turn);
    container.appendChild(walk);

    const targets = cardsOnScreen(container, count);
    container.dataset.willoDrops = String(targets.length);
    const balls = targets.map((target) => {
      const el = document.createElement("span");
      el.className = "chase-ball";
      container.appendChild(el);
      return {
        el,
        card: target.card,
        x: target.x,
        y: target.landY || target.y,
        row: target.row || 0,
        born: false,
        landed: false,
        rotation: 0,
      };
    });

    let frame = 0;
    let finished = false;
    let poseName = "";
    const started = performance.now();
    const slot = targets.length > 16 ? 480 : 560;
    const showMs = 160 + targets.length * slot + 700;
    const safety = window.setTimeout(finish, reduced ? 1600 : showMs + 1200);

    function placeBall(ball, x, y, scale, opacity, scaleY) {
      const sy = scaleY == null ? scale : scaleY;
      ball.el.style.opacity = String(opacity);
      ball.el.style.transform = `translate3d(${x - BALL_SIZE / 2}px, ${y - BALL_SIZE / 2}px, 0) rotate(${ball.rotation}deg) scale(${scale}, ${sy})`;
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

    function setPose(name) {
      if (poseName === name) return;
      poseName = name;
      Object.keys(poses).forEach((key) => {
        poses[key].style.opacity = key === name ? "1" : "0";
      });
    }

    function mouthOf(left, top, pose, scaleX, scaleY) {
      const localX = pose === "drop" ? 0.91 : 0.89;
      const localY = pose === "drop" ? 0.56 : 0.36;
      const sx = scaleX || 1;
      const sy = scaleY || 1;
      return {
        x: left + WILLO_W / 2 + (localX - 0.5) * WILLO_W * sx,
        y: top + WILLO_H * (1 - (1 - localY) * sy),
      };
    }

    const laneTop = targets.reduce((min, spot) => (
      Number.isFinite(spot.top) ? Math.min(min, spot.top) : min
    ), 860);

    function dock(spot) {
      return {
        left: spot.x - 0.9 * WILLO_W,
        top: Math.max(4, laneTop - WILLO_H + 6),
      };
    }

    if (reduced) {
      setPose("drop");
      const home = dock(targets[0] || { x: 960, y: 700, top: 620 });
      walk.style.transform = `translate3d(${home.left}px, ${home.top}px, 0)`;
      balls.forEach((ball) => {
        ball.rotation = 12;
        placeBall(ball, ball.x, ball.y, 0.62, 1);
        if (ball.card) ball.card.classList.add("is-ball-catch");
      });
      container._communismClear = finish;
      return;
    }

    const first = targets[0] || { x: 960, y: 780, top: 700, row: 0 };
    const intro = { x: first.x - WILLO_W * 1.25, y: first.y, top: first.top, row: 0 };
    let anchor = null;
    turn.style.transformOrigin = "center bottom";

    function tick(now) {
      if (finished) return;
      const elapsed = now - started;
      if (elapsed >= showMs) {
        finish();
        return;
      }
      const index = Math.min(targets.length - 1, Math.max(0, Math.floor(Math.max(0, elapsed - 160) / slot)));
      const into = Math.min(1, Math.max(0, (elapsed - 160 - index * slot) / slot));
      const spot = targets[index];
      const to = dock(spot);
      if (!anchor) anchor = dock(intro);
      const anticipate = 0.16;
      const travelEnd = 0.5;
      let pose = "hop";
      let squashX = 1;
      let squashY = 1;
      let ease = 0;
      let hop = 0;
      let tilt = 0;
      if (into < anticipate) {
        const wind = Math.sin((into / anticipate) * Math.PI);
        squashX = 1 + 0.2 * wind;
        squashY = 1 - 0.24 * wind;
        tilt = -10 * wind;
      } else if (into < travelEnd) {
        const travel = (into - anticipate) / (travelEnd - anticipate);
        const stretch = Math.sin(Math.PI * travel);
        ease = 1 - (1 - travel) * (1 - travel);
        ease += 0.07 * Math.sin(travel * Math.PI);
        hop = stretch * 92;
        squashX = 1 - 0.14 * stretch;
        squashY = 1 + 0.24 * stretch;
        tilt = 18 * stretch;
      } else {
        pose = "drop";
        ease = 1;
        const pop = Math.sin(Math.min(1, ((into - travelEnd) / (1 - travelEnd)) * 1.35) * Math.PI);
        squashX = 1 + 0.18 * pop;
        squashY = 1 - 0.22 * pop;
        tilt = -6 * pop;
      }
      const left = anchor.left + (to.left - anchor.left) * ease;
      const top = Math.max(4, anchor.top + (to.top - anchor.top) * ease - hop);
      if (into >= 0.98) anchor = { left: to.left, top: to.top };
      setPose(pose);
      turn.style.transform = `scale(${squashX.toFixed(3)}, ${squashY.toFixed(3)})`;
      walk.style.transform = `translate3d(${left}px, ${top}px, 0) rotate(${tilt.toFixed(2)}deg)`;

      const mouth = mouthOf(left, top, pose, squashX, squashY);
      const ball = balls[index];
      if (ball && pose === "drop" && !ball.born) {
        ball.born = true;
        ball.bornAt = now;
        ball.fromX = mouth.x;
        ball.fromY = mouth.y;
      }
      balls.forEach((item) => {
        if (!item.born) return;
        if (item.landed) {
          const since = now - item.landedAt;
          const bounce = since < 220 ? Math.sin((since / 220) * Math.PI) : 0;
          placeBall(item, item.x, item.y - bounce * 22, 0.92 + bounce * 0.28, 1, 0.92 - bounce * 0.24);
          return;
        }
        const age = Math.min(1, (now - item.bornAt) / 260);
        const drop = age * age;
        const x = item.fromX + (item.x - item.fromX) * (1 - (1 - age) * (1 - age));
        const y = item.fromY + (item.y - item.fromY) * drop;
        item.rotation += 46;
        const stretch = 1 - age * 0.15;
        placeBall(item, x, y, stretch + 0.18, 1, stretch - 0.08);
        if (age >= 1) {
          item.landed = true;
          item.landedAt = now;
          placeBall(item, item.x, item.y, 1.2, 1, 0.72);
          const ring = document.createElement("span");
          ring.className = "chase-land";
          ring.style.left = `${item.x}px`;
          ring.style.top = `${item.y}px`;
          container.appendChild(ring);
          if (item.card) item.card.classList.add("is-ball-catch");
        }
      });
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
