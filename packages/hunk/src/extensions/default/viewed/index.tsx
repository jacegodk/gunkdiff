/**
 * hunk-viewed: GitLab-style "viewed" marks for hunk.
 *
 * `V` marks the selected file, folds it, and stays selected; on a viewed file it clears the
 * mark, unfolds it, and stays. `F` toggles the full-file view: the whole file as a diff with
 * unlimited context. `J` / `K` move to the next/previous file, walking every visible file in
 * every mode; viewed files are never skipped. `U` jumps to the next unviewed file, retargeting
 * instead of selecting while single-file mode is active. `o` toggles single-file mode, which shows only
 * one file at a time; inside it `,`/`.` retarget the previous/next file, a click in the pane
 * switches to that file, `t` finds any file of the review by name, and `J`/`K` retarget instead
 * of jumping the full review. A search started there keeps the mode, scans every file, and
 * switches the view to a hit in another file; Esc ends the search first, then the mode. Marks
 * persist per repo in the XDG state dir and reset when a file's patch changes. The pane replaces
 * hunk's files pane and shows marks and progress.
 *
 * `A` toggles expand-all: every file the full-file view can show opens in full, except viewed
 * files; off closes them all, also files opened with `F`. Per session.
 *
 * `ctrl+f`/`f3` open the bottom-bar search prompt, or jump to the next hit when a search is
 * already active; `ctrl+n`/`ctrl+p` step to the next/previous hit. Matches are painted by a line highlighter
 * in the normal diff and as accent spans in the full-file view; viewed files are excluded from
 * the scan.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type {
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionDiffFile,
  ExtensionEventContext,
  ExtensionKeyEvent,
  ExtensionKeyboardModeContext,
  ExtensionKeyboardModeKeyResult,
  ExtensionLineHighlight,
  HunkExtensionAPI,
} from "../../../extension-api";
import { matchesKey } from "../../../extension-api";
import { FOLDED_VIEW_ID, buildFoldedLayout } from "./src/foldedView";
import { findUnviewedNeighbor } from "./src/navigation";
import {
  getReviewMirror,
  setMirrorAllFiles,
  setMirrorFiles,
  setMirrorFilter,
  setMirrorResolvedLayout,
  setMirrorSelectedFileId,
  visibleFiles,
} from "./src/reviewMirror";
import {
  clearSearch,
  closePrompt,
  currentHit,
  editDraft,
  getSearchState,
  hasSearchDocument,
  openPrompt,
  pruneSearchFiles,
  rebuildHits,
  sameHit,
  scanFileHits,
  setQuery,
  setSearchDocument,
  type SearchHit,
  stepHit,
  toggleSearchScope,
} from "./src/search";
import {
  applySingleFileTransform,
  clearSingleFileReturn,
  enterSingleFile,
  exitSingleFile,
  findFilePaths,
  getSingleFileState,
  neighborPath,
  setSingleFilePaneRetarget,
  setSingleFileTarget,
} from "./src/singleFile";
import { FilesPane } from "./src/sidebar/FilesPane";
import { SearchBar } from "./src/sidebar/SearchBar";
import { readRepoFiles, resolveViewedFilePath, writeRepoFiles } from "./src/viewedFile";
import {
  clearRepo,
  getViewedState,
  isViewed,
  loadRepo,
  reconcileViewed,
  setPersist,
  toggleViewed,
} from "./src/viewedStore";

const FILES_PANE_ID = "files";
const SINGLE_MODE_ID = "single";
const SEARCH_PANE_ID = "search";
const SEARCH_PROMPT_MODE_ID = "search-prompt";
/**
 * Active while a search has hits: passes every key through, so the only thing it owns is the
 * host's Esc, which exits it and clears the search. Entering any other mode (the prompt, single
 * file) exits it too, with the same effect.
 */
const SEARCH_ACTIVE_MODE_ID = "search-active";
/** The command context the active search was started from; its controls clear it on Esc. */
let searchCtx: ExtensionCommandContext | null = null;
/**
 * gunk: a search started in single-file mode replaces that keyboard mode for its duration. This
 * flag tells the mode's exit to keep the single-file view, and the search's end to return to it.
 */
let singleSuspendedForSearch = false;
/** gunk: set while the mode is re-entered after a search, so its entry skips the reload. */
let resumingSingle = false;
/**
 * gunk: the context of the latest lifecycle event. Its navigation, dialogs and reload controls
 * stay valid until the next reload hands over a fresh one, so work that outlives a reload (a
 * search hit in another file, a pane click, the single-file `t` finder) reaches the review
 * through it.
 */
let liveReviewCtx: ExtensionEventContext | null = null;
/** gunk: set once a search hit switched the single-file view, which expires the search's command. */
let searchOutlivedItsReview = false;
const SEARCH_HIGHLIGHTER_ID = "search";
/** Hunk rejects a highlighter's whole mark set for a file above this; keep well under it. */
const MAX_MARKS_PER_FILE = 2000;
/** Cap marks on one line too, so one absurdly long or repetitive line can't eat the whole budget. */
const MAX_MARKS_PER_LINE = 100;

/** Poll `check` every 16 ms until it passes or `tries` runs out; returns whether it passed. */
async function waitFor(check: () => boolean, tries = 20): Promise<boolean> {
  for (let i = 0; i < tries; i += 1) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  return false;
}

/** Ids of the given files currently marked viewed: their folded row shows no marks, so a viewed file is never scanned. */
function viewedFileIds(files: readonly ExtensionDiffFile[]): Set<string> {
  const viewed = getViewedState();
  return new Set(files.filter((file) => isViewed(viewed, file)).map((file) => file.id));
}

/**
 * gunk: the files a search scans: the visible files, or every file of the review while
 * single-file mode shows only one of them.
 */
function searchFiles(): ExtensionDiffFile[] {
  const mirror = getReviewMirror();
  return getSingleFileState().active ? [...mirror.allFiles] : visibleFiles(mirror);
}

/** Rebuild the merged hit list from the searched files, excluding viewed ones. */
function rebuildVisibleHits(): void {
  const files = searchFiles();
  rebuildHits(files, { excludeFileIds: viewedFileIds(files) });
}

/** Rebuild the merged hit list from the currently visible files, only while a search is active. */
function rebuildHitsIfActive(): void {
  if (getSearchState().query !== "") rebuildVisibleHits();
}

/** Resolver for the open search prompt; settled by Enter (with the draft) or Esc (`null`). */
let promptResolve: ((value: string | null) => void) | null = null;

/**
 * gunk: read the source of every file a search will scan, once per file.
 *
 * A patch carries only what changed, so searching it misses the unchanged code an expansion
 * shows. Reading the file's own text makes the search answer for the whole file. A file with no
 * readable source (binary, too large, a piped patch) keeps its patch as the thing scanned.
 */
async function loadSearchDocuments(ctx: ExtensionCommandContext): Promise<void> {
  const visible = searchFiles();
  const skip = viewedFileIds(visible);
  for (const file of visible) {
    if (skip.has(file.id) || hasSearchDocument(file)) continue;
    if (file.isBinary || file.isTooLarge || file.changeType === "deleted") continue;
    // One unreadable file must not stop the search: it keeps its patch as the thing scanned,
    // and the next search tries it again.
    try {
      const document = await ctx.workspace.readDocument(file.id, "new");
      if (document !== null) setSearchDocument(file, document);
    } catch {
      continue;
    }
  }
}

/** Apply a submitted query: rebuild hits, refresh presentation, and reveal (or notice) the first pick. */
async function applySearch(ctx: ExtensionCommandContext, query: string): Promise<void> {
  setQuery(query);
  if (getSearchState().scope === "source") await loadSearchDocuments(ctx);
  rebuildVisibleHits();
  ctx.highlights.refresh(SEARCH_HIGHLIGHTER_ID);
  const hit = currentHit();
  if (hit) await revealHit(ctx, hit);
  else ctx.notify("No hits", "info");
  searchCtx = ctx;
  if (!ctx.keyboardModes.isActive(SEARCH_ACTIVE_MODE_ID)) {
    ctx.keyboardModes.enterMode(SEARCH_ACTIVE_MODE_ID);
  }
}

/**
 * gunk: return to single-file mode once a search started there is over. A no-op when the search
 * did not suspend the mode, or when the mode was left meanwhile.
 */
function resumeSingleAfterSearch(ctx: Pick<ExtensionCommandContext, "keyboardModes">): void {
  if (!singleSuspendedForSearch) return;
  singleSuspendedForSearch = false;
  if (!getSingleFileState().active) return;
  resumingSingle = true;
  try {
    ctx.keyboardModes.enterMode(SINGLE_MODE_ID);
  } finally {
    resumingSingle = false;
  }
}

/** Clear the active search, its highlights, its bottom-bar pane, and the mode that Esc exits. */
function applyClear(
  ctx: ExtensionCommandContext,
  highlights: ExtensionCommandContext["highlights"] = ctx.highlights,
): void {
  clearSearch();
  searchCtx = null;
  highlights.refresh(SEARCH_HIGHLIGHTER_ID);
  // gunk: a search that switched the single-file view outlived its command's review; the
  // latest reload's panes are the current ones.
  const panes = searchOutlivedItsReview ? (liveReviewCtx?.panes ?? ctx.panes) : ctx.panes;
  searchOutlivedItsReview = false;
  panes.close(SEARCH_PANE_ID);
  if (ctx.keyboardModes.isActive(SEARCH_ACTIVE_MODE_ID)) ctx.keyboardModes.exitMode();
}

/**
 * gunk: bring one hit on screen, opening the file first when only its source carries that line.
 *
 * Search answers for the whole file, so a pick can land in unchanged code the diff is still
 * hiding; showing the file whole is what makes that line exist on screen.
 */
/** gunk: what stepping to a hit needs; a keyboard mode (`n` / `N`) supplies it too. */
type HitStepContext = Pick<
  ExtensionCommandContext,
  "commands" | "highlights" | "navigation" | "notify"
>;

async function revealHit(ctx: HitStepContext, hit: SearchHit): Promise<void> {
  let fileId = hit.fileId;
  let navigation = ctx.navigation;
  // gunk: in single-file mode a hit in another file switches the view to that file first.
  const single = getSingleFileState();
  if (single.active && hit.filePath !== single.targetPath) {
    setSingleFileTarget(hit.filePath);
    searchOutlivedItsReview = true;
    if (!ctx.commands.execute("hunk.app.refresh")) {
      ctx.notify("This input cannot be reloaded, so the hit cannot be shown", "warning");
      return;
    }
    const shown = () => getReviewMirror().files.find((file) => file.path === hit.filePath);
    if (!(await waitFor(() => shown() !== undefined, 120))) return;
    fileId = shown()!.id;
    // The command's navigation expired with the reload; the reload's own context is current.
    navigation = liveReviewCtx?.navigation ?? navigation;
  }
  if (hit.hidden) {
    navigation.selectFile(fileId);
    await ctx.commands.execute("hunk.review.expandFile");
  }
  navigation.revealLine(fileId, hit.side, hit.line);
}

/**
 * Move to the next/previous hit, refreshing only the files whose marks actually changed (the
 * hit left, the hit landed on — a file can be both, or the two can differ, or there can be just
 * one when there was no previous pick), and revealing the new pick; notices ends and wraps.
 */
async function moveHit(ctx: HitStepContext, direction: 1 | -1): Promise<void> {
  const previous = currentHit();
  const step = stepHit(direction);
  if (!step) {
    ctx.notify("No hits", "info");
    return;
  }
  const fileIds = new Set(
    [previous?.fileId, step.hit.fileId].filter((id): id is string => id !== undefined),
  );
  for (const fileId of fileIds) {
    ctx.highlights.refresh(SEARCH_HIGHLIGHTER_ID, { fileId });
  }
  await revealHit(ctx, step.hit);
  if (step.wrapped)
    ctx.notify(direction === 1 ? "Wrapped to the first hit" : "Wrapped to the last hit", "info");
}

/**
 * Open the bottom-bar prompt seeded with `initial`, enter the typing mode, and await its
 * settlement. A no-op while the prompt is already open (e.g. `search`/`searchEdit` pressed again
 * mid-edit) rather than starting a second, competing prompt. `null` (Esc) leaves search state
 * untouched, closing the pane only if no query is active; an empty submit clears the search; any
 * other text runs it.
 */
async function runPrompt(ctx: ExtensionCommandContext, initial: string): Promise<void> {
  if (getSearchState().prompt.open) return;
  // The prompt mode would replace the search-active mode and clear the search mid-setup, closing
  // the pane this prompt is about to use; clear first, then build the prompt on a clean slate.
  if (getSearchState().query !== "") applyClear(ctx);
  // A resolver could be dangling here only from a bug elsewhere; settle it before starting a
  // fresh one so that promise never hangs forever.
  if (promptResolve) {
    promptResolve(null);
    promptResolve = null;
  }
  ctx.panes.open(SEARCH_PANE_ID);
  if (ctx.keyboardModes.isActive(SINGLE_MODE_ID)) singleSuspendedForSearch = true;
  if (!ctx.keyboardModes.enterMode(SEARCH_PROMPT_MODE_ID)) {
    closePrompt();
    ctx.panes.close(SEARCH_PANE_ID);
    ctx.notify("Could not open the search prompt", "warning");
    resumeSingleAfterSearch(ctx);
    return;
  }
  openPrompt(initial);
  const value = await new Promise<string | null>((resolve) => {
    promptResolve = resolve;
  });
  if (value === null) {
    if (getSearchState().query === "") ctx.panes.close(SEARCH_PANE_ID);
    resumeSingleAfterSearch(ctx);
    return;
  }
  if (value === "") {
    applyClear(ctx);
    resumeSingleAfterSearch(ctx);
    return;
  }
  await applySearch(ctx, value);
}

/** Register the hunk-viewed pane, commands, keyboard mode, and event handlers. */
export default function (hunk: HunkExtensionAPI) {
  const stateFilePath = resolveViewedFilePath(process.env, process.platform, homedir());
  // A fresh registration (a new session, or a test) starts with no review to reach.
  liveReviewCtx = null;
  singleSuspendedForSearch = false;
  searchOutlivedItsReview = false;
  let saveFailureNotified = false;

  /**
   * Load the marks for `cwd`'s repo from disk, and wire persistence to `notify`. A reload into a different repo (a new `startup` on the same
   * module instance) must reload marks and re-point saves at the new caller's `notify`,
   * not keep serving the previous repo's state under the new repo's identity.
   */
  function ensureRepoLoaded(cwd: string, notify: ExtensionContext["notify"]) {
    let repoKey: string;
    try {
      repoKey = realpathSync(cwd);
    } catch {
      repoKey = cwd;
    }
    // gunk: reread on every load and reload, so a new commit (which resets the marks) and
    // marks set from `gunk web` show up without a restart.
    loadRepo(repoKey, readRepoFiles(stateFilePath, repoKey, hunk.log));
    setPersist((key, files) => {
      try {
        writeRepoFiles(stateFilePath, key, files, new Date(), hunk.log);
        saveFailureNotified = false;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        hunk.log(`hunk-viewed: could not save ${stateFilePath}: ${message}`);
        if (!saveFailureNotified) {
          saveFailureNotified = true;
          notify(`hunk-viewed: could not save ${stateFilePath}: ${message}`, "warning");
        }
      }
    });
  }

  /**
   * Files to search for the next/previous unviewed neighbor around `selectedFileId`.
   *
   * Normally the mirrored, filtered visible set — but the mirror's filter is derived from
   * events and can lag the host's own filter state for one frame (e.g. right after a hard
   * session reload). If the selection the host gave us is not in that derived set, fall back
   * to the full file list so the jump still walks forward from the real selection instead of
   * `findUnviewedNeighbor` treating it as "not found" and restarting from index 0.
   */
  function navigationFiles(selectedFileId: string | null): ExtensionDiffFile[] {
    const visible = visibleFiles(getReviewMirror());
    if (selectedFileId !== null && !visible.some((file) => file.id === selectedFileId)) {
      return [...getReviewMirror().files];
    }
    return visible;
  }

  // The changeset transform only ever sees hunk's internal, unprojected files (no `changeType`
  // or `hunks`); those fields are filled in later, on the read-only payload the lifecycle events
  // carry. Cache that payload by path here so the transform can merge the fields back in when it
  // records `allFiles`. Left alone while single-file mode is active, since a mode-driven reload
  // only ever renders the one target file and would otherwise erase every other file's fields.
  let projectedByPath = new Map<string, ExtensionDiffFile>();
  function refreshProjectedFiles(files: readonly ExtensionDiffFile[]) {
    if (getSingleFileState().active) return;
    projectedByPath = new Map(files.map((file) => [file.path, file]));
  }

  /** gunk: switch the single-file view to `path` outside a command (pane click, `t` finder). */
  function retargetLive(path: string) {
    setSingleFileTarget(path);
    const ctx = liveReviewCtx;
    if (!ctx) return;
    void ctx.review.requestReload().then((result) => {
      if (!result.ok) ctx.notify(`Could not switch file: ${result.detail}`, "warning");
    });
  }
  setSingleFilePaneRetarget(retargetLive);

  /** gunk: `t` in single-file mode: name any file of the review and switch the view to it. */
  async function findFileInSingle() {
    const ctx = liveReviewCtx;
    if (!ctx) return;
    const query = await ctx.dialogs.input({ title: "Find a file", placeholder: "part of a path" });
    if (!query?.trim()) return;
    const paths = findFilePaths(getReviewMirror().allFiles, query);
    if (paths.length === 0) {
      ctx.notify(`No file matches "${query.trim()}"`, "info");
      return;
    }
    const path =
      paths.length === 1
        ? paths[0]!
        : await ctx.dialogs.select({ title: `Files matching "${query.trim()}"`, options: paths });
    if (path && getSingleFileState().active) retargetLive(path);
  }

  /** gunk: ids of the files whose search source stays worth keeping across this load. */
  function searchedFileIds(files: readonly ExtensionDiffFile[]) {
    return (getSingleFileState().active ? getReviewMirror().allFiles : files).map(
      (file) => file.id,
    );
  }

  hunk.on("startup", ({ cwd }, ctx) => {
    liveReviewCtx = ctx;
    ensureRepoLoaded(cwd, ctx.notify);
  });
  hunk.on("changeset_loaded", ({ changeset }, ctx) => {
    liveReviewCtx = ctx;
    ensureRepoLoaded(ctx.cwd, ctx.notify);
    setMirrorFiles(changeset.files);
    reconcileViewed(changeset.files);
    refreshProjectedFiles(changeset.files);
    pruneSearchFiles(searchedFileIds(changeset.files));
    rebuildHitsIfActive();
  });
  hunk.on("session_reload", ({ changeset }, ctx) => {
    liveReviewCtx = ctx;
    ensureRepoLoaded(ctx.cwd, ctx.notify);
    setMirrorFiles(changeset.files);
    reconcileViewed(changeset.files);
    refreshProjectedFiles(changeset.files);
    pruneSearchFiles(searchedFileIds(changeset.files));
    rebuildHitsIfActive();
    // The reload that follows leaving single-file mode: reselect the file that mode was showing,
    // scrolled to the top, instead of leaving the selection wherever it lands by default.
    const { returnPath } = getSingleFileState();
    if (returnPath) {
      const file = changeset.files.find((f) => f.path === returnPath);
      clearSingleFileReturn();
      // `session_reload` fires after every child layout effect for the new changeset has
      // committed, so a synchronous `selectFile` here would already resolve against the right
      // state. What is not settled yet is the *scroll*: folded/full file-view render plans
      // re-prepare asynchronously after a reload, so the header's top-of-file reveal can still
      // move after this handler returns. Select twice — once deferred past the current tick, and
      // once more once those plans have had time to resolve — since selecting an already-selected
      // file still bumps hunk's file-top reveal token and re-aligns the header. `ctx.navigation`
      // is a live guard, safe to call after the handler returns.
      if (file) {
        setTimeout(() => ctx.navigation.selectFile(file.id), 0);
        setTimeout(() => {
          // Only re-align if the user is still on the file this reselect is for: `,`/`.`/`J`/`K`
          // between the two timeouts already moved `selection_changed` on, and firing here
          // unconditionally would yank the selection back to the file they left.
          const { selectedFileId } = getReviewMirror();
          if (selectedFileId === null || selectedFileId === file.id)
            ctx.navigation.selectFile(file.id);
        }, 60);
      }
    }
  });
  hunk.on("selection_changed", ({ fileId }) => setMirrorSelectedFileId(fileId));
  hunk.on("filter_changed", ({ filter }) => {
    setMirrorFilter(filter);
    rebuildHitsIfActive();
  });
  hunk.on("layout_changed", ({ layout }) => setMirrorResolvedLayout(layout));

  hunk.transformChangeset((changeset) => {
    setMirrorAllFiles(
      changeset.files.map((file) => {
        const projected = projectedByPath.get(file.path);
        return {
          id: file.id,
          path: file.path,
          previousPath: file.previousPath,
          patch: file.patch,
          stats: file.stats,
          statsTruncated: file.statsTruncated,
          isUntracked: file.isUntracked,
          isBinary: file.isBinary,
          agent: file.agent ?? null,
          metadata: {},
          changeType: projected?.changeType,
          hunks: projected?.hunks,
        } satisfies ExtensionDiffFile;
      }),
    );
    return applySingleFileTransform(changeset, getSingleFileState());
  });

  /**
   * Point single-file mode at `path` and reload so the transform applies. Warns instead of
   * silently doing nothing when the current input cannot be reloaded (e.g. a piped patch).
   */
  function retarget(
    path: string,
    execute: (commandId: string) => boolean,
    notify: ExtensionContext["notify"],
  ) {
    setSingleFileTarget(path);
    if (!execute("hunk.app.refresh")) {
      notify("This input cannot be reloaded, so single-file mode is unavailable", "warning");
    }
  }

  hunk.registerPane({
    id: FILES_PANE_ID,
    title: "Files (viewed)",
    placement: "left",
    replaces: "hunk:files",
    width: { preferred: 34, min: 22 },
    component: FilesPane,
  });

  hunk.registerPane({
    id: SEARCH_PANE_ID,
    title: "Search",
    placement: "bottom",
    height: { preferred: 1, min: 1, max: 1 },
    component: SearchBar,
  });

  hunk.registerFileView({
    id: FOLDED_VIEW_ID,
    title: "Viewed",
    matches: (file) => isViewed(getViewedState(), file),
    // Files marked in an earlier session come back folded, not just ticked in the pane.
    autoSelect: true,
    // `matches` gates which files can select this view, but hunk can still ask `layout` to
    // re-derive a stale presentation (e.g. after a refresh cleared the mark); decline it there too.
    // The fold binds each readable side's lines so a note keeps the file folded; gunk verifies
    // bindings against the source, so a side that cannot be read is left unbound.
    async layout(input) {
      if (!isViewed(getViewedState(), input.file)) return null;
      const [oldDocument, newDocument] = await Promise.all([
        input.readDocument("old"),
        input.readDocument("new"),
      ]);
      if (input.signal.aborted) return null;
      return buildFoldedLayout(input.file, {
        old: oldDocument !== null,
        new: newDocument !== null,
      });
    },
  });

  hunk.registerCommand(
    { id: "toggleViewed", title: "Toggle viewed on the selected file", key: "V" },
    (ctx) => {
      const file = ctx.selection.file;
      if (!file) {
        ctx.notify("No file selected", "info");
        return;
      }
      const result = toggleViewed(file, new Date());
      ctx.fileViews.select(result === "cleared" ? null : FOLDED_VIEW_ID);
      // Marking (or unmarking) a file changes whether it is scanned at all: rebuild the merged
      // list and refresh just this file's marks so they appear/disappear with the fold.
      if (getSearchState().query !== "") {
        rebuildVisibleHits();
        ctx.highlights.refresh(SEARCH_HIGHLIGHTER_ID, { fileId: file.id });
      }
    },
  );

  /**
   * Move to the nearest file matching `isViewedFile`'s complement, both outside and inside
   * single mode: outside, search the visible files around the selection and select the hit;
   * inside single mode, search `allFiles` around the current target and retarget onto the hit.
   * `message` builds the end-of-search notice for the direction searched. Shared by `jumpFile`
   * (never skips, so `isViewedFile` always returns false) and `skipToUnviewed` (skips viewed
   * files, forward only).
   */
  function jumpTo(
    ctx: ExtensionCommandContext,
    direction: 1 | -1,
    isViewedFile: (file: ExtensionDiffFile) => boolean,
    message: (direction: 1 | -1) => string,
  ) {
    const single = getSingleFileState();
    if (single.active) {
      const files = getReviewMirror().allFiles;
      const targetId =
        single.targetPath === null
          ? null
          : (files.find((file) => file.path === single.targetPath)?.id ?? null);
      const next = findUnviewedNeighbor(files, targetId, direction, isViewedFile);
      if (next) retarget(next.path, (id) => ctx.commands.execute(id), ctx.notify);
      else ctx.notify(message(direction), "info");
      return;
    }
    const selectedFileId = ctx.selection.file?.id ?? null;
    const next = findUnviewedNeighbor(
      navigationFiles(selectedFileId),
      selectedFileId,
      direction,
      isViewedFile,
    );
    if (next) ctx.navigation.selectFile(next.id);
    else ctx.notify(message(direction), "info");
  }

  /** Move to the neighboring file: any visible file, viewed or not. Shared by `nextUnviewed`/`previousUnviewed`. */
  function jumpFile(ctx: ExtensionCommandContext, direction: 1 | -1) {
    jumpTo(
      ctx,
      direction,
      () => false,
      (d) => (d === 1 ? "No file after this one" : "No file before this one"),
    );
  }

  hunk.registerCommand({ id: "nextUnviewed", title: "Next file", key: "J" }, (ctx) =>
    jumpFile(ctx, 1),
  );

  hunk.registerCommand({ id: "previousUnviewed", title: "Previous file", key: "K" }, (ctx) =>
    jumpFile(ctx, -1),
  );

  hunk.registerCommand({ id: "skipToUnviewed", title: "Next unviewed file", key: "U" }, (ctx) =>
    jumpTo(
      ctx,
      1,
      (file) => isViewed(getViewedState(), file),
      () => "No unviewed file after this one",
    ),
  );

  hunk.registerCommand(
    { id: "clearRepo", title: "Clear viewed marks for this repo", key: "ctrl+alt+shift+v" },
    async (ctx) => {
      const count = Object.keys(getViewedState().files).length;
      const confirmed = await ctx.dialogs.confirm({
        title: "Clear viewed marks",
        body: `Remove ${count} viewed mark${count === 1 ? "" : "s"} for this repo?`,
        confirmLabel: "Clear",
      });
      if (!confirmed) return;
      clearRepo();
      // Every row still presenting the folded view now fails `matches`; ask hunk to redraw them
      // raw instead of leaving a stale "✓ viewed" row on screen.
      ctx.fileViews.refresh(FOLDED_VIEW_ID);
    },
  );

  hunk.registerCommand({ id: "foldViewed", title: "Fold viewed files" }, async (ctx) => {
    if (getSingleFileState().active) {
      ctx.notify("Leave single-file mode to fold all files", "info");
      return;
    }
    const file = ctx.selection.file;
    if (!file || !isViewed(getViewedState(), file)) {
      ctx.notify("Select a viewed file, then fold", "info");
      return;
    }
    // The bulk command only applies to files presenting the view, so select it on the already-
    // viewed selection first, then wait for the render that follows to catch up before running it.
    ctx.fileViews.select(FOLDED_VIEW_ID);
    const ready = await waitFor(() =>
      ctx.commands.isEnabled("hunk.view.applyFilePresentationToAllMatching"),
    );
    if (!ready || !ctx.commands.execute("hunk.view.applyFilePresentationToAllMatching")) {
      ctx.notify("Could not fold every viewed file", "warning");
    }
  });

  /**
   * The keys single-file mode answers to, also while a search runs on top of it: `,`/`.` step
   * to the neighbor file, `t` finds a file by name, Enter loads a pending pane pick.
   */
  function singleFileKey(
    key: ExtensionKeyEvent,
    ctx: ExtensionKeyboardModeContext,
  ): ExtensionKeyboardModeKeyResult {
    const { targetPath, pendingPath } = getSingleFileState();
    const files = getReviewMirror().allFiles;
    if (matchesKey("t", key)) {
      void findFileInSingle();
      return "handled";
    }
    if (matchesKey(".", key) || matchesKey(",", key)) {
      const direction = matchesKey(".", key) ? 1 : -1;
      const next = neighborPath(files, targetPath, direction);
      if (next) retarget(next, (id) => ctx.commands.execute(id), ctx.notify);
      else
        ctx.notify(direction === 1 ? "No file after this one" : "No file before this one", "info");
      return "handled";
    }
    if (matchesKey("enter", key)) {
      if (!pendingPath) return "pass";
      retarget(pendingPath, (id) => ctx.commands.execute(id), ctx.notify);
      return "handled";
    }
    return "pass";
  }

  hunk.registerKeyboardMode({
    id: SINGLE_MODE_ID,
    title: "Single file",
    // The target is seeded by the `singleFile` command before entry (selection can be debounced
    // by the time onEnter runs), so entry only needs to reload with that target in effect. A
    // return after a search finds the view already showing its file.
    onEnter(ctx) {
      if (resumingSingle) return;
      ctx.commands.execute("hunk.app.refresh");
    },
    onExit(ctx) {
      // gunk: a search on top keeps the view; the search's end re-enters the mode.
      if (singleSuspendedForSearch) return;
      const { targetPath } = getSingleFileState();
      exitSingleFile(targetPath);
      ctx.commands.execute("hunk.app.refresh");
    },
    onKey: singleFileKey,
  });

  hunk.registerCommand(
    { id: "singleFile", title: "Single-file mode (o toggles, Esc exits)", key: "o" },
    (ctx) => {
      if (ctx.keyboardModes.isActive(SINGLE_MODE_ID)) {
        ctx.keyboardModes.exitMode();
        return;
      }
      // gunk: `o` under a search started in single-file mode ends both.
      if (getSingleFileState().active) {
        singleSuspendedForSearch = false;
        applyClear(ctx);
        exitSingleFile(getSingleFileState().targetPath);
        ctx.commands.execute("hunk.app.refresh");
        return;
      }
      if (!ctx.commands.isEnabled("hunk.app.refresh")) {
        ctx.notify("Single-file mode needs a reloadable input", "info");
        return;
      }
      enterSingleFile(ctx.selection.file?.path ?? getReviewMirror().files[0]?.path ?? null);
      ctx.keyboardModes.enterMode(SINGLE_MODE_ID);
    },
  );

  hunk.registerLineHighlighter({
    id: SEARCH_HIGHLIGHTER_ID,
    highlight({ file }) {
      const { query } = getSearchState();
      if (query === "" || isViewed(getViewedState(), file)) return [];
      const current = currentHit();
      const marksPerLine = new Map<string, number>();
      const marks: ExtensionLineHighlight[] = [];
      // gunk: the same source-first scan the hit list uses, so a match in revealed context is
      // marked too. A mark on a line the file is not showing paints nothing and costs nothing.
      for (const hit of scanFileHits(file, query)) {
        if (marks.length >= MAX_MARKS_PER_FILE) break;
        const lineKey = `${hit.side}:${hit.line}`;
        const marksOnLine = marksPerLine.get(lineKey) ?? 0;
        if (marksOnLine >= MAX_MARKS_PER_LINE) continue;
        marksPerLine.set(lineKey, marksOnLine + 1);
        marks.push({
          side: hit.side,
          line: hit.line,
          range: hit.range,
          tone: current && sameHit(hit, current) ? "current" : "match",
        });
      }
      return marks;
    },
  });

  hunk.registerKeyboardMode({
    id: SEARCH_PROMPT_MODE_ID,
    title: "Search",
    // Owns every key while open: Enter submits the draft and leaves the mode, Backspace edits it,
    // printable text appends (one key's `sequence` can be more than one character — a terminal
    // paste arrives as a single key event), and anything else (including a bare modifier chord) is
    // swallowed rather than falling through to the app's own command table. Esc is host-owned and
    // never reaches here; `onExit` below settles the prompt's promise for that path.
    onKey(key) {
      if (matchesKey("enter", key)) {
        promptResolve?.(getSearchState().prompt.draft);
        promptResolve = null;
        return "exit";
      }
      if (matchesKey("backspace", key)) {
        editDraft(getSearchState().prompt.draft.slice(0, -1));
        return "handled";
      }
      if (matchesKey("tab", key)) {
        toggleSearchScope();
        return "handled";
      }
      if (
        key.sequence &&
        !key.ctrl &&
        !key.meta &&
        [...key.sequence].every((character) => character.codePointAt(0)! >= 0x20)
      ) {
        editDraft(getSearchState().prompt.draft + key.sequence);
        return "handled";
      }
      return "handled";
    },
    onExit() {
      closePrompt();
      if (promptResolve) {
        promptResolve(null);
        promptResolve = null;
      }
    },
  });

  hunk.registerKeyboardMode({
    id: SEARCH_ACTIVE_MODE_ID,
    title: "Search",
    // gunk: `n` / `N` step this search's hits (with no search they step notes); a search on top
    // of single-file mode keeps that mode's other keys.
    onKey: (key, ctx) => {
      const direction = matchesKey("n", key) ? 1 : matchesKey("N", key) ? -1 : 0;
      if (direction !== 0) {
        // A mode carries no navigation; the latest review's context does, the search's as backup.
        const navigation = liveReviewCtx?.navigation ?? searchCtx?.navigation;
        if (navigation) {
          void moveHit(
            {
              commands: ctx.commands,
              highlights: ctx.highlights,
              navigation,
              notify: (message, type) => ctx.notify(message, type),
            },
            direction,
          );
        }
        return "handled";
      }
      return getSingleFileState().active ? singleFileKey(key, ctx) : "pass";
    },
    // Esc (host-owned) or a replacement by another mode lands here: the search is over. The
    // command context that started it still holds the controls that take its marks and bar down.
    onExit(modeCtx) {
      const ctx = searchCtx;
      if (getSearchState().query !== "" && ctx) {
        // This exit's own highlight controls are current even when the search command's expired.
        applyClear(ctx, modeCtx.highlights);
        // Mode changes are refused inside onExit, so the return to single-file mode waits a tick.
        setTimeout(() => resumeSingleAfterSearch(ctx), 0);
      }
      searchCtx = null;
    },
  });

  hunk.registerCommand({ id: "search", title: "Search", key: ["ctrl+f", "f3", "/"] }, (ctx) => {
    if (getSearchState().query !== "") {
      moveHit(ctx, 1);
      return;
    }
    return runPrompt(ctx, "");
  });

  hunk.registerCommand({ id: "searchNext", title: "Next hit", key: "ctrl+n" }, (ctx) =>
    moveHit(ctx, 1),
  );

  hunk.registerCommand(
    { id: "searchPrevious", title: "Previous hit", key: ["ctrl+p", "shift+f3", "ctrl+shift+f"] },
    (ctx) => moveHit(ctx, -1),
  );

  hunk.registerCommand({ id: "searchEdit", title: "Edit search" }, (ctx) =>
    runPrompt(ctx, getSearchState().query),
  );

  hunk.registerCommand({ id: "searchClear", title: "Clear search" }, (ctx) => {
    applyClear(ctx);
    resumeSingleAfterSearch(ctx);
  });
}
