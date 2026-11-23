use anchor_lang::prelude::*;
use anchor_lang::ProgramData;
use anchor_lang::solana_program::log::sol_log_data;
use anchor_lang::system_program::{self, System};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;

declare_id!("Htor6YTegN8f8R6hzKmCc8mGzrWuEEMSGnzff574uypY");

/// Frais d'émission : 2 000 lamports par appel CPI (D-006).
/// Fixe en lamports : le revenu en dollars suit le cours du SOL.
pub const EMIT_FEE_LAMPORTS: u64 = 2_000;

/// Seeds du PDA de frais unique (D-001). Tous les programmes clients y versent
/// leurs frais, un seul compte à vider au retrait.
pub const FEES_SEED: &[u8] = b"fees";

#[program]
pub mod evt_store_srv {
    use super::*;

    /// Émet un événement et prélève les frais de l'appelant.
    ///
    /// L'ordre compte : les frais sont prélevés **avant** le log. Aucun log
    /// n'est émis sans paiement, donc pas de contournement depuis ce
    /// programme.
    ///
    /// `event_type` est la clé de routage enregistrée dans evt-store-hub ;
    /// `data_b64` est le payload `AnchorSerialize` encodé en base64.
    pub fn emit(ctx: Context<Emit>, data_b64: String, event_type: String) -> Result<()> {
        // 1. Le solde doit couvrir les frais : on échoue tôt, avant tout travail.
        require!(
            ctx.accounts.payer.lamports() >= EMIT_FEE_LAMPORTS,
            EvtError::InsufficientFee
        );

        // 2. Décoder avant de prélever : une entrée invalide ne coûte rien.
        let decoded = B64
            .decode(data_b64.as_bytes())
            .map_err(|_| error!(EvtError::InvalidBase64))?;

        // 3. Le caller doit être un programme exécutable.
        require!(
            ctx.accounts.caller_program.to_account_info().executable,
            EvtError::InvalidCallerProgram
        );

        // 4. Prélève les frais : payer -> PDA de frais.
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.fees_pda.to_account_info(),
                },
            ),
            EMIT_FEE_LAMPORTS,
        )?;

        // 5. Log stable : [event_type][caller][payload].
        sol_log_data(&[
            event_type.as_bytes(),
            ctx.accounts.caller_program.key().as_ref(),
            decoded.as_slice(),
        ]);

        Ok(())
    }

    /// Initialise le PDA de frais, appelé **une seule fois** par l'upgrade
    /// authority juste après le déploiement.
    ///
    /// Crée le PDA et y dépose sa rent (`Rent::get()`, sans paramètre). `init`
    /// échoue si le compte existe déjà : l'instruction ne peut pas être
    /// rejouée.
    ///
    /// Obligatoire : `emit` exige un PDA existant, il n'y a pas de repli
    /// `init_if_needed` (D-001).
    pub fn init_fees(_ctx: Context<InitFees>) -> Result<()> {
        // Le financement de la rent est fait par `init` (payer = l'autorité).
        // On journalise le seuil pour l'opérateur.
        let rent = Rent::get()?.minimum_balance(8);
        msg!("init_fees: fee account requires {} lamports of rent", rent);
        Ok(())
    }

    /// Retire les frais accumulés. Seule l'**upgrade authority** du programme
    /// peut le faire (D-002), montant libre.
    ///
    /// Le PDA de frais est créé et détenu par ce programme (`owner = ID`),
    /// c'est ce qui autorise le débit direct de ses lamports. Un compte détenu
    /// par le system program ne pourrait pas être débité sans sa signature.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
        let fees = ctx.accounts.fees_pda.to_account_info();
        let destination = ctx.accounts.destination.to_account_info();
        let balance = fees.lamports();

        require!(amount > 0 && amount <= balance, EvtError::InvalidAmount);

        // Débit du PDA (détenu par ce programme) et crédit de la destination.
        **fees.try_borrow_mut_lamports()? = balance
            .checked_sub(amount)
            .ok_or(EvtError::InvalidAmount)?;
        **destination.try_borrow_mut_lamports()? = destination
            .lamports()
            .checked_add(amount)
            .ok_or(EvtError::InvalidAmount)?;

        msg!("withdraw_fees: {} lamports released", amount);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Emit<'info> {
    /// CHECK : le programme appelant, utilisé pour sa pubkey et pour vérifier
    /// `executable`.
    pub caller_program: UncheckedAccount<'info>,

    /// Signataire qui paie les frais : le développeur choisit qui signe
    /// (un joueur, ou un compte serveur de son application). D-006.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// PDA unique de frais (D-001), possédé par ce programme pour que le
    /// retrait puisse le débiter. Il doit exister : `init_fees` l'a créé et
    /// déposé sa rent. Pas de repli (D-001).
    #[account(mut, seeds = [FEES_SEED], bump)]
    pub fees_pda: Account<'info, FeesAccount>,

    #[account(address = system_program::ID)]
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitFees<'info> {
    /// Seule l'upgrade authority initialise le PDA (D-002).
    #[account(
        mut,
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key())
            @ EvtError::Unauthorized
    )]
    pub upgrade_authority: Signer<'info>,

    /// Compte ProgramData du programme : Anchor y lit l'upgrade authority.
    pub program_data: Account<'info, ProgramData>,

    /// Créé une seule fois, détenu par ce programme, payé par l'autorité.
    #[account(
        init,
        payer = upgrade_authority,
        seeds = [FEES_SEED],
        bump,
        space = 8,
        owner = ID,
    )]
    pub fees_pda: Account<'info, FeesAccount>,

    #[account(address = system_program::ID)]
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    /// Seule l'upgrade authority du programme peut lancer un retrait (D-002).
    #[account(
        mut,
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key())
            @ EvtError::Unauthorized
    )]
    pub upgrade_authority: Signer<'info>,

    /// Compte ProgramData du programme (loader upgradeable) : Anchor en lit
    /// l'upgrade authority, on n'y écrit jamais.
    pub program_data: Account<'info, ProgramData>,

    #[account(mut, seeds = [FEES_SEED], bump)]
    pub fees_pda: Account<'info, FeesAccount>,

    /// CHECK : destination choisie par l'autorité.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,

    #[account(address = system_program::ID)]
    pub system_program: Program<'info, System>,
}

/// État minimal du PDA de frais : rien à stocker, seul le solde compte.
#[account]
pub struct FeesAccount {}

#[error_code]
pub enum EvtError {
    #[msg("Invalid base64 input")]
    InvalidBase64,
    #[msg("Invalid caller program account")]
    InvalidCallerProgram,
    #[msg("Payer balance does not cover the emission fee")]
    InsufficientFee,
    #[msg("Withdrawal amount is invalid")]
    InvalidAmount,
    #[msg("Only the program upgrade authority can withdraw fees")]
    Unauthorized,
}
