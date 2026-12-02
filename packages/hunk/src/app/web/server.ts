import { homedir } from "node:os";
import { isGitWorktree, resolveGitBranch } from "@hunk/git";
import { loadAppBootstrap } from "../../core/changeset/loaders";
import type { SavedNoteChange } from "../../core/review/savedNotes";
import { resolveConfiguredCliInput } from "../../core/run/config";
import type { CliInput, CommonOptions } from "../../core/run/commandInputs";
import { bundledThemes, bundledThemesInfo } from "shiki";
import { hashPatch } from "../../extensions/default/viewed/src/patchHash";
import {
  readRepoFiles,
  resolveViewedFilePath,
  writeRepoFiles,
} from "../../extensions/default/viewed/src/viewedFile";
import page from "../../web/index.html";
import type { WebPreferences, WebReview, WebSearchHit } from "../../web/types";
import { parseCli } from "../cli";
import {
  mergeSavedNotes,
  readSavedNotes,
  resolveNotesStateDir,
  resolveSavedNotesPath,
} from "../savedNotesFile";
import { getBundledVcsCatalog } from "../vcsCatalog";
import { commitWebEdit, startWebEdit, suggestWebCommitMessage, webEditState } from "./edit";
import { keepReview, keptReview, requireRepo } from "./kept";

const REVIEW_KINDS = new Set(["vcs", "show", "stash-show"]);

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

const FALLBACK_THEME = "github-dark-dimmed";

/** The first of `keys` that the theme defines a color for. */
function themeColor(colors: Record<string, string>, ...keys: string[]) {
  for (const key of keys) if (colors[key]) return colors[key];
  return undefined;
}

/**
 * gunk: the view settings the TUI reads from config.toml (theme, layout, line numbers, wrap),
 * plus the page colors taken from the same theme, so the chrome matches the diff.
 */
async function webPreferences(options: CommonOptions): Promise<WebPreferences> {
  return {
    ...(await webTheme(options.theme)),
    mode: options.mode ?? "auto",
    lineNumbers: options.lineNumbers ?? true,
    wrapLines: options.wrapLines ?? false,
    hunkHeaders: options.hunkHeaders ?? true,
    agentNotes: options.agentNotes ?? true,
  };
}

/** gunk: every theme the page can use, dark ones first, for the ctrl+t theme picker. */
export function webThemeList() {
  return [...bundledThemesInfo]
    .sort((a, b) => (a.type === b.type ? a.id.localeCompare(b.id) : a.type === "dark" ? -1 : 1))
    .map((info) => ({ id: info.id, name: info.displayName, appearance: info.type }));
}

/** gunk: one theme's id, appearance and page colors; an unknown id gives the fallback theme. */
export async function webTheme(
  themeId: string | undefined,
): Promise<Pick<WebPreferences, "theme" | "appearance" | "colors">> {
  const theme = themeId && themeId in bundledThemes ? themeId : FALLBACK_THEME;
  const info = bundledThemesInfo.find((candidate) => candidate.id === theme);
  const loaded = await bundledThemes[theme as keyof typeof bundledThemes]();
  const colors = (loaded.default.colors ?? {}) as Record<string, string>;
  return {
    theme,
    appearance: info?.type === "light" ? "light" : "dark",
    colors: {
      bg: themeColor(colors, "editor.background"),
      panel: themeColor(colors, "sideBar.background", "editorGroupHeader.tabsBackground"),
      raised: themeColor(colors, "list.hoverBackground", "editor.lineHighlightBackground"),
      border: themeColor(colors, "panel.border", "editorGroup.border", "sideBar.border"),
      text: themeColor(colors, "editor.foreground", "foreground"),
      muted: themeColor(colors, "descriptionForeground", "editorLineNumber.foreground"),
      accent: themeColor(colors, "focusBorder", "textLink.foreground", "button.background"),
    },
  };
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
  // Apply config.toml like the TUI does, so excludes, theme and layout match.
  const configured = resolveConfiguredCliInput(input as Parameters<typeof loadAppBootstrap>[0], {
    cwd: repo,
    vcsCatalog: getBundledVcsCatalog(),
  });
  const bootstrap = await loadAppBootstrap(configured.input, {
    cwd: repo,
    vcsCatalog: getBundledVcsCatalog(),
  });
  keepReview(`${repo}\n${args}`, {
    files: bootstrap.changeset.files,
    repoRoot: bootstrap.reloadContext.repoRoot ?? repo,
    input: bootstrap.input,
  });
  const notes = notesTarget(repo);
  return {
    title: bootstrap.changeset.title,
    commit: await reviewCommit(repo, bootstrap.input),
    files: bootstrap.changeset.files.map((file) => ({
      id: file.id,
      path: file.path,
      previousPath: file.previousPath,
      patch: file.patch,
      patchHash: hashPatch(file.patch),
      additions: file.stats.additions,
      deletions: file.stats.deletions,
      isBinary: file.isBinary ?? false,
      agent: file.agent
        ? {
            summary: file.agent.summary,
            notes: file.agent.annotations.map((note) => ({
              title: note.title,
              summary: note.summary,
              rationale: note.rationale,
              author: note.author,
              confidence: note.confidence,
              at: note.newRange
                ? { side: "new" as const, line: note.newRange[0] }
                : note.oldRange
                  ? { side: "old" as const, line: note.oldRange[0] }
                  : null,
            })),
          }
        : null,
    })),
    viewed: readRepoFiles(viewedFilePath(), repo, () => {}),
    notes: notes ? readSavedNotes(notes.filePath) : null,
    preferences: await webPreferences(configured.input.options),
  };
}

/**
 * Read the full old and new text of one file of a loaded review, so the page can show context
 * beyond the hunks. A side that does not exist (an added or deleted file) reads as null. The
 * review must be loaded first; a review that dropped out of memory asks for a reload.
 */
export async function loadWebSource(repoParam: string, args: string, path: string) {
  const { files } = keptReview(repoParam, args);
  const fetcher = files.find((file) => file.path === path)?.sourceFetcher;
  if (!fetcher) throw new Error(`No source text for ${path}.`);
  const [oldText, newText] = await Promise.all([
    fetcher.getFullText("old"),
    fetcher.getFullText("new"),
  ]);
  return { old: oldText, new: newText };
}

/** Most hits one search returns; the page says when it stopped there. */
const MAX_SEARCH_HITS = 2000;

/** List the lines of one patch with the side and line number each one shows at. */
function patchLines(patch: string) {
  const lines: { side: "old" | "new"; line: number; text: string }[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
    } else if (!inHunk || raw.startsWith("\\")) {
      continue;
    } else if (raw.startsWith("-")) {
      lines.push({ side: "old", line: oldLine++, text: raw.slice(1) });
    } else if (raw.startsWith("+")) {
      lines.push({ side: "new", line: newLine++, text: raw.slice(1) });
    } else {
      lines.push({ side: "new", line: newLine++, text: raw.slice(1) });
      oldLine++;
    }
  }
  return lines;
}

/**
 * gunk: find `query` (case-insensitive) in a loaded review, as the TUI search does. The "diff"
 * scope reads only the patch lines; the "source" scope reads each file's whole new text (the old
 * text for a deleted file), so it also finds lines outside the hunks.
 */
export async function searchWebReview(
  repoParam: string,
  args: string,
  query: string,
  scope: "source" | "diff",
) {
  const { files } = keptReview(repoParam, args);
  const needle = query.toLowerCase();
  const hits: WebSearchHit[] = [];
  if (!needle) return { hits, truncated: false };
  for (const file of files) {
    if (file.isBinary) continue;
    let lines = patchLines(file.patch);
    if (scope === "source" && file.sourceFetcher) {
      const newText = await file.sourceFetcher.getFullText("new").catch(() => null);
      const side = newText === null ? "old" : "new";
      const text =
        newText ?? (await file.sourceFetcher.getFullText("old").catch(() => null)) ?? null;
      if (text !== null) {
        lines = text.split("\n").map((line, index) => ({ side, line: index + 1, text: line }));
      }
    }
    for (const line of lines) {
      if (!line.text.toLowerCase().includes(needle)) continue;
      hits.push({ path: file.path, ...line });
      if (hits.length >= MAX_SEARCH_HITS) return { hits, truncated: true };
    }
  }
  return { hits, truncated: false };
}

/**
 * gunk: the subject of the newest commit a review shows, and how many commits it spans; null when
 * the review ends at the working tree or git cannot answer (jj, Sapling).
 */
async function reviewCommit(repo: string, input: CliInput) {
  let from: string | undefined;
  let to: string;
  if (input.kind === "show") to = input.ref ?? "HEAD";
  else if (input.kind === "vcs" && input.rangeEndpoints) ({ from, to } = input.rangeEndpoints);
  else if (input.kind === "vcs" && input.range?.includes("..")) {
    [from, to = ""] = input.range.split(/\.\.\.?/);
    to ||= "HEAD";
  } else return null;
  try {
    const subject = (await git(repo, "log", "-1", "--format=%s", to, "--")).trim();
    const count = from
      ? Number((await git(repo, "rev-list", "--count", `${from}..${to}`, "--")).trim())
      : 1;
    return { subject, count };
  } catch {
    return null;
  }
}

/** Run one read-only git command in `repo`; throw git's message when it fails. */
async function git(repo: string, ...args: string[]) {
  const child = Bun.spawn(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(stderr.trim() || `git ${args[0]} failed`);
  return stdout;
}

/** gunk: the last commits of `repo`'s HEAD, for the commit picker (ctrl+alt+p). */
export async function listWebCommits(repoParam: string) {
  const repo = requireRepo(repoParam);
  // Each commit starts with \x1e; --shortstat follows its line (none for a merge commit).
  const out = await git(
    repo,
    "log",
    "-300",
    "--shortstat",
    "--format=%x1e%H%x1f%h%x1f%s%x1f%an%x1f%ar",
  );
  const count = (text: string, word: RegExp) => Number(word.exec(text)?.[1] ?? 0);
  return out
    .split("\x1e")
    .filter(Boolean)
    .map((record) => {
      const cut = record.indexOf("\n");
      const head = cut < 0 ? record : record.slice(0, cut);
      const stat = cut < 0 ? "" : record.slice(cut);
      const [sha, short, subject, author, when] = head.split("\x1f");
      return {
        sha: sha!,
        short: short!,
        subject: subject ?? "",
        author: author ?? "",
        when: when ?? "",
        files: count(stat, /(\d+) files? changed/),
        additions: count(stat, /(\d+) insertions?/),
        deletions: count(stat, /(\d+) deletions?/),
      };
    });
}

/**
 * gunk: what the review picker (P) offers: the worktrees of `repo`'s repository with their
 * branches, and the refs a review can start from.
 */
export async function listWebReviewTargets(repoParam: string) {
  const repo = requireRepo(repoParam);
  const worktrees: { path: string; branch: string }[] = [];
  for (const block of (await git(repo, "worktree", "list", "--porcelain")).split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? "detached";
    if (path && !/^prunable/m.test(block)) worktrees.push({ path, branch });
  }
  const refs = (
    await git(
      repo,
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:short)",
      "refs/remotes",
      "refs/heads",
    )
  )
    .split("\n")
    .filter((ref) => ref && !ref.endsWith("/HEAD"));
  return { worktrees, refs };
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
    // A commit message from `claude -p` can take up to a minute.
    idleTimeout: 90,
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
      "/api/source": {
        GET: api(false, async (request) => {
          const url = new URL(request.url);
          return Response.json(
            await loadWebSource(
              url.searchParams.get("repo") ?? "",
              url.searchParams.get("args") ?? "",
              url.searchParams.get("path") ?? "",
            ),
          );
        }),
      },
      "/api/search": {
        GET: api(false, async (request) => {
          const url = new URL(request.url);
          return Response.json(
            await searchWebReview(
              url.searchParams.get("repo") ?? "",
              url.searchParams.get("args") ?? "",
              url.searchParams.get("q") ?? "",
              url.searchParams.get("scope") === "diff" ? "diff" : "source",
            ),
          );
        }),
      },
      "/api/commits": {
        GET: api(false, async (request) =>
          Response.json(await listWebCommits(new URL(request.url).searchParams.get("repo") ?? "")),
        ),
      },
      "/api/targets": {
        GET: api(false, async (request) =>
          Response.json(
            await listWebReviewTargets(new URL(request.url).searchParams.get("repo") ?? ""),
          ),
        ),
      },
      "/api/edit": {
        GET: api(false, async (request) =>
          Response.json(webEditState(new URL(request.url).searchParams.get("id") ?? "")),
        ),
        POST: api(true, async (request) => {
          const body = (await request.json()) as {
            repo: string;
            args: string;
            path: string;
            line: number;
          };
          return Response.json({
            id: startWebEdit(body.repo, body.args, String(body.path), Number(body.line) || 1),
          });
        }),
      },
      "/api/suggest": {
        POST: api(true, async (request) => {
          const body = (await request.json()) as { repo: string; args: string; path: string };
          return Response.json({
            message: await suggestWebCommitMessage(body.repo, body.args, String(body.path)),
          });
        }),
      },
      "/api/commit": {
        POST: api(true, async (request) => {
          const body = (await request.json()) as {
            repo: string;
            args: string;
            path: string;
            message: string;
          };
          const error = await commitWebEdit(
            body.repo,
            body.args,
            String(body.path),
            String(body.message),
          );
          return Response.json({ error });
        }),
      },
      "/api/themes": {
        GET: api(false, async () => Response.json(webThemeList())),
      },
      "/api/theme": {
        GET: api(false, async (request) =>
          Response.json(await webTheme(new URL(request.url).searchParams.get("id") ?? undefined)),
        ),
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
