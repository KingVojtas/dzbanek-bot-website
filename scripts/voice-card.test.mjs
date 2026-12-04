import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assignRooms, parseVoiceCard } from './voice-card.mjs';

const CARD = `### 🔊 In voice · 3 people
🎧 **🎧・Kitchen** · 2 people
Ada Lovelace · Grace Hopper 🔴
🔊 **🛋️・Sofa** · 1 person · started <t:1700000000:R>
Alan Turing 🔕
-# 🔴 streaming · 🔕 deafened
### 🛒 The Pantry
`;

describe('voice card', () => {
  it('reads who is with Dzbanek and how long a call he saw begin', () => {
    const card = parseVoiceCard(CARD);
    assert.equal(card.people, 3);
    assert.equal(card.rooms.length, 2);
    assert.equal(card.rooms[0].withBot, true);
    assert.deepEqual(card.rooms[0].members, ['Ada Lovelace', 'Grace Hopper']);
    assert.equal(card.rooms[1].since, 1700000000 * 1000);
    const now = 1700000000 * 1000 + 90 * 60 * 1000;
    const users = [
      { id: '1', name: 'Ada Lovelace' },
      { id: '2', name: 'Grace Hopper' },
      { id: '3', name: 'Alan Turing' },
      { id: '4', name: 'Bystander', lastMs: null },
    ];
    const assigned = assignRooms(card, users, now);
    assert.equal(assigned.unmatched, 0);
    assert.equal(users[0].speakerOpen, true);
    assert.equal(users[0].voiceChannel, '🎧・Kitchen');
    assert.equal(users[1].voiceOpen, true);
    assert.equal(users[2].speakerOpen, false);
    assert.equal(users[2].callSec, 90 * 60);
    assert.equal(users[2].lastMs, now);
    assert.equal(users[3].voiceOpen, undefined);
  });

  it('leaves an empty kitchen empty', () => {
    const card = parseVoiceCard('### 🔊 In voice\n-# Nobody’s in a call right now. Hop in, the kettle’s warm.');
    assert.equal(card.people, 0);
    assert.deepEqual(card.rooms, []);
  });

  it('does not guess when two people share a name', () => {
    const card = parseVoiceCard('### 🔊 In voice · 1 person\n🔊 **Sofa** · 1 person\nSam');
    const users = [
      { id: '1', name: 'Sam' },
      { id: '2', name: 'Sam' },
    ];
    const assigned = assignRooms(card, users, 1);
    assert.equal(assigned.ambiguous, 1);
    assert.equal(users[0].voiceOpen, undefined);
    assert.equal(assigned.rooms[0].members[0].id, null);
  });

  it('matches a name the board cut at 32 characters', () => {
    const full = 'A'.repeat(40);
    const card = parseVoiceCard(`### 🔊 In voice · 1 person\n🔊 **Hall** · 1 person\n${'A'.repeat(32)}`);
    const users = [{ id: '1', name: full }];
    assignRooms(card, users, 1);
    assert.equal(users[0].voiceOpen, true);
    assert.equal(users[0].voiceChannel, 'Hall');
  });

  it('ignores a message that is not the voice card', () => {
    assert.equal(parseVoiceCard('### 🛒 The Pantry'), null);
  });
});
