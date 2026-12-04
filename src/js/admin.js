/**
 * The kitchen ledger. Reads data/ledger.json when this computer has printed
 * one (scripts/export-ledger.mjs). With the file missing, the page stays empty.
 */
(function () {
  const root = document.querySelector('[data-ledger]');
  if (!root) return;

  const lang = document.documentElement.lang === 'cs' ? 'cs' : 'en';
  const text = (key) => (window.t ? window.t(key) : key);
  const fill = (key, map) => {
    let line = text(key);
    for (const [name, value] of Object.entries(map)) line = line.replaceAll(`{{${name}}}`, String(value));
    return line;
  };
  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

  const when = new Intl.DateTimeFormat(lang === 'cs' ? 'cs-CZ' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const number = new Intl.NumberFormat(lang === 'cs' ? 'cs-CZ' : 'en-GB');

  function duration(sec) {
    const total = Math.max(0, Math.round(Number(sec) || 0));
    if (total <= 0) return '—';
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const mins = Math.floor((total % 3600) / 60);
    if (days >= 365) {
      const rest = days % 365;
      return rest > 0
        ? fill('admin.spanYears', { y: Math.floor(days / 365), d: rest })
        : fill('admin.spanYearsOnly', { y: Math.floor(days / 365) });
    }
    if (days > 0) return hours > 0 ? fill('admin.spanDays', { d: days, h: hours }) : fill('admin.spanDaysOnly', { d: days });
    if (hours > 0) return fill('admin.spanHours', { h: hours, m: mins });
    return fill('admin.spanMins', { m: Math.max(mins, 1) });
  }

  function stay(iso) {
    if (!iso) return '—';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '—';
    return duration((Date.now() - ms) / 1000);
  }

  function chips(items, limit) {
    const shown = items.slice(0, limit);
    const extra = items.length - shown.length;
    const body = shown
      .map((item) => `<span class="ledger-chip"><span>${esc(item.name)}</span><b>${esc(item.count)}</b></span>`)
      .join('');
    return body + (extra > 0 ? `<span class="ledger-more">${esc(fill('admin.andMore', { n: extra }))}</span>` : '');
  }

  function face(person) {
    if (person.avatar) return `<img src="${esc(person.avatar)}" alt="" width="36" height="36" />`;
    const letter = (person.name || '?').trim().charAt(0).toUpperCase() || '?';
    return `<span class="ledger-letter" aria-hidden="true">${esc(letter)}</span>`;
  }

  let ledger = null;
  let sortKey = 'stay';
  let sortDir = 1;
  let query = '';

  const columns = [
    ['person', 'admin.colPerson'],
    ['rank', 'admin.colRank'],
    ['stay', 'admin.colStay'],
    ['commands', 'admin.colCommands'],
    ['seen', 'admin.colSeen'],
    ['speaker', 'admin.colSpeaker'],
    ['voice', 'admin.colVoice'],
    ['buttons', 'admin.colButtons'],
  ];

  function rankIndex(name) {
    const ladder = ledger?.ladder || [];
    const index = ladder.indexOf(name);
    return index === -1 ? -1 : index;
  }

  function compare(a, b) {
    const dir = sortDir;
    const pick = {
      person: () => a.name.localeCompare(b.name, lang),
      rank: () => rankIndex(a.rank) - rankIndex(b.rank) || a.name.localeCompare(b.name, lang),
      stay: () => (Date.parse(a.joinedAt) || Infinity) - (Date.parse(b.joinedAt) || Infinity),
      commands: () => sum(a.commands) - sum(b.commands),
      seen: () => (Date.parse(a.lastAt) || 0) - (Date.parse(b.lastAt) || 0),
      speaker: () => (a.speakerSec || (a.speakerOpen ? a.callSec : 0) || 0) - (b.speakerSec || (b.speakerOpen ? b.callSec : 0) || 0),
      voice: () => (a.voiceSec || a.callSec || 0) - (b.voiceSec || b.callSec || 0),
      buttons: () => sum(a.buttons) - sum(b.buttons),
    }[sortKey];
    return (pick ? pick() : 0) * dir;
  }

  function sum(items) {
    return (items || []).reduce((total, item) => total + item.count, 0);
  }

  function matches(person) {
    if (!query) return true;
    const hay = [
      person.name,
      person.rank,
      person.voiceChannel,
      ...(person.commands || []).map((item) => item.name),
      ...(person.buttons || []).map((item) => item.name),
      ...(person.games || []),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(query);
  }

  function render() {
    const table = root.querySelector('[data-ledger-table]');
    const users = (ledger?.users || []).filter(matches).sort(compare);
    const labels = Object.fromEntries(columns.map(([key, i18n]) => [key, text(i18n)]));
    const head = columns
      .map(([key, i18n]) => {
        const pressed = sortKey === key;
        const arrow = pressed ? (sortDir > 0 ? ' ↑' : ' ↓') : '';
        return `<th scope="col" aria-sort="${pressed ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${key}">${esc(text(i18n))}${arrow}</button></th>`;
      })
      .join('');
    const body = users.length
      ? users
          .map((person) => {
            const speakerTime = person.speakerSec > 0 ? duration(person.speakerSec) : person.speakerOpen && person.callSec > 0 ? duration(person.callSec) : '';
            const speakerLive = person.speakerOpen ? `<i class="ledger-live">${esc(text(person.speakerSec > 0 ? 'admin.speakerNow' : person.callSec > 0 ? 'admin.thisCall' : 'admin.speakerNow'))}</i>` : '';
            const speaker = `${speakerTime ? esc(speakerTime) : ''}${speakerLive}` || '—';
            const voiceTime = person.voiceSec > 0 ? duration(person.voiceSec) : person.callSec > 0 ? duration(person.callSec) : '';
            const voiceLive = person.voiceOpen
              ? `<i class="ledger-live">${esc(text(person.voiceSec > 0 ? 'admin.voiceNow' : person.callSec > 0 ? 'admin.thisCall' : 'admin.voiceNow'))}</i>`
              : '';
            const voiceChannel = person.voiceChannel ? esc(person.voiceChannel) : '';
            const voice = [voiceTime ? esc(voiceTime) : '', voiceChannel].filter(Boolean).join(' · ') + voiceLive || '—';
            const seenAt = person.lastAt ? when.format(new Date(person.lastAt)) : '—';
            return `<tr>
              <td data-label="${esc(labels.person)}"><span class="ledger-who">${face(person)}<span><strong>${esc(person.name)}</strong></span></span></td>
              <td data-label="${esc(labels.rank)}">${person.rank ? esc(person.rank) : '—'}</td>
              <td data-label="${esc(labels.stay)}">${esc(stay(person.joinedAt))}</td>
              <td data-label="${esc(labels.commands)}"><span class="ledger-chips">${chips(person.commands || [], 4) || '—'}</span></td>
              <td data-label="${esc(labels.seen)}">${esc(seenAt)}</td>
              <td data-label="${esc(labels.speaker)}">${speaker}</td>
              <td data-label="${esc(labels.voice)}">${voice}</td>
              <td data-label="${esc(labels.buttons)}"><span class="ledger-chips">${chips(person.buttons || [], 5) || '—'}</span></td>
            </tr>`;
          })
          .join('')
      : `<tr><td class="ledger-blank" colspan="8">${esc(text('admin.noMatch'))}</td></tr>`;
    table.innerHTML = `<table class="ledger-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    table.querySelectorAll('[data-sort]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = button.getAttribute('data-sort');
        sortDir = sortKey === key ? sortDir * -1 : key === 'person' || key === 'rank' ? 1 : -1;
        sortKey = key;
        render();
      });
    });
  }

  function paintTotals() {
    const totals = ledger.totals || {};
    const values = {
      people: number.format(totals.people || 0),
      ranked: number.format(totals.ranked || 0),
      agreed: number.format(totals.agreed || 0),
      games: number.format(totals.gameDoors || 0),
      speaker: totals.speakerSec > 0 ? duration(totals.speakerSec) : totals.speakerNow > 0 ? number.format(totals.speakerNow) : '—',
      voice: totals.voiceSec > 0 ? duration(totals.voiceSec) : totals.voiceNow > 0 ? number.format(totals.voiceNow) : '—',
    };
    paintNote('speaker', totals.speakerSec || 0, totals.speakerNow || 0);
    paintNote('voice', totals.voiceSec || 0, totals.voiceNow || 0);
    for (const [key, value] of Object.entries(values)) {
      const node = root.querySelector(`[data-stat="${key}"]`);
      if (node) node.textContent = value;
    }
    const stamp = root.querySelector('[data-ledger-stamp]');
    if (stamp && ledger.generatedAt) {
      const guild = ledger.guild?.name ? `${ledger.guild.name} · ` : '';
      stamp.textContent = guild + fill('admin.generated', { when: when.format(new Date(ledger.generatedAt)) });
    }
  }

  function paintBoards() {
    const ranks = root.querySelector('[data-ledger-ranks]');
    const games = root.querySelector('[data-ledger-games]');
    const ladder = ledger.ladder || [];
    ranks.innerHTML = ladder
      .map((name, index) => {
        const holders = (ledger.users || []).filter((person) => person.rank === name);
        const names = holders
          .slice(0, 8)
          .map((person) => esc(person.name))
          .join(', ');
        const more = holders.length > 8 ? ` ${esc(fill('admin.andMore', { n: holders.length - 8 }))}` : '';
        return `<li><span class="ladder-name">${esc(name)}</span><b>${esc(number.format(holders.length))}</b><span class="ladder-when">${esc(text(`doors.r${index}`))}</span><small>${names || '—'}${more}</small></li>`;
      })
      .join('');
    const gameList = ledger.games || [];
    games.innerHTML = gameList
      .map((game) => {
        const holders = (ledger.users || []).filter((person) => (person.games || []).includes(game.key));
        const names = holders
          .map((person) => esc(person.name))
          .join(', ');
        return `<li><span class="ledger-game">${esc(game.emoji)} ${esc(game.label)}</span><b>${esc(number.format(holders.length))}</b><small>${names || '—'}</small></li>`;
      })
      .join('');
    root.querySelector('[data-ledger-boards]')?.removeAttribute('hidden');
    const voiceNote = root.querySelector('[data-ledger-voice]');
    const heard = ledger.coverage?.voice === 'spans' || ledger.coverage?.voice === 'live';
    if (voiceNote) voiceNote.hidden = heard && (ledger.totals?.commands || 0) > 0;
    paintCalls();
  }

  function paintNote(key, sec, nowCount) {
    const node = root.querySelector(`[data-stat-note="${key}"]`);
    if (!node) return;
    if (nowCount > 0 && sec > 0) node.textContent = fill('admin.nowCount', { n: number.format(nowCount) });
    else if (nowCount > 0) node.textContent = text('admin.rightNow');
    else node.textContent = '';
  }

  function paintCalls() {
    const section = root.querySelector('[data-ledger-calls]');
    const list = root.querySelector('[data-ledger-rooms]');
    const rooms = ledger.rooms || [];
    if (!section || !list) return;
    if (rooms.length === 0) {
      section.hidden = true;
      return;
    }
    list.innerHTML = rooms
      .map((room) => {
        const names = (room.members || [])
          .map((member) => esc(member.name))
          .join(', ');
        const where = room.withBot ? text('admin.withSpeaker') : room.afk ? text('admin.afkRoom') : '';
        const clock = room.callSec > 0 ? duration(room.callSec) : text('admin.alreadyGoing');
        const meta = [where, clock].filter(Boolean).join(' · ');
        const count = room.count || (room.members || []).length;
        return `<li><span class="ledger-game">${esc(room.name)}</span><b>${esc(number.format(count))}</b><small>${names || '—'}</small><i>${esc(meta)}</i></li>`;
      })
      .join('');
    section.hidden = false;
  }

  root.querySelector('[data-ledger-search]')?.addEventListener('input', (event) => {
    query = event.target.value.trim().toLowerCase();
    if (ledger) render();
  });

  const base = document.documentElement.lang === 'cs' ? '../' : '';

  function b64(value) {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function openParcel(parcel, password) {
    const iter = Number(parcel.iter);
    if (parcel.v !== 1 || parcel.kdf !== 'PBKDF2-SHA-256' || !Number.isInteger(iter) || iter < 100000 || iter > 2000000) {
      throw new Error('parcel');
    }
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64(parcel.salt), iterations: iter, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(parcel.iv) }, key, b64(parcel.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  function showBook(data) {
    ledger = data;
    root.querySelector('[data-ledger-empty]')?.setAttribute('hidden', '');
    root.querySelector('[data-ledger-lock]')?.setAttribute('hidden', '');
    root.querySelector('[data-ledger-stats]')?.removeAttribute('hidden');
    root.querySelector('#people')?.removeAttribute('hidden');
    root.querySelector('[data-i18n="admin.private"]')?.removeAttribute('hidden');
    paintTotals();
    paintBoards();
    render();
  }

  function armLock(parcel) {
    const form = root.querySelector('[data-ledger-lock]');
    if (!form) return;
    root.querySelector('[data-ledger-empty]')?.setAttribute('hidden', '');
    root.querySelector('[data-ledger-stats]')?.setAttribute('hidden', '');
    root.querySelector('[data-ledger-calls]')?.setAttribute('hidden', '');
    root.querySelector('#people')?.setAttribute('hidden', '');
    root.querySelector('[data-i18n="admin.private"]')?.setAttribute('hidden', '');
    form.hidden = false;
    const error = form.querySelector('[data-ledger-lock-error]');
    const button = form.querySelector('button');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = form.querySelector('[data-ledger-password]');
      const password = input?.value ?? '';
      if (!password || !button) return;
      button.disabled = true;
      const label = button.textContent;
      button.textContent = text('admin.lockWait');
      if (error) error.hidden = true;
      try {
        const data = await openParcel(parcel, password);
        if (input) input.value = '';
        showBook(data);
      } catch {
        if (error) {
          error.hidden = false;
          error.textContent = text('admin.lockWrong');
        }
        button.disabled = false;
        button.textContent = label;
      }
    });
  }

  async function load() {
    try {
      const sealed = await fetch(`${base}data/ledger.sealed.json`);
      if (sealed.ok) {
        const parcel = await sealed.json();
        if (parcel && parcel.v === 1 && parcel.data) {
          armLock(parcel);
          return;
        }
      }
    } catch {
      /* A missing parcel falls through to a readable file on this computer. */
    }
    const plain = await fetch(`${base}data/ledger.json`);
    if (!plain.ok) return;
    showBook(await plain.json());
  }

  load().catch(() => {
    /* No parcel and no readable file. The empty note in the page is the whole state. */
  });
})();
