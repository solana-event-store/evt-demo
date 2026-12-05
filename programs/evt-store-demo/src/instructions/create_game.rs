use evt_store::event_store;
use evt_store_srv::cpi::accounts::Emit;
use evt_store_srv::program::EvtStoreSrv;

use crate::state::*;
use crate::DemoError;

use anchor_lang::prelude::*;

/// Seeds du PDA de frais, identiques à `FEES_SEED` dans evt-store-srv.
pub const FEES_SEED: &[u8] = b"fees";

/// Les comptes evt-store à ajouter à chaque émission : le programme evt-store,
/// son PDA de frais (partagé), le système et le sysvar instructions (que
/// evt-store-srv lit pour vérifier le caller). Le `payer` est l'utilisateur
/// qui signe.
pub fn emit_context<'info>(
    evt_store_program: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    fees_pda: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    instruction_sysvar: &AccountInfo<'info>,
    my_program: &AccountInfo<'info>,
) -> CpiContext<'static, 'static, 'static, 'info, Emit<'info>> {
    CpiContext::new(
        evt_store_program.key(),
        Emit {
            caller_program: my_program.clone(),
            payer: payer.clone(),
            fees_pda: fees_pda.clone(),
            system_program: system_program.clone(),
            instruction_sysvar: instruction_sysvar.clone(),
        },
    )
}

#[derive(Accounts)]
pub struct CreateGame<'info> {
    /// X, qui paie les frais d'émission.
    #[account(mut)]
    pub player: Signer<'info>,

    /// Le Lobby est alloué à sa taille maximale par `init_lobby` : aucun
    /// `realloc` en cours de jeu (un realloc à taille identique fait échouer
    /// la sérialisation Anchor avec `AccountDidNotSerialize`).
    #[account(mut, seeds = [b"lobby"], bump)]
    pub lobby: Account<'info, Lobby>,

    #[account(
        init,
        payer = player,
        space = Game::SPACE,
        seeds = [b"game", lobby.games_created.to_le_bytes().as_ref()],
        bump,
    )]
    pub game: Account<'info, Game>,

    /// CHECK : ce programme lui-même, utilisé comme `caller_program`.
    pub my_program: UncheckedAccount<'info>,
    pub evt_store_program: Program<'info, EvtStoreSrv>,
    /// CHECK : PDA de frais d'evt-store-srv (seeds `["fees"]`).
    #[account(
        mut,
        seeds = [FEES_SEED],
        bump,
        seeds::program = evt_store_srv::ID,
    )]
    pub fees_pda: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK : le sysvar instructions ; `emit` vérifie son ID par lui-même.
    pub instruction_sysvar: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<CreateGame>) -> Result<()> {
    let clock = Clock::get()?;
    let game = &mut ctx.accounts.game;
    let lobby = &mut ctx.accounts.lobby;

    require!(
        lobby.open_games.len() < Lobby::MAX_OPEN_GAMES,
        DemoError::LobbyFull
    );

    game.id = lobby.games_created;
    game.player_x = ctx.accounts.player.key();
    game.player_o = Pubkey::default();
    game.board = [Game::EMPTY; 9];
    game.turn_x = true;
    game.status = GameStatus::Waiting;
    game.winner = 0;
    game.moves = 0;
    game.created_at = clock.unix_timestamp;
    game.finished_at = 0;

    lobby.games_created += 1;
    lobby.open_games.push(game.key());

    event_store!(
        emit_context(
            &ctx.accounts.evt_store_program.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            &ctx.accounts.fees_pda.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.instruction_sysvar.to_account_info(),
            &ctx.accounts.my_program.to_account_info(),
        ),
        "game_created_v1",
        GameCreated {
            game: game.key(),
            player_x: game.player_x,
            created_at: game.created_at,
        }
    )?;

    Ok(())
}
