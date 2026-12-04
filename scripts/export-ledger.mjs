/**
 * Print the kitchen ledger from the bot's database and, when the bot token
 * is on this computer, from Discord. Writes data/ledger.json, which the
 * admin page reads. That file is not committed and the Pages build does not
 * have it, so the published site never carries anyone's name.
 *
 * Usage, from this folder: node scripts/export-ledger.mjs
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assignRooms, collectText, parseVoiceCard } from './voice-card.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const botRoot = join(root, '..', 'Dzbanek-bot 2.0');
const dbPath = join(botRoot, 'data', 'bot.db');
const outPath = join(root, 'data', 'ledger.json');

const LADDER = [
  { name: 'Nováček', id: '1573797666889142272' },
  { name: 'Host', id: '1573797739899260948' },
  { name: 'Štamgast', id: '1573797809604395108' },
  { name: 'Kuchtík', id: '1573797865162145973' },
  { name: 'Kuchař', id: '1573797906811719900' },
  { name: 'Šéfkuchař', id: null },
  { name: 'Mistr kuchyně', id: null },
  { name: 'Strážce trouby', id: '1573797957948412074' },
  { name: 'Duše kuchyně', id: null },
];

const GAMES = [
  { key: 'dayz', label: 'DayZ', emoji: '🧟' },
  { key: 'minecraft', label: 'Minecraft', emoji: '⛏️' },
  { key: 'arc', label: 'Arc Raiders', emoji: '🎯' },
  { key: 'wow', label: 'World of Warcraft', emoji: '🐉' },
  { key: 'robrun', label: 'Rob Run', emoji: '🏃' },
];

const MEMBER_ROLE = 'Member';

/** Commands the play log, quiz, and Steam link already count, so the new ledger must not count them again. */
const COVERED_COMMANDS = new Set([
  'play',
  'find',
  'radio dedicate',
  'quiz',
  'quiz start',
  'quiz stop',
  'steam link',
]);

const BUTTON_NAMES = {
  'music:pause': 'Pause',
  'music:resume': 'Resume',
  'music:skip': 'Skip',
  'music:stop': 'Stop',
  'music:loop': 'Loop',
  'music:shuffle': 'Shuffle',
  'music:prev': 'Previous',
  'music:voldown': 'Volume −',
  'music:volup': 'Volume +',
  'music:queue': 'Queue',
  'music:fire': '🔥',
  'music:nope': '👎',
  'radio:catch': 'Catch',
  'radio:stop': 'Radio stop',
  'rules:agree': 'I agree',
  'game:dayz': 'DayZ',
  'game:minecraft': 'Minecraft',
  'game:arc': 'Arc Raiders',
  'game:wow': 'World of Warcraft',
  'game:robrun': 'Rob Run',
};

const GAME_LABELS = new Set(GAMES.map((game) => game.label));

function parseTime(value) {
  if (value == null || value === '') return null;
  const text = String(value);
  const ms = Date.parse(text.includes('T') ? text : `${text.replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? ms : null;
}

function friendlyButton(id) {
  if (BUTTON_NAMES[id]) return BUTTON_NAMES[id];
  if (id.startsWith('game:')) return GAMES.find((game) => id === `game:${game.key}`)?.label ?? id.slice(5);
  if (id.startsWith('quiz:') || id.startsWith('quiz')) return 'Quiz button';
  if (id.startsWith('catch')) return 'Catch';
  if (id.includes('vote')) return 'Vote';
  if (id.startsWith('queue:')) return 'Queue page';
  if (id.startsWith('wishlist:')) return 'Wishlist page';
  return id;
}

function tables(db) {
  return new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((row) => row.name));
}

function rows(db, present, name, sql) {
  if (!present.has(name)) return [];
  return db.prepare(sql).all();
}

function blank(id) {
  return {
    id,
    name: id,
    avatar: null,
    bot: false,
    joinedAt: null,
    rank: null,
    agreed: false,
    games: [],
    commands: new Map(),
    buttons: new Map(),
    speakerSec: 0,
    speakerOpen: false,
    voiceSec: 0,
    voiceOpen: false,
    voiceChannel: null,
    callSec: 0,
    lastMs: null,
  };
}

function bump(map, name, count = 1) {
  if (!name || count <= 0) return;
  map.set(name, (map.get(name) ?? 0) + count);
}

function seen(person, ms) {
  if (ms == null) return;
  if (person.lastMs == null || ms > person.lastMs) person.lastMs = ms;
}

function tally(list) {
  return [...list.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

async function discordGet(token, path) {
  const response = await fetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${token}` },
  });
  if (response.status === 429) {
    const body = await response.json().catch(() => ({}));
    const wait = Math.min(Number(body.retry_after) || 1, 10);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    return discordGet(token, path);
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`${response.status} on ${path}: ${detail.slice(0, 160)}`);
  }
  return response.json();
}

async function discordRead(token, path) {
  const response = await fetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${token}` },
  });
  if (response.status === 429) {
    const body = await response.json().catch(() => ({}));
    const wait = Math.min(Number(body.retry_after) || 1, 10);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    return discordRead(token, path);
  }
  if (!response.ok) return null;
  return response.json();
}

async function loadVoiceCard(token, channelId, messageId) {
  if (messageId) {
    const direct = await discordRead(token, `/channels/${channelId}/messages/${messageId}`);
    const card = direct ? parseVoiceCard(collectText(direct).join('\n')) : null;
    if (card) return card;
  }
  const list = await discordRead(token, `/channels/${channelId}/messages?limit=30`);
  if (!Array.isArray(list)) return null;
  for (const message of list) {
    const card = parseVoiceCard(collectText(message).join('\n'));
    if (card) return card;
  }
  return null;
}

async function discordMembers(token, guildId) {
  const members = [];
  let after = '0';
  for (;;) {
    const page = await discordGet(token, `/guilds/${guildId}/members?limit=1000&after=${after}`);
    members.push(...page);
    if (page.length < 1000) return members;
    after = page[page.length - 1].user.id;
  }
}

function rankFromRoles(roleIds, namesById) {
  let found = null;
  for (const step of LADDER) {
    const hit =
      (step.id && roleIds.has(step.id)) ||
      [...roleIds].some((id) => namesById.get(id) === step.name);
    if (hit) found = step.name;
  }
  return found;
}

function loadToken() {
  try {
    process.loadEnvFile(join(botRoot, '.env'));
  } catch {
    /* no .env on this computer */
  }
  const token = process.env.DISCORD_TOKEN?.trim();
  return token || null;
}

if (!existsSync(dbPath)) {
  console.error(`No bot database at ${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
const present = tables(db);
const people = new Map();
const person = (id) => {
  if (!id) return null;
  let row = people.get(id);
  if (!row) {
    row = blank(id);
    people.set(id, row);
  }
  return row;
};

let songs = 0;
for (const row of rows(db, present, 'PlayLog', 'SELECT guildId, requestedById, kind, durationSec, playedAt FROM PlayLog')) {
  songs += 1;
  const who = person(row.requestedById);
  const sec = Number(row.durationSec) || 0;
  const at = parseTime(row.playedAt);
  if (!who) continue;
  if (row.kind === 'play') bump(who.commands, 'play');
  else if (row.kind === 'dedication') bump(who.commands, 'radio dedicate');
  else if (row.kind === 'find') bump(who.commands, 'find');
  seen(who, at);
}

let quiz = 0;
for (const row of rows(db, present, 'QuizScore', 'SELECT userId, playedAt FROM QuizScore')) {
  quiz += 1;
  const who = person(row.userId);
  if (!who) continue;
  bump(who.commands, 'quiz');
  seen(who, parseTime(row.playedAt));
}

let steam = 0;
for (const row of rows(db, present, 'SteamLink', 'SELECT userId, linkedAt FROM SteamLink')) {
  steam += 1;
  const who = person(row.userId);
  if (!who) continue;
  bump(who.commands, 'steam link');
  seen(who, parseTime(row.linkedAt));
}

let catches = 0;
for (const row of rows(db, present, 'RadioCatch', 'SELECT userId, caughtAt FROM RadioCatch')) {
  catches += 1;
  const who = person(row.userId);
  if (!who) continue;
  bump(who.buttons, 'Catch');
  seen(who, parseTime(row.caughtAt));
}

let votes = 0;
for (const row of rows(db, present, 'RadioNightVote', 'SELECT userId, updatedAt FROM RadioNightVote')) {
  votes += 1;
  const who = person(row.userId);
  if (!who) continue;
  bump(who.buttons, 'Vote');
  seen(who, parseTime(row.updatedAt));
}

let reactions = 0;
for (const row of rows(db, present, 'SongReaction', 'SELECT userId, kind, createdAt FROM SongReaction')) {
  reactions += 1;
  const who = person(row.userId);
  if (!who) continue;
  bump(who.buttons, row.kind === 'nope' ? '👎' : '🔥');
  seen(who, parseTime(row.createdAt));
}

let voiceSpans = 0;
const now = Date.now();
const voiceColumns = present.has('VoiceSpan')
  ? db.prepare('PRAGMA table_info("VoiceSpan")').all().map((column) => column.name)
  : [];
const voiceName = voiceColumns.includes('channelName') ? ', channelName' : '';
const voiceWith = voiceColumns.includes('withBot') ? ', withBot' : '';
for (const row of rows(db, present, 'VoiceSpan', `SELECT userId, joinedAt, leftAt${voiceName}${voiceWith} FROM VoiceSpan`)) {
  voiceSpans += 1;
  const who = person(row.userId);
  if (!who) continue;
  const start = parseTime(row.joinedAt);
  const end = row.leftAt ? parseTime(row.leftAt) : now;
  const sec = start != null && end != null && end > start ? Math.round((end - start) / 1000) : 0;
  who.voiceSec += sec;
  if (Number(row.withBot) === 1) who.speakerSec += sec;
  if (!row.leftAt) {
    who.voiceOpen = true;
    if (row.channelName) who.voiceChannel = row.channelName;
    if (Number(row.withBot) === 1) who.speakerOpen = true;
  }
  seen(who, end);
}

for (const row of rows(db, present, 'LedgerEvent', 'SELECT userId, kind, name, at FROM LedgerEvent')) {
  const who = person(row.userId);
  if (!who) continue;
  seen(who, parseTime(row.at));
  if (row.kind === 'command' && !COVERED_COMMANDS.has(row.name)) bump(who.commands, row.name);
  if (row.kind === 'button') {
    const label = friendlyButton(row.name);
    if (label === '🔥' || label === '👎' || label === 'Catch' || label === 'Vote') continue;
    if (GAME_LABELS.has(label) || label === 'I agree') continue;
    bump(who.buttons, label);
  }
  if (row.kind === 'role' && !who.rank) who.rank = row.name;
}

let guild = null;
let memberSource = 'activity';
const token = loadToken();
if (token) {
  try {
    const guilds = await discordGet(token, '/users/@me/guilds');
    let chosen = null;
    let chosenRoles = [];
    for (const candidate of guilds) {
      const roles = await discordGet(token, `/guilds/${candidate.id}/roles`);
      const hasLadder = roles.some((role) => role.id === LADDER[0].id || role.name === LADDER[0].name);
      if (hasLadder || !chosen) {
        chosen = candidate;
        chosenRoles = roles;
        if (hasLadder) break;
      }
    }
    if (chosen) {
      const namesById = new Map(chosenRoles.map((role) => [role.id, role.name]));
      const members = await discordMembers(token, chosen.id);
      for (const member of members) {
        const user = member.user;
        if (!user) continue;
        const who = person(user.id);
        who.bot = Boolean(user.bot);
        who.name = member.nick || user.global_name || user.username || who.name;
        who.avatar = user.avatar
          ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${user.avatar.startsWith('a_') ? 'gif' : 'png'}?size=64`
          : null;
        who.joinedAt = member.joined_at || null;
        const roleIds = new Set(member.roles || []);
        who.rank = rankFromRoles(roleIds, namesById) || who.rank;
        who.agreed = [...roleIds].some((id) => namesById.get(id) === MEMBER_ROLE);
        who.games = GAMES.filter((game) => [...roleIds].some((id) => namesById.get(id) === game.label)).map(
          (game) => game.key,
        );
        for (const game of GAMES) {
          if (who.games.includes(game.key)) bump(who.buttons, game.label);
        }
      }
      guild = { id: chosen.id, name: chosen.name };
      memberSource = 'discord';
    }
  } catch (error) {
    console.warn(`Discord member list skipped: ${error.message}`);
  }
}

let live = null;
if (token && guild?.id && present.has('GuildSettings')) {
  const kitchen = db
    .prepare('SELECT kitchenChannelId AS channelId, kitchenMessageId AS messageId FROM GuildSettings WHERE guildId = ?')
    .get(guild.id);
  if (kitchen?.channelId) {
    try {
      live = await loadVoiceCard(token, kitchen.channelId, kitchen.messageId);
    } catch (error) {
      console.warn(`Voice board skipped: ${error.message}`);
    }
  }
}

let voiceMatch = { unmatched: 0, ambiguous: 0 };
if (live) {
  for (const who of people.values()) {
    who.voiceOpen = false;
    who.speakerOpen = false;
    who.voiceChannel = null;
    who.callSec = 0;
  }
  voiceMatch = assignRooms(live, [...people.values()].filter((who) => !who.bot), now);
}

const users = [...people.values()]
  .filter((who) => !who.bot)
  .map((who) => ({
    id: who.id,
    name: who.name,
    avatar: who.avatar,
    joinedAt: who.joinedAt,
    rank: who.rank,
    agreed: who.agreed,
    games: who.games,
    commands: tally(who.commands),
    buttons: tally(who.buttons),
    speakerSec: who.speakerSec,
    speakerOpen: Boolean(who.speakerOpen),
    voiceSec: who.voiceSec,
    voiceOpen: Boolean(who.voiceOpen),
    voiceChannel: who.voiceChannel,
    callSec: who.callSec || 0,
    lastAt: who.lastMs ? new Date(who.lastMs).toISOString() : null,
  }))
  .sort((a, b) => {
    const aj = a.joinedAt ? Date.parse(a.joinedAt) : Infinity;
    const bj = b.joinedAt ? Date.parse(b.joinedAt) : Infinity;
    if (aj !== bj) return aj - bj;
    return a.name.localeCompare(b.name);
  });

const sum = (pick) => users.reduce((total, who) => total + pick(who), 0);
const ledger = {
  generatedAt: new Date(now).toISOString(),
  guild,
  ladder: LADDER.map((step) => step.name),
  games: GAMES,
  coverage: {
    members: memberSource,
    voice: voiceSpans > 0 ? 'spans' : live ? 'live' : 'none',
  },
  rooms: voiceMatch.rooms || [],
  totals: {
    people: users.length,
    ranked: users.filter((who) => who.rank).length,
    agreed: users.filter((who) => who.agreed).length,
    gameDoors: sum((who) => who.games.length),
    songs,
    speakerSec: sum((who) => who.speakerSec),
    voiceSec: sum((who) => who.voiceSec),
    speakerNow: live
      ? live.rooms.filter((room) => room.withBot).reduce((total, room) => total + room.count, 0)
      : users.filter((who) => who.speakerOpen).length,
    voiceNow: live ? live.people : users.filter((who) => who.voiceOpen).length,
    commands: sum((who) => who.commands.reduce((count, row) => count + row.count, 0)),
    buttons: sum((who) => who.buttons.reduce((count, row) => count + row.count, 0)),
    quiz,
    catches,
    votes,
    reactions,
    steam,
  },
  users,
};

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify(ledger));
const speakerNow = ledger.totals.speakerNow;
const voiceNow = ledger.totals.voiceNow;
console.log(
  `Ledger: ${users.length} people (${memberSource}), ${songs} songs, voice ${voiceSpans > 0 ? 'recorded' : live ? 'live' : 'not recorded yet'}, in call ${voiceNow}, on speaker ${speakerNow}, unmatched ${voiceMatch.unmatched}, ambiguous ${voiceMatch.ambiguous} → ${outPath}`,
);
