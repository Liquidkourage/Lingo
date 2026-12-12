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
      if (entry.isVillain) {
        const mark = document.createElement("span");
        mark.className = "leaderboard-badge leaderboard-badge--villain";
        mark.textContent = "▼";
        mark.title = "Villain";
        badges.appendChild(mark);
      }
      name.append(badges, document.createTextNode(entry.displayName || "Player"));
      const balls = document.createElement("span");
      balls.className = "leaderboard-balls";
      balls.textContent = `${Number(entry.balls || 0)} balls`;
      item.append(rank, name, balls);
      container.appendChild(item);
    });
  }

  const WILLO_SCALE = 0.72;
  const WILLO_FRAME_W = 320;
  const WILLO_FRAME_H = 224;
  const WILLO_W = WILLO_FRAME_W * WILLO_SCALE;
  const WILLO_H = WILLO_FRAME_H * WILLO_SCALE;
  const WILLO_FOOT_X = 160 * WILLO_SCALE;
  const WILLO_FOOT_Y = 210 * WILLO_SCALE;
  const WILLO_MOUTH_X = 258 * WILLO_SCALE;
  const WILLO_MOUTH_Y = 176 * WILLO_SCALE;
  const WILLO_WALK_SPEED = 1200;
  const DOGGO_SIM_MS = 1000 / 60;
  const DOGGO_WALK_HOLDS = 2;
  const WILLO_GRAVITY = 1100 * WILLO_SCALE;
  const WILLO_BALL_W = 31 * WILLO_SCALE;
  const WILLO_BALL_H = 30 * WILLO_SCALE;
  const HUG_W = 146;
  const HUG_H = 175;
  const HUG_FOOT_X = 68.9;
  const HUG_FOOT_Y = 172;
  const HUG_MOUTH_X = 101.3;
  const HUG_MOUTH_Y = 22.6;
  const HUG_PAW_X = 112;
  const HUG_PAW_Y = 53;
  const HUG_HOLD_STEPS = 6;
  const HUG_OPEN_STEPS = 10;
  const TWEEN_RISE_STEPS = 14;
  const TWEEN_SIT_STEPS = 14;
  const TWEEN_PAW_STEPS = 10;
  const UPRIGHT_SPEED = 900;
  const UPRIGHT_WOBBLE_PERIOD = 450;
  const HUG_HIP_X = 74;
  const HUG_HIP_Y = 106;
  const HUG_SPLIT_Y = 108;
  const WILLO_ATLAS = {
    full: "/assets/willo/willo-atlas.png?v=1",
    carry: "/assets/willo/carry-loop-atlas.png?v=1",
    walk: "/assets/willo/walk-loop-atlas.png?v=1",
    ball: "/assets/willo/golden-ball.png?v=1",
    hugHold: "/assets/willo/doggo-hug-hold.png?v=2",
    hugOpen: "/assets/willo/doggo-hug-open.png?v=3",
  };
  const DOG_DRAW_W = Math.round(WILLO_W);
  const DOG_DRAW_H = Math.round(WILLO_H);
  const BALL_DRAW_W = Math.max(1, Math.round(WILLO_BALL_W));
  const BALL_DRAW_H = Math.max(1, Math.round(WILLO_BALL_H));
  const doggoReel = { full: [], carry: [], walk: [], hugHold: [], hugOpen: [], ball: null };
  const doggoSource = { full: null, carry: null, walk: null, hugHold: null, hugOpen: null, ball: null };

  function poseMetrics(which) {
    if (which === "hugHold" || which === "hugOpen") {
      return {
        w: HUG_W,
        h: HUG_H,
        footX: HUG_FOOT_X,
        footY: HUG_FOOT_Y,
        mouthX: HUG_MOUTH_X,
        mouthY: HUG_MOUTH_Y,
      };
    }
    return {
      w: DOG_DRAW_W,
      h: DOG_DRAW_H,
      footX: WILLO_FOOT_X,
      footY: WILLO_FOOT_Y,
      mouthX: WILLO_MOUTH_X,
      mouthY: WILLO_MOUTH_Y,
    };
  }

  const BLEND_ANCHOR = (() => {
    const poses = [poseMetrics("carry"), poseMetrics("hugHold")];
    const footX = Math.max(...poses.map((pose) => pose.footX));
    const footY = Math.max(...poses.map((pose) => pose.footY));
    const right = Math.max(...poses.map((pose) => pose.w - pose.footX));
    const below = Math.max(...poses.map((pose) => pose.h - pose.footY));
    return {
      w: Math.ceil(footX + right),
      h: Math.ceil(footY + below),
      footX,
      footY,
    };
  })();

  function tweenEase(amount) {
    const t = Math.max(0, Math.min(1, amount));
    return t * t * (3 - 2 * t);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(src));
      img.src = src;
    });
  }

  function rasterFrame(img, sx, sy, sw, sh, dw, dh) {
    const sheet = document.createElement("canvas");
    sheet.width = dw;
    sheet.height = dh;
    const draw = sheet.getContext("2d", { alpha: true });
    draw.imageSmoothingEnabled = true;
    draw.imageSmoothingQuality = "high";
    draw.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    return sheet;
  }

  function compileFrame(img, sx, sy, sw, sh, dw, dh) {
    if (typeof createImageBitmap !== "function") {
      return Promise.resolve(rasterFrame(img, sx, sy, sw, sh, dw, dh));
    }
    return createImageBitmap(img, sx, sy, sw, sh, {
      resizeWidth: dw,
      resizeHeight: dh,
      resizeQuality: "high",
    }).catch(() => rasterFrame(img, sx, sy, sw, sh, dw, dh));
  }

  function compileAtlas(img, count) {
    const jobs = [];
    for (let index = 0; index < count; index += 1) {
      const col = index % 10;
      const row = Math.floor(index / 10);
      jobs.push(compileFrame(
        img,
        col * WILLO_FRAME_W,
        row * WILLO_FRAME_H,
        WILLO_FRAME_W,
        WILLO_FRAME_H,
        DOG_DRAW_W,
        DOG_DRAW_H,
      ));
    }
    return Promise.all(jobs);
  }

  const doggoCompiled = Promise.all([
    loadImage(WILLO_ATLAS.full).then((img) => {
      doggoSource.full = img;
      return compileAtlas(img, 50);
    }).then((frames) => { doggoReel.full = frames; }),
    loadImage(WILLO_ATLAS.carry).then((img) => {
      doggoSource.carry = img;
      return compileAtlas(img, 10);
    }).then((frames) => { doggoReel.carry = frames; }),
    loadImage(WILLO_ATLAS.walk).then((img) => {
      doggoSource.walk = img;
      return compileAtlas(img, 10);
    }).then((frames) => { doggoReel.walk = frames; }),
    loadImage(WILLO_ATLAS.ball).then((img) => {
      doggoSource.ball = img;
      return compileFrame(img, 0, 0, img.naturalWidth || 31, img.naturalHeight || 30, BALL_DRAW_W, BALL_DRAW_H);
    }).then((frame) => { doggoReel.ball = frame; }),
    loadImage(WILLO_ATLAS.hugHold).then((img) => {
      doggoSource.hugHold = img;
      return compileFrame(img, 0, 0, img.naturalWidth || HUG_W, img.naturalHeight || HUG_H, HUG_W, HUG_H);
    }).then((frame) => { doggoReel.hugHold = [frame]; }),
    loadImage(WILLO_ATLAS.hugOpen).then((img) => {
      doggoSource.hugOpen = img;
      return compileFrame(img, 0, 0, img.naturalWidth || HUG_W, img.naturalHeight || HUG_H, HUG_W, HUG_H);
    }).then((frame) => { doggoReel.hugOpen = [frame]; }),
  ]).catch(() => null);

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
      const chip = card.querySelector(".player-balls");
      const chipBox = chip ? chip.getBoundingClientRect() : null;
      let landX = point.x;
      let landY = top + height * 0.7;
      if (chipBox && chipBox.width > 4 && chipBox.height > 4) {
        const chipPoint = stagePoint(chip, stage);
        landX = chipPoint.x;
        landY = chipPoint.y;
      }
      return {
        card,
        x: clampStage(48, 1872, point.x),
        y: clampStage(120, 1040, landY),
        top: clampStage(80, 1000, top),
        landX: clampStage(24, 1896, landX),
        landY: clampStage(40, 1060, landY),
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

  function triggerBallsplosion(container, count, ballsEach, hooks) {
    if (!container) return;
    const giftCount = Math.max(1, Math.min(5, Math.round(Number(ballsEach) || 1)));
    const onLand = hooks && typeof hooks.onLand === "function" ? hooks.onLand : null;
    const onDone = hooks && typeof hooks.onDone === "function" ? hooks.onDone : null;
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
    topLine.textContent = "Doggo decrees communism";
    const bottomLine = document.createElement("p");
    bottomLine.className = "willo-banner willo-banner-line";
    bottomLine.textContent = giftCount === 1
      ? "Enjoy, Ballsheviks!"
      : `${giftCount} balls each. Enjoy, Ballsheviks!`;
    container.append(topLine, bottomLine);

    const actor = document.createElement("div");
    actor.className = "doggo-actor";
    const sprite = document.createElement("canvas");
    sprite.width = DOG_DRAW_W;
    sprite.height = DOG_DRAW_H;
    sprite.setAttribute("role", "img");
    sprite.setAttribute("aria-label", "Doggo");
    actor.appendChild(sprite);
    container.appendChild(actor);

    const targets = cardsOnScreen(container, count);
    container.dataset.willoDrops = String(targets.length);
    const loose = [];
    const laneTop = targets.reduce((min, spot) => (
      Number.isFinite(spot.top) ? Math.min(min, spot.top) : min
    ), 860);
    const footY = laneTop + 4;

    let frame = 0;
    let finished = false;
    let mode = "carry";
    let nextDrop = 0;
    let released = false;
    let footX = -WILLO_W * 0.4;
    let prevFootX = footX;
    const walkOrigin = footX;
    const walkFramePx = WILLO_WALK_SPEED * DOGGO_WALK_HOLDS * DOGGO_SIM_MS / 1000;
    let lastNow = 0;
    let simBank = 0;
    let dogWhich = "carry";
    let dogIndex = 0;
    let paintedKey = "";
    let modeSteps = 0;
    let emptySteps = 0;
    let dropPhase = "";
    let pendingMode = "carry";
    let blend = null;
    let offered = null;
    let offerStep = 0;
    let plantSteps = 0;
    let wobblePhase = 0;
    let wobbleAngle = 0;
    let prevWobbleAngle = 0;
    let wobbleSway = 0;
    let prevWobbleSway = 0;
    let wobbleBob = 0;
    let prevWobbleBob = 0;
    const safety = window.setTimeout(
      finish,
      reduced ? 1600 : 4000 + targets.length * (900 + giftCount * 700),
    );

    function releaseFootX(spot) {
      return spot.x;
    }

    function showDog(which, index) {
      dogWhich = which;
      dogIndex = index;
    }

    function poseBitmap(which, index) {
      const frames = doggoReel[which];
      if (frames && frames[index]) return frames[index];
      return null;
    }

    function startBlend(fromWhich, fromIndex, toWhich, toIndex, steps, kind) {
      blend = {
        fromWhich,
        fromIndex,
        toWhich,
        toIndex,
        step: 0,
        steps: Math.max(1, steps),
        t: 0,
        prevT: 0,
        kind,
      };
      paintedKey = "";
    }

    function drawAnchored(ctx, which, index, alpha, scaleY) {
      if (alpha <= 0.001) return;
      const bitmap = poseBitmap(which, index);
      const pose = poseMetrics(which);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(BLEND_ANCHOR.footX, BLEND_ANCHOR.footY);
      ctx.scale(1, scaleY);
      ctx.translate(-pose.footX, -pose.footY);
      if (bitmap) {
        ctx.drawImage(bitmap, 0, 0, pose.w, pose.h);
      }
      ctx.restore();
    }

    function paintBlend(amount) {
      const ease = tweenEase(amount);
      if (sprite.width !== BLEND_ANCHOR.w || sprite.height !== BLEND_ANCHOR.h) {
        sprite.width = BLEND_ANCHOR.w;
        sprite.height = BLEND_ANCHOR.h;
      }
      const ctx = sprite.getContext("2d", { alpha: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.clearRect(0, 0, BLEND_ANCHOR.w, BLEND_ANCHOR.h);
      let fromScale = 1;
      let toScale = 1;
      let fromAlpha = 1 - ease;
      let toAlpha = ease;
      if (blend.kind === "rise") {
        fromScale = 1 - 0.2 * ease;
        toScale = 0.56 + 0.44 * ease;
        fromAlpha = 1 - Math.min(1, ease * 1.35);
        toAlpha = Math.max(0, (ease - 0.12) / 0.88);
      } else if (blend.kind === "sit") {
        fromScale = 1 - 0.4 * ease;
        toScale = 0.76 + 0.24 * ease;
        fromAlpha = 1 - Math.min(1, ease * 1.25);
        toAlpha = Math.max(0, (ease - 0.08) / 0.92);
      }
      drawAnchored(ctx, blend.fromWhich, blend.fromIndex, fromAlpha, fromScale);
      drawAnchored(ctx, blend.toWhich, blend.toIndex, toAlpha, toScale);
      paintedKey = "";
    }

    function paintUpright(view) {
      const which = doggoReel.hugOpen.length ? "hugOpen" : "hugHold";
      const pose = poseMetrics(which);
      const bitmap = poseBitmap(which, 0);
      if (sprite.width !== pose.w || sprite.height !== pose.h) {
        sprite.width = pose.w;
        sprite.height = pose.h;
      }
      paintedKey = "";
      const ctx = sprite.getContext("2d", { alpha: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.clearRect(0, 0, pose.w, pose.h);
      if (!bitmap) return;
      const split = HUG_SPLIT_Y;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, split - 12, pose.w, pose.h - split + 12);
      ctx.clip();
      ctx.drawImage(bitmap, -view.sway * 0.28, 0, pose.w, pose.h);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(-6, -8, pose.w + 12, split + 14);
      ctx.clip();
      ctx.translate(HUG_HIP_X, HUG_HIP_Y);
      ctx.rotate(view.angle);
      ctx.translate(view.sway, view.bob);
      ctx.translate(-HUG_HIP_X, -HUG_HIP_Y);
      ctx.drawImage(bitmap, 0, 0, pose.w, pose.h);
      ctx.restore();
    }

    function paintSprite(blendAmount, wobbleView) {
      if (blend && blendAmount != null) {
        paintBlend(blendAmount);
        return;
      }
      if (wobbleView && wobbleView.on) {
        paintUpright(wobbleView);
        return;
      }
      const key = `${dogWhich}:${dogIndex}`;
      if (key === paintedKey) return;
      const pose = poseMetrics(dogWhich);
      if (sprite.width !== pose.w || sprite.height !== pose.h) {
        sprite.width = pose.w;
        sprite.height = pose.h;
      }
      paintedKey = key;
      const ctx = sprite.getContext("2d", { alpha: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.clearRect(0, 0, pose.w, pose.h);
      const bitmap = poseBitmap(dogWhich, dogIndex);
      if (bitmap) {
        ctx.drawImage(bitmap, 0, 0, pose.w, pose.h);
        return;
      }
      const sheet = doggoSource[dogWhich];
      if (!sheet) return;
      if (dogWhich === "hugHold" || dogWhich === "hugOpen") {
        ctx.drawImage(sheet, 0, 0, pose.w, pose.h);
        return;
      }
      const col = dogIndex % 10;
      const row = dogWhich === "full" ? Math.floor(dogIndex / 10) : 0;
      ctx.drawImage(
        sheet,
        col * WILLO_FRAME_W,
        row * WILLO_FRAME_H,
        WILLO_FRAME_W,
        WILLO_FRAME_H,
        0,
        0,
        pose.w,
        pose.h,
      );
    }

    function placeActor(x) {
      const pose = blend ? BLEND_ANCHOR : poseMetrics(dogWhich);
      actor.style.transform = `translate3d(${x - pose.footX}px, ${footY - pose.footY}px, 0)`;
    }

    function makeBall() {
      const el = document.createElement("canvas");
      el.className = "doggo-ball";
      el.width = BALL_DRAW_W;
      el.height = BALL_DRAW_H;
      const ballCtx = el.getContext("2d", { alpha: true });
      if (doggoReel.ball) ballCtx.drawImage(doggoReel.ball, 0, 0, BALL_DRAW_W, BALL_DRAW_H);
      else if (doggoSource.ball) ballCtx.drawImage(doggoSource.ball, 0, 0, BALL_DRAW_W, BALL_DRAW_H);
      return el;
    }

    function placeBall(ball, x, y) {
      if (!ball.el) return;
      ball.el.style.transform = `translate3d(${x - BALL_DRAW_W / 2}px, ${y - BALL_DRAW_H / 2}px, 0)`;
    }

    function poseStagePoint(which, localX, localY) {
      const pose = poseMetrics(which);
      return {
        x: footX - pose.footX + localX,
        y: footY - pose.footY + localY,
      };
    }

    function walkMouthPoint() {
      const pose = poseMetrics("carry");
      return poseStagePoint("carry", pose.mouthX, pose.mouthY);
    }

    function hugMouthPoint() {
      const pose = poseMetrics("hugOpen");
      return poseStagePoint("hugOpen", pose.mouthX, pose.mouthY);
    }

    function hugPawPoint() {
      const pose = poseMetrics("hugOpen");
      const dx = HUG_PAW_X - HUG_HIP_X + wobbleSway;
      const dy = HUG_PAW_Y - HUG_HIP_Y + wobbleBob;
      const cos = Math.cos(wobbleAngle);
      const sin = Math.sin(wobbleAngle);
      return {
        x: footX - pose.footX + HUG_HIP_X + dx * cos - dy * sin,
        y: footY - pose.footY + HUG_HIP_Y + dx * sin + dy * cos,
      };
    }

    function offerBall(from, to) {
      const el = makeBall();
      container.appendChild(el);
      const ball = {
        el,
        mode: "offer",
        x: from.x,
        prevX: from.x,
        y: from.y,
        prevY: from.y,
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
        landed: false,
        ready: false,
      };
      loose.push(ball);
      offered = ball;
      placeBall(ball, from.x, from.y);
    }

    function syncOffer(amount) {
      if (!offered || offered.mode !== "offer") return;
      const ease = tweenEase(amount);
      const arc = Math.sin(ease * Math.PI) * 16;
      offered.prevX = offered.x;
      offered.prevY = offered.y;
      offered.x = offered.fromX + (offered.toX - offered.fromX) * ease;
      offered.y = offered.fromY + (offered.toY - offered.fromY) * ease - arc;
    }

    function releaseOffered(spot) {
      if (!offered) return;
      const ball = offered;
      offered = null;
      ball.mode = "fall";
      ball.startX = ball.x;
      ball.prevX = ball.x;
      ball.mouthY = ball.y;
      ball.prevY = ball.y;
      ball.age = 0;
      ball.landX = Number.isFinite(spot.landX) ? spot.landX : spot.x;
      ball.landY = spot.landY || spot.y;
      ball.card = spot.card;
    }

    function spawnBall(spot) {
      const el = makeBall();
      container.appendChild(el);
      const pose = poseMetrics(doggoReel.hugOpen.length ? "hugOpen" : dogWhich);
      const mouthY = footY - pose.footY + pose.mouthY;
      const startX = footX - pose.footX + pose.mouthX;
      const landX = Number.isFinite(spot.landX) ? spot.landX : spot.x;
      const landY = spot.landY || spot.y;
      const ball = {
        el,
        mode: "fall",
        x: startX,
        prevX: startX,
        startX,
        landX,
        mouthY,
        y: mouthY,
        prevY: mouthY,
        age: 0,
        landY,
        landed: false,
        card: spot.card,
      };
      loose.push(ball);
      placeBall(ball, startX, mouthY);
    }

    function bumpChip(card) {
      if (!card) return;
      const el = card.querySelector(".player-balls");
      if (!el) return;
      const face = el.querySelector(".player-balls-n");
      const parsed = Number(face ? face.textContent : el.textContent);
      const current = Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
      const next = current + 1;
      const label = String(next);
      if (face) face.textContent = label;
      else el.textContent = label;
      el.dataset.digits = String(label.length);
      el.dataset.sign = next < 0 ? "neg" : "pos";
      el.setAttribute("aria-label", `${next} ball${next === 1 ? "" : "s"}`);
      el.classList.remove("is-score-pop");
      void el.offsetWidth;
      el.classList.add("is-score-pop");
    }

    function absorbBall(ball) {
      ball.y = ball.landY;
      ball.prevY = ball.landY;
      ball.x = ball.landX;
      ball.prevX = ball.landX;
      ball.landed = true;
      if (ball.el) {
        ball.el.remove();
        ball.el = null;
      }
      if (onLand) onLand(ball.card);
      else bumpChip(ball.card);
    }

    function stepBalls() {
      loose.forEach((ball) => {
        if (ball.landed || ball.mode === "offer") return;
        ball.prevY = ball.y;
        ball.prevX = ball.x;
        ball.age += DOGGO_SIM_MS;
        const t = ball.age / 1000;
        const next = ball.mouthY + 0.5 * WILLO_GRAVITY * t * t;
        const span = ball.landY - ball.mouthY;
        const progress = span > 1 ? Math.min(1, (Math.max(ball.mouthY, next) - ball.mouthY) / span) : 1;
        ball.x = ball.startX + (ball.landX - ball.startX) * progress;
        if (span <= 1 || next >= ball.landY) {
          absorbBall(ball);
        } else {
          ball.y = next;
        }
      });
    }

    function finish() {
      if (finished) return;
      finished = true;
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(safety);
      container.classList.remove("is-active", "is-reduced", "is-chasing");
      container.replaceChildren();
      container._communismClear = null;
      if (onDone) onDone();
    }

    function showReduced() {
      if (targets[0]) footX = releaseFootX(targets[0]);
      prevFootX = footX;
      showDog(doggoReel.hugOpen.length ? "hugOpen" : "hugHold", 0);
      paintSprite();
      placeActor(footX);
      targets.forEach((spot) => {
        for (let slot = 0; slot < giftCount; slot += 1) {
          if (onLand) onLand(spot.card);
          else bumpChip(spot.card);
        }
      });
    }

    function walkFrame() {
      const step = Math.floor((footX - walkOrigin) / walkFramePx);
      return ((step % 10) + 10) % 10;
    }

    function finishBlend() {
      const done = blend;
      blend = null;
      if (!done) return;
      showDog(done.toWhich, done.toIndex);
      paintedKey = "";
    }

    function advanceBlend() {
      if (!blend) return false;
      blend.prevT = blend.t;
      blend.step += 1;
      blend.t = Math.min(1, blend.step / blend.steps);
      return blend.t >= 1;
    }

    function beginRise() {
      mode = "drop";
      released = false;
      modeSteps = 0;
      if (!doggoReel.hugOpen.length && !doggoReel.hugHold.length) {
        dropPhase = "plain";
        return;
      }
      dropPhase = "rise";
      const stand = doggoReel.hugOpen.length ? "hugOpen" : "hugHold";
      const fromWhich = doggoReel.walk.length ? "walk" : dogWhich;
      startBlend(fromWhich, dogIndex, stand, 0, TWEEN_RISE_STEPS, "rise");
      offerBall(walkMouthPoint(), hugPawPoint());
    }

    function beginFetch(travel) {
      dropPhase = travel ? "upright" : "fetch";
      offerStep = 0;
      plantSteps = 0;
      showDog(doggoReel.hugOpen.length ? "hugOpen" : "hugHold", 0);
      const paw = hugPawPoint();
      offerBall({ x: paw.x - 16, y: paw.y + 26 }, paw);
    }

    function beginSit() {
      pendingMode = "leave";
      dropPhase = "sit";
      const down = doggoReel.carry.length ? "carry" : "walk";
      startBlend(dogWhich, dogIndex, down, walkFrame(), TWEEN_SIT_STEPS, "sit");
    }

    function finishGift() {
      const spot = targets[nextDrop];
      spot.giftIndex = (spot.giftIndex || 0) + 1;
      released = false;
      const canStand = doggoReel.hugOpen.length || doggoReel.hugHold.length;
      if (!canStand) {
        if (spot.giftIndex < giftCount) {
          dropPhase = "plain";
          modeSteps = 0;
          return;
        }
        nextDrop += 1;
        mode = nextDrop >= targets.length ? "leave" : "carry";
        dropPhase = "";
        if (mode === "leave") emptySteps = 0;
        return;
      }
      if (spot.giftIndex < giftCount) {
        beginFetch(false);
        return;
      }
      nextDrop += 1;
      if (nextDrop >= targets.length) {
        beginSit();
        return;
      }
      beginFetch(true);
    }

    function onHindLegs() {
      return mode === "drop" && (dropPhase === "upright" || dropPhase === "fetch");
    }

    function updateWobble() {
      if (!onHindLegs()) {
        wobbleAngle = 0;
        wobbleSway = 0;
        wobbleBob = 0;
        return;
      }
      const stride = footX - prevFootX;
      if (Math.abs(stride) > 0.2) {
        wobblePhase += (stride / UPRIGHT_WOBBLE_PERIOD) * Math.PI * 2;
      } else {
        wobblePhase += 0.22;
      }
      const lean = Math.sin(wobblePhase);
      wobbleAngle = lean * 0.05;
      wobbleSway = lean * 2.8;
      wobbleBob = -Math.abs(Math.sin(wobblePhase)) * 1.7;
    }

    function stickOffer() {
      if (!offered || offered.mode !== "offer") return;
      const paw = hugPawPoint();
      if (!offered.ready) {
        offerStep += 1;
        offered.toX = paw.x;
        offered.toY = paw.y;
        syncOffer(Math.min(1, offerStep / TWEEN_PAW_STEPS));
        if (offerStep >= TWEEN_PAW_STEPS) offered.ready = true;
        return;
      }
      offered.prevX = offered.x;
      offered.prevY = offered.y;
      offered.x = paw.x;
      offered.y = paw.y;
    }

    function releaseIfPlanted(spot) {
      if (!spot || !offered || !offered.ready) return;
      const steppedIn = footX - prevFootX > 0.2;
      if (!steppedIn) {
        plantSteps += 1;
        if (plantSteps < 8) return;
      }
      releaseOffered(spot);
      plantSteps = 0;
      offerStep = 0;
      finishGift();
    }

    function stepDrop() {
      if (dropPhase === "rise") {
        const rose = advanceBlend();
        syncOffer(blend ? blend.t : 1);
        if (rose) {
          finishBlend();
          if (offered) {
            offered.ready = true;
            syncOffer(1);
          }
          dropPhase = "upright";
          plantSteps = 0;
          showDog(doggoReel.hugOpen.length ? "hugOpen" : "hugHold", 0);
        }
        return;
      }
      if (dropPhase === "fetch" || dropPhase === "upright") {
        showDog(doggoReel.hugOpen.length ? "hugOpen" : "hugHold", 0);
        stickOffer();
        const spot = targets[nextDrop];
        if (!spot) {
          beginSit();
          return;
        }
        if (footX >= releaseFootX(spot) - 0.5) releaseIfPlanted(spot);
        return;
      }
      if (dropPhase === "sit") {
        if (advanceBlend()) {
          finishBlend();
          mode = pendingMode;
          dropPhase = "";
          if (mode === "leave") emptySteps = 0;
        }
        return;
      }
      modeSteps += 1;
      showDog("carry", 0);
      if (!released && modeSteps >= HUG_HOLD_STEPS) {
        released = true;
        spawnBall(targets[nextDrop]);
      }
      if (modeSteps >= HUG_HOLD_STEPS + HUG_OPEN_STEPS) finishGift();
    }

    function simulate() {
      prevFootX = footX;
      prevWobbleAngle = wobbleAngle;
      prevWobbleSway = wobbleSway;
      prevWobbleBob = wobbleBob;
      if (mode === "carry" || mode === "leave" || mode === "empty") {
        footX += WILLO_WALK_SPEED * DOGGO_SIM_MS / 1000;
      } else if (mode === "drop" && dropPhase === "upright") {
        const spot = targets[nextDrop];
        if (spot && footX < releaseFootX(spot)) {
          footX = Math.min(releaseFootX(spot), footX + UPRIGHT_SPEED * DOGGO_SIM_MS / 1000);
        }
      }

      if (mode === "carry" && nextDrop < targets.length && footX >= releaseFootX(targets[nextDrop])) {
        footX = releaseFootX(targets[nextDrop]);
        prevFootX = footX;
        beginRise();
      }

      updateWobble();

      if (mode === "drop") {
        stepDrop();
      } else if (mode === "carry" || mode === "leave") {
        showDog("carry", walkFrame());
        if (mode === "leave") {
          emptySteps += 1;
          const settled = loose.every((ball) => ball.landed);
          if (footX > 1980 && settled && emptySteps > 24) finish();
        }
      } else {
        showDog("walk", walkFrame());
        emptySteps += 1;
        const settled = loose.every((ball) => ball.landed);
        if (footX > 1980 && settled && emptySteps > 24) finish();
      }

      stepBalls();
    }

    function pawAt(atFoot, angle, sway, bob) {
      const pose = poseMetrics("hugOpen");
      const dx = HUG_PAW_X - HUG_HIP_X + sway;
      const dy = HUG_PAW_Y - HUG_HIP_Y + bob;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      return {
        x: atFoot - pose.footX + HUG_HIP_X + dx * cos - dy * sin,
        y: footY - pose.footY + HUG_HIP_Y + dx * sin + dy * cos,
      };
    }

    function render(alpha) {
      if (finished) return;
      const blendAmount = blend
        ? blend.prevT + (blend.t - blend.prevT) * alpha
        : null;
      const wobbling = !blend && (dropPhase === "upright" || dropPhase === "fetch");
      const angle = prevWobbleAngle + (wobbleAngle - prevWobbleAngle) * alpha;
      const sway = prevWobbleSway + (wobbleSway - prevWobbleSway) * alpha;
      const bob = prevWobbleBob + (wobbleBob - prevWobbleBob) * alpha;
      paintSprite(blendAmount, wobbling ? { on: true, angle, sway, bob } : null);
      const drawFoot = prevFootX + (footX - prevFootX) * alpha;
      placeActor(drawFoot);
      loose.forEach((ball) => {
        if (!ball.el) return;
        if (ball.mode === "offer" && ball.ready && wobbling) {
          const paw = pawAt(drawFoot, angle, sway, bob);
          placeBall(ball, paw.x, paw.y);
          return;
        }
        const y = ball.prevY + (ball.y - ball.prevY) * alpha;
        const x = ball.prevX + (ball.x - ball.prevX) * alpha;
        placeBall(ball, x, y);
      });
    }

    function tick(now) {
      if (finished) return;
      if (!lastNow) lastNow = now;
      let dt = now - lastNow;
      lastNow = now;
      if (dt > 80) dt = 80;
      if (dt < 0) dt = 0;
      simBank += dt;
      let steps = 0;
      while (simBank >= DOGGO_SIM_MS && steps < 5) {
        simBank -= DOGGO_SIM_MS;
        simulate();
        steps += 1;
        if (finished) return;
      }
      render(simBank / DOGGO_SIM_MS);
      frame = window.requestAnimationFrame(tick);
    }

    function begin() {
      if (finished) return;
      lastNow = 0;
      simBank = 0;
      if (reduced) {
        showReduced();
        return;
      }
      frame = window.requestAnimationFrame(tick);
    }

    container._communismClear = finish;
    if (doggoReel.carry.length) begin();
    else doggoCompiled.then(() => begin());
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

  // Join-screen cipher tiles. The phone and the venue board both derive the
  // spinning letter from the player and the shared clock, so the tiles match
  // while they are still moving.
  const LOBBY_CIPHER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const LOBBY_CIPHER_SLOT_MS = 200;

  function lobbyCipherGlyph(playerKey, cellIndex, nowMs) {
    const now = Number(nowMs);
    const slot = Math.floor((Number.isFinite(now) ? now : Date.now()) / LOBBY_CIPHER_SLOT_MS);
    const key = `${playerKey}|${Number(cellIndex) || 0}|${slot}`;
    let hash = 2166136261;
    for (let index = 0; index < key.length; index += 1) {
      hash ^= key.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return LOBBY_CIPHER_ALPHABET[(hash >>> 0) % LOBBY_CIPHER_ALPHABET.length];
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
    lobbyCipherGlyph,
    phaseEndsAtMs,
    graceSecondsFromState,
    secondsRemainingUntilDeadline,
    startLiveSync,
  };
})(typeof window !== "undefined" ? window : globalThis);
