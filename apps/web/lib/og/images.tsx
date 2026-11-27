import 'server-only';
import { toAppError } from '@shiplog/core';
import {
  getProfile,
  getProfileUser,
  getProofCardFacts,
  getRepoByName,
  getRepoOgFacts,
} from '../data';
import { getLogger } from '../logger';
import { decodeSegment, parseRepoParams } from '../view-params';
import { PersonImage, ProfileImage, RepoImage } from './cards';
import { personImageProps, profileImageProps, repoImageProps } from './props';
import { renderOrGeneric } from './render';

// The generated images of the pages that have one (UI 4.9): proof card, person page, repository
// dashboard and cross-repository profile, plus the generic fallback. Each takes the raw route
// params and answers the generic image for anything it cannot or must not show: an invalid or
// unknown address, a repository without live data, and every private repository, which is decided
// before any person or figure of it is read (ARCHITECTURE 10: images are disabled for them).

function logFailure(error: unknown): void {
  const appError = toAppError(error);
  getLogger().error({ err: appError, code: appError.code }, 'image failed');
}

/** The public repository a pair of route params names, with its live run; null otherwise. */
async function publicRepo(owner: string, name: string) {
  const target = parseRepoParams(owner, name);
  if (!target) return null;
  const repo = await getRepoByName(target.owner, target.name);
  return repo?.liveRunId && !repo.isPrivate ? { repo, runId: repo.liveRunId } : null;
}

/** `/u/:login/r/:owner/:repo` and `/r/:owner/:repo/people/:login`: a person in a repository. */
export function personInRepoImage(params: {
  login: string;
  owner: string;
  repo: string;
}): Promise<Response> {
  return renderOrGeneric(async () => {
    const found = await publicRepo(params.owner, params.repo);
    if (!found) return null;
    const user = await getProfileUser(decodeSegment(params.login));
    if (!user) return null;
    const card = await getProofCardFacts(found.runId, user.personId);
    return card ? <PersonImage {...personImageProps(card, found.repo)} /> : null;
  }, logFailure);
}

/** `/r/:owner/:repo`: the repository dashboard. */
export function repoDashboardImage(params: { owner: string; repo: string }): Promise<Response> {
  return renderOrGeneric(async () => {
    const found = await publicRepo(params.owner, params.repo);
    if (!found) return null;
    const facts = await getRepoOgFacts(found.runId);
    return facts ? <RepoImage {...repoImageProps(found.repo, facts)} /> : null;
  }, logFailure);
}

/** `/u/:login`: the cross-repository profile over every public repository. */
export function profileImage(params: { login: string }): Promise<Response> {
  return renderOrGeneric(async () => {
    const profile = await getProfile(decodeSegment(params.login), 'all');
    return profile ? <ProfileImage {...profileImageProps(profile)} /> : null;
  }, logFailure);
}
