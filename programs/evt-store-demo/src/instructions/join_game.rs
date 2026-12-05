use evt_store::event_store;
use evt_store_srv::program::EvtStoreSrv;

use crate::instructions::create_game::{emit_context, FEES_SEED};
use crate::state::*;
use crate::DemoError;

use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct JoinGame<'info> {
    /// O, qui paie les frais d'émission.
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(mut, seeds = [b"lobby"], bump)]
    pub lobby: Account<'info, Lobby>,

    #[account(mut)]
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

pub fn handler(ctx: Context<JoinGame>) -> Result<()> {
    let player = ctx.accounts.player.key();
    let game = &mut ctx.accounts.game;
    let lobby = &mut ctx.accounts.lobby;

    require!(
        game.status == GameStatus::Waiting,
        DemoError::GameNotWaiting
    );
    require!(game.player_x != player, DemoError::CannotJoinOwnGame);

    game.player_o = player;
    game.status = GameStatus::Playing;
    // La partie quitte le vivier d'attente.
    lobby.open_games.retain(|key| *key != game.key());

    event_store!(
        emit_context(
            &ctx.accounts.evt_store_program.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            &ctx.accounts.fees_pda.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.instruction_sysvar.to_account_info(),
            &ctx.accounts.my_program.to_account_info(),
        ),
        "game_joined_v1",
        GameJoined {
            game: game.key(),
            player_o: player,
        }
    )?;

    Ok(())
}
