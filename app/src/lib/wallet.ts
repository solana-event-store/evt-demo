'use client';

import bs58 from 'bs58';
import type { Transaction } from '@solana/web3.js';
import { useCallback, useEffect, useState } from 'react';

/** Surface minimale dont on a besoin : une clé publique et un signataire. */
export interface InjectedProvider {
  name: string;
  publicKey: string;
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
  /** Signature d'une transaction (démo tic-tac-toe). */
  signTransaction: (transaction: Transaction) => Promise<Transaction>;
  on?: (event: 'disconnect' | 'accountChanged', handler: () => void) => void;
}

interface RawProvider {
  isPhantom?: boolean;
  isBackpack?: boolean;
  isSolflare?: boolean;
  publicKey?: { toString(): string } | null;
  connect: (options?: { onlyIfTrusted?: boolean }) => Promise<{
    publicKey?: { toString(): string };
  }>;
  signMessage?: (message: Uint8Array, encoding?: 'utf8') => Promise<unknown>;
  // Certains providers exigent un callback ; Phantom/Solflare acceptent aussi
  // un no-op. On passe les deux.
  signTransaction?: (
    transaction: Transaction,
    callback?: (transaction: Transaction) => void,
  ) => Promise<Transaction>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  off?: (event: string, handler: (...args: unknown[]) => void) => void;
}

export class WalletError extends Error {
  constructor(
    readonly code: 'noWallet' | 'rejected' | 'failed',
    message?: string,
    /** Le message d'origine, affiché pour aider l'utilisateur. */
    readonly detail?: string,
  ) {
    super(message ?? code);
    this.name = 'WalletError';
  }
}

declare global {
  interface Window {
    phantom?: { solana?: RawProvider };
    solana?: RawProvider;
    solflare?: RawProvider;
    backpack?: RawProvider;
  }
}

function providerName(provider: RawProvider): string {
  if (provider.isPhantom) return 'Phantom';
  if (provider.isBackpack) return 'Backpack';
  if (provider.isSolflare) return 'Solflare';
  return 'Solana wallet';
}

/**
 * Tous les providers injectés dans ce navigateur, le meilleur candidat en
 * tête. À appeler côté client : les extensions s'injectent autour du
 * chargement de la page, lire `window` pendant le rendu casserait l'hydratation.
 */
export function findProviders(): { name: string; provider: RawProvider }[] {
  if (typeof window === 'undefined') return [];

  const entries: { name: string; provider: RawProvider }[] = [];
  const push = (raw: RawProvider | undefined, label: string) => {
    if (!raw) return;
    if (entries.some((entry) => entry.provider === raw)) return;
    entries.push({ name: `${providerName(raw)}${label}`, provider: raw });
  };

  push(window.phantom?.solana, '');
  push(window.solflare, '');
  push(window.backpack, '');
  push(window.solana, entries.length > 0 ? ' (window.solana)' : '');

  return entries;
}

/**
 * Normalise toutes les formes de signature qu'un wallet peut renvoyer en
 * octets bruts : Phantom répond parfois `{ signature }`, parfois une chaîne
 * base58, parfois un Buffer sérialisé `{ type: "Buffer", data: [...] }`.
 */
function toSignatureBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    try {
      return bs58.decode(value);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (value && typeof value === 'object') {
    const shaped = value as { data?: unknown; signature?: unknown };
    if (shaped.signature !== undefined && shaped.signature !== value) {
      return toSignatureBytes(shaped.signature);
    }
    if (Array.isArray(shaped.data)) return Uint8Array.from(shaped.data);
  }
  return null;
}

/**
 * Connecte un provider et l'enveloppe dans la surface dont l'app a besoin.
 *
 * `connect()` ne donne que la clé publique : c'est la signature qui
 * authentifie l'utilisateur auprès de l'API, elle est donc exposée ici.
 */
export async function connectWallet(raw: RawProvider): Promise<InjectedProvider> {
  const name = providerName(raw);
  let publicKey: string;
  try {
    const result = await raw.connect();
    publicKey = (result?.publicKey ?? raw.publicKey)?.toString() ?? '';
  } catch (error) {
    throw toWalletError(error);
  }
  if (!publicKey) throw new WalletError('failed', 'The wallet returned no key');

  const signMessage = async (message: Uint8Array): Promise<Uint8Array> => {
    if (typeof raw.signMessage !== 'function') {
      throw new WalletError('failed', 'This wallet cannot sign messages');
    }

    let signed: unknown;
    try {
      // Brave peut passer à Phantom un Uint8Array du realm de la page, que
      // l'extension refuse comme « invalid formatting » ; un Buffer traverse
      // la frontière de façon fiable.
      const payload: Uint8Array | Buffer =
        typeof Buffer !== 'undefined' ? Buffer.from(message) : message;
      signed = await raw.signMessage(payload);
    } catch (error) {
      throw toWalletError(error);
    }

    const bytes = toSignatureBytes(signed);
    if (!bytes) {
      throw new WalletError('failed', 'The wallet returned an unexpected signature');
    }
    if (bytes.length !== 64) {
      throw new WalletError('failed', `The wallet returned ${bytes.length} bytes instead of 64`);
    }
    return bytes;
  };

  const signTransaction = async (transaction: Transaction): Promise<Transaction> => {
    if (typeof raw.signTransaction !== 'function') {
      throw new WalletError('failed', 'This wallet cannot sign transactions');
    }
    try {
      return await raw.signTransaction(transaction, () => undefined);
    } catch (error) {
      throw toWalletError(error);
    }
  };

  return {
    name,
    publicKey,
    signMessage,
    signTransaction,
    on: (event, handler) => raw.on?.(event, handler),
  };
}

/** Rejet utilisateur : le cas courant, qui mérite son propre message. */
function toWalletError(error: unknown): WalletError {
  if (error instanceof WalletError) return error;
  const shaped = error as { code?: number; message?: string };
  const detail = shaped?.message ?? String(error);
  if (shaped?.code === 4001) return new WalletError('rejected', detail, detail);
  return new WalletError('failed', detail, detail);
}

/** Hook React : détecte les providers injectés une fois la page montée. */
export function useDetectProviders(): {
  providers: { name: string; provider: RawProvider }[];
  ready: boolean;
} {
  const [providers, setProviders] = useState<{ name: string; provider: RawProvider }[]>([]);
  const [ready, setReady] = useState(false);

  const detect = useCallback(() => {
    const found = findProviders();
    // Les extensions peuvent s'injecter entre deux détections : on garde une
    // liste stable une fois quelque chose trouvé, pour éviter des re-rendus.
    setProviders((previous) => (found.length === 0 && previous.length > 0 ? previous : found));
    setReady(true);
  }, []);

  useEffect(() => {
    // Les extensions s'injectent juste après le montage.
    const id = setTimeout(detect, 0);
    const retry = setTimeout(detect, 400);
    window.addEventListener('load', detect);
    return () => {
      clearTimeout(id);
      clearTimeout(retry);
      window.removeEventListener('load', detect);
    };
  }, [detect]);

  return { providers, ready };
}

export type { RawProvider };
