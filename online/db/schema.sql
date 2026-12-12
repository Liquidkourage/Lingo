create table if not exists app_state (
  id integer primary key,
  version integer not null default 1,
  mode text not null default 'lingo',
  phase text not null default 'idle',
  session_id text not null,
  round_number integer not null default 0,
  current_word text not null default '',
  answer_revealed boolean not null default false,
  ball_multiplier integer not null default 1,
  balls_remaining integer not null default 0,
  guess_window_seconds integer not null default 100,
  results_window_seconds integer not null default 20,
  host_note text not null default '',
  host_word_suggestions jsonb not null default '[]'::jsonb,
  host_word_exclusions jsonb not null default '[]'::jsonb,
  host_word_queue jsonb not null default '[]'::jsonb,
  host_word_history jsonb not null default '[]'::jsonb,
  planned_rounds integer not null default 8,
  champion_display_name text not null default '',
  first_solver_player_id bigint,
  guess_window_opened_at timestamptz,
  results_window_opened_at timestamptz,
  timer_paused boolean not null default false,
  timer_paused_remaining_seconds integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table app_state add column if not exists timer_paused boolean not null default false;
alter table app_state add column if not exists timer_paused_remaining_seconds integer;
alter table app_state add column if not exists champion_display_name text not null default '';
alter table app_state add column if not exists first_solver_player_id bigint;
alter table app_state add column if not exists host_word_suggestions jsonb not null default '[]'::jsonb;
alter table app_state add column if not exists host_word_exclusions jsonb not null default '[]'::jsonb;
alter table app_state add column if not exists host_word_queue jsonb not null default '[]'::jsonb;
alter table app_state add column if not exists host_word_history jsonb not null default '[]'::jsonb;
alter table app_state add column if not exists planned_rounds integer not null default 8;
alter table app_state add column if not exists round_ball_stakes jsonb not null default '[]'::jsonb;
alter table app_state add column if not exists guess_window_seq integer not null default 0;
alter table app_state add column if not exists all_players_submitted_at timestamptz;
alter table app_state add column if not exists event_code text;
alter table app_state add column if not exists reject_illegal_words boolean not null default false;
alter table app_state add column if not exists shot_call_balls integer not null default 0;
alter table app_state add column if not exists blind_solve_balls integer not null default 0;
alter table app_state add column if not exists lobby_acronym_winner_id bigint;
update app_state set event_code = 'default' where event_code is null or event_code = '';
alter table app_state alter column event_code set default 'default';

insert into app_state (
  id,
  event_code,
  version,
  mode,
  phase,
  session_id,
  round_number,
  current_word,
  answer_revealed,
  ball_multiplier,
  balls_remaining,
  guess_window_seconds,
  results_window_seconds,
  host_note
)
values (
  1,
  'default',
  1,
  'lingo',
  'idle',
  concat('session_', floor(extract(epoch from now()) * 1000)::bigint),
  0,
  '',
  false,
  1,
  0,
  100,
  20,
  ''
)
on conflict (id) do nothing;

update app_state set event_code = 'default' where event_code is null or event_code = '';
create unique index if not exists idx_app_state_event_code on app_state(event_code);

create table if not exists players (
  id bigserial primary key,
  session_id text not null,
  display_name text not null,
  normalized_display_name text not null,
  current_guess text not null default '',
  round_number integer not null default 0,
  first_letter text not null default '',
  submitted_at timestamptz,
  balls integer not null default 0,
  solved_current_word boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, normalized_display_name)
);

alter table players add column if not exists balls integer not null default 0;
alter table players add column if not exists solved_current_word boolean not null default false;
alter table players add column if not exists player_token text;
alter table players add column if not exists lobby_cipher text not null default '';
alter table players add column if not exists lobby_acronym text not null default '';
create unique index if not exists idx_players_player_token on players(player_token) where player_token is not null;

create table if not exists guess_submissions (
  id bigserial primary key,
  session_id text not null,
  player_id bigint not null references players(id) on delete cascade,
  round_number integer not null,
  guess text not null,
  submitted_at timestamptz not null default now(),
  result_pattern text not null default '',
  result_label text not null default '',
  is_official boolean not null default false
);

alter table guess_submissions add column if not exists result_pattern text not null default '';
alter table guess_submissions add column if not exists result_label text not null default '';
alter table guess_submissions add column if not exists is_official boolean not null default false;
alter table guess_submissions add column if not exists ball_stake integer not null default 0;
alter table guess_submissions add column if not exists guess_window_seq integer not null default 0;

create table if not exists words (
  word text primary key,
  created_at timestamptz not null default now(),
  constraint words_format_chk check (word ~ '^[A-Z]{5}$')
);

create table if not exists host_word_bans (
  word text primary key,
  created_at timestamptz not null default now(),
  constraint host_word_bans_format_chk check (word ~ '^[A-Z]{5}$')
);

create index if not exists idx_players_session on players(session_id);
create index if not exists idx_guess_submissions_session_round on guess_submissions(session_id, round_number);

create table if not exists bingo_games (
  id text primary key,
  session_id text not null,
  call_sheet jsonb not null,
  call_index integer not null default -1,
  winner_player_id bigint references players(id) on delete set null,
  winner_display_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_bingo_games_session on bingo_games(session_id);

create table if not exists host_messages (
  id bigserial primary key,
  session_id text not null,
  display_name text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_host_messages_session on host_messages(session_id, created_at desc);

create table if not exists users (
  id bigserial primary key,
  username text not null,
  normalized_username text not null,
  password_hash text not null,
  auth_token text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (normalized_username)
);

create unique index if not exists idx_users_auth_token on users(auth_token) where auth_token is not null;

alter table players add column if not exists user_id bigint references users(id) on delete set null;
create index if not exists idx_players_user_session on players(session_id, user_id);

alter table app_state add column if not exists host_broadcast text not null default '';
alter table app_state add column if not exists leaderboard_visible boolean not null default false;
alter table app_state add column if not exists award_all_balls_seq integer not null default 0;
alter table app_state add column if not exists award_all_balls_count integer not null default 1;
alter table app_state add column if not exists scramble_word text not null default '';
alter table app_state add column if not exists public_letter_mask text not null default '';
alter table app_state add column if not exists public_known_letters text not null default '';
alter table app_state add column if not exists public_absent_letters text not null default '';
alter table app_state add column if not exists player_card_layout text not null default 'portrait';
alter table app_state alter column player_card_layout set default 'portrait';
update app_state set player_card_layout = 'portrait' where player_card_layout is distinct from 'portrait';

alter table users add column if not exists profile_display_name text not null default '';
alter table users add column if not exists lk_account_id text;
create unique index if not exists idx_users_lk_account_id on users (lk_account_id) where lk_account_id is not null;
alter table users add column if not exists email text not null default '';
alter table users add column if not exists email_verified boolean not null default false;
alter table users add column if not exists password_reset_token text;
alter table users add column if not exists password_reset_expires_at timestamptz;
create unique index if not exists idx_users_password_reset_token
  on users(password_reset_token) where password_reset_token is not null;

create unique index if not exists idx_users_email_lower
  on users (lower(email))
  where email <> '';

alter table players add column if not exists away_at timestamptz;
alter table players add column if not exists client_id text;
create unique index if not exists idx_players_session_client
  on players (session_id, client_id)
  where client_id is not null and client_id <> '';

create table if not exists player_stats (
  user_id bigint primary key references users(id) on delete cascade,
  shows_joined integer not null default 0,
  guesses_made integer not null default 0,
  words_solved integer not null default 0,
  balls_earned integer not null default 0,
  bingos_won integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists player_show_joins (
  user_id bigint not null references users(id) on delete cascade,
  session_id text not null,
  joined_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

create table if not exists player_round_history (
  id bigserial primary key,
  user_id bigint not null references users(id) on delete cascade,
  session_id text not null,
  round_number integer not null,
  display_name text not null default '',
  word text not null default '',
  guesses integer not null default 0,
  solved boolean not null default false,
  balls_earned integer not null default 0,
  bingo_won boolean not null default false,
  started_at timestamptz not null default now(),
  unique (user_id, session_id, round_number)
);

create index if not exists idx_player_round_history_user
  on player_round_history (user_id, started_at desc);

create table if not exists display_pairs (
  pair_code text primary key,
  event_code text,
  created_at timestamptz not null default now()
);

create table if not exists player_achievements (
  user_id bigint not null references users(id) on delete cascade,
  achievement_id text not null,
  unlocked_at timestamptz not null default now(),
  primary key (user_id, achievement_id)
);

create table if not exists show_recaps (
  id bigserial primary key,
  event_code text not null,
  session_id text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  bingo_winner text not null default '',
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_show_recaps_open_session
  on show_recaps (session_id)
  where ended_at is null;

create index if not exists idx_show_recaps_started
  on show_recaps (started_at desc);

create table if not exists show_recap_players (
  show_id bigint not null references show_recaps(id) on delete cascade,
  player_id bigint not null,
  display_name text not null,
  balls integer not null default 0,
  solves integer not null default 0,
  guesses integer not null default 0,
  signed_in boolean not null default false,
  primary key (show_id, player_id)
);

create table if not exists show_recap_rounds (
  show_id bigint not null references show_recaps(id) on delete cascade,
  round_number integer not null,
  word text not null default '',
  solvers jsonb not null default '[]'::jsonb,
  primary key (show_id, round_number)
);

create table if not exists shot_calls (
  id bigserial primary key,
  session_id text not null,
  round_number integer not null,
  guess_window_seq integer not null,
  caller_player_id bigint not null,
  caller_name text not null,
  word text not null,
  ball_stake integer not null default 0,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  correct boolean,
  unique (session_id, round_number, guess_window_seq, caller_player_id)
);

alter table shot_calls add column if not exists ball_stake integer not null default 1;

create index if not exists idx_shot_calls_open
  on shot_calls (session_id, round_number, guess_window_seq)
  where settled_at is null;

create table if not exists shot_call_doubts (
  shot_call_id bigint not null references shot_calls(id) on delete cascade,
  player_id bigint not null,
  doubter_name text not null,
  created_at timestamptz not null default now(),
  paid boolean not null default false,
  primary key (shot_call_id, player_id)
);
