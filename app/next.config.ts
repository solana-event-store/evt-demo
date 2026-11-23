import type { NextConfig } from 'next';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const nextConfig: NextConfig = {
  devIndicators: false,
  // Le dossier Anchor (../) porte aussi un yarn.lock : sans ce réglage,
  // Turbopack prend la racine du projet pour racine du workspace.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },
  // Servie sous https://evt-store.net/demo derrière le proxy.
  basePath: '/demo',
  output: 'standalone',
};

export default nextConfig;
