import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { isGitWorktree, resolveGitBranch } from "@hunk/git";
import { loadAppBootstrap } from "../../core/changeset/loaders";
import type { SavedNoteChange } from "../../core/review/savedNotes";
import { resolveCanonicalPath } from "../../core/run/paths";
import { hashPatch } from "../../extensions/default/viewed/src/patchHash";
import {
  readRepoFiles,
  resolveViewedFilePath,
  writeRepoFiles,
} from "../../extensions/default/viewed/src/viewedFile";
import page from "../../web/index.html";
import type { WebReview } from "../../web/types";
import { parseCli } from "../cli";
import {
  mergeSavedNotes,
  readSavedNotes,
  resolveNotesStateDir,
  resolveSavedNotesPath,
} from "../savedNotesFile";
import { getBundledVcsCatalog } from "../vcsCatalog";

const REVIEW_KINDS = new Set(["vcs", "show", "stash-show"]);

/** Check that `repo` names an existing directory by its absolute path, and return it canonical. */
function requireRepo(repo: string) {
  if (!isAbsolute(repo) || !statSync(repo, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`repo must name an existing directory by its absolute path: ${repo}`);
  }
  return resolveCanonicalPath(repo);
}

/** The viewed marks file the TUI's hunk-viewed extension reads and writes. */
function viewedFilePath() {
  return resolveViewedFilePath(process.env, process.platform, homedir());
}

/**
 * The notes file of the worktree and branch, as the TUI resolves it, or null when `repo` is not
 * a git worktree.
 */
function notesTarget(repo: string) {
  if (!isGitWorktree(repo)) return null;
  const branch = resolveGitBranch(repo) ?? "detached";
  const stateDir = resolveNotesStateDir(process.env, process.platform, homedir());
  return { branch, filePath: resolveSavedNotesPath(stateDir, repo, branch) };
}

/**
 * gunk: turn `?repo=<worktree>&args=diff+origin/main+HEAD` into the review the same
 * `gunk diff origin/main HEAD` shows in a terminal, with the viewed marks and saved notes the TUI
 * keeps for that worktree. Only read-only review commands pass.
 */
export async function loadWebReview(repoParam: string, args: string): Promise<WebReview> {
  const repo = requireRepo(repoParam);
  const tokens = args.split(/\s+/).filter(Boolean);
  const input = await parseCli(["gunk", "gunk", ...tokens]);
  if (!REVIEW_KINDS.has(input.kind)) {
    throw new Error("args must be a gunk diff, show or stash show command.");
  }
  const bootstrap = await loadAppBootstrap(input as Parameters<typeof loadAppBootstrap>[0], {
    cwd: repo,
    vcsCatalog: getBundledVcsCatalog(),
  });
  const notes = notesTarget(repo);
  return {
    title: bootstrap.changeset.title,
    files: bootstrap.changeset.files.map((file) => ({
      id: file.id,
      path: file.path,
      previousPath: file.previousPath,
      patch: file.patch,
      patchHash: hashPatch(file.patch),
      additions: file.stats.additions,
      deletions: file.stats.deletions,
      isBinary: file.isBinary ?? false,
    })),
    viewed: readRepoFiles(viewedFilePath(), repo, () => {}),
    notes: notes ? readSavedNotes(notes.filePath) : null,
  };
}

/** Mark `path` viewed at `hash`, or clear its mark when `hash` is null. */
export function setWebViewed(repoParam: string, path: string, hash: string | null) {
  const repo = requireRepo(repoParam);
  const file = viewedFilePath();
  const { [path]: _previous, ...files } = readRepoFiles(file, repo, () => {});
  const now = new Date();
  writeRepoFiles(
    file,
    repo,
    hash ? { ...files, [path]: { hash, at: now.toISOString() } } : files,
    now,
    () => {},
  );
}

/** Apply note upserts and deletions to the worktree's notes file. */
export function changeWebNotes(repoParam: string, changes: SavedNoteChange[]) {
  const repo = requireRepo(repoParam);
  const target = notesTarget(repo);
  if (!target) throw new Error(`notes need a git worktree: ${repo}`);
  mergeSavedNotes(target.filePath, repo, target.branch, changes, new Date());
}

/**
 * gunk: serve the browser diff viewer on loopback. The page is static; the API reads reviews and
 * writes viewed marks and notes. A Host check stops DNS-rebinding pages; writes also need a JSON
 * body from this origin, so another site cannot post a form at them.
 */
export async function serveWebViewer(port: number) {
  const origins = [`127.0.0.1:${port}`, `localhost:${port}`];
  const allowedHosts = new Set(origins);
  const allowedOrigins = new Set(origins.map((host) => `http://${host}`));

  /** Wrap one API handler: refuse foreign hosts, and foreign origins for writes; errors become 400. */
  const api =
    (write: boolean, handle: (request: Request) => Promise<Response>) =>
    async (request: Request) => {
      if (!allowedHosts.has(request.headers.get("host") ?? "")) {
        return new Response("Forbidden host", { status: 403 });
      }
      if (
        write &&
        (!allowedOrigins.has(request.headers.get("origin") ?? "") ||
          !request.headers.get("content-type")?.startsWith("application/json"))
      ) {
        return new Response("Forbidden origin", { status: 403 });
      }
      try {
        return await handle(request);
      } catch (error) {
        return new Response(error instanceof Error ? error.message : String(error), {
          status: 400,
        });
      }
    };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    development: false,
    port,
    routes: {
      "/": page,
      "/api/review": {
        GET: api(false, async (request) => {
          const url = new URL(request.url);
          return Response.json(
            await loadWebReview(
              url.searchParams.get("repo") ?? "",
              url.searchParams.get("args") ?? "",
            ),
          );
        }),
      },
      "/api/viewed": {
        POST: api(true, async (request) => {
          const body = (await request.json()) as {
            repo: string;
            path: string;
            hash: string | null;
          };
          setWebViewed(body.repo, String(body.path), body.hash ? String(body.hash) : null);
          return new Response(null, { status: 204 });
        }),
      },
      "/api/notes": {
        POST: api(true, async (request) => {
          const body = (await request.json()) as { repo: string; changes: SavedNoteChange[] };
          changeWebNotes(body.repo, body.changes);
          return new Response(null, { status: 204 });
        }),
      },
    },
  });
  process.stdout.write(
    `gunk web: http://127.0.0.1:${server.port}/?repo=<worktree>&args=diff+<base>+HEAD\n`,
  );
  await new Promise(() => {});
}
