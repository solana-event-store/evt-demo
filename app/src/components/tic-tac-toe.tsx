'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchEvents } from '../lib/api';
import { CONFIG, explorerUrl, missingConfig } from '../lib/config';
import { applyEvent, orderChronologically, rebuild } from '../lib/journal';
import type { ApiEvent, GameState, JournalState, OpenGame } from '../lib/journal';
import { PublicKey } from '@solana/web3.js';
import {
  createGameIx,
  fetchLobbyCache,
  initLobbyIx,
  joinGameIx,
  playMoveIx,
  sendInstruction,
} from '../lib/solana';
import { connectWallet, useDetectProviders } from '../lib/wallet';
import type { InjectedProvider, RawProvider } from '../lib/wallet';
import { Board } from './board';
import { EventFeed } from './event-feed';

const POLL_MS = 2_000;
/** Nombre d'événements affichés dans le flux (les plus récents). */
const FEED_LIMIT = 10;
/**
 * Plafond mémoire. Le panneau n'en montre que 10, mais la liste garde une
 * marge : le rejeu du journal reste correct et la mémoire ne grandit pas
 * indéfiniment dans un onglet resté ouvert.
 */
const EVENTS_BUFFER = 500;

export function TicTacToe() {
  const { providers, ready } = useDetectProviders();
  const [mounted, setMounted] = useState(false);
  const [wallet, setWallet] = useState<InjectedProvider | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  const [journal, setJournal] = useState<JournalState | null>(null);
  const [events, setEvents] = useState<ApiEvent[]>([]);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [lastSignature, setLastSignature] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Vérité on-chain : les seules parties encore rejoignables. Le journal peut
  // être en retard (webhook, polling) et proposer des parties déjà prises.
  const [joinableGames, setJoinableGames] = useState<Set<string> | null>(null);

  const knownIds = useRef(new Set<string>());

  // Portail d'hydratation à un coup : la config vient de `process.env`
  // remplacé au build, et `ready` dépend de `window` (invisible au SSR).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot hydration gate
    setMounted(true);
  }, []);

  const mergeEvents = useCallback((incoming: ApiEvent[]) => {
    const fresh = incoming.filter((event) => !knownIds.current.has(event.id));
    if (fresh.length === 0) return;
    fresh.forEach((event) => knownIds.current.add(event.id));
    setEvents((previous) => {
      const next = [...fresh, ...previous];
      return next.length > EVENTS_BUFFER ? next.slice(0, EVENTS_BUFFER) : next;
    });
    setJournal((previous) => {
      const base = previous ?? rebuild([]);
      for (const event of orderChronologically(fresh)) {
        applyEvent(base, event);
      }
      return base;
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const incoming = await fetchEvents();
      mergeEvents(incoming);
      setFeedError(null);
    } catch (error) {
      setFeedError((error as Error).message);
    }
    // Le cache on-chain décide quelles parties sont réellement en attente.
    try {
      const cache = await fetchLobbyCache();
      setJoinableGames(cache ? new Set(cache.openGames) : null);
    } catch {
      // Sans le cache, on retombe sur le journal ; le programme refusera une
      // partie prise, et le message l'expliquera.
      setJoinableGames(null);
    }
  }, [mergeEvents]);

  // Polling. `mergeEvents` est idempotent : poller toutes les 2 s ne duplique
  // rien. Le premier tick part du timer, pas du corps de l'effet, pour ne pas
  // déclencher de rendu en cascade (règle react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!mounted || missingConfig().length > 0) return;
    const first = setTimeout(() => void refresh(), 0);
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [mounted, refresh]);

  async function connect(provider: RawProvider) {
    setWalletError(null);
    try {
      const connected = await connectWallet(provider);
      setWallet(connected);
    } catch (error) {
      setWalletError((error as Error).message);
    }
  }

  async function run(label: string, task: () => Promise<string | void>) {
    setBusy(label);
    setActionError(null);
    try {
      const signature = await task();
      if (typeof signature === 'string') setLastSignature(signature);
      await refresh();
    } catch (error) {
      setActionError(humanError(error));
    } finally {
      setBusy(null);
    }
  }

  function createGame() {
    if (!wallet) return;
    void run('create', async () => {
      // Le lobby doit exister : `create_game` échoue sur un compte absent. La
      // création est sans effet s'il existe déjà.
      let cache = await fetchLobbyCache();
      if (!cache) {
        await sendInstruction(wallet, initLobbyIx(pubkey(wallet.publicKey)));
        cache = await fetchLobbyCache();
      }
      // L'id de la partie vient du compteur on-chain, jamais du journal : le
      // journal peut être en retard sur la blockchain (webhook, polling).
      if (!cache) {
        throw new Error('The lobby account is missing on chain.');
      }
      return sendInstruction(wallet, createGameIx(pubkeyOf(wallet), cache.gamesCreated));
    });
  }

  function joinGame(open: OpenGame) {
    if (!wallet) return;
    void run('join', async () => {
      // Dernier contrôle avant d'engager une transaction : la partie est-elle
      // encore en attente ? Une liste périmée produisait « GameNotWaiting ».
      const cache = await fetchLobbyCache();
      if (cache && !cache.openGames.includes(open.game)) {
        setJoinableGames(new Set(cache.openGames));
        throw new Error('This game was taken while you were looking at it. Pick another one.');
      }
      return sendInstruction(wallet, joinGameIx(pubkeyOf(wallet), pubkey(open.game)));
    });
  }

  function play(row: number, col: number) {
    if (!wallet || !activeGame) return;
    void run('play', () =>
      sendInstruction(wallet, playMoveIx(pubkeyOf(wallet), pubkey(activeGame.game), row, col)),
    );
  }

  const myPubkey = wallet?.publicKey ?? null;
  const activeGame = journal && myPubkey ? findMyGame(journal, myPubkey) : null;
  // Croise le journal avec le cache on-chain : seules les parties encore
  // ouvertes on-chain sont proposées. Sans cache, on affiche le journal.
  const openGames = (journal?.openGames ?? []).filter(
    (open) => joinableGames === null || joinableGames.has(open.game),
  );

  // Une partie sans adversaire n'est pas jouable : le programme la refuse.
  const playable =
    !!activeGame &&
    !activeGame.finished &&
    activeGame.playerO !== null &&
    (activeGame.playerX === myPubkey ? currentTurn(activeGame) === 'X' : currentTurn(activeGame) === 'O');

  const missing = mounted ? missingConfig() : [];

  return (
    <main className="mx-auto grid max-w-6xl gap-6 px-6 py-10 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div>
        <header className="mb-8">
          <div className="flex items-start justify-between gap-4">
            <p className="eyebrow">evt-store demo</p>
            <a
              href="https://github.com/solTrust/evt-demo"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-md border border-line-bright px-2.5 py-1.5 text-xs font-semibold text-ink-dim transition hover:border-cyan/60 hover:text-cyan"
              aria-label="Source code on GitHub"
              title="Source code on GitHub"
            >
              <GitHubMark className="h-4 w-4" />
              Source
            </a>
          </div>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">Tic-tac-toe, two humans</h1>
          <p className="mt-2 max-w-xl text-sm text-ink-soft">
            Two wallets, two browsers. Every move is an on-chain event; the board and the record
            below are rebuilt from the evt-store event feed, not read from the game account.
          </p>
        </header>

        {missing.length > 0 && (
          <Banner tone="warn">
            Missing configuration: <code>{missing.join(', ')}</code>. Copy <code>.env.example</code> to{' '}
            <code>.env.local</code> and run <code>pnpm setup</code>.
          </Banner>
        )}

        {/* ------------------------------------------------------- connect */}
        {!wallet ? (
          <section className="panel-glow p-6">
            <h2 className="text-lg font-semibold">Connect a wallet</h2>
            <p className="mt-1 text-sm text-ink-soft">
              Use Phantom or Solflare on {CONFIG.cluster}. You will sign a message first; no funds move.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {ready && providers.length === 0 && (
                <span className="text-sm text-ink-dim">
                  No wallet detected. Install Phantom or Solflare, then reload.
                </span>
              )}
              {providers.map((entry) => (
                <button
                  key={entry.name}
                  type="button"
                  className="btn-primary"
                  onClick={() => void connect(entry.provider)}
                >
                  {entry.name}
                </button>
              ))}
            </div>
            {walletError && <p className="mt-3 text-sm text-rose">{walletError}</p>}
          </section>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="chip-ok">
                <span className="h-1.5 w-1.5 rounded-full bg-mint" /> {shortKey(myPubkey!)}
              </span>
              <div className="flex gap-2">
                <a
                  className="btn-ghost"
                  href={explorerUrl('address', myPubkey!)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Explorer
                </a>
                <button type="button" className="btn-ghost" onClick={() => setWallet(null)}>
                  Disconnect
                </button>
              </div>
            </div>

            {actionError && <Banner tone="danger">{actionError}</Banner>}

            {activeGame ? (
              <GamePanel
                game={activeGame}
                myPubkey={myPubkey!}
                playable={playable}
                busy={busy}
                onPlay={play}
                onCreate={createGame}
                canCreate={missing.length === 0}
              />
            ) : (
              <section className="panel-glow p-6">
                <h2 className="text-lg font-semibold">Start or join a game</h2>
                <p className="mt-1 text-sm text-ink-soft">
                  Create a game and wait for a second wallet, or join one that is already waiting.
                </p>
                <button
                  type="button"
                  className="btn-primary mt-4"
                  disabled={busy !== null || missing.length > 0}
                  onClick={createGame}
                >
                  {busy === 'create' ? 'Creating…' : 'Create game'}
                </button>

                <h3 className="mt-8 text-sm font-semibold text-ink">Waiting for a player</h3>
                {openGames.length === 0 ? (
                  <p className="mt-2 text-sm text-ink-dim">
                    No open game. Create one, or open this page in another browser with another
                    wallet.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {openGames.map((open) => {
                      const mine = open.playerX === myPubkey;
                      return (
                        <li
                          key={open.game}
                          className="flex items-center justify-between gap-3 rounded-md border border-line bg-abyss/60 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-xs text-ink">
                              {shortKey(open.game)} <span className="text-ink-dim">· X</span>{' '}
                              <span className="text-cyan">{shortKey(open.playerX)}</span>
                            </p>
                          </div>
                          {mine ? (
                            <span className="chip-warn">Your game · waiting</span>
                          ) : (
                            <button
                              type="button"
                              className="btn-ghost"
                              disabled={busy !== null || missing.length > 0}
                              onClick={() => joinGame(open)}
                            >
                              {busy === 'join' ? 'Joining…' : 'Join'}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </div>
        )}
      </div>

      <aside className="panel flex max-h-[80vh] flex-col p-4">
        <EventFeed events={events.slice(0, FEED_LIMIT)} highlight={lastSignature} />
        {feedError && <p className="mt-3 text-xs text-rose">Feed error: {feedError}</p>}
      </aside>
    </main>
  );
}

function GamePanel({
  game,
  myPubkey,
  playable,
  busy,
  onPlay,
  onCreate,
  canCreate,
}: {
  game: GameState;
  myPubkey: string;
  playable: boolean;
  busy: string | null;
  onPlay: (row: number, col: number) => void;
  onCreate: () => void;
  canCreate: boolean;
}) {
  const myMark = game.playerX === myPubkey ? 'X' : 'O';
  const outcome = game.finished
    ? game.winnerMark === 0
      ? 'Draw'
      : game.winnerMark === 1
        ? game.winner === myPubkey
          ? 'You win'
          : 'X wins'
        : game.winner === myPubkey
          ? 'You win'
          : 'O wins'
    : null;

  return (
    <section className="panel-glow p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <span className="chip-muted">
            You play <span className={myMark === 'X' ? 'text-cyan' : 'text-violet'}>{myMark}</span>
          </span>
          <span className="chip-muted">game {shortKey(game.game)}</span>
        </div>
        {outcome ? (
          <span className="chip-ok">{outcome}</span>
        ) : game.playerO === null ? (
          <span className="chip-warn">Waiting for a player</span>
        ) : (
          <span className="chip-warn">{playable ? 'Your turn' : 'Opponent’s turn'}</span>
        )}
      </div>

      <div className="mt-5 max-w-sm">
        <Board game={game} playable={playable} busy={busy !== null} onPlay={onPlay} />
      </div>

      {busy === 'play' && <p className="mt-3 text-xs text-ink-dim">Sending the move…</p>}
      {game.finished && (
        <button
          type="button"
          className="btn-primary mt-5"
          disabled={busy !== null || !canCreate}
          onClick={onCreate}
        >
          {busy === 'create' ? 'Creating…' : 'New game'}
        </button>
      )}
      {!game.finished && game.playerO !== null && !playable && (
        <p className="mt-3 text-xs text-ink-dim">
          Opponent’s turn. The board updates when their event lands in the feed.
        </p>
      )}
      {!game.finished && game.playerO === null && (
        <p className="mt-3 text-xs text-ink-dim">
          Open this page in another browser with a second wallet to join this game.
        </p>
      )}
    </section>
  );
}

/** Un compte `0` signifie « pas de gagnant » côté programme. */
function currentTurn(game: GameState): 'X' | 'O' {
  if (game.finished) return 'X';
  const moves = game.moves;
  return moves % 2 === 0 ? 'X' : 'O';
}

function findMyGame(journal: JournalState, pubkey: string): GameState | null {
  // Une partie terminée doit céder la place à la suivante : sinon un joueur qui
  // rejoue retomberait toujours sur son ancienne partie. Le Map suit l'ordre
  // d'insertion, donc le rejeu chronologique : le dernier est le plus récent.
  let active: GameState | null = null;
  for (const game of journal.games.values()) {
    if (game.playerX !== pubkey && game.playerO !== pubkey) continue;
    if (!game.finished) active = game;
  }
  return active;
}

function pubkeyOf(wallet: InjectedProvider) {
  return pubkey(wallet.publicKey);
}

function pubkey(value: string): PublicKey {
  return new PublicKey(value);
}

function shortKey(value: string): string {
  return value.length > 10 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

function humanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/user rejected|User rejected/i.test(message)) return 'The signature was rejected in the wallet.';
  if (/insufficient/i.test(message)) return 'Not enough SOL on this wallet for fees and rent.';
  if (/already in use/i.test(message)) return 'This game already exists. Refresh and try again.';
  if (/GameNotWaiting|not waiting for a player/i.test(message)) {
    return 'This game was taken while you were looking at it. Pick another one.';
  }
  if (/GameOver|already over/i.test(message)) return 'This game is already over.';
  return message;
}

/** Logo GitHub monochrome, à la couleur du texte. */
function GitHubMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function Banner({ tone, children }: { tone: 'warn' | 'danger'; children: React.ReactNode }) {
  const classes =
    tone === 'warn'
      ? 'border-amber/40 bg-amber/10 text-amber'
      : 'border-rose/40 bg-rose/10 text-rose';
  return <div className={`rounded-md border px-4 py-3 text-sm ${classes}`}>{children}</div>;
}
