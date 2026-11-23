import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'evt-store demo — tic-tac-toe',
  description:
    'A two-player Solana game built on evt-store: the board and the leaderboard are rebuilt from on-chain events.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
