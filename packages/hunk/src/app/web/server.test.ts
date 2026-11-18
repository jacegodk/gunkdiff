import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCli } from "../cli";
import { loadWebReview } from "./server";
import { webServiceUnit } from "./service";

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
  test("parses serve, start and stop with the default or an explicit port", async () => {
    const web = (...args: string[]) => parseCli(["bun", "gunk", "web", ...args]);
    expect(await web()).toEqual({ kind: "web-serve", action: "serve", port: 7421 });
    expect(await web("--port", "8000")).toEqual({ kind: "web-serve", action: "serve", port: 8000 });
    expect(await web("start", "--port", "8000")).toEqual({
      kind: "web-serve",
      action: "start",
      port: 8000,
    });
    expect(await web("stop")).toEqual({ kind: "web-serve", action: "stop", port: 7421 });
  });

  test("refuses a bad port and a port for stop", async () => {
    await expect(parseCli(["bun", "gunk", "web", "--port", "x"])).rejects.toThrow("Usage");
    await expect(parseCli(["bun", "gunk", "web", "stop", "--port", "8000"])).rejects.toThrow(
      "Usage",
    );
  });
});

describe("webServiceUnit", () => {
  test("runs gunk web on the port and quotes each part of the command", () => {
    const unit = webServiceUnit(["/home/me/my bin/gunk"], 8000);

    expect(unit).toContain('ExecStart="/home/me/my bin/gunk" "web" "--port" "8000"\n');
    expect(unit).toContain("WantedBy=default.target");
  });
});
