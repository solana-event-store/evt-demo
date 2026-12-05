import * as anchor from '@anchor-lang/core';
import { Program, web3 } from '@anchor-lang/core';
import { EvtStoreDemo } from '../target/types/evt_store_demo';

/**
 * Vérification de bout en bout sur devnet et sur l'API publique :
 * crée une partie, puis pousse la transaction au webhook (rôle de Hélius).
 */
const API = process.env.EVT_STORE_API ?? 'https://evt-store.net/api';
const SECRET = process.env.EVT_STORE_INGEST_SECRET;
const AUTH_HEADER = process.env.EVT_STORE_AUTH_HEADER;

async function ingest(provider: anchor.AnchorProvider, signature: string) {
  // Devnet peut répondre null quelques instants après la confirmation.
  let tx = null;
  for (let attempt = 0; attempt < 20 && !tx?.meta; attempt++) {
    tx = await provider.connection.getTransaction(signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!tx?.meta) throw new Error(`no meta for ${signature}`);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (AUTH_HEADER) headers.Authorization = AUTH_HEADER;
  const response = await fetch(`${API}/ingest/helius/${SECRET}`, {
    method: 'POST',
    headers,
    body: JSON.stringify([
      { signature, slot: tx.slot, blockTime: tx.blockTime, meta: { err: tx.meta.err, logMessages: tx.meta.logMessages } },
    ]),
  });
  console.log(`ingest ${signature.slice(0, 8)}… -> ${response.status}`);
  if (!response.ok) throw new Error(`ingest failed: ${response.status}`);
}

async function main() {
  if (!SECRET) throw new Error('EVT_STORE_INGEST_SECRET is required');

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.evtStoreDemo as Program<EvtStoreDemo>;
  const srv = anchor.workspace.evtStoreSrv;

  const [lobby] = web3.PublicKey.findProgramAddressSync([Buffer.from('lobby')], program.programId);
  const [feesPda] = web3.PublicKey.findProgramAddressSync([Buffer.from('fees')], srv.programId);

  const wallet = (provider.wallet as anchor.Wallet).payer as web3.Keypair;
  const state = await program.account.lobby.fetch(lobby);
  const [game] = web3.PublicKey.findProgramAddressSync(
    [Buffer.from('game'), new anchor.BN(state.gamesCreated).toArrayLike(Buffer, 'le', 8)],
    program.programId,
  );

  const accounts = {
    myProgram: program.programId,
    evtStoreProgram: srv.programId,
    feesPda,
    systemProgram: web3.SystemProgram.programId,
  };

  const signature = await program.methods
    .createGame()
    .accounts({ player: wallet.publicKey, lobby, game, ...accounts } as never)
    .rpc();

  console.log(`game created: ${game.toBase58()}`);
  await ingest(provider, signature);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
