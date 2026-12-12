/**
 * Optional side bet during guessing, before anyone has solved.
 * The host chooses how many balls a shot bet is worth, from none up to five.
 * One other player can match that amount, even at zero balls.
 * The word stays secret. The loser pays the winner, and can go negative.
 */

const SHOT_CALL_BALLS_MAX = 5;

const { isFiveLetterWord, isLegalWord, normalizeWordInput } = require("./words");
const playerAccounts = require("./player-accounts");
const showRecap = require("./show-recap");

function openBanner(names) {
  const list = (Array.isArray(names) ? names : []).map((name) => String(name || "").trim()).filter(Boolean);
  if (!list.length) return "";
  if (list.length === 1) return `Shot call: ${list[0]}`;
  if (list.length === 2) return `Shot calls: ${list[0]} and ${list[1]}`;
  return `Shot calls: ${list[0]}, ${list[1]} +${list.length - 2}`;
}

function ballWords(count) {
  const n = normalizeShotStake(count);
  if (!n) return "";
  return `${n} ball${n === 1 ? "" : "s"}`;
}

function resultBanner(results) {
  const rows = Array.isArray(results) ? results : [];
  if (!rows.length) return "";
  const parts = rows.slice(0, 3).map((row) => {
    const name = String(row.callerName || "").trim() || "A player";
    const words = ballWords(row.paidCount);
    if (row.correct) {
      return words ? `${name} had it. Won ${words}.` : `${name} had it.`;
    }
    return words ? `${name} missed. Paid ${words}.` : `${name} missed.`;
  });
  if (rows.length > 3) parts.push(`+${rows.length - 3}`);
  return parts.join(" ");
}

function stakeBalls(count) {
  return normalizeShotStake(count);
}

function normalizeShotStake(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(SHOT_CALL_BALLS_MAX, n);
}

function offeredBalls(row) {
  if (row && row.stake != null) return normalizeShotStake(row.stake);
  return normalizeShotStake(row?.doubts);
}

function signedBalls(value) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

function debitBall(balls) {
  return signedBalls(balls) - 1;
}

function bettorName(row) {
  return String(row?.bettor || row?.bettorName || "").trim();
}

function showCard(kind, row) {
  const name = String(row.callerName || row.name || "").trim();
  const bettor = bettorName(row);
  const key = row.id != null && row.id !== "" ? row.id : name;
  if (kind === "open") {
    return {
      id: bettor ? `call:${key}:bet` : `call:${key}`,
      tone: "call",
      kicker: "Shot call",
      name,
      verdict: "",
      bettor,
      balls: offeredBalls(row),
    };
  }
  const correct = Boolean(row.correct);
  return {
    id: `result:${key}`,
    tone: correct ? "hit" : "miss",
    kicker: "Shot call",
    name,
    verdict: correct ? "Had it" : "Missed",
    bettor,
    balls: row.paidCount ? offeredBalls({ stake: row.stake != null ? row.stake : row.paidCount }) : 0,
  };
}

function buildShow(kind, rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && (row.callerName || row.name));
  if (!list.length) return null;
  return { cards: list.map((row) => showCard(kind, row)) };
}

function personalNote(mine, doubted) {
  const parts = [];
  if (mine) {
    const paid = Math.max(0, Number(mine.paidCount) || 0);
    const words = ballWords(mine.paidCount);
    if (mine.correct) {
      parts.push(words ? `You had it. You won ${words}.` : "You had it. Nobody bet.");
    } else {
      parts.push(words ? `You missed. You paid ${words}.` : "You missed. Nobody bet.");
    }
  }
  const first = Array.isArray(doubted) ? doubted[0] : null;
  if (first) {
    const name = String(first.callerName || "them").trim();
    const words = ballWords(first.paidCount != null ? first.paidCount : (first.paid ? 1 : 0));
    if (!words) {
      parts.push(`You bet against ${name}. No ball moved.`);
    } else if (first.correct) {
      parts.push(`You bet against ${name} and paid ${words}.`);
    } else {
      parts.push(`You bet against ${name} and collected ${words}.`);
    }
    if (doubted.length > 1) parts.push(`+${doubted.length - 1}`);
  }
  return parts.join(" ");
}

async function roomAlreadySolved(client, sessionId) {
  const found = await client.query(
    `select 1
     from players
     where session_id = $1
       and away_at is null
       and solved_current_word = true
     limit 1`,
    [sessionId],
  );
  return Boolean(found.rowCount);
}

async function lockCalledGuess(client, state, player, word) {
  await client.query(
    `update players
     set current_guess = $1,
         round_number = $2,
         first_letter = $3,
         submitted_at = now(),
         updated_at = now()
     where id = $4`,
    [word, state.round_number, word.charAt(0).toUpperCase(), player.id],
  );
  const windowSeq = Number(state.guess_window_seq || 0);
  const last = await client.query(
    `select id, guess_window_seq
     from guess_submissions
     where session_id = $1
       and player_id = $2
       and round_number = $3
     order by submitted_at desc, id desc
     limit 1`,
    [state.session_id, player.id, state.round_number],
  );
  const lastRow = last.rows[0];
  if (lastRow && Number(lastRow.guess_window_seq || 0) === windowSeq) {
    await client.query(
      `update guess_submissions
       set guess = $1,
           submitted_at = now(),
           result_pattern = '',
           result_label = '',
           is_official = false
       where id = $2`,
      [word, lastRow.id],
    );
    return;
  }
  await client.query(
    `insert into guess_submissions (
       session_id, player_id, round_number, guess, ball_stake, guess_window_seq, submitted_at
     )
     values ($1, $2, $3, $4, $5, $6, now())`,
    [
      state.session_id,
      player.id,
      state.round_number,
      word,
      Number(state.balls_remaining || 0),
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
    eventCode: state.event_code,
    sessionId: state.session_id,
    id: player.id,
    displayName: player.display_name,
    balls: player.balls,
    signedIn: Boolean(player.user_id),
  });
}

async function place(client, state, player, rawWord, rawStake) {
  if (String(state.phase || "") !== "guessing") {
    throw new Error("Shot calls are only open while guessing.");
  }
  if (player.away_at) throw new Error("Join the game first.");
  if (player.solved_current_word) throw new Error("You already solved this word.");
  const word = normalizeWordInput(rawWord);
  if (!isFiveLetterWord(word)) throw new Error("A shot call is five letters.");
  if (await roomAlreadySolved(client, state.session_id)) {
    throw new Error("Shot calls close once someone has the word.");
  }
  if (state.reject_illegal_words && !(await isLegalWord(client, word))) {
    throw new Error("Not a word. You can't call that.");
  }
  const windowSeq = Number(state.guess_window_seq || 0);
  const existing = await client.query(
    `select id
     from shot_calls
     where session_id = $1
       and round_number = $2
       and guess_window_seq = $3
       and caller_player_id = $4
       and settled_at is null`,
    [state.session_id, state.round_number, windowSeq, player.id],
  );
  if (existing.rowCount) throw new Error("You already called a shot this window.");
  const stake = normalizeShotStake(state.shot_call_balls);
  await lockCalledGuess(client, state, player, word);
  await client.query(
    `insert into shot_calls (
       session_id, round_number, guess_window_seq, caller_player_id, caller_name, word, ball_stake
     )
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      state.session_id,
      state.round_number,
      windowSeq,
      player.id,
      String(player.display_name || "").slice(0, 40),
      word,
      stake,
    ],
  );
}

async function doubt(client, state, player, shotCallId) {
  if (String(state.phase || "") !== "guessing") {
    throw new Error("That shot call is closed.");
  }
  if (player.away_at) throw new Error("Join the game first.");
  const id = Number(shotCallId);
  if (!id) throw new Error("That shot call is closed.");
  const callResult = await client.query(
    `select *
     from shot_calls
     where id = $1
       and session_id = $2
       and settled_at is null
     for update`,
    [id, state.session_id],
  );
  const call = callResult.rows[0];
  if (!call) throw new Error("That shot call is closed.");
  if (Number(call.round_number) !== Number(state.round_number)
    || Number(call.guess_window_seq) !== Number(state.guess_window_seq || 0)) {
    throw new Error("That shot call is closed.");
  }
  if (Number(call.caller_player_id) === Number(player.id)) {
    throw new Error("You called that shot.");
  }
  if (await roomAlreadySolved(client, state.session_id)) {
    throw new Error("Bets close once someone has the word.");
  }
  const already = await client.query(
    `select 1 from shot_call_doubts where shot_call_id = $1 and player_id = $2`,
    [call.id, player.id],
  );
  if (already.rowCount) throw new Error("You already bet.");
  if (normalizeShotStake(call.ball_stake) < 1) {
    throw new Error("That shot has no ball on it.");
  }

  const doubtCount = await client.query(
    `select count(*)::int as count from shot_call_doubts where shot_call_id = $1`,
    [call.id],
  );
  if (Number(doubtCount.rows[0]?.count || 0) >= 1) {
    throw new Error("That shot already has a bet.");
  }
  await client.query(
    `insert into shot_call_doubts (shot_call_id, player_id, doubter_name)
     values ($1, $2, $3)`,
    [call.id, player.id, String(player.display_name || "").slice(0, 40)],
  );
}

async function cancel(client, state, player) {
  if (String(state.phase || "") !== "guessing") {
    throw new Error("That shot call is closed.");
  }
  const found = await client.query(
    `select id
     from shot_calls
     where session_id = $1
       and round_number = $2
       and guess_window_seq = $3
       and caller_player_id = $4
       and settled_at is null
     for update`,
    [state.session_id, state.round_number, state.guess_window_seq || 0, player.id],
  );
  const call = found.rows[0];
  if (!call) throw new Error("You don't have a shot call.");
  const doubts = await client.query(
    `select 1 from shot_call_doubts where shot_call_id = $1 limit 1`,
    [call.id],
  );
  if (doubts.rowCount) throw new Error("Someone already bet.");
  await client.query(`delete from shot_calls where id = $1`, [call.id]);
}

async function lockedWord(client, state, playerId) {
  const found = await client.query(
    `select word
     from shot_calls
     where session_id = $1
       and round_number = $2
       and guess_window_seq = $3
       and caller_player_id = $4
       and settled_at is null`,
    [state.session_id, state.round_number, state.guess_window_seq || 0, playerId],
  );
  return found.rows[0]?.word || "";
}

async function settle(client, state) {
  const calls = await client.query(
    `select *
     from shot_calls
     where session_id = $1
       and round_number = $2
       and guess_window_seq = $3
       and settled_at is null
     order by id
     for update`,
    [state.session_id, state.round_number, state.guess_window_seq || 0],
  );
  if (!calls.rowCount) return;
  const callIds = calls.rows.map((row) => Number(row.id));
  const doubtRows = await client.query(
    `select shot_call_id, player_id, doubter_name
     from shot_call_doubts
     where shot_call_id = any($1::bigint[])
     order by created_at, player_id`,
    [callIds],
  );
  const playerIds = new Set();
  calls.rows.forEach((row) => playerIds.add(Number(row.caller_player_id)));
  doubtRows.rows.forEach((row) => playerIds.add(Number(row.player_id)));
  const locked = await client.query(
    `select id, balls, user_id, display_name
     from players
     where id = any($1::bigint[])
     order by id
     for update`,
    [[...playerIds]],
  );
  const seats = new Map(locked.rows.map((row) => [Number(row.id), {
    id: Number(row.id),
    balls: signedBalls(row.balls),
    start: signedBalls(row.balls),
    userId: row.user_id ? Number(row.user_id) : null,
    displayName: row.display_name,
  }]));
  const doubtsByCall = new Map();
  for (const row of doubtRows.rows) {
    const list = doubtsByCall.get(Number(row.shot_call_id)) || [];
    list.push(row);
    doubtsByCall.set(Number(row.shot_call_id), list);
  }
  const answer = normalizeWordInput(state.current_word);

  for (const call of calls.rows) {
    const word = normalizeWordInput(call.word);
    const correct = Boolean(
      word
      && answer
      && word === answer
      && await isLegalWord(client, word),
    );
    const doubts = (doubtsByCall.get(Number(call.id)) || []).slice(0, 1);
    let paid = 0;
    for (const row of doubts) {
      const caller = seats.get(Number(call.caller_player_id));
      const doubter = seats.get(Number(row.player_id));
      const payer = correct ? doubter : caller;
      const payee = correct ? caller : doubter;
      const amount = normalizeShotStake(call.ball_stake);
      if (!payer || !payee || amount < 1) continue;
      payer.balls = signedBalls(payer.balls) - amount;
      payee.balls = signedBalls(payee.balls) + amount;
      paid += 1;
      await client.query(
        `update shot_call_doubts set paid = true where shot_call_id = $1 and player_id = $2`,
        [call.id, row.player_id],
      );
    }
    await client.query(
      `update shot_calls
       set settled_at = now(),
           correct = $2
       where id = $1`,
      [call.id, correct],
    );
  }

  const touched = [];
  for (const seat of seats.values()) {
    if (seat.balls === seat.start) continue;
    await client.query(
      `update players
       set balls = $1,
           updated_at = now()
       where id = $2`,
      [seat.balls, seat.id],
    );
    if (seat.userId) {
      await playerAccounts.adjustBallsEarned(client, seat.userId, seat.balls - seat.start);
    }
    touched.push({
      id: seat.id,
      displayName: seat.displayName,
      balls: seat.balls,
      signedIn: Boolean(seat.userId),
    });
  }
  if (touched.length) {
    await showRecap.syncPlayers(client, {
      eventCode: state.event_code,
      sessionId: state.session_id,
      players: touched,
    });
  }
}

async function clearSession(client, sessionId) {
  await client.query(`delete from shot_calls where session_id = $1`, [sessionId]);
}

async function present(client, state, playerId) {
  const phase = String(state.phase || "idle");
  const round = Number(state.round_number || 0);
  const windowSeq = Number(state.guess_window_seq || 0);
  const viewerId = Number(playerId) || 0;
  const empty = {
    banner: "",
    calls: [],
    mine: null,
    note: "",
    canCall: false,
    canStake: false,
    show: null,
  };
  if (!state.session_id || !round) return empty;

  if (phase === "guessing") {
    const open = await client.query(
      `select c.id, c.caller_player_id, c.caller_name, c.word, c.ball_stake,
              (select count(*)::int from shot_call_doubts d where d.shot_call_id = c.id) as doubts,
              (select d.doubter_name
                 from shot_call_doubts d
                where d.shot_call_id = c.id
                order by d.created_at, d.player_id
                limit 1) as bettor_name
       from shot_calls c
       where c.session_id = $1
         and c.round_number = $2
         and c.guess_window_seq = $3
         and c.settled_at is null
       order by c.created_at, c.id`,
      [state.session_id, round, windowSeq],
    );
    const ids = open.rows.map((row) => Number(row.id));
    let doubted = new Set();
    if (viewerId && ids.length) {
      const mine = await client.query(
        `select shot_call_id
         from shot_call_doubts
         where player_id = $1
           and shot_call_id = any($2::bigint[])`,
        [viewerId, ids],
      );
      doubted = new Set(mine.rows.map((row) => Number(row.shot_call_id)));
    }
    const mineRow = open.rows.find((row) => Number(row.caller_player_id) === viewerId) || null;
    const solved = await roomAlreadySolved(client, state.session_id);
    const calls = open.rows
      .filter((row) => Number(row.caller_player_id) !== viewerId)
      .map((row) => {
        const bets = stakeBalls(row.doubts);
        const stake = normalizeShotStake(row.ball_stake);
        return {
          id: Number(row.id),
          callerName: row.caller_name,
          stake,
          doubts: bets,
          bettorName: String(row.bettor_name || "").trim(),
          doubted: doubted.has(Number(row.id)),
          canBet: !solved && stake >= 1 && bets === 0,
        };
      });
    return {
      banner: openBanner(open.rows.map((row) => row.caller_name)),
      calls,
      mine: mineRow ? {
        id: Number(mineRow.id),
        word: mineRow.word,
        stake: normalizeShotStake(mineRow.ball_stake),
        doubts: stakeBalls(mineRow.doubts),
        bettorName: String(mineRow.bettor_name || "").trim(),
      } : null,
      note: "",
      canCall: !solved && !mineRow,
      canStake: false,
      show: buildShow("open", open.rows.map((row) => ({
        id: Number(row.id),
        callerName: row.caller_name,
        stake: normalizeShotStake(row.ball_stake),
        doubts: Number(row.doubts) || 0,
        bettor: String(row.bettor_name || "").trim(),
      }))),
    };
  }

  if (phase !== "results" && phase !== "ended") return empty;
  const settled = await client.query(
    `select c.id, c.caller_player_id, c.caller_name, c.correct, c.ball_stake,
            (select count(*)::int from shot_call_doubts d where d.shot_call_id = c.id and d.paid) as paid,
            (select d.doubter_name
               from shot_call_doubts d
              where d.shot_call_id = c.id
              order by d.created_at, d.player_id
              limit 1) as bettor_name
     from shot_calls c
     where c.session_id = $1
       and c.round_number = $2
       and c.guess_window_seq = $3
       and c.settled_at is not null
     order by c.id`,
    [state.session_id, round, windowSeq],
  );
  if (!settled.rowCount) return empty;
  const paidBalls = (row) => (Number(row.paid) > 0 ? normalizeShotStake(row.ball_stake) : 0);
  const banner = resultBanner(settled.rows.map((row) => ({
    callerName: row.caller_name,
    correct: Boolean(row.correct),
    paidCount: paidBalls(row),
  })));
  let note = "";
  if (viewerId) {
    const mine = settled.rows.find((row) => Number(row.caller_player_id) === viewerId);
    const doubtedRows = await client.query(
      `select c.caller_name, c.correct, c.ball_stake, d.paid
       from shot_call_doubts d
       join shot_calls c on c.id = d.shot_call_id
       where d.player_id = $1
         and c.session_id = $2
         and c.round_number = $3
         and c.guess_window_seq = $4
         and c.settled_at is not null
       order by c.id`,
      [viewerId, state.session_id, round, windowSeq],
    );
    note = personalNote(
      mine ? {
        correct: Boolean(mine.correct),
        paidCount: paidBalls(mine),
      } : null,
      doubtedRows.rows.map((row) => ({
        callerName: row.caller_name,
        correct: Boolean(row.correct),
        paid: Boolean(row.paid),
        paidCount: row.paid ? normalizeShotStake(row.ball_stake) : 0,
      })),
    );
  }
  return {
    banner,
    calls: [],
    mine: null,
    note,
    canCall: false,
    show: buildShow("result", settled.rows.map((row) => ({
      id: Number(row.id),
      callerName: row.caller_name,
      correct: Boolean(row.correct),
      stake: normalizeShotStake(row.ball_stake),
      paidCount: paidBalls(row),
      bettor: String(row.bettor_name || "").trim(),
    }))),
  };
}

module.exports = {
  openBanner,
  resultBanner,
  buildShow,
  SHOT_CALL_BALLS_MAX,
  stakeBalls,
  ballWords,
  normalizeShotStake,
  offeredBalls,
  signedBalls,
  debitBall,
  personalNote,
  place,
  doubt,
  cancel,
  lockedWord,
  settle,
  clearSession,
  present,
};
