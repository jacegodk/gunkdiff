import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCli } from "../cli";
import { changeWebNotes, loadWebReview, searchWebReview, setWebViewed } from "./server";
import { webServiceUnit } from "./service";

const dirs: string[] = [];
const savedEnv = { state: process.env.XDG_STATE_HOME, config: process.env.XDG_CONFIG_HOME };
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of [
    ["XDG_STATE_HOME", savedEnv.state],
    ["XDG_CONFIG_HOME", savedEnv.config],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Point the viewed and notes files at a fresh folder; return it. */
function useTestStateHome() {
  const dir = mkdtempSync(join(tmpdir(), "gunk-web-state-"));
  dirs.push(dir);
  process.env.XDG_STATE_HOME = dir;
  return dir;
}

/** Make a repo with two commits; the second changes a.txt. */
function createWebTestRepo() {
  const dir = mkdtempSync(join(tmpdir(), "gunk-web-"));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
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

  test("shares viewed marks and notes with the TUI's files", async () => {
    const state = useTestStateHome();
    const repo = createWebTestRepo();
    const first = await loadWebReview(repo, "diff HEAD~1 HEAD");
    const file = first.files[0]!;

    setWebViewed(repo, file.path, file.patchHash);
    const note = {
      id: "user:1-1",
      filePath: "a.txt",
      hunkIndex: 0,
      side: "new" as const,
      line: 1,
      body: "why two?",
      at: new Date().toISOString(),
    };
    changeWebNotes(repo, [{ upsert: note }]);
    const second = await loadWebReview(repo, "diff HEAD~1 HEAD");

    expect(second.viewed["a.txt"]?.hash).toBe(file.patchHash);
    expect(second.notes).toEqual([note]);
    const viewedFile = JSON.parse(readFileSync(join(state, "hunk", "viewed.json"), "utf8"));
    expect(Object.keys(viewedFile.repos)).toHaveLength(1);
    const [hashDir] = readdirSync(join(state, "hunk", "notes"));
    expect(readdirSync(join(state, "hunk", "notes", hashDir!))).toEqual(["main.json"]);

    setWebViewed(repo, file.path, null);
    changeWebNotes(repo, [{ remove: note.id }]);
    const third = await loadWebReview(repo, "diff HEAD~1 HEAD");
    expect(third.viewed).toEqual({});
    expect(third.notes).toEqual([]);
  });

  test("takes theme and layout from config.toml, with page colors from the theme", async () => {
    const config = mkdtempSync(join(tmpdir(), "gunk-web-config-"));
    dirs.push(config);
    mkdirSync(join(config, "hunk"));
    writeFileSync(
      join(config, "hunk", "config.toml"),
      'theme = "github-light"\nmode = "unified"\n',
    );
    process.env.XDG_CONFIG_HOME = config;

    const { preferences } = await loadWebReview(createWebTestRepo(), "diff HEAD~1 HEAD");

    expect(preferences).toMatchObject({
      theme: "github-light",
      appearance: "light",
      mode: "unified",
    });
    expect(preferences.colors.bg).toBe("#fff");
  });

  test("searches all source or only the diff", async () => {
    const repo = createWebTestRepo();
    writeFileSync(join(repo, "a.txt"), "two\nkeep\n");
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "more"], {
      cwd: repo,
    });
    await loadWebReview(repo, "diff HEAD~1 HEAD");

    const source = await searchWebReview(repo, "diff HEAD~1 HEAD", "TWO", "source");
    const diff = await searchWebReview(repo, "diff HEAD~1 HEAD", "two", "diff");

    expect(source.hits).toEqual([{ path: "a.txt", side: "new", line: 1, text: "two" }]);
    expect(diff.hits).toEqual([{ path: "a.txt", side: "new", line: 1, text: "two" }]);
    expect((await searchWebReview(repo, "diff HEAD~1 HEAD", "keep", "diff")).hits).toEqual([
      { path: "a.txt", side: "new", line: 2, text: "keep" },
    ]);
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

  test("copies PATH and the editor variables, escaping % for systemd", () => {
    const unit = webServiceUnit(["/bin/gunk"], 7421, {
      PATH: "/a:/b",
      EDITOR: "nano",
      HOME: "/home/me",
      GUNK_WEB_TERMINAL: "kitty %x",
    });

    expect(unit).toContain('Environment="PATH=/a:/b"\n');
    expect(unit).toContain('Environment="EDITOR=nano"\n');
    expect(unit).toContain('Environment="GUNK_WEB_TERMINAL=kitty %%x"\n');
    expect(unit).not.toContain("HOME");
  });
});
