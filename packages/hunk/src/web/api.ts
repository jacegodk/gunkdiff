import type { WebNote, WebReview } from "./types";

/** gunk: load one review from the `gunk web` server. */
export async function fetchReview(repo: string, args: string): Promise<WebReview> {
  const response = await fetch(`/api/review?${new URLSearchParams({ repo, args })}`);
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as WebReview;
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
