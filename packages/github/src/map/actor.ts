import { type GithubActor, isBot } from '@shiplog/core';
import type { Actor } from '../queries/shared';

// GitHub's placeholder account for deleted users; it is not a person we can credit.
const GHOST_LOGIN = 'ghost';

/**
 * Maps an API actor to a `GithubActor`. Returns null for deleted accounts (`null` author or the
 * `ghost` placeholder) and for actors without a numeric id (e.g. enterprise accounts), since
 * people are keyed by id. Bots, mannequins and organizations map like any other account.
 */
export function mapActor(actor: Actor | null | undefined): GithubActor | null {
  if (!actor || actor.databaseId == null || actor.login.toLowerCase() === GHOST_LOGIN) return null;
  return {
    id: actor.databaseId,
    login: actor.login,
    isBot: isBot({ login: actor.login, isBot: actor.__typename === 'Bot' }),
    name: actor.name?.trim() || null,
    avatarUrl: actor.avatarUrl ?? null,
  };
}
