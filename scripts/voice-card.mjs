/**
 * The kitchen board already writes who is in which call. The ledger reads that
 * text. It does not invent how long someone has been sitting.
 */

const ROOM = /^(🎧|💤|🔊)\s+\*\*(.+?)\*\*\s+·\s+(\d+)\s+(?:person|people)(?:\s+·\s+started <t:(\d+):[A-Za-z]>)?\s*$/;

export function collectText(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.content === 'string') out.push(node.content);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((item) => collectText(item, out));
    else if (value && typeof value === 'object') collectText(value, out);
  }
  return out;
}

function chipName(part) {
  const clean = part
    .replace(/🔴|📹|🔇|🔕|\uFE0F/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || /^\+\d+$/.test(clean)) return null;
  return clean;
}

function fold(value) {
  return String(value || '')
    .replace(/[\r\n*`_~|#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** `{ people, rooms }` from one In voice card, or null when the card is not there. */
export function parseVoiceCard(text) {
  const lines = String(text || '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes('In voice'));
  if (start < 0) return null;
  const head = lines[start].match(/In voice\s*·\s*(\d+)\s+(?:person|people)/);
  const rooms = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('###')) break;
    if (line.startsWith('-#')) {
      if (rooms.length > 0) break;
      continue;
    }
    const room = line.match(ROOM);
    if (room) {
      rooms.push({
        name: room[2].trim(),
        withBot: room[1] === '🎧',
        afk: room[1] === '💤',
        since: room[4] ? Number(room[4]) * 1000 : null,
        count: Number(room[3]),
        members: [],
      });
      continue;
    }
    if (rooms.length === 0) continue;
    for (const part of line.split(' · ')) {
      const name = chipName(part);
      if (name) rooms[rooms.length - 1].members.push(name);
    }
  }
  const listed = rooms.reduce((sum, room) => sum + room.members.length, 0);
  return { people: head ? Number(head[1]) : listed, rooms };
}

/**
 * Mark ledger people who are in the card. Two people with the same name are left unmarked.
 * `callSec` is how long that call has been going, and only when the board saw it start.
 */
export function assignRooms(card, users, now) {
  const buckets = new Map();
  for (const user of users) {
    const key = fold(user.name);
    if (!key) continue;
    const list = buckets.get(key) || [];
    list.push(user);
    buckets.set(key, list);
  }
  let unmatched = 0;
  let ambiguous = 0;
  const rooms = [];
  for (const room of card.rooms) {
    const callSec = room.since ? Math.max(0, Math.round((now - room.since) / 1000)) : 0;
    const members = [];
    for (const raw of room.members) {
      const key = fold(raw);
      let hits = buckets.get(key) || [];
      if (hits.length === 0 && [...key].length >= 32) {
        hits = users.filter((user) => fold(user.name).startsWith(key));
      }
      if (hits.length !== 1) {
        if (hits.length > 1) ambiguous += 1;
        else unmatched += 1;
        members.push({ id: null, name: raw });
        continue;
      }
      const who = hits[0];
      who.voiceOpen = true;
      who.voiceChannel = room.name;
      who.speakerOpen = Boolean(room.withBot);
      if (callSec > 0) who.callSec = Math.max(who.callSec || 0, callSec);
      if (who.lastMs == null || now > who.lastMs) who.lastMs = now;
      members.push({ id: who.id, name: who.name });
    }
    rooms.push({
      name: room.name,
      withBot: Boolean(room.withBot),
      afk: Boolean(room.afk),
      callSec,
      count: room.count,
      members,
    });
  }
  return { people: card.people, rooms, unmatched, ambiguous };
}
