import * as anchor from '@anchor-lang/core';
import { Program, web3 } from '@anchor-lang/core';
import { EvtStoreDemo } from '../target/types/evt_store_demo';
import { expect } from 'chai';

/**
 * Tests de bout en bout du jeu, qui vérifient aussi le journal d'événements
 * écrit par evt-store-srv (CPI `event_store!`).
 */
describe('evt-store-demo', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.evtStoreDemo as Program<EvtStoreDemo>;
  const srv = anchor.workspace.evtStoreSrv;

  const evtStoreSrvId = new web3.PublicKey('Htor6YTegN8f8R6hzKmCc8mGzrWuEEMSGnzff574uypY');
  const [feesPda] = web3.PublicKey.findProgramAddressSync(
    [Buffer.from('fees')],
    evtStoreSrvId,
  );
  const [lobby] = web3.PublicKey.findProgramAddressSync(
    [Buffer.from('lobby')],
    program.programId,
  );

  // Procédure du déploiement : le PDA de frais d'evt-store-srv et le Lobby
  // de la démo sont initialisés une seule fois. `init` refuse un compte
  // existant, donc un second passage échoue : les deux sont tolérés ici.
  before(async () => {
    const [programData] = web3.PublicKey.findProgramAddressSync(
      [srv.programId.toBuffer()],
      new web3.PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
    );
    if (!(await provider.connection.getAccountInfo(feesPda))) {
      await srv.methods
        .initFees()
        .accounts({
          upgradeAuthority: provider.wallet.publicKey,
          programData,
          feesPda,
          systemProgram: web3.SystemProgram.programId,
        } as never)
        .rpc();
    }
    if (!(await provider.connection.getAccountInfo(lobby))) {
      await program.methods
        .initLobby()
        .accounts({ payer: provider.wallet.publicKey, lobby, systemProgram: web3.SystemProgram.programId } as never)
        .rpc();
    }
  });

  const accounts = () => ({
    myProgram: program.programId,
    evtStoreProgram: evtStoreSrvId,
    feesPda,
    systemProgram: web3.SystemProgram.programId,
    instructionSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
  });

  /**
   * Une partie créée mais jamais rejointe reste dans le lobby. Pour garder les
   * tests rejouables sur un même validator, chaque test référence sa propre
   * partie et laisse le lobby se remplir, sans dépendre d'un état vierge.
   */
  async function createGame(player: web3.Keypair) {
    const lobbyAccount = await program.account.lobby.fetch(lobby);
    const id = lobbyAccount.gamesCreated;
    const [game] = web3.PublicKey.findProgramAddressSync(
      [Buffer.from('game'), new anchor.BN(id).toArrayLike(Buffer, 'le', 8)],
      program.programId,
    );
    const signature = await program.methods
      .createGame()
      .accounts({ player: player.publicKey, lobby, game, ...accounts() } as never)
      .signers([player])
      .rpc();
    return { game, signature };
  }

  async function joinGame(player: web3.Keypair, game: web3.PublicKey) {
    return program.methods
      .joinGame()
      .accounts({ player: player.publicKey, lobby, game, ...accounts() } as never)
      .signers([player])
      .rpc();
  }

  async function playMove(player: web3.Keypair, game: web3.PublicKey, row: number, col: number) {
    return program.methods
      .playMove(row, col)
      .accounts({ player: player.publicKey, lobby, game, ...accounts() } as never)
      .signers([player])
      .rpc();
  }

  async function player(name: string): Promise<web3.Keypair> {
    const seed = Buffer.alloc(32);
    seed.write(name.padEnd(32, '\0'));
    const kp = web3.Keypair.fromSeed(seed);
    const balance = await provider.connection.getBalance(kp.publicKey);
    if (balance < 2 * web3.LAMPORTS_PER_SOL) {
      const sig = await provider.connection.requestAirdrop(kp.publicKey, 2 * web3.LAMPORTS_PER_SOL);
      await provider.connection.confirmTransaction(sig, 'confirmed');
    }
    return kp;
  }

  type Journal = { type: string; payload: Buffer };

  /** Lit les logs evt-store d'une transaction. */
  async function journal(signature: string): Promise<Journal[]> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const tx = await provider.connection.getTransaction(signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      });
      const lines = tx?.meta?.logMessages ?? [];
      const out: Journal[] = [];
      for (const line of lines) {
        if (!line.startsWith('Program data: ')) continue;
        const tokens = line.slice('Program data: '.length).trim().split(/\s+/);
        if (tokens.length !== 3) continue;
        const caller = Buffer.from(tokens[1], 'base64');
        if (caller.length !== 32 || !new web3.PublicKey(caller).equals(program.programId)) continue;
        const type = Buffer.from(tokens[0], 'base64').toString('utf8');
        if (!type.endsWith('_v1')) continue;
        out.push({ type, payload: Buffer.from(tokens[2], 'base64') });
      }
      if (out.length > 0) return out;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return [];
  }

  it('create_game ouvre une partie et émet game_created_v1', async () => {
    const x = await player('alice');
    const { game, signature } = await createGame(x);

    const state = await program.account.game.fetch(game);
    expect(state.playerX.toBase58()).to.equal(x.publicKey.toBase58());
    expect(state.status).to.deep.equal({ waiting: {} });
    expect(await provider.connection.getBalance(feesPda)).to.be.at.least(0);

    const entries = await journal(signature);
    expect(entries.length).to.equal(1);
    expect(entries[0].type).to.equal('game_created_v1');
    // Payload = 3 pubkeys/i64 de 32, 32 et 8 octets.
    expect(entries[0].payload.length).to.equal(32 + 32 + 8);
    expect(new web3.PublicKey(entries[0].payload.subarray(0, 32)).toBase58()).to.equal(game.toBase58());
  });

  it('join_game passe la partie en Playing et émet game_joined_v1', async () => {
    const x = await player('alice');
    const o = await player('bob');
    const { game } = await createGame(x);
    const signature = await joinGame(o, game);

    const state = await program.account.game.fetch(game);
    expect(state.status).to.deep.equal({ playing: {} });
    expect(state.playerO.toBase58()).to.equal(o.publicKey.toBase58());

    const entries = await journal(signature);
    expect(entries.map((e) => e.type)).to.deep.equal(['game_joined_v1']);
    expect(new web3.PublicKey(entries[0].payload.subarray(32, 64)).toBase58()).to.equal(o.publicKey.toBase58());
  });

  it('refuse de rejoindre sa propre partie', async () => {
    const x = await player('alice');
    const { game } = await createGame(x);
    let failed = false;
    try {
      await joinGame(x, game);
    } catch {
      failed = true;
    }
    expect(failed).to.equal(true);
  });

  it('joue une victoire de X et émet move_played_v1 + game_finished_v1', async () => {
    const x = await player('alice');
    const o = await player('bob');
    const { game } = await createGame(x);
    await joinGame(o, game);

    await playMove(x, game, 0, 0);
    await playMove(o, game, 1, 0);
    await playMove(x, game, 0, 1);
    const oTurn = await playMove(o, game, 1, 1);
    expect((await journal(oTurn)).map((e) => e.type)).to.deep.equal(['move_played_v1']);

    const last = await playMove(x, game, 0, 2);
    const entries = await journal(last);
    expect(entries.map((e) => e.type)).to.deep.equal(['move_played_v1', 'game_finished_v1']);

    // game_finished : game (32) + winner (32) + winner_mark (1) + moves (1).
    const finished = entries[1].payload;
    expect(new web3.PublicKey(finished.subarray(32, 64)).toBase58()).to.equal(x.publicKey.toBase58());
    expect(finished[64]).to.equal(1);

    const state = await program.account.game.fetch(game);
    expect(state.status).to.deep.equal({ won: {} });
    expect(state.winner).to.equal(1);

    const lobbyAccount = await program.account.lobby.fetch(lobby);
    expect(lobbyAccount.xWins.toNumber()).to.be.at.least(1);
  });

  it('refuse un coup hors tour, une case prise et une case hors grille', async () => {
    const x = await player('alice');
    const o = await player('bob');
    const { game } = await createGame(x);
    await joinGame(o, game);

    for (const attempt of [
      () => playMove(o, game, 0, 0), // pas son tour
      () => playMove(x, game, 3, 0), // hors grille
    ]) {
      let failed = false;
      try {
        await attempt();
      } catch {
        failed = true;
      }
      expect(failed).to.equal(true);
    }

    await playMove(x, game, 0, 0);
    let failed = false;
    try {
      await playMove(o, game, 0, 0); // case prise
    } catch {
      failed = true;
    }
    expect(failed).to.equal(true);
  });

  it('refuse un caller falsifié : evt-store-srv vérifie le programme réel', async () => {
    const payer = await player('alice');
    const feesBefore = await provider.connection.getBalance(feesPda);

    // relay_emit est appelé directement, puis relaie vers evt-store-srv avec
    // `caller_program` = un autre programme exécutable (le programme demo
    // lui-même serait vrai, on ment en désignant evt-store-srv).
    let error: unknown;
    try {
      await program.methods
        .relayEmit('game_created_v1')
        .accounts({
          payer: payer.publicKey,
          evtStoreProgram: evtStoreSrvId,
          myProgram: program.programId,
          spoofedCaller: evtStoreSrvId,
          feesPda,
          instructionSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
          systemProgram: web3.SystemProgram.programId,
        } as never)
        .signers([payer])
        .rpc();
    } catch (err) {
      error = err;
    }

    const message = String((error as { message?: string })?.message ?? error);
    expect(error).to.not.equal(undefined);
    expect(message).to.contain('InvalidCallerProgram');
    // Aucun frais n'est prélevé : la vérification précède le transfert.
    expect(await provider.connection.getBalance(feesPda)).to.equal(feesBefore);
  });

  it('le lobby ne garde que les parties en attente', async () => {
    const x = await player('alice');
    const o = await player('bob');
    const { game } = await createGame(x);

    let lobbyAccount = await program.account.lobby.fetch(lobby);
    expect(lobbyAccount.openGames.map((k: web3.PublicKey) => k.toBase58())).to.include(game.toBase58());

    await joinGame(o, game);
    lobbyAccount = await program.account.lobby.fetch(lobby);
    expect(lobbyAccount.openGames.map((k: web3.PublicKey) => k.toBase58())).to.not.include(game.toBase58());
  });
});
