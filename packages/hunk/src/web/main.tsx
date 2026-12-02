/** @jsxImportSource react */
import { processFile } from "@pierre/diffs";
import { FileDiff, PatchDiff } from "@pierre/diffs/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  fetchCommits,
  fetchEditState,
  fetchReview,
  fetchSearch,
  fetchSource,
  fetchTargets,
  fetchTheme,
  fetchThemes,
  postCommit,
  postEdit,
  postNotes,
  postSuggest,
  postViewed,
} from "./api";
import { CommitDialog, type CommitPrompt } from "./commit";
import {
  cursorRow,
  fileRoot,
  fileRows,
  firstRowInView,
  selectedText,
  stepCursor,
  type Cursor,
} from "./cursor";
import { hunkIndexForLine, parseHunkRanges, stepHunk } from "./hunks";
import { HelpDialog } from "./help";
import { AgentCard, NoteEditor, NoteThread, type NoteDraft } from "./notes";
import { Picker, type PickerItem } from "./picker";
import { EMPTY_SEARCH, SearchBar, type SearchState } from "./search";
import type {
  WebAgentNote,
  WebNote,
  WebPreferences,
  WebReview,
  WebReviewFile,
  WebSearchHit,
} from "./types";

type Layout = "split" | "unified";

/** One file's full old and new text; null marks a side the file lacks. */
interface FileSource {
  old: string | null;
  new: string | null;
  /** True shows the whole file (`z`); false keeps the hunks and lets `x` open the gaps. */
  whole: boolean;
}

const params = new URLSearchParams(location.search);
const repo = params.get("repo") ?? "";
const args = params.get("args") ?? "";

let noteCounter = 0;
/** Make a note id in the TUI's `user:<ms>-<n>` form. */
function newNoteId() {
  noteCounter += 1;
  return `user:${Date.now()}-${noteCounter}`;
}

interface NoteHandlers {
  onDraft: (draft: NoteDraft | null) => void;
  onSave: (draft: NoteDraft, body: string) => void;
  onDelete: (note: WebNote) => void;
  onToggleHandled: (note: WebNote) => void;
}

/** What one Pierre line annotation carries: agent notes, note threads and a new-note editor. */
interface LineSlot {
  agent: WebAgentNote[];
  roots: WebNote[];
  newDraft: NoteDraft | null;
}

/**
 * Render one file of the stream. Memoized, so a note or viewed change re-renders only the file it
 * touches, not every Pierre diff in a large review.
 */
const FileSection = memo(function FileSection({
  file,
  index,
  selected,
  viewed,
  layout,
  prefs,
  notes,
  draft,
  handlers,
  canNote,
  source,
  selection,
  showAgent,
  onLine,
  onSelect,
  onToggleViewed,
}: {
  file: WebReviewFile;
  index: number;
  selected: boolean;
  viewed: boolean;
  layout: Layout;
  prefs: WebPreferences;
  notes: WebNote[];
  draft: NoteDraft | null;
  handlers: NoteHandlers;
  /** False when the review has no git worktree to keep notes for. */
  canNote: boolean;
  /** Full file text, set while `z` shows the whole file. */
  source: FileSource | undefined;
  /** The cursor line or visual selection, when it is in this file. */
  selection: LineSelection | null;
  /** Show this file's agent notes (`a`). */
  showAgent: boolean;
  /** A click on a line moves the cursor there. */
  onLine: (fileIndex: number, side: "old" | "new", line: number) => void;
  onSelect: (index: number) => void;
  onToggleViewed: (file: WebReviewFile) => void;
}) {
  const options = useMemo(
    () => ({
      diffStyle: layout,
      theme: prefs.theme as "github-dark-dimmed",
      overflow: prefs.wrapLines ? ("wrap" as const) : ("scroll" as const),
      disableLineNumbers: !prefs.lineNumbers,
      hunkSeparators: prefs.hunkHeaders ? ("line-info" as const) : ("metadata" as const),
      unsafeCSS: FILE_HEADER_CSS,
      // The file name stays at the top of the stream while a long file scrolls past.
      stickyHeader: true,
      enableGutterUtility: canNote,
      expandUnchanged: source?.whole === true,
      expansionLineCount: EXPAND_STEP,
      onLineClick: (props: { lineNumber: number; annotationSide: "deletions" | "additions" }) =>
        onLine(index, props.annotationSide === "deletions" ? "old" : "new", props.lineNumber),
      onGutterUtilityClick: (range: { start: number; side?: "deletions" | "additions" }) =>
        handlers.onDraft({
          filePath: file.path,
          side: range.side === "deletions" ? "old" : "new",
          line: range.start,
          body: "",
        }),
    }),
    [layout, prefs, file.path, handlers, canNote, source, index, onLine],
  );

  // With the full text, Pierre shows the unchanged lines between and around the hunks.
  const wholeFile = useMemo(
    () =>
      source &&
      processFile(file.patch, {
        oldFile: { name: file.previousPath ?? file.path, contents: source.old ?? "" },
        newFile: { name: file.path, contents: source.new ?? "" },
      }),
    [file.patch, file.path, file.previousPath, source],
  );

  // One annotation per noted line, plus the line a new note is being written on.
  const annotations = useMemo(() => {
    const slots = new Map<string, { side: "old" | "new"; line: number; slot: LineSlot }>();
    const slotAt = (side: "old" | "new", line: number) => {
      const key = `${side}:${line}`;
      let entry = slots.get(key);
      if (!entry) {
        entry = { side, line, slot: { agent: [], roots: [], newDraft: null } };
        slots.set(key, entry);
      }
      return entry.slot;
    };
    for (const note of notes) if (!note.parentId) slotAt(note.side, note.line).roots.push(note);
    if (showAgent) {
      for (const note of file.agent?.notes ?? []) {
        if (note.at) slotAt(note.at.side, note.at.line).agent.push(note);
      }
    }
    if (draft && draft.filePath === file.path && !draft.parentId && !draft.noteId) {
      slotAt(draft.side, draft.line).newDraft = draft;
    }
    return [...slots.values()].map(({ side, line, slot }) => ({
      side: side === "old" ? ("deletions" as const) : ("additions" as const),
      lineNumber: line,
      metadata: slot,
    }));
  }, [notes, draft, file.path, file.agent, showAgent]);

  const renderAnnotation = useCallback(
    (annotation: { metadata: LineSlot }) => (
      <div className="note-slot">
        {annotation.metadata.agent.map((note, index) => (
          <AgentCard key={`agent-${index}`} note={note} />
        ))}
        {annotation.metadata.roots.map((root) => (
          <NoteThread
            key={root.id}
            root={root}
            replies={notes.filter((note) => note.parentId === root.id)}
            draft={draft}
            {...handlers}
          />
        ))}
        {annotation.metadata.newDraft && (
          <NoteEditor
            draft={annotation.metadata.newDraft}
            onSave={(body) => handlers.onSave(annotation.metadata.newDraft!, body)}
            onCancel={() => handlers.onDraft(null)}
          />
        )}
      </div>
    ),
    [notes, draft, handlers],
  );

  const selectedLines = selection;

  const folded = viewed || file.isBinary;
  return (
    <section
      id={`file-${index}`}
      data-index={index}
      className={`file${selected ? " selected" : ""}${folded ? " folded" : ""}${isTestPath(file.path) ? " test" : ""}`}
      onClick={() => onSelect(index)}
    >
      {folded ? (
        <div className="folded-header">
          <span className="folded-name">
            <span className="path">{file.path}</span>
            {isTestPath(file.path) && <TestTag />}
          </span>
          <span className="folded-meta">
            <span className="add">+{file.additions}</span>
            <span className="del">-{file.deletions}</span>
            <span className="muted">{file.isBinary ? "binary" : "viewed"}</span>
            {!file.isBinary && (
              <button type="button" onClick={() => onToggleViewed(file)}>
                show
              </button>
            )}
          </span>
        </div>
      ) : null}
      {!folded &&
        showAgent &&
        file.agent &&
        fileAgentNotes(file).length + (file.agent.summary ? 1 : 0) > 0 && (
          <div className="agent-banner">
            {file.agent.summary && <div className="note-body">{file.agent.summary}</div>}
            {fileAgentNotes(file).map((note, index) => (
              <AgentCard key={index} note={note} />
            ))}
          </div>
        )}
      {folded ? null : wholeFile ? (
        <FileDiff
          fileDiff={wholeFile}
          options={options}
          lineAnnotations={annotations}
          selectedLines={selectedLines}
          renderAnnotation={renderAnnotation}
          renderHeaderFilenameSuffix={isTestPath(file.path) ? () => <TestTag /> : undefined}
          disableWorkerPool
        />
      ) : (
        <PatchDiff
          patch={file.patch}
          options={options}
          lineAnnotations={annotations}
          selectedLines={selectedLines}
          renderAnnotation={renderAnnotation}
          renderHeaderFilenameSuffix={isTestPath(file.path) ? () => <TestTag /> : undefined}
          disableWorkerPool
        />
      )}
    </section>
  );
});

/** Folder names that hold tests by convention: Maven/Gradle src/test, root test(s), Jest __tests__, spec, Go testdata. */
const TEST_FOLDERS = new Set(["test", "tests", "__tests__", "spec", "specs", "testdata"]);

/** True when a folder in `path` (not the file name) is a test folder. */
function isTestPath(path: string) {
  return path
    .split("/")
    .slice(0, -1)
    .some((folder) => TEST_FOLDERS.has(folder.toLowerCase()));
}

/** The "test" tag beside a test file's name. */
function TestTag() {
  return <span className="test-tag">test</span>;
}

/** Split a path into its folder (dimmed in the sidebar) and its file name. */
function splitPath(path: string) {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? ["", path] : [path.slice(0, cut + 1), path.slice(cut + 1)];
}

/**
 * gunk: show one review in the browser as the TUI does: a file sidebar beside one stream of all
 * file diffs. Viewed marks and notes live in the same files the TUI uses, so both stay in step.
 * Keys follow the TUI; `?` lists them.
 */
function App() {
  const [review, setReview] = useState<WebReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  // `0` / `1` / `2` pick auto, unified or split for this page; config.toml sets the start.
  const [layoutChoice, setLayoutChoice] = useState<WebPreferences["mode"] | null>(null);
  const [wide, setWide] = useState(() => window.innerWidth >= SPLIT_MIN_WIDTH);
  const [helpOpen, setHelpOpen] = useState(false);
  const [finder, setFinder] = useState<string | null>(null);
  /** The highlighted row among the finder's matches; ↑ / ↓ move it, Enter opens it. */
  const [finderAt, setFinderAt] = useState(0);
  const [hideHandled, setHideHandled] = useState(false);
  const noteIndexRef = useRef(-1);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  // The other end of a `v` selection; the cursor is the moving end.
  const [anchor, setAnchor] = useState<Cursor | null>(null);
  // `a` toggles agent notes for this page; config.toml's agent_notes sets the start.
  const [agentChoice, setAgentChoice] = useState<boolean | null>(null);
  const [singleFile, setSingleFile] = useState(false);
  // `w`, `l` and `m` toggle wrap, line numbers and hunk headers for this page, as in the TUI.
  const [viewOverride, setViewOverride] = useState<
    Partial<Pick<WebPreferences, "wrapLines" | "lineNumbers" | "hunkHeaders">>
  >({});
  // `s` hides the file sidebar; `T` hides my notes.
  const [showFiles, setShowFiles] = useState(true);
  const [hideMine, setHideMine] = useState(false);
  // ctrl+t picks a theme for this page; it previews while the picker moves.
  const [themeOverride, setThemeOverride] = useState<Pick<
    WebPreferences,
    "theme" | "appearance" | "colors"
  > | null>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [commitPrompt, setCommitPrompt] = useState<CommitPrompt | null>(null);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH);
  const [loadCount, setLoadCount] = useState(0);
  const streamRef = useRef<HTMLDivElement>(null);
  const [sources, setSources] = useState<ReadonlyMap<string, FileSource>>(new Map());

  useEffect(() => {
    if (!repo || !args) {
      setError("Open a review with ?repo=<worktree>&args=diff+<base>+HEAD");
      return;
    }
    fetchReview(repo, args)
      .then((next) => {
        setSources(new Map());
        setReview(next);
        setError(null);
        document.title = `gunk · ${next.title}`;
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
  }, [loadCount]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= SPLIT_MIN_WIDTH);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const basePrefs = review?.preferences ?? DEFAULT_PREFERENCES;
  const prefs = useMemo(
    () => ({ ...basePrefs, ...themeOverride, ...viewOverride }),
    [basePrefs, themeOverride, viewOverride],
  );
  const mode = layoutChoice ?? prefs.mode;
  const showAgent = agentChoice ?? prefs.agentNotes;
  const layout: Layout = mode === "auto" ? (wide ? "split" : "unified") : mode;

  // Page chrome takes its colors from the same theme as the diff.
  useEffect(() => {
    const root = document.documentElement;
    root.style.colorScheme = prefs.appearance;
    root.dataset.appearance = prefs.appearance;
    for (const name of THEME_COLOR_NAMES) {
      const value = prefs.colors[name];
      if (value) root.style.setProperty(`--${name}`, value);
      else root.style.removeProperty(`--${name}`);
    }
  }, [prefs]);

  const files = review?.files ?? [];
  const reviewRef = useRef(review);
  reviewRef.current = review;

  /** Apply a local change at once, then save it; a refused save restores the old review. */
  const change = useCallback(
    (update: (current: WebReview) => WebReview, save: () => Promise<void>) => {
      const before = reviewRef.current;
      if (!before) return;
      setReview(update(before));
      save().catch((reason: unknown) => {
        setReview(before);
        setNotice(`Not saved: ${reason instanceof Error ? reason.message : String(reason)}`);
      });
    },
    [],
  );

  const isViewed = (current: WebReview, file: WebReviewFile) =>
    current.viewed[file.path]?.hash === file.patchHash;

  const toggleViewed = useCallback(
    (file: WebReviewFile) => {
      const current = reviewRef.current;
      if (!current) return;
      const marked = !isViewed(current, file);
      change(
        (review) => {
          const { [file.path]: _old, ...rest } = review.viewed;
          return {
            ...review,
            viewed: marked
              ? { ...rest, [file.path]: { hash: file.patchHash, at: new Date().toISOString() } }
              : rest,
          };
        },
        () => postViewed(repo, file.path, marked ? file.patchHash : null),
      );
    },
    [change],
  );

  const handlers = useMemo<NoteHandlers>(() => {
    const noteChange = (
      update: (notes: WebNote[]) => WebNote[],
      changes: Array<{ upsert: WebNote } | { remove: string }>,
    ) =>
      change(
        (review) => ({ ...review, notes: update(review.notes ?? []) }),
        () => postNotes(repo, changes),
      );
    return {
      onDraft: setDraft,
      onSave: (current, body) => {
        setDraft(null);
        const notes = reviewRef.current?.notes ?? [];
        const existing = notes.find((note) => note.id === current.noteId);
        const file = reviewRef.current?.files.find(
          (candidate) => candidate.path === current.filePath,
        );
        const note: WebNote = existing
          ? { ...existing, body, at: new Date().toISOString() }
          : {
              id: newNoteId(),
              ...(current.parentId ? { parentId: current.parentId } : {}),
              filePath: current.filePath,
              hunkIndex: file ? hunkIndexForLine(file.patch, current.side, current.line) : 0,
              side: current.side,
              line: current.line,
              body,
              at: new Date().toISOString(),
            };
        noteChange(
          (all) => [...all.filter((candidate) => candidate.id !== note.id), note],
          [{ upsert: note }],
        );
      },
      onDelete: (note) => {
        if (!confirm("Delete this note?")) return;
        // A deleted note takes its replies with it, as in the TUI.
        const gone = (candidate: WebNote) =>
          candidate.id === note.id || candidate.parentId === note.id;
        const removed = (reviewRef.current?.notes ?? []).filter(gone);
        noteChange(
          (all) => all.filter((candidate) => !gone(candidate)),
          removed.map((candidate) => ({ remove: candidate.id })),
        );
      },
      onToggleHandled: (note) => {
        const { handled: _handled, ...rest } = note;
        const next: WebNote = note.handled ? rest : { ...note, handled: true };
        noteChange(
          (all) => all.map((candidate) => (candidate.id === note.id ? next : candidate)),
          [{ upsert: next }],
        );
      },
    };
  }, [change]);

  const notesByFile = useMemo(() => {
    const byFile = new Map<string, WebNote[]>();
    const hidden = new Set(
      hideHandled
        ? (review?.notes ?? []).filter((note) => note.handled).map((note) => note.id)
        : [],
    );
    for (const note of hideMine ? [] : (review?.notes ?? [])) {
      if (hidden.has(note.id) || (note.parentId && hidden.has(note.parentId))) continue;
      byFile.set(note.filePath, [...(byFile.get(note.filePath) ?? []), note]);
    }
    return byFile;
  }, [review?.notes, hideHandled, hideMine]);

  /** Root notes in stream order: by file, then line. */
  const noteStops = useMemo(() => {
    const stops: { fileIndex: number; note: WebNote }[] = [];
    files.forEach((file, fileIndex) => {
      const roots = (notesByFile.get(file.path) ?? []).filter((note) => !note.parentId);
      roots.sort((a, b) => a.line - b.line);
      for (const note of roots) stops.push({ fileIndex, note });
    });
    return stops;
  }, [files, notesByFile]);

  /** The note `E` `R` `D` `h` act on: the one on the cursor line, else the last `{` `}` stop. */
  const activeNote = () => {
    const path = cursor && files[cursor.fileIndex]?.path;
    const atCursor = noteStops.find(
      ({ note }) =>
        note.filePath === path && note.side === cursor?.side && note.line === cursor?.line,
    );
    return (atCursor ?? noteStops[noteIndexRef.current])?.note;
  };

  const onLine = useCallback((fileIndex: number, side: "old" | "new", line: number) => {
    setCursor({ fileIndex, side, line });
    setSelected(fileIndex);
  }, []);

  // Keep the cursor row on screen, below the sticky file header.
  useEffect(() => {
    const stream = streamRef.current;
    const row = cursor && cursorRow(cursor);
    if (!stream || !row) return;
    const view = stream.getBoundingClientRect();
    const box = row.element.getBoundingClientRect();
    if (box.top < view.top + 70) stream.scrollBy({ top: box.top - view.top - 70 });
    else if (box.bottom > view.bottom - 40) stream.scrollBy({ top: box.bottom - view.bottom + 40 });
  }, [cursor]);

  /** Open the ctrl+t theme picker; moving previews, Esc restores the theme it opened with. */
  const openThemePicker = () => {
    const before = themeOverride;
    const preview = (id: string) =>
      fetchTheme(id)
        .then(setThemeOverride)
        .catch(() => {});
    setPicker({ title: "Choose theme", items: [], loading: true, initialId: prefs.theme });
    fetchThemes()
      .then((themes) =>
        setPicker({
          title: "Choose theme",
          items: themes.map((theme) => ({
            id: theme.id,
            label: theme.name,
            detail: theme.appearance,
          })),
          initialId: prefs.theme,
          onHighlight: (item) => void preview(item.id),
          onPick: () => setPicker(null),
          onCancel: () => {
            setThemeOverride(before);
            setPicker(null);
          },
        }),
      )
      .catch(pickerFailed);
  };

  /** Open the ctrl+alt+p commit picker; picking reviews that commit (`gunk show <sha>`). */
  const openCommitPicker = () => {
    setPicker({ title: "Pick a commit to review", items: [], loading: true });
    fetchCommits(repo)
      .then((commits) =>
        setPicker({
          title: "Pick a commit to review",
          items: commits.map((commit) => ({
            id: commit.sha,
            label: `${commit.short} ${commit.subject}`,
            // A merge commit has no diff of its own, so it shows no counts.
            detail: `${commit.files > 0 ? `${commit.files} file${commit.files === 1 ? "" : "s"} +${commit.additions} -${commit.deletions} · ` : ""}${commit.author}, ${commit.when}`,
          })),
          onPick: (item) => openReview(repo, `show ${item.id}`),
        }),
      )
      .catch(pickerFailed);
  };

  /** Open the P review picker: first a worktree, then the base to diff it against. */
  const openReviewPicker = () => {
    setPicker({ title: "Pick worktree", items: [], loading: true });
    fetchTargets(repo)
      .then(({ worktrees, refs }) =>
        setPicker({
          title: "Pick worktree",
          items: worktrees.map((worktree) => ({
            id: worktree.path,
            label: worktree.path,
            detail: worktree.branch,
          })),
          initialId: worktrees.find((worktree) => repo.startsWith(worktree.path))?.path,
          onPick: (worktree) =>
            setPicker({
              title: `Pick base for ${worktree.detail ?? worktree.label}`,
              items: refs.map((ref) => ({ id: ref, label: ref })),
              onPick: (base) => openReview(worktree.id, `diff ${base.id} HEAD`),
            }),
        }),
      )
      .catch(pickerFailed);
  };

  /**
   * Open one file in the editor at the cursor line, as the TUI `e` does. When the editor closes,
   * a review that ends at a commit offers to commit the edit; any other review reloads.
   */
  const editFile = (file: WebReviewFile) => {
    const fileIndex = files.indexOf(file);
    const at = cursor?.fileIndex === fileIndex ? cursor : null;
    const ranges = parseHunkRanges(file.patch);
    // The editor shows the new file, so an old-side cursor lands where its hunk starts there.
    const line =
      at?.side === "new"
        ? at.line
        : (ranges[at ? hunkIndexForLine(file.patch, "old", at.line) : 0]?.newStart ?? 1);
    const failed = (reason: unknown) =>
      setNotice(reason instanceof Error ? reason.message : String(reason));
    postEdit(repo, args, file.path, line)
      .then((id) => {
        setNotice(`Editing ${file.path}…`);
        const poll = () =>
          fetchEditState(id)
            .then((state) => {
              if (state.state === "editing") {
                setTimeout(poll, 1000);
              } else if (state.state === "failed") {
                setNotice(state.message);
              } else if (state.committable) {
                setNotice(null);
                setCommitPrompt({ path: file.path, message: "", busy: "suggesting" });
                postSuggest(repo, args, file.path)
                  .catch(() => `update ${file.path}`)
                  .then((message) =>
                    setCommitPrompt((current) =>
                      current?.path === file.path && current.busy === "suggesting"
                        ? { ...current, message, busy: null }
                        : current,
                    ),
                  );
              } else {
                setNotice(null);
                setLoadCount((count) => count + 1);
              }
            })
            .catch(failed);
        setTimeout(poll, 1000);
      })
      .catch(failed);
  };

  /** Commit the prompt's file with its message, then reload so the review shows the edit. */
  const commitEdit = () => {
    const prompt = commitPrompt;
    if (!prompt || prompt.busy !== null || !prompt.message.trim()) return;
    setCommitPrompt({ ...prompt, busy: "committing" });
    postCommit(repo, args, prompt.path, prompt.message)
      .then((error) => {
        setCommitPrompt(null);
        setNotice(error ?? `Committed ${prompt.path}.`);
        if (!error) setLoadCount((count) => count + 1);
      })
      .catch((reason: unknown) => {
        setCommitPrompt({ ...prompt, busy: null });
        setNotice(reason instanceof Error ? reason.message : String(reason));
      });
  };

  /** Close a picker whose list could not load, and say why. */
  const pickerFailed = (reason: unknown) => {
    setPicker(null);
    setNotice(reason instanceof Error ? reason.message : String(reason));
  };

  /** Select one file and scroll the stream to its top. */
  const selectFile = useCallback((index: number) => {
    if (index < 0 || index >= (reviewRef.current?.files.length ?? 0)) return;
    setSelected(index);
    document.getElementById(`file-${index}`)?.scrollIntoView({ block: "start" });
  }, []);

  /**
   * Move to another file, as `.` `,` `J` `K` `U` and the sidebar do: the cursor follows to its
   * first changed line. A folded file has no lines, so the cursor goes away.
   */
  const goToFile = (index: number) => {
    const stream = streamRef.current;
    if (!stream || index < 0 || index >= files.length) return;
    selectFile(index);
    setAnchor(null);
    const at = firstChangedLineInView(stream, index);
    setCursor(at && { fileIndex: index, ...at });
  };

  /**
   * Load one file's full text (once) and show it whole, or keep its hunks with openable gaps.
   * A failure shows as a notice.
   */
  const showWholeFile = (file: WebReviewFile, whole = true) => {
    const held = sources.get(file.path);
    if (held) {
      setSources((current) => new Map(current).set(file.path, { ...held, whole }));
      return Promise.resolve(true);
    }
    return fetchSource(repo, args, file.path)
      .then((source) => {
        setSources((current) => new Map(current).set(file.path, { ...source, whole }));
        return true;
      })
      .catch((reason: unknown) => {
        setNotice(reason instanceof Error ? reason.message : String(reason));
        return false;
      });
  };

  /** Show one file whole, or go back to its hunks. */
  const toggleWholeFile = (file: WebReviewFile) => {
    if (!sources.get(file.path)?.whole) {
      void showWholeFile(file);
      return;
    }
    setSources((current) => {
      const next = new Map(current);
      next.delete(file.path);
      return next;
    });
  };

  /** Hide every opened gap of one file again: it goes back to its hunks. */
  const closeGaps = (file: WebReviewFile) =>
    setSources((current) => {
      const next = new Map(current);
      next.delete(file.path);
      return next;
    });

  /**
   * Move to one search hit: select its file, show the file whole when the hit lies outside its
   * hunks, and scroll the hit line to the middle of the stream.
   */
  const jumpToHit = async (hits: WebSearchHit[], index: number) => {
    const hit = hits[index];
    const fileIndex = files.findIndex((file) => file.path === hit?.path);
    const file = files[fileIndex];
    if (!hit || !file) return;
    setSearch((current) => ({ ...current, index }));
    setSelected(fileIndex);
    const inHunk = parseHunkRanges(file.patch).some((range) => {
      const start = hit.side === "old" ? range.oldStart : range.newStart;
      const count = hit.side === "old" ? range.oldCount : range.newCount;
      return hit.line >= start && hit.line < start + count;
    });
    if (!inHunk && !sources.has(file.path) && !(await showWholeFile(file))) return;
    setCursor({ fileIndex, side: hit.side, line: hit.line });
    revealLine(fileIndex, hit.side, hit.line);
  };

  const runSearch = () => {
    const { query, scope } = search;
    if (!query.trim()) return;
    setSearch((current) => ({ ...current, open: false, busy: true }));
    fetchSearch(repo, args, query.trim(), scope)
      .then(({ hits, truncated }) => {
        setSearch((current) => ({ ...current, hits, truncated, busy: false, searched: true }));
        if (hits.length > 0) void jumpToHit(hits, 0);
      })
      .catch((reason: unknown) => {
        setSearch((current) => ({ ...current, busy: false }));
        setNotice(reason instanceof Error ? reason.message : String(reason));
      });
  };

  // The selected file follows scrolling: the file at the top of the stream is the current one.
  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Just below the stream top, so a folded (viewed) file scrolled there counts too.
        const top = stream.getBoundingClientRect().top + 24;
        const sections = stream.querySelectorAll<HTMLElement>("section.file");
        for (const section of Array.from(sections)) {
          if (section.getBoundingClientRect().bottom > top) {
            setSelected(Number(section.dataset.index));
            return;
          }
        }
      });
    };
    stream.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      stream.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (picker || commitPrompt) return;
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "t") {
        event.preventDefault();
        openThemePicker();
        return;
      }
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        openCommitPicker();
        return;
      }
      const stream = streamRef.current;
      const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey;
      const inField =
        event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (ctrlOnly && (event.key === "d" || event.key === "u") && stream && !inField) {
        event.preventDefault();
        stream.scrollBy({ top: ((event.key === "d" ? 1 : -1) * stream.clientHeight) / 2 });
        return;
      }
      // ctrl+n cannot be caught in a browser, so F3 is the next-hit key here.
      const hitStep =
        event.key === "F3"
          ? event.shiftKey
            ? -1
            : 1
          : ctrlOnly && event.key === "p"
            ? -1
            : event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f"
              ? -1
              : 0;
      if (hitStep !== 0) {
        event.preventDefault();
        const count = search.hits.length;
        if (count > 0) void jumpToHit(search.hits, (search.index + hitStep + count) % count);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape" && helpOpen) {
        setHelpOpen(false);
        return;
      }
      if (event.key === "Escape" && singleFile && !anchor && search.hits.length === 0) {
        setSingleFile(false);
        requestAnimationFrame(() => selectFile(selected));
        return;
      }
      if (event.key === "Escape" && !search.open && search.hits.length > 0) {
        setSearch((current) => ({ ...EMPTY_SEARCH, scope: current.scope }));
        return;
      }
      if (inField) return;
      const key = event.key;
      if ((key === "]" || key === "[") && stream) {
        const fileIndex = stepHunk(stream, key === "]" ? 1 : -1);
        if (fileIndex !== null) {
          setSelected(fileIndex);
          // A folded file has no lines, so the cursor goes away there, as with `J`.
          const at = firstChangedLineInView(stream, fileIndex);
          setCursor(at && { fileIndex, ...at });
        }
      } else if (
        (key === "j" || key === "k" || key === "ArrowDown" || key === "ArrowUp") &&
        stream
      ) {
        const down = key === "j" || key === "ArrowDown";
        // With no cursor, start in view; a folded selected file has no rows, so step past it.
        const next = cursor
          ? stepCursor(cursor, down ? 1 : -1, files.length)
          : (firstRowInView(selected, stream.getBoundingClientRect().top + 60) ??
            stepCursor(
              { fileIndex: selected, side: "new", line: -1 },
              down ? 1 : -1,
              files.length,
            ));
        if (next) {
          if (anchor && next.fileIndex !== anchor.fileIndex) return;
          setCursor(next);
          setSelected(next.fileIndex);
        }
      } else if (key === "v") {
        setAnchor(anchor ? null : cursor);
      } else if (key === "Escape" && anchor) {
        setAnchor(null);
      } else if (key === "y" && cursor) {
        const text = selectedText(anchor ?? cursor, cursor);
        const lines = text.split("\n").length;
        navigator.clipboard
          .writeText(text)
          .then(() => setNotice(`Copied ${lines} line${lines === 1 ? "" : "s"}.`))
          .catch(() => setNotice("The browser refused the clipboard."));
        setAnchor(null);
      } else if ((key === "}" || key === "{") && noteStops.length > 0) {
        const count = noteStops.length;
        noteIndexRef.current = (noteIndexRef.current + (key === "}" ? 1 : -1) + count) % count;
        const stop = noteStops[noteIndexRef.current]!;
        setSelected(stop.fileIndex);
        setCursor({ fileIndex: stop.fileIndex, side: stop.note.side, line: stop.note.line });
        revealLine(stop.fileIndex, stop.note.side, stop.note.line);
      } else if (key === "." || key === "J") {
        goToFile(selected + 1);
      } else if (key === "," || key === "K") {
        goToFile(selected - 1);
      } else if (key === "U" && review) {
        const next = files.findIndex(
          (file, index) => index > selected && !file.isBinary && !isViewed(review, file),
        );
        if (next >= 0) goToFile(next);
        else setNotice("No unviewed file below.");
      } else if ((key === "g" || key === "Home") && stream) {
        stream.scrollTo({ top: 0 });
      } else if ((key === "G" || key === "End") && stream) {
        stream.scrollTo({ top: stream.scrollHeight });
      } else if ((key === "d" || key === "u") && stream) {
        stream.scrollBy({ top: ((key === "d" ? 1 : -1) * stream.clientHeight) / 2 });
      } else if ((key === "f" || key === "b" || key === " " || key.startsWith("Page")) && stream) {
        const down = key === "f" || key === "PageDown" || (key === " " && !event.shiftKey);
        stream.scrollBy({ top: (down ? 1 : -1) * (stream.clientHeight - 40) });
      } else if ((key === "ArrowLeft" || key === "ArrowRight") && files[selected]) {
        // Scroll the selected file's code sideways; Shift scrolls faster.
        const step = (key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 160 : 40);
        for (const code of Array.from(
          fileRoot(selected)?.querySelectorAll<HTMLElement>("[data-code]") ?? [],
        ))
          code.scrollBy({ left: step });
      } else if (key === "w" || key === "l" || key === "m") {
        const name = key === "w" ? "wrapLines" : key === "l" ? "lineNumbers" : "hunkHeaders";
        setViewOverride((current) => ({ ...current, [name]: !prefs[name] }));
      } else if (key === "s") {
        setShowFiles((shown) => !shown);
      } else if (key === "T") {
        setHideMine((hidden) => !hidden);
      } else if ((key === "E" || key === "R" || key === "D" || key === "h") && activeNote()) {
        const note = activeNote()!;
        const place = { filePath: note.filePath, side: note.side, line: note.line };
        if (key === "E") handlers.onDraft({ ...place, noteId: note.id, body: note.body });
        else if (key === "R") handlers.onDraft({ ...place, parentId: note.id, body: "" });
        else if (key === "D") handlers.onDelete(note);
        else handlers.onToggleHandled(note);
      } else if (key === "0" || key === "1" || key === "2") {
        setLayoutChoice(key === "0" ? "auto" : key === "1" ? "unified" : "split");
      } else if (key === "V" && files[selected]) {
        toggleViewed(files[selected]);
      } else if (key === "c" && review?.notes !== null && stream) {
        const start = anchor && cursor && anchor.line < cursor.line ? anchor : cursor;
        const at =
          start && start.fileIndex === selected ? start : firstChangedLineInView(stream, selected);
        setAnchor(null);
        if (at && files[selected])
          handlers.onDraft({ filePath: files[selected].path, ...at, body: "" });
      } else if (key === "e" && files[selected]) {
        editFile(files[selected]);
      } else if (key === "P") {
        openReviewPicker();
      } else if (key === "a") {
        setAgentChoice(!showAgent);
      } else if (key === "o") {
        setSingleFile(!singleFile);
        requestAnimationFrame(() => selectFile(selected));
      } else if (key === "H") {
        setHideHandled((hidden) => !hidden);
      } else if (key === "x" && files[selected] && !files[selected].isBinary) {
        const file = files[selected];
        const at = cursor?.fileIndex === selected ? cursor : null;
        const hunkIndex = at ? hunkIndexForLine(file.patch, at.side, at.line) : 0;
        const fileIndex = selected;
        void showWholeFile(file, sources.get(file.path)?.whole ?? false).then(
          (ok) => ok && openGapsAround(fileIndex, hunkIndex),
        );
      } else if (key === "X" && files[selected] && !sources.get(files[selected].path)?.whole) {
        closeGaps(files[selected]);
      } else if (key === "F" && files[selected]) {
        toggleWholeFile(files[selected]);
      } else if (key === "A") {
        for (const file of files)
          if (!file.isBinary && !sources.has(file.path)) void showWholeFile(file);
      } else if (key === "t") {
        setFinder("");
        setFinderAt(0);
      } else if (key === "?") {
        setHelpOpen((open) => !open);
      } else if (key === "/") {
        setSearch((current) => ({ ...current, open: true }));
      } else if ((event.key === "n" || event.key === "N") && search.hits.length > 0) {
        const step = event.key === "n" ? 1 : -1;
        const count = search.hits.length;
        void jumpToHit(search.hits, (search.index + step + count) % count);
      } else if (event.key === "z" && files[selected]) {
        toggleWholeFile(files[selected]);
      } else if (event.key === "r") {
        setLoadCount((count) => count + 1);
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const viewedCount = review ? files.filter((file) => isViewed(review, file)).length : 0;

  const finderMatches = files.flatMap((file, index) =>
    finder && !matchesFinder(file.path, finder) ? [] : [index],
  );

  return (
    <div className={`app${showFiles ? "" : " no-files"}`}>
      <header className="bar">
        <span className="brand">gunk</span>
        <span className="title">{review?.title ?? ""}</span>
        <span className="commit-subject" title={review?.commit?.subject}>
          {review?.commit?.subject}
          {review?.commit && review.commit.count > 1 && (
            <span className="muted"> (+{review.commit.count - 1} earlier)</span>
          )}
        </span>
        {review && (
          <span className="muted">
            {viewedCount}/{files.length} viewed
          </span>
        )}
        {hideHandled && <span className="muted">handled notes hidden</span>}
        {hideMine && <span className="muted">my notes hidden</span>}
        {anchor && (
          <span className="select-badge">
            SELECT · <kbd>y</kbd> copies · <kbd>c</kbd> notes · <kbd>esc</kbd> cancels
          </span>
        )}
        {singleFile && <span className="muted">single file · esc exits</span>}
        <button type="button" className="bar-button" onClick={openThemePicker}>
          theme
        </button>
        <span className="keys">
          <kbd>[</kbd>
          <kbd>]</kbd> hunk <kbd>V</kbd> viewed <kbd>/</kbd> search <kbd>?</kbd> help
        </span>
      </header>
      <nav className="sidebar" aria-label="Files">
        {finder !== null && (
          <input
            className="finder"
            autoFocus
            value={finder}
            placeholder="Find file…"
            onChange={(event) => {
              setFinder(event.target.value);
              setFinderAt(0);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") setFinder(null);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setFinderAt((at) => Math.min(Math.max(at + step, 0), finderMatches.length - 1));
              }
              if (event.key === "Enter") {
                const match = finderMatches[finderAt];
                setFinder(null);
                if (match !== undefined) goToFile(match);
              }
            }}
          />
        )}
        {files.map((file, index) => {
          if (finder && !matchesFinder(file.path, finder)) return null;
          const picked = finder !== null && finderMatches[finderAt] === index;
          const [folder, name] = splitPath(file.path);
          const noteCount = notesByFile.get(file.path)?.length ?? 0;
          const viewed = review !== null && isViewed(review, file);
          return (
            <div
              key={file.id}
              ref={picked ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
              className={`entry${index === selected ? " selected" : ""}${viewed ? " viewed" : ""}${picked ? " picked" : ""}`}
            >
              <input
                type="checkbox"
                aria-label={`viewed ${file.path}`}
                checked={viewed}
                disabled={file.isBinary}
                onChange={() => toggleViewed(file)}
              />
              <button type="button" title={file.path} onClick={() => goToFile(index)}>
                {/* The rtl box cuts long paths at the start; bdi keeps the path itself ltr. */}
                <span className="name">
                  <bdi>
                    <span className="folder">{folder}</span>
                    {name}
                  </bdi>
                </span>
                {isTestPath(file.path) && <TestTag />}
                {noteCount > 0 && <span className="notes">{noteCount}✎</span>}
                <span className="add">+{file.additions}</span>
                <span className="del">-{file.deletions}</span>
              </button>
            </div>
          );
        })}
      </nav>
      <main className="stream" ref={streamRef}>
        {error && <div className="message">{error}</div>}
        {review && files.length === 0 && <div className="message">No changes.</div>}
        {review?.notes === null && (
          <div className="message">This review has no git worktree, so notes are off.</div>
        )}
        {files.map((file, index) =>
          singleFile && index !== selected ? null : (
            <FileSection
              key={file.id}
              file={file}
              index={index}
              selected={index === selected}
              viewed={review !== null && isViewed(review, file)}
              layout={layout}
              prefs={prefs}
              notes={notesByFile.get(file.path) ?? EMPTY_NOTES}
              draft={draft?.filePath === file.path ? draft : null}
              handlers={handlers}
              canNote={review?.notes !== null}
              source={sources.get(file.path)}
              selection={selectionFor(index, cursor, anchor)}
              showAgent={showAgent}
              onLine={onLine}
              onSelect={setSelected}
              onToggleViewed={toggleViewed}
            />
          ),
        )}
      </main>
      <SearchBar
        search={search}
        onQuery={(query) => setSearch((current) => ({ ...current, query, searched: false }))}
        onToggleScope={() =>
          setSearch((current) => ({
            ...current,
            scope: current.scope === "source" ? "diff" : "source",
            searched: false,
          }))
        }
        onSubmit={runSearch}
        onClose={() => setSearch((current) => ({ ...current, open: false }))}
      />
      {notice && <div className="toast">{notice}</div>}
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
      {commitPrompt && (
        <CommitDialog
          prompt={commitPrompt}
          onMessage={(message) =>
            setCommitPrompt((current) =>
              current && current.busy === null ? { ...current, message } : current,
            )
          }
          onCommit={commitEdit}
          onKeep={() => {
            if (commitPrompt.busy === "committing") return;
            setCommitPrompt(null);
          }}
        />
      )}
      {picker && (
        <Picker
          key={picker.title}
          title={picker.title}
          items={picker.items}
          initialId={picker.initialId}
          loading={picker.loading}
          onHighlight={picker.onHighlight}
          onPick={picker.onPick ?? (() => setPicker(null))}
          onCancel={picker.onCancel ?? (() => setPicker(null))}
        />
      )}
    </div>
  );
}

const EMPTY_NOTES: WebNote[] = [];

/**
 * Styles Pierre's file header inside its shadow root, so each file opens with a clear band. The
 * page's theme colors are custom properties, which reach into the shadow root.
 */
const FILE_HEADER_CSS = `
[data-diffs-header] {
  /* A theme's raised color can be see-through; lay it on the solid page color so code that
     scrolls under the sticky header stays hidden. */
  background: linear-gradient(var(--raised), var(--raised)), var(--bg);
  border-bottom: 1px solid var(--border);
  padding-block: 10px;
}
/* Stick flush with the stream top, above its 16px padding. */
[data-diffs-header][data-sticky] {
  top: -16px;
  z-index: 3;
}
/* The file name sits in the middle of the header; the +/- counts stay at the right edge. */
[data-diffs-header="default"] {
  display: grid;
  grid-template-columns: 1fr minmax(0, auto) 1fr;
}
[data-diffs-header] [data-header-content] { grid-column: 2; }
[data-diffs-header] [data-metadata] { grid-column: 3; justify-self: end; }
[data-diffs-header] [data-title] {
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 600;
  color: var(--bright);
}
`;

/** One open picker: its rows and what picking, previewing and cancelling do. */
interface PickerState {
  title: string;
  items: PickerItem[];
  initialId?: string;
  loading?: boolean;
  onHighlight?: (item: PickerItem) => void;
  onPick?: (item: PickerItem) => void;
  onCancel?: () => void;
}

/** The page colors a theme sets; see WebPreferences.colors. */
const THEME_COLOR_NAMES = ["bg", "panel", "raised", "border", "text", "muted", "accent"] as const;

/** Load another review in this tab, as `gunk <args>` in `repo` would show it. */
function openReview(repo: string, args: string) {
  location.href = `/?${new URLSearchParams({ repo, args })}`;
}

/** The agent notes of one file that name no line: they show above the file's diff. */
function fileAgentNotes(file: WebReviewFile) {
  return (file.agent?.notes ?? []).filter((note) => note.at === null);
}

/** Unchanged lines one `x` (or one expand click) shows, as in the TUI. */
const EXPAND_STEP = 10;

/** Pierre's form of a highlighted line range. */
interface LineSelection {
  start: number;
  end: number;
  side: "deletions" | "additions";
  endSide: "deletions" | "additions";
}

/** Pierre side name for a cursor side. */
function pierreSide(side: "old" | "new") {
  return side === "old" ? ("deletions" as const) : ("additions" as const);
}

const selectionCache = new Map<string, LineSelection>();
/**
 * The highlight for one file: the `v` selection from anchor to cursor, else the cursor line.
 * Equal ranges return one object, so memoized files do not re-render.
 */
function selectionFor(fileIndex: number, cursor: Cursor | null, anchor: Cursor | null) {
  if (!cursor || cursor.fileIndex !== fileIndex) return null;
  const from = anchor && anchor.fileIndex === fileIndex ? anchor : cursor;
  const [first, last] = from.line <= cursor.line ? [from, cursor] : [cursor, from];
  const key = `${fileIndex}:${first.side}${first.line}:${last.side}${last.line}`;
  let selection = selectionCache.get(key);
  if (!selection) {
    selection = {
      start: first.line,
      end: last.line,
      side: pierreSide(first.side),
      endSide: pierreSide(last.side),
    };
    selectionCache.clear();
    selectionCache.set(key, selection);
  }
  return selection;
}

/** Below this page width, auto layout shows unified diffs, as a narrow terminal does. */
const SPLIT_MIN_WIDTH = 1100;

/** Settings before the first review loads. */
const DEFAULT_PREFERENCES: WebPreferences = {
  theme: "github-dark-dimmed",
  appearance: "dark",
  colors: {},
  mode: "auto",
  lineNumbers: true,
  wrapLines: false,
  hunkHeaders: true,
  agentNotes: true,
};

/** True when every character of `query` appears in `path` in order, ignoring case. */
function matchesFinder(path: string, query: string) {
  let at = 0;
  const lower = path.toLowerCase();
  for (const char of query.toLowerCase()) {
    at = lower.indexOf(char, at) + 1;
    if (at === 0) return false;
  }
  return true;
}

/**
 * Find the first added or removed line of one file that shows in the stream, so `c` can start a
 * note there. Removed lines note the old side; everything else notes the new side.
 */
function firstChangedLineInView(stream: HTMLElement, fileIndex: number) {
  // Take the row from the cursor's own row list, so `j` / `k` step on from it.
  const top = stream.getBoundingClientRect().top;
  const rows = fileRows(fileIndex).filter((row) =>
    row.element.dataset.lineType?.startsWith("change-"),
  );
  const row =
    rows.find((candidate) => candidate.element.getBoundingClientRect().top >= top) ?? rows[0];
  return row ? { side: row.side, line: row.line } : null;
}

/**
 * Scroll one line of one file to the middle of the stream. Pierre renders after React commits,
 * so this retries for a few frames until the line exists.
 */
function revealLine(fileIndex: number, side: "old" | "new", line: number, triesLeft = 30) {
  const section = document.getElementById(`file-${fileIndex}`);
  const root = section?.querySelector("diffs-container")?.shadowRoot;
  const column = side === "old" ? "deletions" : "additions";
  const element =
    root?.querySelector(`[data-${column}] [data-column-number="${line}"]`) ??
    root?.querySelector(`[data-column-number="${line}"]`);
  if (element) {
    element.scrollIntoView({ block: "center" });
  } else if (triesLeft > 0) {
    requestAnimationFrame(() => revealLine(fileIndex, side, line, triesLeft - 1));
  } else {
    section?.scrollIntoView({ block: "start" });
  }
}

/**
 * Open the gaps above and below one hunk by EXPAND_STEP lines, as the TUI `x` does: press
 * Pierre's expand buttons on the separators around the cursor's hunk (or the first hunk). The
 * buttons exist only once the full text is loaded, so this retries for a few frames.
 */
function openGapsAround(fileIndex: number, hunkIndex: number, triesLeft = 30) {
  const column = fileRoot(fileIndex)?.querySelector("[data-code]");
  const buttons = [hunkIndex, hunkIndex + 1].flatMap((index) =>
    Array.from(
      column?.querySelectorAll<HTMLElement>(
        `[data-content] > [data-separator][data-expand-index="${index}"] [data-expand-button]`,
      ) ?? [],
    ),
  );
  if (buttons.length === 0 && triesLeft > 0) {
    requestAnimationFrame(() => openGapsAround(fileIndex, hunkIndex, triesLeft - 1));
    return;
  }
  for (const button of buttons) button.click();
}

createRoot(document.getElementById("root")!).render(<App />);
