import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { DiffFile } from "../../core/changeset/model";
import type { CliInput } from "../../core/run/commandInputs";
import { resolveCanonicalPath } from "../../core/run/paths";

/** How many loaded reviews keep their files in memory for `/api/source`. */
const KEPT_REVIEWS = 8;
/** What a loaded review keeps for later requests: its files, root and parsed command. */
export interface KeptReview {
  files: DiffFile[];
  /** The repository root the file paths are relative to; the request's repo when unknown. */
  repoRoot: string;
  input: CliInput;
}

/** Recently loaded reviews by `repo\nargs`, oldest first. */
const keptReviews = new Map<string, KeptReview>();

/** Remember one review, dropping the oldest review past KEPT_REVIEWS. */
export function keepReview(key: string, review: KeptReview) {
  keptReviews.delete(key);
  keptReviews.set(key, review);
  if (keptReviews.size > KEPT_REVIEWS) {
    keptReviews.delete(keptReviews.keys().next().value!);
  }
}

/** Return a loaded review; a review that dropped out of memory asks for a reload. */
export function keptReview(repoParam: string, args: string) {
  const kept = keptReviews.get(`${requireRepo(repoParam)}\n${args}`);
  if (!kept) throw new Error("This review is no longer loaded; press r to reload it.");
  return kept;
}

/** Check that `repo` names an existing directory by its absolute path, and return it canonical. */
export function requireRepo(repo: string) {
  if (!isAbsolute(repo) || !statSync(repo, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`repo must name an existing directory by its absolute path: ${repo}`);
  }
  return resolveCanonicalPath(repo);
}
