/**
 * Optional side bet during guessing, before anyone has solved.
 * A shot call can go up with no ball. The caller may put one ball on it.
 * One other player can match that ball. Both sides need a ball for it to be on.
 * The word stays secret. If there is a bet, the loser pays the winner that ball.
 */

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

function resultBanner(results) {
  const rows = Array.isArray(results) ? results : [];
  if (!rows.length) return "";
  const parts = rows.slice(0, 3).map((row) => {
    const name = String(row.callerName || "").trim() || "A player";
    const paid = Math.max(0, Number(row.paidCount) || 0) > 0;
    if (row.correct) {
      return paid ? `${name} had it. Won 1 ball.` : `${name} had it.`;
    }
    return paid ? `${name} missed. Paid 1 ball.` : `${name} missed.`;
  });
  if (rows.length > 3) parts.push(`+${rows.length - 3}`);
  return parts.join(" ");
}

function stakeBalls(count) {
  return Math.max(0, Math.min(1, Number(count) || 0));
}

function normalizeShotStake(value) {
  return Number(value) === 1 ? 1 : 0;
}

function offeredBalls(row) {
  return stakeBalls(Math.max(Number(row?.stake) || 0, Number(row?.doubts) || 0));
}

function hasFreeBall(balls, reserved) {
  return Number(balls) >= Number(reserved) + 1;
}

function canCoverBet(callerBalls, callHasBet, callerReserved, bettorBalls, bettorReserved) {
  if (callHasBet) return false;
  const callerStillCovers = Number(callerBalls) >= 1
    && Number(callerBalls) >= Number(callerReserved);
  const bettorCanStake = hasFreeBall(bettorBalls, bettorReserved);
  return callerStillCovers && bettorCanStake;
}

function buildShow(kind, rows) {
  const list = Array.isArray(rows) ? rows.filter((row) => row && (row.callerName || row.name)) : [];
  if (!list.length) return null;
  const nameOf = (row) => String(row.callerName || row.name || "").trim();
  if (kind === "open") {
    return {
      tone: "call",
      kicker: "Shot call",
      name: nameOf(list[0]),
      verdict: "",
      chorus: list.slice(1).map(nameOf).filter(Boolean),
      balls: list.reduce((total, row) => total + offeredBalls(row), 0),
    };
  }
  const hits = list.filter((row) => row.correct);
  const hero = hits[0] || list[0];
  return {
    tone: hero.correct ? "hit" : "miss",
    kicker: "Shot call",
    name: nameOf(hero),
    verdict: hero.correct ? "Had it" : "Missed",
    chorus: list.filter((row) => row !== hero).map(nameOf).filter(Boolean),
    balls: stakeBalls(hero.paidCount),
  };
}

function personalNote(mine, doubted) {
  const parts = [];
  if (mine) {
    const paid = Math.max(0, Number(mine.paidCount) || 0);
    if (mine.correct) {
      parts.push(paid ? "You had it. You won 1 ball." : "You had it. Nobody bet.");
    } else {
      parts.push(paid ? "You missed. You paid 1 ball." : "You missed. Nobody bet.");
    }
  }
  const first = Array.isArray(doubted) ? doubted[0] : null;
  if (first) {
    const name = String(first.callerName || "them").trim();
    if (!first.paid) {
      parts.push(`You bet against ${name}. No ball moved.`);
    } else if (first.correct) {
      parts.push(`You bet against ${name} and paid 1 ball.`);
    } else {
      parts.push(`You bet against ${name} and collected 1 ball.`);
    }
    if (doubted.length > 1) parts.push(`+${doubted.length - 1}`);
  }
  return parts.join(" ");
}

async function reservedBalls(client, sessionId, playerId) {
  const calls = await client.query(
    `select count(*)::int as count
     from shot_calls
     where session_id = $1
       and caller_player_id = $2
       and ball_stake > 0
       and settled_at is null`,
    [sessionId, playerId],
  );
  const bets = await client.query(
    `select count(*)::int as count
     from shot_call_doubts d
     join shot_calls c on c.id = d.shot_call_id
     where d.player_id = $1
       and c.session_id = $2
       and c.settled_at is null`,
    [playerId, sessionId],
  );
  return Number(calls.rows[0]?.count || 0) + Number(bets.rows[0]?.count || 0);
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
  const stake = normalizeShotStake(rawStake);
  if (stake === 1) {
    const seat = await client.query(
      `select balls from players where id = $1 for update`,
      [player.id],
    );
    const balls = Number(seat.rows[0]?.balls || 0);
    const reserved = await reservedBalls(client, state.session_id, player.id);
    if (!hasFreeBall(balls, reserved)) {
      throw new Error("You need a ball to put on that shot.");
    }
  }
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
  if (normalizeShotStake(call.ball_stake) !== 1) {
    throw new Error("That shot has no ball on it.");
  }

  const doubtCount = await client.query(
    `select count(*)::int as count from shot_call_doubts where shot_call_id = $1`,
    [call.id],
  );
  if (Number(doubtCount.rows[0]?.count || 0) >= 1) {
    throw new Error("That shot already has a bet.");
  }
  const seats = await client.query(
    `select id, balls
     from players
     where id = any($1::bigint[])
     order by id
     for update`,
    [[Number(call.caller_player_id), Number(player.id)]],
  );
  const caller = seats.rows.find((row) => Number(row.id) === Number(call.caller_player_id));
  const bettor = seats.rows.find((row) => Number(row.id) === Number(player.id));
  const callerReserved = await reservedBalls(client, state.session_id, call.caller_player_id);
  const bettorReserved = await reservedBalls(client, state.session_id, player.id);
  if (!bettor || !hasFreeBall(bettor.balls, bettorReserved)) {
    throw new Error("You need a ball to bet.");
  }
  if (!caller || !canCoverBet(caller.balls, false, callerReserved, bettor.balls, bettorReserved)) {
    throw new Error("They don't have a ball to cover that bet.");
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
    balls: Number(row.balls) || 0,
    start: Number(row.balls) || 0,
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
      if (!payer || !payee || payer.balls < 1) continue;
      payer.balls -= 1;
      payee.balls += 1;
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
              (select count(*)::int from shot_call_doubts d where d.shot_call_id = c.id) as doubts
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
    let freeBall = false;
    if (viewerId && !solved) {
      const seat = await client.query(
        `select balls from players where id = $1`,
        [viewerId],
      );
      const reserved = await reservedBalls(client, state.session_id, viewerId);
      freeBall = hasFreeBall(Number(seat.rows[0]?.balls || 0), reserved);
    }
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
          doubted: doubted.has(Number(row.id)),
          canBet: !solved && stake === 1 && bets === 0 && freeBall,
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
      } : null,
      note: "",
      canCall: !solved && !mineRow,
      canStake: !solved && !mineRow && freeBall,
      show: buildShow("open", open.rows.map((row) => ({
        callerName: row.caller_name,
        stake: normalizeShotStake(row.ball_stake),
        doubts: Number(row.doubts) || 0,
      }))),
    };
  }

  if (phase !== "results" && phase !== "ended") return empty;
  const settled = await client.query(
    `select c.id, c.caller_player_id, c.caller_name, c.correct,
            (select count(*)::int from shot_call_doubts d where d.shot_call_id = c.id and d.paid) as paid
     from shot_calls c
     where c.session_id = $1
       and c.round_number = $2
       and c.guess_window_seq = $3
       and c.settled_at is not null
     order by c.id`,
    [state.session_id, round, windowSeq],
  );
  if (!settled.rowCount) return empty;
  const banner = resultBanner(settled.rows.map((row) => ({
    callerName: row.caller_name,
    correct: Boolean(row.correct),
    paidCount: Number(row.paid) || 0,
  })));
  let note = "";
  if (viewerId) {
    const mine = settled.rows.find((row) => Number(row.caller_player_id) === viewerId);
    const doubtedRows = await client.query(
      `select c.caller_name, c.correct, d.paid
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
        paidCount: Number(mine.paid) || 0,
      } : null,
      doubtedRows.rows.map((row) => ({
        callerName: row.caller_name,
        correct: Boolean(row.correct),
        paid: Boolean(row.paid),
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
      callerName: row.caller_name,
      correct: Boolean(row.correct),
      paidCount: Number(row.paid) || 0,
    }))),
  };
}

module.exports = {
  openBanner,
  resultBanner,
  buildShow,
  stakeBalls,
  normalizeShotStake,
  offeredBalls,
  hasFreeBall,
  canCoverBet,
  personalNote,
  place,
  doubt,
  cancel,
  lockedWord,
  settle,
  clearSession,
  present,
};
