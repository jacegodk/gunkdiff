/** @jsxImportSource react */
import { processFile } from "@pierre/diffs";
import { FileDiff, PatchDiff } from "@pierre/diffs/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { fetchReview, fetchSearch, fetchSource, postNotes, postViewed } from "./api";
import { hunkIndexForLine, parseHunkRanges, stepHunk } from "./hunks";
import { NoteEditor, NoteThread, type NoteDraft } from "./notes";
import { EMPTY_SEARCH, SearchBar, type SearchState } from "./search";
import type { WebNote, WebReview, WebReviewFile, WebSearchHit } from "./types";

type Layout = "split" | "unified";

/** One file's full old and new text; null marks a side the file lacks. */
interface FileSource {
  old: string | null;
  new: string | null;
}

const params = new URLSearchParams(location.search);
const repo = params.get("repo") ?? "";
const args = params.get("args") ?? "";

/** Read one localStorage value; a blocked store reads as missing. */
function readStored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write one localStorage value; a blocked store keeps the value for this tab only. */
function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The value still lives in React state until the tab closes.
  }
}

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

/** What one Pierre line annotation carries: the note threads and an open new-note editor. */
interface LineSlot {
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
  notes,
  draft,
  handlers,
  canNote,
  source,
  hit,
  onSelect,
  onToggleViewed,
}: {
  file: WebReviewFile;
  index: number;
  selected: boolean;
  viewed: boolean;
  layout: Layout;
  notes: WebNote[];
  draft: NoteDraft | null;
  handlers: NoteHandlers;
  /** False when the review has no git worktree to keep notes for. */
  canNote: boolean;
  /** Full file text, set while `z` shows the whole file. */
  source: FileSource | undefined;
  /** The current search hit, when it is in this file. */
  hit: WebSearchHit | undefined;
  onSelect: (index: number) => void;
  onToggleViewed: (file: WebReviewFile) => void;
}) {
  const options = useMemo(
    () => ({
      diffStyle: layout,
      theme: "github-dark-dimmed" as const,
      overflow: "scroll" as const,
      enableGutterUtility: canNote,
      expandUnchanged: source !== undefined,
      onGutterUtilityClick: (range: { start: number; side?: "deletions" | "additions" }) =>
        handlers.onDraft({
          filePath: file.path,
          side: range.side === "deletions" ? "old" : "new",
          line: range.start,
          body: "",
        }),
    }),
    [layout, file.path, handlers, canNote, source],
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
        entry = { side, line, slot: { roots: [], newDraft: null } };
        slots.set(key, entry);
      }
      return entry.slot;
    };
    for (const note of notes) if (!note.parentId) slotAt(note.side, note.line).roots.push(note);
    if (draft && draft.filePath === file.path && !draft.parentId && !draft.noteId) {
      slotAt(draft.side, draft.line).newDraft = draft;
    }
    return [...slots.values()].map(({ side, line, slot }) => ({
      side: side === "old" ? ("deletions" as const) : ("additions" as const),
      lineNumber: line,
      metadata: slot,
    }));
  }, [notes, draft, file.path]);

  const renderAnnotation = useCallback(
    (annotation: { metadata: LineSlot }) => (
      <div className="note-slot">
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

  const selectedLines = useMemo(
    () =>
      hit
        ? {
            start: hit.line,
            end: hit.line,
            side: hit.side === "old" ? ("deletions" as const) : ("additions" as const),
          }
        : null,
    [hit],
  );

  const folded = viewed || file.isBinary;
  return (
    <section
      id={`file-${index}`}
      data-index={index}
      className={`file${selected ? " selected" : ""}${folded ? " folded" : ""}`}
      onClick={() => onSelect(index)}
    >
      {folded ? (
        <div className="folded-header">
          <span className="path">{file.path}</span>
          <span className="add">+{file.additions}</span>
          <span className="del">-{file.deletions}</span>
          <span className="muted">{file.isBinary ? "binary" : "viewed"}</span>
          {!file.isBinary && (
            <button type="button" onClick={() => onToggleViewed(file)}>
              show
            </button>
          )}
        </div>
      ) : wholeFile ? (
        <FileDiff
          fileDiff={wholeFile}
          options={options}
          lineAnnotations={annotations}
          selectedLines={selectedLines}
          renderAnnotation={renderAnnotation}
          disableWorkerPool
        />
      ) : (
        <PatchDiff
          patch={file.patch}
          options={options}
          lineAnnotations={annotations}
          selectedLines={selectedLines}
          renderAnnotation={renderAnnotation}
          disableWorkerPool
        />
      )}
    </section>
  );
});

/** Split a path into its folder (dimmed in the sidebar) and its file name. */
function splitPath(path: string) {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? ["", path] : [path.slice(0, cut + 1), path.slice(cut + 1)];
}

/**
 * gunk: show one review in the browser as the TUI does: a file sidebar beside one stream of all
 * file diffs. Viewed marks and notes live in the same files the TUI uses, so both stay in step.
 * `[` / `]` step hunks across the whole stream, `v` marks the selected file viewed, `s` switches
 * split and unified, `r` reloads the review.
 */
function App() {
  const [review, setReview] = useState<WebReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [layout, setLayout] = useState<Layout>(
    readStored("gunk-layout") === "unified" ? "unified" : "split",
  );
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
    for (const note of review?.notes ?? []) {
      byFile.set(note.filePath, [...(byFile.get(note.filePath) ?? []), note]);
    }
    return byFile;
  }, [review?.notes]);

  /** Select one file and scroll the stream to its top. */
  const selectFile = useCallback((index: number) => {
    setSelected(index);
    document.getElementById(`file-${index}`)?.scrollIntoView({ block: "start" });
  }, []);

  /** Load one file's full text so it shows whole; a failure shows as a notice. */
  const showWholeFile = (file: WebReviewFile) =>
    fetchSource(repo, args, file.path)
      .then((source) => {
        setSources((current) => new Map(current).set(file.path, source));
        return true;
      })
      .catch((reason: unknown) => {
        setNotice(reason instanceof Error ? reason.message : String(reason));
        return false;
      });

  /** Show one file whole, or go back to its hunks. */
  const toggleWholeFile = (file: WebReviewFile) => {
    if (!sources.has(file.path)) {
      void showWholeFile(file);
      return;
    }
    setSources((current) => {
      const next = new Map(current);
      next.delete(file.path);
      return next;
    });
  };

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
        const top = stream.getBoundingClientRect().top + 90;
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
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape" && !search.open && search.hits.length > 0) {
        setSearch((current) => ({ ...EMPTY_SEARCH, scope: current.scope }));
        return;
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return;
      if ((event.key === "]" || event.key === "[") && streamRef.current) {
        const fileIndex = stepHunk(streamRef.current, event.key === "]" ? 1 : -1);
        if (fileIndex !== null) setSelected(fileIndex);
      } else if (event.key === "s") {
        const next = layout === "split" ? "unified" : "split";
        writeStored("gunk-layout", next);
        setLayout(next);
      } else if (event.key === "v" && files[selected]) {
        toggleViewed(files[selected]);
      } else if (event.key === "/") {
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

  const currentHit = search.hits[search.index];
  const viewedCount = review ? files.filter((file) => isViewed(review, file)).length : 0;

  return (
    <div className="app">
      <header className="bar">
        <span className="brand">gunk</span>
        <span className="title">{review?.title ?? ""}</span>
        {review && (
          <span className="muted">
            {viewedCount}/{files.length} viewed
          </span>
        )}
        <span className="keys">
          <kbd>[</kbd>
          <kbd>]</kbd> hunk <kbd>v</kbd> viewed <kbd>z</kbd> whole file <kbd>/</kbd> search{" "}
          <kbd>s</kbd> {layout} <kbd>r</kbd> reload
        </span>
      </header>
      <nav className="sidebar" aria-label="Files">
        {files.map((file, index) => {
          const [folder, name] = splitPath(file.path);
          const noteCount = notesByFile.get(file.path)?.length ?? 0;
          const viewed = review !== null && isViewed(review, file);
          return (
            <div
              key={file.id}
              className={`entry${index === selected ? " selected" : ""}${viewed ? " viewed" : ""}`}
            >
              <input
                type="checkbox"
                aria-label={`viewed ${file.path}`}
                checked={viewed}
                disabled={file.isBinary}
                onChange={() => toggleViewed(file)}
              />
              <button type="button" title={file.path} onClick={() => selectFile(index)}>
                <span className="name">
                  <span className="folder">{folder}</span>
                  {name}
                </span>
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
        {files.map((file, index) => (
          <FileSection
            key={file.id}
            file={file}
            index={index}
            selected={index === selected}
            viewed={review !== null && isViewed(review, file)}
            layout={layout}
            notes={notesByFile.get(file.path) ?? EMPTY_NOTES}
            draft={draft?.filePath === file.path ? draft : null}
            handlers={handlers}
            canNote={review?.notes !== null}
            source={sources.get(file.path)}
            hit={currentHit?.path === file.path ? currentHit : undefined}
            onSelect={setSelected}
            onToggleViewed={toggleViewed}
          />
        ))}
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
    </div>
  );
}

const EMPTY_NOTES: WebNote[] = [];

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

createRoot(document.getElementById("root")!).render(<App />);
