# evt-store demo — tic-tac-toe

A two-player tic-tac-toe on **devnet**, built to show what `evt-store` buys you:
the game lives on chain, every move emits an event through `evt-store-srv`, and
the UI rebuilds the board, the lobby and the score **from the event feed** rather
than reading the game account.

Two humans, two wallets, two browsers. Open it alone to see an empty lobby.

## What the demo shows

1. **Events are the source of truth.** `src/lib/journal.ts` replays
   `game_created_v1`, `game_joined_v1`, `move_played_v1` and
   `game_finished_v1` into the board and the win/loss record. The on-chain
   `Lobby` account is only a cache: it gives the next game id and lets the page
   list open games without waiting for the feed.
2. **Emitting is three accounts and one macro call.** In the program:

   ```rust
   event_store!(
       emit_context(/* evt_store_program, payer, fees_pda, system_program, my_program */),
       "move_played_v1",
       MovePlayed { game, player, mark, row, col, moves, turn_x }
   )?;
   ```

   The fee account and the program are appended to the instruction's account
   list; nothing else changes.
3. **Decoded payloads, no plumbing.** The hub decodes the base64 log against the
   IDL and serves plain JSON on `GET /events`.

## Layout

```
evt-store-demo/
├── programs/evt-store-demo/    # game: create_game, join_game, play_move
├── programs/evt-store-srv/     # copy of evt-store-srv (CPI target)
├── tests/tic-tac-toe.ts        # rules + event journal, on a local validator
└── app/                        # Next.js UI + setup script
```

## Run it locally (validator)

```bash
# 1. Programs
solana-test-validator -r &
anchor build
solana program deploy target/deploy/evt_store_srv.so  --url localhost
solana program deploy target/deploy/evt_store_demo.so --url localhost

# 2. Hub (Postgres, API) — see evt-store-hub/README.md
cd ../evt-store-hub && docker-compose up -d db && pnpm --filter @evt-store/api dev

# 3. Register the demo (program + the four event ids)
cd ../evt-store-demo/app
cp .env.example .env.local        # then set EVT_STORE_JWT or NEXT_PUBLIC_EVT_STORE_API_KEY
pnpm install
pnpm setup:hub

# 4. UI
pnpm dev                          # http://localhost:3000
```

`pnpm setup:hub` needs a credential that owns the program: either an existing
`esk_…` key or the JWT from signing in on the hub. It writes the created key
into `.env.local` and declares the four `event_id`s.

Events reach the hub through `POST /ingest/helius/<secret>`. On a local
validator there is no Helius: `tests/push-demo.ts` plays a full game and pushes
each transaction to that endpoint, which is exactly what a webhook delivers.

```bash
EVT_STORE_INGEST_SECRET=<HELIUS_INGEST_SECRET> \
  yarn run ts-mocha -p ./tsconfig.json -t 1000000 "tests/push-demo.ts"
```

## Run it on devnet

1. Deploy both programs to devnet and run `init_fees` **once** with the upgrade
   authority of `evt-store-srv` (`init` refuses a second call).
2. Create a Helius raw webhook (`rawDevnet`) on the demo program id, pointing at
   `https://<your-api>/ingest/helius/<HELIUS_INGEST_SECRET>`.
3. Set `NEXT_PUBLIC_SOLANA_CLUSTER=devnet`,
   `NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com`, and the deployed
   program ids in `app/.env.local`.
4. `pnpm setup:hub` again, against the deployed API.

## Tests

```bash
# On chain (rules + emitted events)
solana-test-validator -r &
anchor build && solana program deploy target/deploy/evt_store_srv.so --url localhost
solana program deploy target/deploy/evt_store_demo.so --url localhost
anchor test

# UI: the event replay, in pure TypeScript
cd app && pnpm test
```

The on-chain suite covers: creation, join, a X win with `game_finished_v1`, the
refusals (own game, out of turn, taken cell, out of the board) and the lobby
cache keeping only open games.

## Design notes

- **Board state is never read from the `Game` account.** That is the point of
  the demo: if the feed is right, the UI is right.
- **The lobby is a bounded cache.** `open_games` holds the 32 most recent
  waiting games; a game that is never joined eventually drops out of the list
  but still exists on chain. The event journal keeps the full history.
- **Failed transactions are not stored.** `evt-store-hub` drops transactions
  with `meta.err`, so a move rejected by the program never appears in the feed.
- **Demo scope.** No bot, no ranking persistence beyond the lobby counters, no
  reconnection logic. It is a showcase, not a product.
