/**
 * Seal data/ledger.json into data/ledger.sealed.json.
 * The password is asked for here and never goes into the parcel.
 *
 *   node scripts/seal-ledger.mjs
 *   node scripts/seal-ledger.mjs --make-password
 *
 * --make-password keeps a long password in data/ledger.password (not in git)
 * and seals with it. If that file already has one, it is reused.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { stdin, stdout, exit } from 'node:process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const plainPath = join(root, 'data', 'ledger.json');
const sealedPath = join(root, 'data', 'ledger.sealed.json');
const passwordPath = join(root, 'data', 'ledger.password');

export const SEAL = { v: 1, kdf: 'PBKDF2-SHA-256', iter: 600_000, hash: 'SHA-256' };
const MIN = 12;

const bytesToB64 = (bytes) => Buffer.from(bytes).toString('base64');
const b64ToBytes = (value) => new Uint8Array(Buffer.from(value, 'base64'));

async function derive(password, salt, usages, iter = SEAL.iter) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: SEAL.hash },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

export async function sealText(text, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return { v: SEAL.v, kdf: SEAL.kdf, iter: SEAL.iter, hash: SEAL.hash, salt: bytesToB64(salt), iv: bytesToB64(iv), data: bytesToB64(cipher) };
}

export async function openText(parcel, password) {
  const iter = Number(parcel.iter);
  if (parcel.v !== 1 || parcel.kdf !== SEAL.kdf || !Number.isInteger(iter) || iter < 100_000 || iter > 2_000_000) {
    throw new Error('parcel');
  }
  const key = await derive(password, b64ToBytes(parcel.salt), ['decrypt'], iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(parcel.iv) }, key, b64ToBytes(parcel.data));
  return new TextDecoder().decode(plain);
}

function makePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const limit = 256 - (256 % alphabet.length);
  const chars = [];
  while (chars.length < 32) {
    for (const byte of crypto.getRandomValues(new Uint8Array(64))) {
      if (byte >= limit) continue;
      chars.push(alphabet[byte % alphabet.length]);
      if (chars.length === 32) break;
    }
  }
  return chars.join('');
}

function ask(label) {
  return new Promise((resolve, reject) => {
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (key) => {
      if (key === '\u0003') {
        stdin.setRawMode(false);
        reject(new Error('cancel'));
        return;
      }
      if (key === '\r' || key === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
        resolve(value);
        return;
      }
      if (key === '\u007f' || key === '\b') {
        value = value.slice(0, -1);
        return;
      }
      if (key < ' ') return;
      value += key;
    };
    stdin.on('data', onData);
  });
}

function savedPassword(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? '';
}

async function passwordFromPrompt() {
  const first = await ask('Password (at least 12 characters): ');
  const second = await ask('Same password again: ');
  if (first !== second) {
    console.error('The two passwords differ.');
    exit(1);
  }
  if (first.length < MIN) {
    console.error('Use at least 12 characters. A short password can be guessed from the public parcel.');
    exit(1);
  }
  return first;
}

async function main() {
  const plain = await readFile(plainPath, 'utf8');
  const parsed = JSON.parse(plain);
  let password;
  if (process.argv.includes('--make-password')) {
    let existing = '';
    try {
      existing = savedPassword(await readFile(passwordPath, 'utf8'));
    } catch {
      existing = '';
    }
    if (existing.length >= MIN) {
      password = existing;
      console.log('Using the password already in data/ledger.password.');
    } else {
      password = makePassword();
      const note = [
        'This password opens the kitchen ledger on the website.',
        'It is not in git. Put it in a password manager. You can delete this file after that.',
        'To choose your own, run: node scripts/seal-ledger.mjs',
        '',
        password,
        '',
      ].join('\n');
      await writeFile(passwordPath, note, { encoding: 'utf8', mode: 0o600 });
      console.log('Wrote a new password to data/ledger.password.');
    }
  } else if (process.env.LEDGER_PASSWORD) {
    password = process.env.LEDGER_PASSWORD;
    if (password.length < MIN) {
      console.error('Use at least 12 characters. A short password can be guessed from the public parcel.');
      exit(1);
    }
  } else {
    password = await passwordFromPrompt();
  }

  const parcel = await sealText(plain, password);
  const opened = await openText(parcel, password);
  if (opened !== plain) {
    console.error('The parcel did not open back to the same book.');
    exit(1);
  }
  const packed = JSON.stringify(parcel);
  for (const id of (parsed.users || []).map((user) => String(user.id || '')).filter((id) => id.length >= 8)) {
    if (packed.includes(id)) {
      console.error('Refusing to write the parcel: a member id is still readable in it.');
      exit(1);
    }
  }
  await writeFile(sealedPath, `${JSON.stringify(parcel, null, 2)}\n`, 'utf8');
  console.log(`Sealed ${parsed.users?.length ?? 0} people → data/ledger.sealed.json`);
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main().catch((error) => {
    console.error(error.message);
    exit(1);
  });
}
