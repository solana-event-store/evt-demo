import * as anchor from '@coral-xyz/anchor';
import { Program, web3 } from '@coral-xyz/anchor';
import { EvtStoreDemo } from '../target/types/evt_store_demo';

/**
 * Joue une partie complète sur le validator local et pousse les transactions
 * au webhook d'ingestion, pour vérifier que le front reconstruit l'état depuis
 * evt-store. Outil de vérification manuelle, pas un test.
 */
const API = process.env.EVT_STORE_API ?? 'http://localhost:3101';
const SECRET = process.env.EVT_STORE_INGEST_SECRET ?? 'dev-secret-0123456789-0123456789-abcd';

async function ingest(provider: anchor.AnchorProvider, signature: string) {
  const tx = await provider.connection.getTransaction(signature, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  });
  const response = await fetch(`${API}/ingest/helius/${SECRET}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([
      {
        signature,
        slot: tx!.slot,
        blockTime: tx!.blockTime,
        meta: { err: tx!.meta!.err, logMessages: tx!.meta!.logMessages },
      },
    ]),
  });
  if (!response.ok) throw new Error(`ingest ${response.status}`);
  await response.json();
}

describe('push demo events', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.evtStoreDemo as Program<EvtStoreDemo>;
  const srv = anchor.workspace.evtStoreSrv;
  const [feesPda] = web3.PublicKey.findProgramAddressSync([Buffer.from('fees')], srv.programId);
  const [lobby] = web3.PublicKey.findProgramAddressSync([Buffer.from('lobby')], program.programId);

  it('joue une partie et l’envoie au webhook', async () => {
    if (!(await provider.connection.getAccountInfo(lobby))) {
      await program.methods
        .initLobby()
        .accounts({ payer: provider.wallet.publicKey, lobby, systemProgram: web3.SystemProgram.programId } as never)
        .rpc();
    }
    const x = web3.Keypair.generate();
    const o = web3.Keypair.generate();
    for (const kp of [x, o]) {
      const sig = await provider.connection.requestAirdrop(kp.publicKey, 2 * web3.LAMPORTS_PER_SOL);
      await provider.connection.confirmTransaction(sig, 'confirmed');
    }
    const accounts = {
      myProgram: program.programId,
      evtStoreProgram: srv.programId,
      feesPda,
      systemProgram: web3.SystemProgram.programId,
    };
    const state = await program.account.lobby.fetch(lobby);
    const id = state.gamesCreated;
    const [game] = web3.PublicKey.findProgramAddressSync(
      [Buffer.from('game'), new anchor.BN(id).toArrayLike(Buffer, 'le', 8)],
      program.programId,
    );

    const signatures = [
      await program.methods.createGame().accounts({ player: x.publicKey, lobby, game, ...accounts } as never).signers([x]).rpc(),
      await program.methods.joinGame().accounts({ player: o.publicKey, lobby, game, ...accounts } as never).signers([o]).rpc(),
    ];
    for (const [kp, row, col] of [
      [x, 0, 0], [o, 1, 0], [x, 0, 1], [o, 1, 1], [x, 0, 2],
    ] as [web3.Keypair, number, number][]) {
      signatures.push(
        await program.methods.playMove(row, col).accounts({ player: kp.publicKey, lobby, game, ...accounts } as never).signers([kp]).rpc(),
      );
    }
    for (const signature of signatures) await ingest(provider, signature);
    console.log(`pushed ${signatures.length} transactions for game ${game.toBase58()}`);
  });
});
