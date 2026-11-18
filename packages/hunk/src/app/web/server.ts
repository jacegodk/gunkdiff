import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { loadAppBootstrap } from "../../core/changeset/loaders";
import { parseCli } from "../cli";
import { getBundledVcsCatalog } from "../vcsCatalog";
import page from "../../web/index.html";
import type { WebReview } from "../../web/types";

const REVIEW_KINDS = new Set(["vcs", "show", "stash-show"]);

/**
 * gunk: turn `?repo=<worktree>&args=diff+origin/main+HEAD` into the review the same
 * `gunk diff origin/main HEAD` shows in a terminal. Only read-only review commands pass.
 */
export async function loadWebReview(repo: string, args: string): Promise<WebReview> {
  if (!isAbsolute(repo) || !statSync(repo, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`repo must name an existing directory by its absolute path: ${repo}`);
  }
  const tokens = args.split(/\s+/).filter(Boolean);
  const input = await parseCli(["gunk", "gunk", ...tokens]);
  if (!REVIEW_KINDS.has(input.kind)) {
    throw new Error("args must be a gunk diff, show or stash show command.");
  }
  const bootstrap = await loadAppBootstrap(input as Parameters<typeof loadAppBootstrap>[0], {
    cwd: repo,
    vcsCatalog: getBundledVcsCatalog(),
  });
  return {
    title: bootstrap.changeset.title,
    files: bootstrap.changeset.files.map((file) => ({
      id: file.id,
      path: file.path,
      previousPath: file.previousPath,
      patch: file.patch,
      additions: file.stats.additions,
      deletions: file.stats.deletions,
      isBinary: file.isBinary ?? false,
    })),
  };
}

/**
 * gunk: serve the browser diff viewer on loopback. The page is static; `/api/review` loads one
 * review per request. A Host check stops DNS-rebinding pages from reading reviews.
 */
export async function serveWebViewer(port: number) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    development: false,
    port,
    routes: {
      "/": page,
      "/api/review": async (request) => {
        if (!allowedHosts.has(request.headers.get("host") ?? "")) {
          return new Response("Forbidden host", { status: 403 });
        }
        const url = new URL(request.url);
        try {
          return Response.json(
            await loadWebReview(
              url.searchParams.get("repo") ?? "",
              url.searchParams.get("args") ?? "",
            ),
          );
        } catch (error) {
          return new Response(error instanceof Error ? error.message : String(error), {
            status: 400,
          });
        }
      },
    },
  });
  process.stdout.write(
    `gunk web: http://127.0.0.1:${server.port}/?repo=<worktree>&args=diff+<base>+HEAD\n`,
  );
  await new Promise(() => {});
}
