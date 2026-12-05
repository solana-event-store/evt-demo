import * as anchor from '@anchor-lang/core';
import { Program, web3 } from '@anchor-lang/core';
import { EvtStoreDemo } from '../target/types/evt_store_demo';

/**
 * Vide le vivier de parties ouvertes de la démo.
 *
 * Chaque partie encore `Waiting` est rejointe par un wallet jetable : elle
 * passe en `Playing` et quitte `Lobby.open_games`. Sert à nettoyer le bruit
 * de test avant une démonstration. À n'utiliser qu'en devnet.
 */
async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.evtStoreDemo as Program<EvtStoreDemo>;
  const srv = anchor.workspace.evtStoreSrv;

  const [lobby] = web3.PublicKey.findProgramAddressSync([Buffer.from('lobby')], program.programId);
  const [feesPda] = web3.PublicKey.findProgramAddressSync([Buffer.from('fees')], srv.programId);
  const wallet = (provider.wallet as anchor.Wallet).payer as web3.Keypair;

  const state = await program.account.lobby.fetch(lobby);
  const open = state.openGames.map((key: web3.PublicKey) => key.toBase58());
  console.log(`open games before: ${open.length}`);
  if (open.length === 0) return;

  const accounts = {
    lobby,
    myProgram: program.programId,
    evtStoreProgram: srv.programId,
    feesPda,
    systemProgram: web3.SystemProgram.programId,
  };

  // Un seul wallet d'appoint pour toutes les jointures (chacune coûte des frais).
  const filler = web3.Keypair.generate();
  // Le faucet devnet est fermé : on finance depuis le wallet principal.
  const transfer = new web3.Transaction().add(
    web3.SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey: filler.publicKey,
      lamports: 0.2 * web3.LAMPORTS_PER_SOL,
    }),
  );
  await web3.sendAndConfirmTransaction(provider.connection, transfer, [wallet]);

  let joined = 0;
  for (const address of open) {
    const game = new web3.PublicKey(address);
    const account = await program.account.game.fetch(game);
    if (!('waiting' in account.status)) {
      console.log(`skip ${address}: not waiting`);
      continue;
    }
    // On ne peut pas rejoindre sa propre partie ; le filler est un compte neuf,
    // il peut donc rejoindre toutes celles créées par le wallet principal.
    if (account.playerX.equals(filler.publicKey)) {
      console.log(`skip ${address}: created by the filler`);
      continue;
    }
    try {
      await program.methods
        .joinGame()
        .accounts({ player: filler.publicKey, game, ...accounts } as never)
        .signers([filler])
        .rpc();
      joined++;
    } catch (error) {
      console.log(`failed ${address}: ${(error as Error).message.slice(0, 80)}`);
    }
  }

  const after = await program.account.lobby.fetch(lobby);
  console.log(`joined ${joined}; open games after: ${after.openGames.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
