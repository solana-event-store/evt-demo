use anchor_lang::prelude::*;

/// Statut d'une partie.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum GameStatus {
    /// Créée par X, en attente d'un adversaire.
    Waiting,
    /// Deux joueurs, coups en cours.
    Playing,
    /// Victoire de X ou O.
    Won,
    /// Grille pleine sans gagnant.
    Draw,
}

/// Gagnant d'une partie terminée.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Winner {
    X,
    O,
}

/// Palmarès global et vivier de parties ouvertes. Un seul compte (PDA
/// `["lobby"]`), lu par le front pour lister les parties en attente et rendre
/// le classement. C'est un **cache** : la source de vérité reste le journal
/// d'événements, que le front rejoue au chargement.
#[account]
#[derive(Default)]
pub struct Lobby {
    pub games_created: u64,
    pub games_finished: u64,
    pub x_wins: u64,
    pub o_wins: u64,
    pub draws: u64,
    /// Parties `Waiting`, de la plus ancienne à la plus récente.
    pub open_games: Vec<Pubkey>,
}

impl Lobby {
    /// 8 (discriminator) + **5** compteurs u64 (`games_created`,
    /// `games_finished`, `x_wins`, `o_wins`, `draws`) + 4 octets de longueur de
    /// Vec + `MAX_OPEN_GAMES` adresses de 32 octets (≈1,1 ko au total).
    pub const MAX_OPEN_GAMES: usize = 32;
    pub const SPACE: usize = 8 + 5 * 8 + 4 + Self::MAX_OPEN_GAMES * 32;
}

/// Une partie. La logique on-chain fait foi ; les événements en sont le
/// journal lisible par indexeur.
#[account]
pub struct Game {
    pub id: u64,
    pub player_x: Pubkey,
    pub player_o: Pubkey,
    /// 9 cases : `0` vide, `1` X, `2` O.
    pub board: [u8; 9],
    pub turn_x: bool,
    pub status: GameStatus,
    pub winner: u8,
    pub moves: u8,
    pub created_at: i64,
    pub finished_at: i64,
}

impl Game {
    /// 8 + id 8 + deux pubkeys 64 + grille 9 + tour 1 + statut 1
    /// + gagnant 1 + coups 1 + deux i64 16.
    pub const SPACE: usize = 8 + 8 + 32 + 32 + 9 + 1 + 1 + 1 + 1 + 8 + 8;

    pub const EMPTY: u8 = 0;
    pub const X: u8 = 1;
    pub const O: u8 = 2;

    /// Lignes, colonnes et diagonales gagnantes.
    pub const LINES: [[usize; 3]; 8] = [
        [0, 1, 2],
        [3, 4, 5],
        [6, 7, 8],
        [0, 3, 6],
        [1, 4, 7],
        [2, 5, 8],
        [0, 4, 8],
        [2, 4, 6],
    ];

    /// Rend le joueur gagnant, s'il y en a un.
    pub fn winner_mark(&self) -> Option<u8> {
        for line in Self::LINES {
            let first = self.board[line[0]];
            if first != Self::EMPTY
                && first == self.board[line[1]]
                && first == self.board[line[2]]
            {
                return Some(first);
            }
        }
        None
    }
}

// --------------------------------------------------------------- événements
//
// Chaque struct `#[event]` fournit le schéma de l'IDL. L'`event_id` transmis à
// la macro est une clé de routage stable, indépendante du nom de la struct.

#[event]
pub struct GameCreated {
    pub game: Pubkey,
    pub player_x: Pubkey,
    pub created_at: i64,
}

#[event]
pub struct GameJoined {
    pub game: Pubkey,
    pub player_o: Pubkey,
}

#[event]
pub struct MovePlayed {
    pub game: Pubkey,
    pub player: Pubkey,
    /// `1` pour X, `2` pour O.
    pub mark: u8,
    pub row: u8,
    pub col: u8,
    pub moves: u8,
    /// Nouveau tour : `true` si c'est à X de jouer.
    pub turn_x: bool,
}

#[event]
pub struct GameFinished {
    pub game: Pubkey,
    pub winner: Pubkey,
    /// `1` X, `2` O, `0` match nul.
    pub winner_mark: u8,
    pub moves: u8,
}
