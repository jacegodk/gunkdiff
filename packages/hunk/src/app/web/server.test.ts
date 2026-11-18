import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCli } from "../cli";
import { loadWebReview } from "./server";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Make a repo with two commits; the second changes a.txt. */
function createWebTestRepo() {
  const dir = mkdtempSync(join(tmpdir(), "gunk-web-"));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("commit", "-qam", "edit");
  return dir;
}

describe("loadWebReview", () => {
  test("loads the review a gunk diff command names", async () => {
    const review = await loadWebReview(createWebTestRepo(), "diff HEAD~1 HEAD");

    expect(review.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(review.files[0]!.patch).toContain("+two");
    expect(review.files[0]!).toMatchObject({ additions: 1, deletions: 1, isBinary: false });
  });

  test("refuses a relative repo path", async () => {
    await expect(loadWebReview("some/repo", "diff HEAD~1 HEAD")).rejects.toThrow("absolute path");
  });

  test("refuses commands that are not a diff, show or stash show", async () => {
    await expect(loadWebReview(createWebTestRepo(), "patch /etc/passwd")).rejects.toThrow(
      "args must be",
    );
  });
});

describe("gunk web", () => {
  test("parses the default and an explicit port", async () => {
    expect(await parseCli(["bun", "gunk", "web"])).toEqual({ kind: "web-serve", port: 7421 });
    expect(await parseCli(["bun", "gunk", "web", "--port", "8000"])).toEqual({
      kind: "web-serve",
      port: 8000,
    });
  });

  test("refuses a bad port", async () => {
    await expect(parseCli(["bun", "gunk", "web", "--port", "x"])).rejects.toThrow("Usage");
  });
});
