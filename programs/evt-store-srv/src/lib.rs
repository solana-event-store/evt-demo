use anchor_lang::prelude::*;
use anchor_lang::solana_program::log::sol_log_data;
use anchor_lang::system_program::{self, System};
use anchor_lang::ProgramData;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use solana_instructions_sysvar::{get_instruction_relative, load_current_index_checked};

declare_id!("Htor6YTegN8f8R6hzKmCc8mGzrWuEEMSGnzff574uypY");

/// Frais d'émission : 2 000 lamports par appel CPI (D-006).
/// Fixe en lamports : le revenu en dollars suit le cours du SOL.
pub const EMIT_FEE_LAMPORTS: u64 = 2_000;

/// Seeds du PDA de frais unique (D-001). Tous les programmes clients y versent
/// leurs frais, un seul compte à vider au retrait.
pub const FEES_SEED: &[u8] = b"fees";

/// Limite d'introspection du runtime : au-delà de cette profondeur, le sysvar
/// instructions ne contient plus d'instruction courante (3 groupes de 5).
pub const CALLER_INTROSPECTION_MAX_DEPTH: u16 = 5;

/// Hauteur de pile d'une instruction de transaction. Une valeur supérieure
/// prouve qu'on est appelé par CPI.
pub const TRANSACTION_STACK_HEIGHT: usize = 1;

/// Lit `sol_get_stack_height` directement : `solana_instruction::syscalls` est
/// arrimé à la version interne d'Anchor, on évite ce couplage.
#[cfg(target_os = "solana")]
fn stack_height() -> usize {
    // SAFETY : syscall standard du runtime.
    unsafe { solana_define_syscall::definitions::sol_get_stack_height() as usize }
}

#[cfg(not(target_os = "solana"))]
fn stack_height() -> usize {
    // Hors SBF (tests unitaires), il n'y a pas de runtime : même convention
    // que `solana_instruction`, qui renvoie 0.
    0
}

/// Le programme réellement en train d'exécuter `emit`.
///
/// `caller_program` est un compte fourni par l'appelant : sans ce contrôle,
/// n'importe quel programme exécutable passerait et le log serait attribué à
/// tort. On demande donc à la chaîne elle-même qui nous a invités :
/// - hauteur > 1 : on est en CPI, sinon on refuse ;
/// - au-delà de la profondeur 5, le sysvar instructions devient muet (limite
///   du runtime) : on retombe sur la hauteur, qui prouve déjà le CPI ;
/// - sinon, l'instruction de niveau 1 de cette transaction est la racine de la
///   chaîne d'appels : c'est elle qui a déclenché le CPI.
fn verify_caller(
    caller_program: &UncheckedAccount,
    instruction_sysvar: &UncheckedAccount,
) -> Result<()> {
    require!(
        stack_height() > TRANSACTION_STACK_HEIGHT,
        EvtError::NotCpiCall
    );
    require!(
        caller_program.to_account_info().executable,
        EvtError::InvalidCallerProgram
    );

    let depth = load_current_index_checked(&instruction_sysvar.to_account_info())
        .map_err(|_| error!(EvtError::InvalidCallerProgram))?;
    if depth >= CALLER_INTROSPECTION_MAX_DEPTH {
        msg!(
            "emit: stack depth {} beyond introspection limit, CPI proven, caller unverified",
            depth
        );
        return Ok(());
    }

    let root = get_instruction_relative(-(depth as i64), &instruction_sysvar.to_account_info())
        .map_err(|_| error!(EvtError::InvalidCallerProgram))?;

    require_keys_eq!(
        root.program_id,
        caller_program.key(),
        EvtError::InvalidCallerProgram
    );
    Ok(())
}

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

        // 3. Le caller doit être le programme qui nous a réellement invités.
        verify_caller(
            &ctx.accounts.caller_program,
            &ctx.accounts.instruction_sysvar,
        )?;

        // 4. Prélève les frais : payer -> PDA de frais.
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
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
        **fees.try_borrow_mut_lamports()? =
            balance.checked_sub(amount).ok_or(EvtError::InvalidAmount)?;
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
    /// CHECK : le programme appelant. Sa clé est comparée à la racine de la
    /// chaîne d'appels lue dans le sysvar instructions (`verify_caller`).
    pub caller_program: UncheckedAccount<'info>,

    /// CHECK : le sysvar instructions, source de vérité sur qui nous appelle
    /// (le runtime ne peut pas la simuler). Son ID est vérifié par la
    /// contrainte `address` ; sa forme est validée à la lecture par
    /// `verify_caller`, qui refuse une purge ou une donnée inattendue.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instruction_sysvar: UncheckedAccount<'info>,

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
    #[msg("emit is only callable by CPI from a program")]
    NotCpiCall,
    #[msg("Payer balance does not cover the emission fee")]
    InsufficientFee,
    #[msg("Withdrawal amount is invalid")]
    InvalidAmount,
    #[msg("Only the program upgrade authority can withdraw fees")]
    Unauthorized,
}
