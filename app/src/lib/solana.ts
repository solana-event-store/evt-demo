'use client';

import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Signer,
} from '@solana/web3.js';
import { CONFIG } from './config';
import { ACCOUNT, IX } from './program';

// `Uint8Array` partout : `Buffer` n'est pas garanti complet dans un navigateur.
const encoder = new TextEncoder();
const FEES_SEED = encoder.encode('fees');
const LOBBY_SEED = encoder.encode('lobby');
const GAME_SEED = encoder.encode('game');

// Les adresses sont calculées à l'appel : `new PublicKey("")` lèverait au
// chargement du module, y compris pendant le build sans `.env`.
function programId(): PublicKey {
  return new PublicKey(CONFIG.programId);
}

function evtStoreProgramId(): PublicKey {
  return new PublicKey(CONFIG.evtStoreProgramId);
}

/** PDA de frais partagé d'evt-store-srv. */
export function feesPda(): PublicKey {
  return PublicKey.findProgramAddressSync([FEES_SEED], evtStoreProgramId())[0];
}

/** Lobby de la démo. */
export function lobbyPda(): PublicKey {
  return PublicKey.findProgramAddressSync([LOBBY_SEED], programId())[0];
}

export function gamePda(id: bigint): PublicKey {
  // `Uint8Array` + `DataView` : fiable dans le navigateur, où `Buffer` n'a pas
  // toujours toutes ses méthodes.
  const seed = new Uint8Array(8);
  new DataView(seed.buffer).setBigUint64(0, id, true);
  return PublicKey.findProgramAddressSync([GAME_SEED, seed], programId())[0];
}

export function connection(): Connection {
  return new Connection(CONFIG.rpcUrl, 'confirmed');
}

/** Le wallet injecté, tel que `lib/wallet.ts` le normalise. */
export interface WalletTransactionSigner {
  publicKey: string;
  signTransaction?: (transaction: Transaction) => Promise<Transaction>;
  signAllTransactions?: (transactions: Transaction[]) => Promise<Transaction[]>;
}

/**
 * Envoie une instruction signée par le wallet.
 *
 * `signTransaction` est lu sur le provider brut passé par le wallet ; la démo
 * ne signe qu'une transaction à la fois.
 */
export async function sendInstruction(
  wallet: WalletTransactionSigner,
  instruction: TransactionInstruction,
  extraSigners: Signer[] = [],
): Promise<string> {
  const conn = connection();
  const payer = new PublicKey(wallet.publicKey);
  const transaction = new Transaction().add(instruction);
  transaction.feePayer = payer;

  const latest = await conn.getLatestBlockhash('confirmed');
  transaction.recentBlockhash = latest.blockhash;
  if (extraSigners.length > 0) {
    transaction.partialSign(...extraSigners);
  }

  if (!wallet.signTransaction) {
    throw new Error('This wallet cannot sign transactions');
  }
  const signed = await wallet.signTransaction(transaction);
  const signature = await conn.sendRawTransaction(signed.serialize(), {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
  });
  await conn.confirmTransaction({ signature, ...latest }, 'confirmed');
  return signature;
}

/** `web3.js` déclare `data: Buffer` : on reste compatible de type sans exiger
 * les méthodes `Buffer` à l'exécution. */
function toBuffer(bytes: ArrayLike<number>): Buffer {
  return Uint8Array.from(bytes) as unknown as Buffer;
}

function defaultAccounts(payer: PublicKey): PublicKey[] {
  return [payer, lobbyPda(), programSelf(), evtStoreProgramId(), feesPda(), SystemProgram.programId];
}

/** Le programme lui-même, en tant que `caller_program`. */
function programSelf(): PublicKey {
  return programId();
}

export function initLobbyIx(payer: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: programId(),
    data: toBuffer(IX.initLobby),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: lobbyPda(), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
}

export function createGameIx(payer: PublicKey, id: bigint): TransactionInstruction {
  const keys = defaultAccounts(payer);
  const [player, lobby, self, evtStore, fees, system] = keys;
  const data = toBuffer(IX.createGame);

  return new TransactionInstruction({
    programId: programId(),
    data,
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: gamePda(id), isSigner: false, isWritable: true },
      { pubkey: self, isSigner: false, isWritable: false },
      { pubkey: evtStore, isSigner: false, isWritable: false },
      { pubkey: fees, isSigner: false, isWritable: true },
      { pubkey: system, isSigner: false, isWritable: false },
    ],
  });
}

export function joinGameIx(payer: PublicKey, game: PublicKey): TransactionInstruction {
  const keys = defaultAccounts(payer);
  const [player, lobby, self, evtStore, fees, system] = keys;

  return new TransactionInstruction({
    programId: programId(),
    data: toBuffer(IX.joinGame),
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: self, isSigner: false, isWritable: false },
      { pubkey: evtStore, isSigner: false, isWritable: false },
      { pubkey: fees, isSigner: false, isWritable: true },
      { pubkey: system, isSigner: false, isWritable: false },
    ],
  });
}

export function playMoveIx(payer: PublicKey, game: PublicKey, row: number, col: number): TransactionInstruction {
  const keys = defaultAccounts(payer);
  const [player, lobby, self, evtStore, fees, system] = keys;

  return new TransactionInstruction({
    programId: programId(),
    data: toBuffer([...IX.playMove, row, col]),
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: self, isSigner: false, isWritable: false },
      { pubkey: evtStore, isSigner: false, isWritable: false },
      { pubkey: fees, isSigner: false, isWritable: true },
      { pubkey: system, isSigner: false, isWritable: false },
    ],
  });
}

/** Lecture du cache `Lobby` on-chain : compteur de parties et vivier. */
export interface LobbyCache {
  gamesCreated: bigint;
  openGames: string[];
}

export async function fetchLobbyCache(): Promise<LobbyCache | null> {
  const conn = connection();
  const info = await conn.getAccountInfo(lobbyPda());
  if (!info) return null;

  const data = info.data;
  const discriminator = data.subarray(0, 8);
  if (ACCOUNT.lobby.some((byte, index) => discriminator[index] !== byte)) {
    throw new Error('Lobby account has an unexpected discriminator');
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 8;
  const gamesCreated = view.getBigUint64(offset, true);
  // Cinq compteurs u64 au total : `games_created` puis `games_finished`,
  // `x_wins`, `o_wins`, `draws`.
  offset += 8 * 5;
  const length = view.getUint32(offset, true);
  offset += 4;

  const openGames: string[] = [];
  for (let i = 0; i < length; i++) {
    openGames.push(new PublicKey(data.subarray(offset, offset + 32)).toBase58());
    offset += 32;
  }

  return { gamesCreated, openGames };
}
