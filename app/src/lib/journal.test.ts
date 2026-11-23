import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyEvent, emptyState, orderChronologically, rebuild, winningLine } from './journal';
import type { ApiEvent } from './journal';

function ev(id: string, eventId: string, payload: Record<string, unknown>, slot: number): ApiEvent {
  return { id, eventId, signature: `sig-${id}`, logIndex: 0, slot, blockTime: null, payload };
}

const G = 'Game111111111111111111111111111111111111111';
const X = 'X11111111111111111111111111111111111111111';
const O = 'O11111111111111111111111111111111111111111';

describe('journal', () => {
  it('rejoue création, arrivée, coups et victoire', () => {
    const events = [
      ev('1', 'game_created_v1', { game: G, player_x: X, created_at: 100 }, 1),
      ev('2', 'game_joined_v1', { game: G, player_o: O }, 2),
      ev('3', 'move_played_v1', { game: G, mark: 1, row: 0, col: 0, moves: 1 }, 3),
      ev('4', 'move_played_v1', { game: G, mark: 2, row: 1, col: 0, moves: 2 }, 4),
      ev('5', 'move_played_v1', { game: G, mark: 1, row: 0, col: 1, moves: 3 }, 5),
      ev('6', 'move_played_v1', { game: G, mark: 2, row: 1, col: 1, moves: 4 }, 6),
      ev('7', 'move_played_v1', { game: G, mark: 1, row: 0, col: 2, moves: 5 }, 7),
      ev('8', 'game_finished_v1', { game: G, winner: X, winner_mark: 1, moves: 5 }, 7),
    ].reverse();

    const state = rebuild(events);
    const game = state.games.get(G)!;
    assert.deepEqual(game.board, [1, 1, 1, 2, 2, 0, 0, 0, 0]);
    assert.equal(game.finished, true);
    assert.equal(game.winner, X);
    assert.equal(state.openGames.length, 0);
    assert.deepEqual(state.record, { created: 1, finished: 1, xWins: 1, oWins: 0, draws: 0 });
    assert.deepEqual(winningLine(game.board), [0, 1, 2]);
  });

  it('garde une partie créée sans adversaire dans le lobby', () => {
    const state = rebuild([ev('1', 'game_created_v1', { game: G, player_x: X, created_at: 5 }, 1)]);
    assert.deepEqual(state.openGames, [{ game: G, playerX: X, createdAt: 5, signature: 'sig-1' }]);
  });

  it('un événement d’arrivée retire la partie du lobby', () => {
    const state = rebuild([
      ev('1', 'game_created_v1', { game: G, player_x: X, created_at: 5 }, 1),
      ev('2', 'game_joined_v1', { game: G, player_o: O }, 2),
    ]);
    assert.deepEqual(state.openGames, []);
    assert.equal(state.games.get(G)!.playerO, O);
  });

  it('un payload nul ou inconnu ne casse pas le rejeu', () => {
    const state = emptyState();
    applyEvent(state, { ...ev('1', 'game_created_v1', {}, 1), payload: null });
    applyEvent(state, ev('2', 'something_else_v1', { game: G }, 2));
    assert.equal(state.games.size, 0);
  });

  it('ne rejoue pas un coup après la fin de partie', () => {
    const state = rebuild([
      ev('1', 'game_created_v1', { game: G, player_x: X, created_at: 1 }, 1),
      ev('2', 'game_joined_v1', { game: G, player_o: O }, 2),
      ev('3', 'game_finished_v1', { game: G, winner: X, winner_mark: 1, moves: 5 }, 3),
      ev('4', 'move_played_v1', { game: G, mark: 2, row: 2, col: 2, moves: 6 }, 4),
    ]);
    assert.equal(state.games.get(G)!.board[8], 0);
  });

  it('remplace l’objet du jeu à chaque événement (React compare les références)', () => {
    const state = rebuild([ev('1', 'game_created_v1', { game: G, player_x: X, created_at: 1 }, 1)]);
    const created = state.games.get(G);
    applyEvent(state, ev('2', 'game_joined_v1', { game: G, player_o: O }, 2));
    const joined = state.games.get(G);
    applyEvent(state, ev('3', 'move_played_v1', { game: G, mark: 1, row: 0, col: 0, moves: 1 }, 3));
    const moved = state.games.get(G);
    assert.notEqual(joined, created);
    assert.notEqual(moved, joined);
    assert.notEqual(moved!.board, joined!.board);
    assert.equal(joined!.board[0], 0, 'l’ancien instantané reste intact');
    assert.equal(moved!.board[0], 1);
  });

  it('ordonne les événements par slot puis logIndex', () => {
    const ordered = orderChronologically([
      { ...ev('b', 'x', {}, 5), logIndex: 2 },
      { ...ev('a', 'x', {}, 5), logIndex: 1 },
      ev('c', 'x', {}, 4),
    ]);
    assert.deepEqual(ordered.map((e) => e.id), ['c', 'a', 'b']);
  });
});
