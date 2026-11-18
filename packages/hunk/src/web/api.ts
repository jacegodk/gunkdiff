import type { WebNote, WebReview, WebSearchHit } from "./types";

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

/** POST one JSON body; throw the server's message when it refuses. */
async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await response.text());
}

/** gunk: mark one file viewed at its patch hash, or clear its mark with null. */
export function postViewed(repo: string, path: string, hash: string | null) {
  return post("/api/viewed", { repo, path, hash });
}

/** gunk: save or delete notes in the worktree's notes file, which the TUI shares. */
export function postNotes(repo: string, changes: Array<{ upsert: WebNote } | { remove: string }>) {
  return post("/api/notes", { repo, changes });
}
