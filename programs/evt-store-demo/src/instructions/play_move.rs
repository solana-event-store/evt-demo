use evt_store::event_store;
use evt_store_srv::program::EvtStoreSrv;

use crate::instructions::create_game::{emit_context, FEES_SEED};
use crate::state::*;
use crate::DemoError;

use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct PlayMove<'info> {
    /// Le joueur dont c'est le tour, qui paie les frais d'émission.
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

pub fn handler(ctx: Context<PlayMove>, row: u8, col: u8) -> Result<()> {
    let player = ctx.accounts.player.key();
    let clock = Clock::get()?;

    {
        let game = &mut ctx.accounts.game;

        require!(game.status == GameStatus::Playing, DemoError::GameOver);
        require!(row < 3 && col < 3, DemoError::OutOfBounds);

        // Chacun son tour, et chacun paie sa propre émission.
        let is_x = player == game.player_x;
        let is_o = player == game.player_o;
        require!(is_x || is_o, DemoError::NotYourTurn);
        require!(is_x == game.turn_x, DemoError::NotYourTurn);

        let index = (row as usize) * 3 + col as usize;
        require!(game.board[index] == Game::EMPTY, DemoError::CellTaken);

        let mark = if is_x { Game::X } else { Game::O };
        game.board[index] = mark;
        game.moves += 1;
        game.turn_x = !is_x;

        event_store!(
            emit_context(
                &ctx.accounts.evt_store_program.to_account_info(),
                &ctx.accounts.player.to_account_info(),
                &ctx.accounts.fees_pda.to_account_info(),
                &ctx.accounts.system_program.to_account_info(),
                &ctx.accounts.instruction_sysvar.to_account_info(),
                &ctx.accounts.my_program.to_account_info(),
            ),
            "move_played_v1",
            MovePlayed {
                game: game.key(),
                player,
                mark,
                row,
                col,
                moves: game.moves,
                turn_x: game.turn_x,
            }
        )?;
    }

    let winner_mark = ctx.accounts.game.winner_mark();
    let finished = winner_mark.is_some() || ctx.accounts.game.moves == 9;
    if !finished {
        return Ok(());
    }

    let winner_mark = winner_mark.unwrap_or(0);
    let (winner, moves) = {
        let game = &mut ctx.accounts.game;
        let winner = match winner_mark {
            Game::X => game.player_x,
            Game::O => game.player_o,
            _ => Pubkey::default(),
        };
        game.status = if winner_mark == 0 {
            GameStatus::Draw
        } else {
            GameStatus::Won
        };
        game.winner = winner_mark;
        game.finished_at = clock.unix_timestamp;
        (winner, game.moves)
    };

    let lobby = &mut ctx.accounts.lobby;
    lobby.games_finished += 1;
    match winner_mark {
        Game::X => lobby.x_wins += 1,
        Game::O => lobby.o_wins += 1,
        _ => lobby.draws += 1,
    }
    lobby
        .open_games
        .retain(|key| *key != ctx.accounts.game.key());

    event_store!(
        emit_context(
            &ctx.accounts.evt_store_program.to_account_info(),
            &ctx.accounts.player.to_account_info(),
            &ctx.accounts.fees_pda.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.instruction_sysvar.to_account_info(),
            &ctx.accounts.my_program.to_account_info(),
        ),
        "game_finished_v1",
        GameFinished {
            game: ctx.accounts.game.key(),
            winner,
            winner_mark,
            moves,
        }
    )?;

    Ok(())
}
