/**
 * Reconstruction de l'état du jeu à partir du journal d'événements.
 *
 * Le front ne lit **pas** l'état des comptes on-chain : le seul flux qui
 * l'alimente est `GET /events`, servi par evt-store-hub. Chaque événement est
 * rejoué pour reconstruire le lobby (parties en attente) et le palmarès.
 *
 * Rejouer plutôt que lire un cache démontre la promesse du produit : le
 * journal suffit à retrouver l'état complet. Un cache (le compte on-chain) ne
 * sert qu'à éviter de rejouer tout l'historique à chaque chargement.
 */

/** Identifiants d'`event_id` déclarés dans evt-store-hub. */
export const EVENT_IDS = {
  created: 'game_created_v1',
  joined: 'game_joined_v1',
  move: 'move_played_v1',
  finished: 'game_finished_v1',
} as const;

/** Forme d'un événement tel que l'API le renvoie. */
export interface ApiEvent {
  id: string;
  eventId: string;
  signature: string;
  logIndex: number;
  slot: number;
  blockTime: number | null;
  payload: Record<string, unknown> | null;
}

export interface OpenGame {
  game: string;
  playerX: string;
  createdAt: number;
  /** Signature qui a créé la partie, pour un lien vers l'explorateur. */
  signature: string;
}

export interface GameState {
  game: string;
  playerX: string;
  playerO: string | null;
  /** `0` vide, `1` X, `2` O. */
  board: number[];
  moves: number;
  finished: boolean;
  /** `1` X, `2` O, `0` nul (quand `finished`). */
  winnerMark: number;
  winner: string | null;
}

export interface JournalState {
  openGames: OpenGame[];
  games: Map<string, GameState>;
  record: { created: number; finished: number; xWins: number; oWins: number; draws: number };
}

export function emptyState(): JournalState {
  return {
    openGames: [],
    games: new Map(),
    record: { created: 0, finished: 0, xWins: 0, oWins: 0, draws: 0 },
  };
}

/** Les événements arrivent du plus récent au plus ancien ; on les rejoue à l'endroit. */
export function orderChronologically(events: ApiEvent[]): ApiEvent[] {
  return [...events].sort((a, b) => {
    if (a.slot !== b.slot) return a.slot - b.slot;
    if (a.logIndex !== b.logIndex) return a.logIndex - b.logIndex;
    return a.signature.localeCompare(b.signature);
  });
}

function str(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === 'string' ? value : null;
}

function num(payload: Record<string, unknown> | null, key: string): number {
  const value = payload?.[key];
  if (typeof value === 'number') return value;
  // Les entiers 64 bits transitent en chaîne (précision JSON).
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return 0;
}

/**
 * Applique un événement à l'état. Ignore silencieusement un payload illisible.
 *
 * L'état est muté en place, mais le `game` touché est **remplacé** par une
 * copie : React compare les références, et un objet muté sans changer de
 * référence ne provoquerait aucun rendu (le plateau resterait figé).
 */
export function applyEvent(state: JournalState, event: ApiEvent): JournalState {
  const gameKey = str(event.payload, 'game');
  if (!gameKey) return state;

  switch (event.eventId) {
    case EVENT_IDS.created: {
      const playerX = str(event.payload, 'player_x');
      if (!playerX) return state;
      state.games.set(gameKey, {
        game: gameKey,
        playerX,
        playerO: null,
        board: Array(9).fill(0),
        moves: 0,
        finished: false,
        winnerMark: 0,
        winner: null,
      });
      // Rejouer un journal qui contient deux fois la même création (paginations
      // qui se chevauchent) ne doit pas dupliquer l'entrée.
      if (!state.openGames.some((open) => open.game === gameKey)) {
        // `created_at` arrive en chaîne : les i64 passent en string côté API.
        const created = event.payload?.created_at;
        state.openGames.push({
          game: gameKey,
          playerX,
          createdAt: typeof created === 'string' ? Number(created) : num(event.payload, 'created_at'),
          signature: event.signature,
        });
      }
      state.record.created += 1;
      return state;
    }

    case EVENT_IDS.joined: {
      const current = state.games.get(gameKey);
      if (!current) return state;
      const game = { ...current, board: [...current.board] };
      state.games.set(gameKey, game);
      game.playerO = str(event.payload, 'player_o');
      state.openGames = state.openGames.filter((open) => open.game !== gameKey);
      return state;
    }

    case EVENT_IDS.move: {
      const current = state.games.get(gameKey);
      if (!current || current.finished) return state;
      const game = { ...current, board: [...current.board] };
      state.games.set(gameKey, game);
      const row = num(event.payload, 'row');
      const col = num(event.payload, 'col');
      const mark = num(event.payload, 'mark');
      if (row < 0 || row > 2 || col < 0 || col > 2) return state;
      game.board[row * 3 + col] = mark;
      game.moves = num(event.payload, 'moves');
      return state;
    }

    case EVENT_IDS.finished: {
      const current = state.games.get(gameKey);
      if (!current || current.finished) return state;
      const game = { ...current, board: [...current.board] };
      state.games.set(gameKey, game);
      game.finished = true;
      game.winnerMark = num(event.payload, 'winner_mark');
      const winner = str(event.payload, 'winner');
      game.winner = winner && winner !== '11111111111111111111111111111111' ? winner : null;
      state.openGames = state.openGames.filter((open) => open.game !== gameKey);
      state.record.finished += 1;
      if (game.winnerMark === 1) state.record.xWins += 1;
      else if (game.winnerMark === 2) state.record.oWins += 1;
      else state.record.draws += 1;
      return state;
    }

    default:
      return state;
  }
}

/** Rejoue un lot d'événements depuis un état vide. */
export function rebuild(events: ApiEvent[]): JournalState {
  const state = emptyState();
  for (const event of orderChronologically(events)) {
    applyEvent(state, event);
  }
  return state;
}

/**
 * Indique si X a gagné sur ce plateau (dupliqué côté client pour colorer la
 * ligne gagnante).
 */
export function winningLine(board: number[]): number[] | null {
  const lines = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];
  for (const line of lines) {
    const [a, b, c] = line;
    if (board[a] !== 0 && board[a] === board[b] && board[b] === board[c]) {
      return line;
    }
  }
  return null;
}
