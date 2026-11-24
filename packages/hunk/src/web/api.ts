import type { WebNote, WebPreferences, WebReview, WebSearchHit } from "./types";

/** gunk: load one review from the `gunk web` server. */
export async function fetchReview(repo: string, args: string): Promise<WebReview> {
  const response = await fetch(`/api/review?${new URLSearchParams({ repo, args })}`);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as WebReview;
}

/** gunk: read one file's full old and new text; null marks a side the file lacks. */
export async function fetchSource(
  repo: string,
  args: string,
  path: string,
): Promise<{ old: string | null; new: string | null }> {
  const response = await fetch(`/api/source?${new URLSearchParams({ repo, args, path })}`);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as { old: string | null; new: string | null };
}

/** gunk: search a loaded review in all source or in the diff only. */
export async function fetchSearch(
  repo: string,
  args: string,
  q: string,
  scope: "source" | "diff",
): Promise<{ hits: WebSearchHit[]; truncated: boolean }> {
  const response = await fetch(`/api/search?${new URLSearchParams({ repo, args, q, scope })}`);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as { hits: WebSearchHit[]; truncated: boolean };
}

/** gunk: one entry of the theme picker. */
export interface WebThemeChoice {
  id: string;
  name: string;
  appearance: "dark" | "light";
}

/** gunk: list the themes the page can use. */
export async function fetchThemes(): Promise<WebThemeChoice[]> {
  const response = await fetch("/api/themes");
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as WebThemeChoice[];
}

/** gunk: read one theme's appearance and page colors. */
export async function fetchTheme(
  id: string,
): Promise<Pick<WebPreferences, "theme" | "appearance" | "colors">> {
  const response = await fetch(`/api/theme?${new URLSearchParams({ id })}`);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as Pick<WebPreferences, "theme" | "appearance" | "colors">;
}

/** GET one JSON API path; throw the server's message when it refuses. */
async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as T;
}

/** gunk: the last commits of the repo, for the commit picker. */
export function fetchCommits(repo: string) {
  return getJson<
    {
      sha: string;
      short: string;
      subject: string;
      author: string;
      when: string;
      files: number;
      additions: number;
      deletions: number;
    }[]
  >(`/api/commits?${new URLSearchParams({ repo })}`);
}

/** gunk: the repo's worktrees and the refs a review can start from, for the review picker. */
export function fetchTargets(repo: string) {
  return getJson<{ worktrees: { path: string; branch: string }[]; refs: string[] }>(
    `/api/targets?${new URLSearchParams({ repo })}`,
  );
}

/** POST one JSON body; throw the server's message when it refuses, else return the response. */
async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await response.text());
  return response;
}

/** gunk: open one file in the editor at `line`; returns the edit id to poll. */
export async function postEdit(repo: string, args: string, path: string, line: number) {
  const response = await post("/api/edit", { repo, args, path, line });
  return ((await response.json()) as { id: string }).id;
}

/** gunk: what one edit does now; see WebEditState on the server. */
export function fetchEditState(id: string) {
  return getJson<
    | { state: "editing" }
    | { state: "failed"; message: string }
    | { state: "done"; committable: boolean }
  >(`/api/edit?${new URLSearchParams({ id })}`);
}

/** gunk: ask Claude for a commit message for one edited file. */
export async function postSuggest(repo: string, args: string, path: string) {
  const response = await post("/api/suggest", { repo, args, path });
  return ((await response.json()) as { message: string }).message;
}

/** gunk: commit only one file; returns git's error text, or null. */
export async function postCommit(repo: string, args: string, path: string, message: string) {
  const response = await post("/api/commit", { repo, args, path, message });
  return ((await response.json()) as { error: string | null }).error;
}

/** gunk: mark one file viewed at its patch hash, or clear its mark with null. */
export async function postViewed(repo: string, path: string, hash: string | null) {
  await post("/api/viewed", { repo, path, hash });
}

/** gunk: save or delete notes in the worktree's notes file, which the TUI shares. */
export async function postNotes(
  repo: string,
  changes: Array<{ upsert: WebNote } | { remove: string }>,
) {
  await post("/api/notes", { repo, changes });
}
