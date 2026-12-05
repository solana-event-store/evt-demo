use anchor_lang::prelude::*;

declare_id!("ECUyzqWpwoYBWYpdeiaKeijCkonr2tbKRqzn9QS9Dseq");

pub mod instructions;
pub mod state;

use instructions::*;

#[program]
pub mod evt_store_demo {
    use super::*;

    /// Crée le compte Lobby (palmarès global et vivier de parties ouvertes).
    /// Appelé une fois après le déploiement ; `init` refuse de le rejouer.
    pub fn init_lobby(ctx: Context<InitLobby>) -> Result<()> {
        instructions::init_lobby::handler(ctx)
    }

    /// Crée une partie. L'appelant est X ; la partie entre aussitôt en
    /// attente d'un adversaire. Émet `game_created_v1`.
    pub fn create_game(ctx: Context<CreateGame>) -> Result<()> {
        instructions::create_game::handler(ctx)
    }

    /// Rejoint une partie en attente. L'appelant est O. Émet
    /// `game_joined_v1`.
    pub fn join_game(ctx: Context<JoinGame>) -> Result<()> {
        instructions::join_game::handler(ctx)
    }

    /// Joue un coup. Émet `move_played_v1`, puis `game_finished_v1` si le coup
    /// termine la partie.
    pub fn play_move(ctx: Context<PlayMove>, row: u8, col: u8) -> Result<()> {
        instructions::play_move::handler(ctx, row, col)
    }

    /// Relaie une émission avec un `caller_program` mensonger. Sert au test
    /// qui prouve que `evt-store-srv` vérifie le caller réel : cet appel doit
    /// échouer avec `InvalidCallerProgram`.
    pub fn relay_emit(ctx: Context<RelayEmit>, event_id: String) -> Result<()> {
        instructions::relay_emit::handler(ctx, event_id)
    }
}

#[error_code]
pub enum DemoError {
    #[msg("This game is not waiting for a player")]
    GameNotWaiting,
    #[msg("The creator cannot join their own game")]
    CannotJoinOwnGame,
    #[msg("This is not your turn")]
    NotYourTurn,
    #[msg("Coordinates are out of the board")]
    OutOfBounds,
    #[msg("This cell is already taken")]
    CellTaken,
    #[msg("The game is already over")]
    GameOver,
    #[msg("The lobby already lists the maximum number of open games")]
    LobbyFull,
    #[msg("Pick an executable program other than this one as the spoof target")]
    NoSpoofTarget,
}
