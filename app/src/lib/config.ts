/**
 * Configuration de la démo, lue dans l'environnement du navigateur.
 *
 * Ces valeurs ne sont pas des secrets : un program ID, un RPC public et une
 * clé d'API de lecture. La clé ne doit **jamais** permettre d'écrire.
 */
export const CONFIG = {
  /** evt-store-hub en écoute. */
  apiUrl: process.env.NEXT_PUBLIC_EVT_STORE_API_URL ?? 'http://localhost:3101',
  /** Clé d'API evt-store de lecture (`esk_…`). */
  apiKey: process.env.NEXT_PUBLIC_EVT_STORE_API_KEY ?? '',
  /** RPC Solana utilisé par le wallet pour envoyer les transactions. */
  rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? 'https://api.devnet.solana.com',
  /** Programme du jeu. */
  programId: process.env.NEXT_PUBLIC_DEMO_PROGRAM_ID ?? '',
  /** evt-store-srv, appelé en CPI pour émettre les événements. */
  evtStoreProgramId:
    process.env.NEXT_PUBLIC_EVT_STORE_PROGRAM_ID ?? 'Htor6YTegN8f8R6hzKmCc8mGzrWuEEMSGnzff574uypY',
  cluster: process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? 'devnet',
} as const;

export function explorerUrl(kind: 'tx' | 'address', value: string): string {
  const suffix = CONFIG.cluster === 'mainnet-beta' ? '' : `?cluster=${CONFIG.cluster}`;
  return `https://explorer.solana.com/${kind}/${value}${suffix}`;
}

/** Vérifie que la configuration indispensable est présente. */
export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!CONFIG.apiKey) missing.push('NEXT_PUBLIC_EVT_STORE_API_KEY');
  if (!CONFIG.programId) missing.push('NEXT_PUBLIC_DEMO_PROGRAM_ID');
  return missing;
}
