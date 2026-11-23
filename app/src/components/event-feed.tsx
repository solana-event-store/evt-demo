'use client';

import type { ApiEvent } from '../lib/journal';

interface EventFeedProps {
  events: ApiEvent[];
  /** Signature envoyée par ce navigateur, mise en avant. */
  highlight: string | null;
}

const LABELS: Record<string, string> = {
  game_created_v1: 'Game created',
  game_joined_v1: 'Player joined',
  move_played_v1: 'Move played',
  game_finished_v1: 'Game finished',
};

const TONES: Record<string, string> = {
  game_created_v1: 'text-cyan',
  game_joined_v1: 'text-violet',
  move_played_v1: 'text-ink',
  game_finished_v1: 'text-mint',
};

function short(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

/** Résumé lisible du payload, sans dépendre du schéma complet. */
function summary(event: ApiEvent): string {
  const p = event.payload ?? {};
  switch (event.eventId) {
    case 'game_created_v1':
      return `by ${short(String(p.player_x ?? ''))}`;
    case 'game_joined_v1':
      return `by ${short(String(p.player_o ?? ''))}`;
    case 'move_played_v1':
      return `${p.mark === 1 ? 'X' : 'O'} → (${p.row},${p.col})`;
    case 'game_finished_v1':
      return p.winner_mark === 0 ? 'draw' : `${p.winner_mark === 1 ? 'X' : 'O'} wins`;
    default:
      return '';
  }
}

/**
 * Flux brut : chaque ligne est un événement lu sur evt-store-hub, du plus
 * récent au plus ancien.
 */
export function EventFeed({ events, highlight }: EventFeedProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-ink">Events from evt-store</h2>
        <span className="chip-muted">{events.length}</span>
      </div>
      <p className="mt-1 text-xs text-ink-dim">
        Live feed read from the indexer. The board and the record are rebuilt from these rows.
      </p>

      <ol className="mt-4 flex-1 space-y-2 overflow-auto pr-1">
        {events.length === 0 && (
          <li className="rounded-md border border-dashed border-line px-3 py-6 text-center text-xs text-ink-dim">
            No events yet. Create a game to emit the first one.
          </li>
        )}
        {events.map((event) => (
          <li
            key={event.id}
            className={`rounded-md border px-3 py-2 transition ${
              event.signature === highlight
                ? 'border-cyan/60 bg-cyan/5'
                : 'border-line bg-abyss/60'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className={`text-xs font-semibold ${TONES[event.eventId] ?? 'text-ink'}`}>
                {LABELS[event.eventId] ?? event.eventId}
              </span>
              <span className="font-mono text-[10px] text-ink-dim">slot {event.slot}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-ink-soft">
              <span>{summary(event)}</span>
              <a
                className="text-ink-dim hover:text-cyan"
                href={`https://explorer.solana.com/tx/${event.signature}?cluster=devnet`}
                target="_blank"
                rel="noreferrer"
                title={event.signature}
              >
                {short(event.signature)}
              </a>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
