import type { GitState, LocalGitBranch } from "../types";

export function otherAheadBranches(git: GitState): LocalGitBranch[] {
  return git.localBranches.filter(
    (branch) => branch.name !== git.currentBranch && branch.upstream && (branch.ahead ?? 0) > 0
  );
}

export function hasUnpushedCommits(git: GitState): boolean {
  return (git.ahead ?? 0) > 0 || otherAheadBranches(git).length > 0;
}
