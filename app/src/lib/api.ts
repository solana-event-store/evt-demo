'use client';

import type { ApiEvent } from './journal';
import { CONFIG } from './config';

export interface EventsPage {
  items: ApiEvent[];
  nextCursor: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Lit le journal du programme sur evt-store-hub.
 *
 * La clé d'API identifie le compte propriétaire du programme : elle doit
 * avoir accès au programme de la démo.
 */
export async function fetchEvents(limit = 200): Promise<ApiEvent[]> {
  const events: ApiEvent[] = [];
  let cursor: string | null = null;

  // Les événements sont paginés du plus récent au plus ancien. On suit le
  // curseur pour reconstruire tout l'historique de la démo.
  for (let page = 0; page < 6; page++) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (CONFIG.programId) params.set('programId', CONFIG.programId);
    if (cursor) params.set('cursor', cursor);

    const response = await fetch(`${CONFIG.apiUrl}/events?${params}`, {
      headers: { Authorization: `Bearer ${CONFIG.apiKey}` },
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new ApiError(response.status, await readError(response));
    }
    const body = (await response.json()) as EventsPage;
    events.push(...body.items);
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }

  return events;
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string | string[] };
    return Array.isArray(body.message) ? body.message.join(', ') : body.message || response.statusText;
  } catch {
    return response.statusText;
  }
}
