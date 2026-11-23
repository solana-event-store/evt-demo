use crate::state::Lobby;

use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct InitLobby<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(init, payer = payer, space = Lobby::SPACE, seeds = [b"lobby"], bump)]
    pub lobby: Account<'info, Lobby>,

    pub system_program: Program<'info, System>,
}

pub fn handler(_ctx: Context<InitLobby>) -> Result<()> {
    Ok(())
}
