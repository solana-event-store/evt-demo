use anchor_lang::prelude::*;
use evt_store_srv::program::EvtStoreSrv;

use crate::instructions::create_game::{emit_context, FEES_SEED};
use crate::DemoError;

/// Relais d'émission : sert à PROUVER que `caller_program` est réellement
/// vérifié. Ce programme peut être appelé directement (instantané) ; il relaie
/// alors chaque appel à `emit` avec un `caller_program` mensonger (une autre
/// pubkey exécutable). `evt-store-srv` doit refuser, sinon n'importe qui
/// pourrait attribuer un événement à n'importe quel programme.
#[derive(Accounts)]
pub struct RelayEmit<'info> {
    /// Ce compte signe et paie les frais du relais. Il n'est jamais transmis
    /// comme `caller_program` : le test le prouve.
    #[account(mut)]
    pub payer: Signer<'info>,

    pub evt_store_program: Program<'info, EvtStoreSrv>,
    /// CHECK : ce programme lui-même, utilisé comme `caller_program`.
    pub my_program: UncheckedAccount<'info>,
    /// CHECK : pubkey exécutable passée comme faux caller.
    pub spoofed_caller: UncheckedAccount<'info>,
    /// CHECK : PDA de frais d'evt-store-srv (seeds `["fees"]`).
    #[account(
        mut,
        seeds = [FEES_SEED],
        bump,
        seeds::program = evt_store_srv::ID,
    )]
    pub fees_pda: UncheckedAccount<'info>,
    /// CHECK : le sysvar instructions, transmis tel quel.
    pub instruction_sysvar: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<RelayEmit>, event_id: String) -> Result<()> {
    require!(
        ctx.accounts.spoofed_caller.key() != crate::ID,
        DemoError::NoSpoofTarget
    );

    let cpi = emit_context(
        &ctx.accounts.evt_store_program.to_account_info(),
        &ctx.accounts.payer.to_account_info(),
        &ctx.accounts.fees_pda.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        &ctx.accounts.instruction_sysvar.to_account_info(),
        &ctx.accounts.spoofed_caller.to_account_info(),
    );

    evt_store_srv::cpi::emit(cpi, "cmVseQ==".to_string(), event_id)
}
