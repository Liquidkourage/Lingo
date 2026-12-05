/**
 * Saved night for one room. Guests and accounts are both on it.
 * An open row follows the live session. New session and hard reset close it.
 */

function cleanWord(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5);
}

function cleanName(value) {
  return String(value || "").trim().slice(0, 40);
}

function joinCodeLabel(eventCode) {
  const code = String(eventCode || "").trim().toLowerCase();
  if (!code || code === "default") return "";
  return code.toUpperCase();
}

function mergeSolverNames(prior, incoming) {
  const seen = new Set();
  const names = [];
  for (const name of [...(prior || []), ...(incoming || [])]) {
    const clean = cleanName(name);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(clean);
  }
  return names;
}

/**
 * History holds words already advanced past. The live word sits on the
 * current round until the next round starts.
 */
function wordsForRecap(history, currentWord, roundNumber) {
  const slots = [];
  (Array.isArray(history) ? history : []).forEach((word, index) => {
    const clean = cleanWord(word);
    if (clean) slots[index] = clean;
  });
  const current = cleanWord(currentWord);
  const round = Math.max(0, Math.trunc(Number(roundNumber) || 0));
  if (current && round > 0 && !slots[round - 1]) {
    slots[round - 1] = current;
  }
  return slots;
}

function humanPlayer(player) {
  const name = cleanName(player?.displayName);
  const id = Number(player?.id);
  if (!name || !id) return null;
  return {
    id,
    displayName: name,
    balls: Math.max(0, Math.trunc(Number(player.balls) || 0)),
    signedIn: Boolean(player.signedIn),
  };
}

async function ensureOpenShow(client, eventCode, sessionId) {
  const code = String(eventCode || "").trim().toLowerCase() || "default";
  const session = String(sessionId || "").trim();
  if (!session) return null;
  const existing = await client.query(
    `select id
     from show_recaps
     where session_id = $1
       and ended_at is null
     order by started_at desc
     limit 1`,
    [session],
  );
  if (existing.rows[0]) return Number(existing.rows[0].id);
  try {
    const inserted = await client.query(
      `insert into show_recaps (event_code, session_id)
       values ($1, $2)
       returning id`,
      [code, session],
    );
    return Number(inserted.rows[0].id);
  } catch (error) {
    if (error.code !== "23505") throw error;
    const again = await client.query(
      `select id
       from show_recaps
       where session_id = $1
         and ended_at is null
       order by started_at desc
       limit 1`,
      [session],
    );
    if (!again.rows[0]) throw error;
    return Number(again.rows[0].id);
  }
}

async function upsertRecapPlayer(client, showId, player, deltas = {}) {
  const seat = humanPlayer(player);
  if (!seat || !showId) return;
  const solves = Math.max(0, Math.trunc(Number(deltas.solves) || 0));
  const guesses = Math.max(0, Math.trunc(Number(deltas.guesses) || 0));
  await client.query(
    `insert into show_recap_players (
       show_id, player_id, display_name, balls, solves, guesses, signed_in
     )
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (show_id, player_id) do update
       set display_name = excluded.display_name,
           balls = excluded.balls,
           solves = show_recap_players.solves + excluded.solves,
           guesses = show_recap_players.guesses + excluded.guesses,
           signed_in = show_recap_players.signed_in or excluded.signed_in`,
    [showId, seat.id, seat.displayName, seat.balls, solves, guesses, seat.signedIn],
  );
}

async function rememberWords(client, showId, slots) {
  for (let index = 0; index < slots.length; index += 1) {
    const word = slots[index];
    if (!word) continue;
    await client.query(
      `insert into show_recap_rounds (show_id, round_number, word, solvers)
       values ($1, $2, $3, '[]'::jsonb)
       on conflict (show_id, round_number) do update
         set word = case
           when show_recap_rounds.word = '' then excluded.word
           else show_recap_rounds.word
         end`,
      [showId, index + 1, word],
    );
  }
}

async function captureLiveShow(client, snapshot) {
  const sessionId = String(snapshot?.sessionId || "").trim();
  if (!sessionId) return null;
  const players = (Array.isArray(snapshot.players) ? snapshot.players : [])
    .map(humanPlayer)
    .filter(Boolean);
  const words = wordsForRecap(snapshot.wordHistory, snapshot.currentWord, snapshot.roundNumber);
  const filledWords = words.filter(Boolean);
  const winner = cleanName(snapshot.bingoWinner);
  if (!players.length && !filledWords.length && !winner) return null;

  const showId = await ensureOpenShow(client, snapshot.eventCode, sessionId);
  for (const player of players) {
    await upsertRecapPlayer(client, showId, player);
  }
  await rememberWords(client, showId, words);
  if (winner) {
    await client.query(
      `update show_recaps
       set bingo_winner = $2,
           updated_at = now()
       where id = $1
         and bingo_winner = ''`,
      [showId, winner],
    );
  }
  return showId;
}

async function noteGuess(client, ctx) {
  const seat = humanPlayer(ctx);
  if (!seat) return;
  const showId = await ensureOpenShow(client, ctx.eventCode, ctx.sessionId);
  await upsertRecapPlayer(client, showId, seat, { guesses: 1 });
}

async function noteSolve(client, ctx) {
  const seat = humanPlayer({
    ...ctx,
    balls: ctx.balls,
  });
  if (!seat) return;
  const showId = await ensureOpenShow(client, ctx.eventCode, ctx.sessionId);
  await upsertRecapPlayer(client, showId, seat, { solves: 1 });
}

async function noteRound(client, ctx) {
  const sessionId = String(ctx?.sessionId || "").trim();
  const roundNumber = Math.trunc(Number(ctx?.roundNumber) || 0);
  if (!sessionId || roundNumber <= 0) return;
  const word = cleanWord(ctx.word);
  const solvers = mergeSolverNames([], ctx.solvers);
  if (!word && !solvers.length) return;
  const showId = await ensureOpenShow(client, ctx.eventCode, sessionId);
  const existing = await client.query(
    `select solvers
     from show_recap_rounds
     where show_id = $1
       and round_number = $2`,
    [showId, roundNumber],
  );
  const prior = Array.isArray(existing.rows[0]?.solvers) ? existing.rows[0].solvers : [];
  const merged = mergeSolverNames(prior, solvers);
  await client.query(
    `insert into show_recap_rounds (show_id, round_number, word, solvers)
     values ($1, $2, $3, $4::jsonb)
     on conflict (show_id, round_number) do update
       set word = case
             when excluded.word <> '' then excluded.word
             else show_recap_rounds.word
           end,
           solvers = excluded.solvers`,
    [showId, roundNumber, word, JSON.stringify(merged)],
  );
}

async function noteBingoWinner(client, ctx) {
  const winner = cleanName(ctx?.displayName);
  if (!winner) return;
  const showId = await ensureOpenShow(client, ctx.eventCode, ctx.sessionId);
  if (!showId) return;
  await client.query(
    `update show_recaps
     set bingo_winner = $2,
         updated_at = now()
     where id = $1`,
    [showId, winner],
  );
}

async function syncPlayers(client, ctx) {
  const sessionId = String(ctx?.sessionId || "").trim();
  const players = (Array.isArray(ctx?.players) ? ctx.players : [])
    .map(humanPlayer)
    .filter(Boolean);
  if (!sessionId || !players.length) return;
  const showId = await ensureOpenShow(client, ctx.eventCode, sessionId);
  for (const player of players) {
    await upsertRecapPlayer(client, showId, player);
  }
}

async function closeOpenShow(client, snapshot) {
  await captureLiveShow(client, snapshot);
  const sessionId = String(snapshot?.sessionId || "").trim();
  if (!sessionId) return;
  const open = await client.query(
    `select id, bingo_winner
     from show_recaps
     where session_id = $1
       and ended_at is null
     order by started_at desc
     limit 1`,
    [sessionId],
  );
  const row = open.rows[0];
  if (!row) return;
  const counts = await client.query(
    `select
       (select count(*)::int from show_recap_players where show_id = $1) as players,
       (select count(*)::int from show_recap_rounds where show_id = $1) as rounds`,
    [row.id],
  );
  const players = Number(counts.rows[0]?.players || 0);
  const rounds = Number(counts.rows[0]?.rounds || 0);
  const winner = cleanName(row.bingo_winner);
  if (!players && !rounds && !winner) {
    await client.query(`delete from show_recaps where id = $1`, [row.id]);
    return;
  }
  await client.query(
    `update show_recaps
     set ended_at = now(),
         updated_at = now()
     where id = $1`,
    [row.id],
  );
}

function iso(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

async function listShows(client) {
  const shows = await client.query(
    `select id, event_code, started_at, ended_at, bingo_winner
     from show_recaps
     order by (ended_at is null) desc, started_at desc
     limit 40`,
  );
  if (!shows.rows.length) return [];
  const ids = shows.rows.map((row) => Number(row.id));
  const playerRows = await client.query(
    `select show_id, display_name, balls, solves, guesses
     from show_recap_players
     where show_id = any($1::bigint[])`,
    [ids],
  );
  const roundRows = await client.query(
    `select show_id, round_number, word, solvers
     from show_recap_rounds
     where show_id = any($1::bigint[])`,
    [ids],
  );
  const playersByShow = new Map();
  for (const row of playerRows.rows) {
    const showId = Number(row.show_id);
    const list = playersByShow.get(showId) || [];
    list.push({
      displayName: row.display_name,
      balls: Number(row.balls) || 0,
      solves: Number(row.solves) || 0,
      guesses: Number(row.guesses) || 0,
    });
    playersByShow.set(showId, list);
  }
  const roundsByShow = new Map();
  for (const row of roundRows.rows) {
    const showId = Number(row.show_id);
    const list = roundsByShow.get(showId) || [];
    list.push({
      roundNumber: Number(row.round_number) || 0,
      word: cleanWord(row.word),
      solvers: Array.isArray(row.solvers) ? row.solvers.map(cleanName).filter(Boolean) : [],
    });
    roundsByShow.set(showId, list);
  }

  return shows.rows.map((row) => {
    const id = Number(row.id);
    const players = (playersByShow.get(id) || [])
      .sort((left, right) => right.balls - left.balls || left.displayName.localeCompare(right.displayName));
    const rounds = (roundsByShow.get(id) || [])
      .sort((left, right) => left.roundNumber - right.roundNumber);
    return {
      id,
      joinCode: joinCodeLabel(row.event_code),
      startedAt: iso(row.started_at),
      endedAt: iso(row.ended_at),
      inProgress: !row.ended_at,
      bingoWinner: cleanName(row.bingo_winner),
      players,
      rounds,
    };
  }).filter((show) => show.players.length || show.rounds.length || show.bingoWinner);
}

module.exports = {
  mergeSolverNames,
  wordsForRecap,
  captureLiveShow,
  noteGuess,
  noteSolve,
  noteRound,
  noteBingoWinner,
  syncPlayers,
  closeOpenShow,
  listShows,
};
