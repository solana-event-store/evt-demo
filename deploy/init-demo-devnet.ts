import * as anchor from '@anchor-lang/core';
import { Program, web3 } from '@anchor-lang/core';
import { EvtStoreDemo } from '../target/types/evt_store_demo';

/**
 * Initialise le compte Lobby de la démo sur devnet. Idempotent : si le compte
 * existe, ne fait rien.
 */
async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.evtStoreDemo as Program<EvtStoreDemo>;

  const [lobby] = web3.PublicKey.findProgramAddressSync(
    [Buffer.from('lobby')],
    program.programId,
  );

  const existing = await provider.connection.getAccountInfo(lobby);
  if (existing) {
    const cache = await program.account.lobby.fetch(lobby);
    console.log(`lobby already initialised: ${lobby.toBase58()}`);
    console.log(`  games created: ${cache.gamesCreated.toString()}, open: ${cache.openGames.length}`);
    return;
  }

  const signature = await program.methods
    .initLobby()
    .accounts({ payer: provider.wallet.publicKey, lobby, systemProgram: web3.SystemProgram.programId } as never)
    .rpc();

  console.log(`init_lobby signature: ${signature}`);
  console.log(`lobby: ${lobby.toBase58()}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
