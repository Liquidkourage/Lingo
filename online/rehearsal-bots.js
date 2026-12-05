const REHEARSAL_BOT_COUNT = 20;
const REHEARSAL_NAME_PREFIX = "Rehearsal ";

const REHEARSAL_BOT_NAMES = [
  "The Emperor's New Clone",
  "alex",
  "Lady of the Night",
  "kayla",
  "Captain Obvious",
  "mike04",
  "xXDarkLordXx",
  "ash",
  "Sir Guessalot",
  "nina",
  "Bingo Betty",
  "jordan",
  "Not The Droids",
  "sammy",
  "Queen Bee",
  "OneWordThatIsWayTooLong",
  "Last Place Larry",
  "tyler",
  "drew",
  "avery",
];

const LEGACY_REHEARSAL_BOT_NAMES = [
  "sammy", "jordan", "kayla", "mike04", "nina", "tyler", "ash", "morgan",
  "jake", "riley", "devon", "casey", "skylar", "jamie", "drew", "harper",
  "quinn", "logan", "avery", "alex",
];

const REHEARSAL_BOT_NAME_SET = new Set(
  [...REHEARSAL_BOT_NAMES, ...LEGACY_REHEARSAL_BOT_NAMES].map((name) => name.toLowerCase()),
);

function isRehearsalBotName(displayName) {
  const name = String(displayName || "").trim();
  if (!name) return false;
  if (name.startsWith(REHEARSAL_NAME_PREFIX)) return true;
  return REHEARSAL_BOT_NAME_SET.has(name.toLowerCase());
}

const REHEARSAL_ILLEGAL_GUESS = "XQZJK";

function rehearsalBotIndex(displayName) {
  const key = String(displayName || "").trim().toLowerCase();
  return REHEARSAL_BOT_NAMES.findIndex((name) => name.toLowerCase() === key);
}

function rehearsalBotRole(displayName) {
  const index = rehearsalBotIndex(displayName);
  if (index === 0 || index === 2) return "solve";
  if (index === 4) return "illegal";
  if (index === 5 || index === 7 || index === 16) return "skip";
  return "random";
}

async function pickBotGuess(client, currentWord = "") {
  const answer = String(currentWord || "").trim().toUpperCase();
  const result = await client.query(
    `select word from words
     where ($1 = '' or upper(word) <> $1)
     order by random()
     limit 1`,
    [answer],
  );
  return result.rows[0]?.word || "CRANE";
}

async function writeBotGuess(client, {
  sessionId,
  displayName,
  guess,
  round,
  normalizeDisplayName,
  normalizePlayerKey,
}) {
  const name = normalizeDisplayName(displayName);
  await client.query(
    `insert into players (
       session_id,
       display_name,
       normalized_display_name,
       current_guess,
       round_number,
       first_letter,
       submitted_at,
       updated_at
     )
     values ($1, $2, $3, $4, $5, $6, now(), now())
     on conflict (session_id, normalized_display_name)
     do update set
       display_name = excluded.display_name,
       current_guess = excluded.current_guess,
       round_number = excluded.round_number,
       first_letter = excluded.first_letter,
       submitted_at = now(),
       updated_at = now()`,
    [
      sessionId,
      name,
      normalizePlayerKey(name),
      guess,
      round,
      guess.charAt(0).toUpperCase(),
    ],
  );

  const playerRow = await client.query(
    `select id from players
     where session_id = $1
       and normalized_display_name = $2`,
    [sessionId, normalizePlayerKey(name)],
  );
  const playerId = playerRow.rows[0]?.id;
  if (playerId) {
    await client.query(
      `insert into guess_submissions (
         session_id,
         player_id,
         round_number,
         guess,
         submitted_at
       )
       values ($1, $2, $3, $4, now())`,
      [sessionId, playerId, round, guess],
    );
  }
}

async function clearRehearsalBots(sessionId, client) {
  await client.query(
    `delete from players
     where session_id = $1
       and (
         display_name like $2
         or lower(display_name) = any($3::text[])
       )`,
    [
      sessionId,
      `${REHEARSAL_NAME_PREFIX}%`,
      [...REHEARSAL_BOT_NAME_SET],
    ],
  );
}

async function seedRehearsalBots(sessionId, upsertLobbyPlayer, client) {
  await clearRehearsalBots(sessionId, client);
  const created = [];
  for (const displayName of REHEARSAL_BOT_NAMES) {
    const row = await upsertLobbyPlayer(sessionId, displayName, "", client);
    created.push({
      id: Number(row.id),
      displayName: row.display_name,
    });
  }
  return created;
}

async function submitRehearsalBotGuesses({
  state,
  listPlayers,
  normalizeDisplayName,
  normalizePlayerKey,
  isLegalWord,
  maybeAutoRevealIfAllSubmitted,
  getState,
  client,
}) {
  if (state.phase !== "guessing" || !state.current_word) {
    return { submitted: 0, skipped: 0, reason: "Guessing is not open." };
  }

  const round = Number(state.round_number || 0);
  const players = await listPlayers(state.session_id, client);
  const bots = players
    .filter((player) => isRehearsalBotName(player.displayName))
    .sort((a, b) => rehearsalBotIndex(a.displayName) - rehearsalBotIndex(b.displayName));

  const answer = String(state.current_word || "").trim().toUpperCase();
  let submitted = 0;
  let skipped = 0;
  let solved = 0;
  let illegal = 0;

  for (const player of bots) {
    if (player.solvedCurrentWord) {
      skipped += 1;
      continue;
    }
    if (Number(player.roundNumber) === round && player.currentGuess) {
      skipped += 1;
      continue;
    }

    const role = rehearsalBotRole(player.displayName);
    if (role === "skip") {
      skipped += 1;
      continue;
    }

    let guess = "";
    if (role === "solve" && answer) {
      guess = answer;
      solved += 1;
    } else if (role === "illegal") {
      if (state.reject_illegal_words) {
        skipped += 1;
        continue;
      }
      guess = REHEARSAL_ILLEGAL_GUESS;
      illegal += 1;
    } else {
      guess = await pickBotGuess(client, answer);
      if (!(await isLegalWord(client, guess))) {
        skipped += 1;
        continue;
      }
    }

    await writeBotGuess(client, {
      sessionId: state.session_id,
      displayName: player.displayName,
      guess,
      round,
      normalizeDisplayName,
      normalizePlayerKey,
    });
    submitted += 1;
  }

  let nextState = await getState(client);
  if (submitted > 0) {
    nextState = await maybeAutoRevealIfAllSubmitted(nextState, client);
  }

  return {
    submitted,
    skipped,
    solved,
    illegal,
    botCount: bots.length,
    phase: nextState.phase,
    autoRevealTriggered: submitted > 0 && nextState.phase !== "guessing",
  };
}

async function getRehearsalStatus(state, listPlayers, client) {
  const round = Number(state.round_number || 0);
  const players = await listPlayers(state.session_id, client);
  const bots = players.filter((player) => isRehearsalBotName(player.displayName));
  const submitted = bots.filter(
    (player) => Number(player.roundNumber) === round && !!player.currentGuess,
  ).length;

  return {
    botCount: bots.length,
    targetCount: REHEARSAL_BOT_COUNT,
    submittedThisRound: submitted,
    phase: state.phase,
    roundNumber: round,
    currentWord: state.current_word ? state.current_word.toUpperCase() : "",
  };
}

module.exports = {
  REHEARSAL_BOT_COUNT,
  REHEARSAL_BOT_NAMES,
  REHEARSAL_NAME_PREFIX,
  isRehearsalBotName,
  clearRehearsalBots,
  seedRehearsalBots,
  submitRehearsalBotGuesses,
  getRehearsalStatus,
};
