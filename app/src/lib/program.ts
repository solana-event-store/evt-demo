// Discriminateurs et disposition des comptes, copiés de
// `target/idl/evt_store_demo.json` (anchor build). Évite d'embarquer
// @coral-xyz/anchor dans le navigateur : seuls les discriminateurs et l'ordre
// des comptes sont nécessaires pour construire les instructions.

/** Discriminateurs des instructions (8 premiers octets de sha256("global:<name>")). */
export const IX = {
  initLobby: [187, 106, 186, 28, 249, 222, 145, 128],
  createGame: [124, 69, 75, 66, 184, 220, 72, 206],
  joinGame: [107, 112, 18, 38, 56, 173, 60, 128],
  playMove: [238, 70, 57, 142, 51, 180, 219, 31],
} as const;

/** Discriminateurs des comptes (8 premiers octets de sha256("account:<Name>")). */
export const ACCOUNT = {
  lobby: [167, 194, 217, 163, 92, 92, 103, 49],
  game: [27, 90, 166, 125, 74, 100, 121, 18],
} as const;

/** Taille allouée du Lobby (Lobby::SPACE dans state.rs) : 8 octets de
 * discriminateur, 5 compteurs u64, la longueur du Vec, et 32 adresses. */
export const LOBBY_SPACE = 8 + 5 * 8 + 4 + 32 * 32;
