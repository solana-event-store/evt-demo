#!/usr/bin/env node
/**
 * Enregistre la démo dans evt-store-hub.
 *
 * 1. Crée (ou réutilise) une clé d'API de lecture pour le programme.
 * 2. Envoie l'IDL du programme tic-tac-toe (crée les `EventSchema` v1).
 * 3. Déclare les 4 `event_id` émis par la macro, rattachés à leur struct.
 *
 * Utilisation :
 *   pnpm setup                     # à partir de app/.env.local
 *   pnpm setup --program <pubkey>  # surcharge l'IDL à publier
 *
 * Lit `app/.env.local` (NEXT_PUBLIC_*). Écrit la clé d'API dans
 * `app/.env.local` à la place de `NEXT_PUBLIC_EVT_STORE_API_KEY=`.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(root, '.env.local');
const envExamplePath = resolve(root, '.env.example');

if (!existsSync(envPath)) {
  console.error(`Missing ${envPath}`);
  console.error(`Copy ${envExamplePath} to .env.local first.`);
  process.exit(1);
}

const env = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split('\n')
    .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/))
    .filter(Boolean)
    .map((match) => [match[1], match[2].trim()]),
);

const apiUrl = env.NEXT_PUBLIC_EVT_STORE_API_URL ?? 'http://localhost:3101';
const programId = env.NEXT_PUBLIC_DEMO_PROGRAM_ID;
const idlPath = resolve(root, '..', 'target', 'idl', 'evt_store_demo.json');

/** Les `event_id` émis dans le programme, et la struct qui les décrit. */
const EVENT_IDS = [
  ['game_created_v1', 'GameCreated'],
  ['game_joined_v1', 'GameJoined'],
  ['move_played_v1', 'MovePlayed'],
  ['game_finished_v1', 'GameFinished'],
];

if (!programId) {
  console.error('NEXT_PUBLIC_DEMO_PROGRAM_ID is missing from .env.local');
  process.exit(1);
}
if (!existsSync(idlPath)) {
  console.error(`Missing IDL at ${idlPath}. Run \`anchor build\` in evt-store-demo first.`);
  process.exit(1);
}

const idl = JSON.parse(readFileSync(idlPath, 'utf8'));

async function call(method, path, body) {
  const token = env.NEXT_PUBLIC_EVT_STORE_API_KEY || env.EVT_STORE_JWT;
  if (!token) {
    console.error(
      'No credential. Sign in on the hub and copy the JWT into EVT_STORE_JWT,\n' +
        'or set NEXT_PUBLIC_EVT_STORE_API_KEY to an existing read key.',
    );
    process.exit(1);
  }
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  return { ok: response.ok, status: response.status, json };
}

function patchEnv(key, value) {
  const source = readFileSync(envPath, 'utf8');
  const line = `${key}=${value}`;
  const updated = new RegExp(`^${key}=.*$`, 'm').test(source)
    ? source.replace(new RegExp(`^${key}=.*$`, 'm'), line)
    : `${source}\n${line}\n`;
  writeFileSync(envPath, updated);
}

// 1. Clé d'API de lecture.
let apiKey = env.NEXT_PUBLIC_EVT_STORE_API_KEY;
if (!apiKey) {
  if (!env.EVT_STORE_JWT) {
    console.error('NEXT_PUBLIC_EVT_STORE_API_KEY and EVT_STORE_JWT are both empty.');
    process.exit(1);
  }
  const created = await call('POST', '/auth/keys', { label: 'tic-tac-toe demo (read)' });
  if (!created.ok) {
    console.error('Could not create an API key:', created.status, created.json);
    process.exit(1);
  }
  apiKey = created.json.key;
  patchEnv('NEXT_PUBLIC_EVT_STORE_API_KEY', apiKey);
  console.log(`✓ API key created and written to .env.local (${created.json.apiKey.prefix}…)`);
} else {
  console.log('• Reusing NEXT_PUBLIC_EVT_STORE_API_KEY from .env.local');
}

// 2. Programme + IDL. Un programme déjà enregistré renvoie 409.
const programs = await call('GET', '/programs');
if (!programs.ok) {
  console.error('Cannot list programs:', programs.status, programs.json);
  process.exit(1);
}
let program = programs.json.find((entry) => entry.programId === programId);

if (!program) {
  const created = await call('POST', '/programs', {
    programId,
    name: 'Tic-tac-toe demo',
    idl,
  });
  if (!created.ok) {
    console.error('Could not register the program:', created.status, created.json);
    process.exit(1);
  }
  program = created.json;
  console.log(`✓ Program registered (${program.id})`);
} else {
  console.log(`• Program already registered (${program.id})`);
}

// 3. Les event_id de la macro. `409` = déjà déclaré avec ce schéma.
for (const [eventId, structName] of EVENT_IDS) {
  const result = await call('POST', `/programs/${program.id}/schemas`, {
    programId,
    eventId,
    structName,
  });
  if (result.ok) {
    console.log(`✓ ${eventId} → ${structName}`);
  } else if (result.status === 409) {
    console.log(`• ${eventId} already declared`);
  } else {
    console.error(`✗ ${eventId}:`, result.status, result.json);
    process.exit(1);
  }
}

console.log('\nDone. Restart `pnpm dev` if it is already running.');
