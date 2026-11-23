'use client';

import { winningLine } from '../lib/journal';
import type { GameState } from '../lib/journal';

interface BoardProps {
  game: GameState | null;
  /** Peut-on cliquer ? Déjà dérivé du tour et du joueur. */
  playable: boolean;
  onPlay: (row: number, col: number) => void;
  busy: boolean;
}

const MARKS = ['', 'X', 'O'];

/** Grille 3x3, rendue depuis le journal d'événements (pas depuis le compte). */
export function Board({ game, playable, onPlay, busy }: BoardProps) {
  const board = game?.board ?? Array(9).fill(0);
  const line = winningLine(board);

  return (
    <div className="grid grid-cols-3 gap-2">
      {board.map((mark, index) => {
        const row = Math.floor(index / 3);
        const col = index % 3;
        const empty = mark === 0;
        const clickable = playable && empty && !busy;
        const inWinningLine = line?.includes(index) ?? false;

        return (
          <button
            key={index}
            type="button"
            aria-label={`Row ${row + 1}, column ${col + 1}${empty ? '' : `, ${MARKS[mark]}`}`}
            disabled={!clickable}
            onClick={() => clickable && onPlay(row, col)}
            className={`cell ${clickable ? 'cell-playable' : ''} ${
              inWinningLine ? 'border-mint/70 bg-mint/10 shadow-[0_0_28px_-6px_rgba(52,211,153,0.8)]' : ''
            }`}
          >
            <span className={mark === 1 ? 'text-cyan' : mark === 2 ? 'text-violet' : ''}>
              {MARKS[mark]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
