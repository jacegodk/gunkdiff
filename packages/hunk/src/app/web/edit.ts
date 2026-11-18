import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { buildEditorCommand, shouldSuspendForEditor } from "../../core/run/editorCommand";
import {
  commitFile,
  fileHasUncommittedEdit,
  reviewEndsAtCommit,
  suggestCommitMessage,
} from "../commitEdit";
import { keptReview } from "./kept";

/** gunk: what one `e` edit from the page is doing. */
export type WebEditState =
  | { state: "editing" }
  | { state: "failed"; message: string }
  /** `committable` is true when the review ends at a commit and the file now differs from HEAD. */
  | { state: "done"; committable: boolean };

/** Running and finished edits by id; a finished edit is read once and then dropped. */
const edits = new Map<string, WebEditState>();
let nextEditId = 0;

/**
 * The editor the service runs: $VISUAL, then $EDITOR (copied in by `gunk web start`), else
 * nano. A terminal editor opens in a new terminal window ($GUNK_WEB_TERMINAL, else kitty),
 * since the service has no terminal of its own.
 */
function editorInvocation(filePath: string, line: number) {
  const editor = process.env.VISUAL?.trim() || process.env.EDITOR?.trim() || "nano";
  const command = buildEditorCommand({ editor, filePath, line });
  // buildEditorCommand passes no line to nano, which takes the same `+line` as vi.
  if (/(^|\/)nano$/.test(command.command)) command.args.unshift(`+${line}`);
  const argv = [command.command, ...command.args];
  if (!shouldSuspendForEditor(editor)) return argv;
  const terminal = process.env.GUNK_WEB_TERMINAL?.trim() || "kitty";
  return [...terminal.split(/\s+/), "--", ...argv];
}

/**
 * gunk: open one file of a loaded review in the editor at `line`, as the TUI `e` does. Returns
 * an edit id; `webEditState` reports when the editor closes and whether the edit can be
 * committed. The path must stay inside the review's repository.
 */
export function startWebEdit(repoParam: string, args: string, path: string, line: number) {
  const review = keptReview(repoParam, args);
  if (!review.files.some((file) => file.path === path)) {
    throw new Error(`${path} is not in this review.`);
  }
  const filePath = resolve(review.repoRoot, path);
  if (!filePath.startsWith(review.repoRoot + sep)) throw new Error(`${path} is outside the repo.`);
  if (!existsSync(filePath)) throw new Error(`Cannot edit ${path}: it does not exist on disk.`);

  const id = String(++nextEditId);
  edits.set(id, { state: "editing" });
  let child;
  try {
    child = Bun.spawn(editorInvocation(filePath, Math.max(1, line)), {
      cwd: review.repoRoot,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
  } catch (error) {
    edits.delete(id);
    throw new Error(`Cannot start the editor: ${error instanceof Error ? error.message : error}`);
  }
  void Promise.all([new Response(child.stderr).text(), child.exited]).then(
    async ([stderr, exitCode]) => {
      if (exitCode !== 0) {
        edits.set(id, {
          state: "failed",
          message: `The editor exited with status ${exitCode}: ${stderr.trim().split("\n").at(-1) ?? ""}`,
        });
        return;
      }
      const committable =
        reviewEndsAtCommit(review.input) && (await fileHasUncommittedEdit(review.repoRoot, path));
      edits.set(id, { state: "done", committable });
    },
  );
  return id;
}

/** Report one edit; a finished or failed edit is forgotten once reported. */
export function webEditState(id: string): WebEditState {
  const state = edits.get(id);
  if (!state) throw new Error("Unknown edit.");
  if (state.state !== "editing") edits.delete(id);
  return state;
}

/** gunk: ask Claude for a commit subject for one edited file of a loaded review. */
export function suggestWebCommitMessage(repoParam: string, args: string, path: string) {
  return suggestCommitMessage(keptReview(repoParam, args).repoRoot, path);
}

/** gunk: commit only `path` with `message`; returns git's error text, or null. */
export function commitWebEdit(repoParam: string, args: string, path: string, message: string) {
  const review = keptReview(repoParam, args);
  if (!review.files.some((file) => file.path === path)) {
    throw new Error(`${path} is not in this review.`);
  }
  if (!message.trim()) throw new Error("The commit message is empty.");
  return commitFile(review.repoRoot, path, message.trim());
}
