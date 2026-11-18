/** @jsxImportSource react */
import { PatchDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { WebReview } from "./types";

type Layout = "split" | "unified";

const params = new URLSearchParams(location.search);
const repo = params.get("repo") ?? "";
const args = params.get("args") ?? "";
const viewedKey = `gunk-viewed:${repo}:${args}`;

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

/**
 * gunk: show one review in the browser as the terminal does: a file sidebar beside one stream of
 * all file diffs. `[` / `]` step hunks across the whole stream, `v` marks the selected file
 * viewed, `s` switches split and unified, `r` reloads the review.
 */
function App() {
  const [review, setReview] = useState<WebReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [layout, setLayout] = useState<Layout>(
    readStored("gunk-layout") === "unified" ? "unified" : "split",
  );
  const [viewed, setViewed] = useState<Set<string>>(
    () => new Set(JSON.parse(readStored(viewedKey) ?? "[]") as string[]),
  );
  const [loadCount, setLoadCount] = useState(0);
  const streamRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!repo || !args) {
      setError("Open a review with ?repo=<worktree>&args=diff+<base>+HEAD");
      return;
    }
    const query = new URLSearchParams({ repo, args });
    fetch(`/api/review?${query}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());
        return (await response.json()) as WebReview;
      })
      .then((next) => {
        setReview(next);
        setError(null);
        document.title = `gunk · ${next.title}`;
      })
      .catch((reason: unknown) =>
        setError(String(reason instanceof Error ? reason.message : reason)),
      );
  }, [loadCount]);

  const files = review?.files ?? [];
  const options = useMemo(
    () => ({
      diffStyle: layout,
      theme: "github-dark-dimmed" as const,
      overflow: "scroll" as const,
    }),
    [layout],
  );

  /** Select one file and scroll the stream to its top. */
  const selectFile = (index: number) => {
    setSelected(index);
    document.getElementById(`file-${index}`)?.scrollIntoView({ block: "start" });
  };

  const toggleViewed = (id: string) => {
    setViewed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      writeStored(viewedKey, JSON.stringify([...next]));
      return next;
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return;
      if (event.key === "]" || event.key === "[") {
        stepHunk(streamRef.current, event.key === "]" ? 1 : -1, setSelected);
      } else if (event.key === "s") {
        const next = layout === "split" ? "unified" : "split";
        writeStored("gunk-layout", next);
        setLayout(next);
      } else if (event.key === "v" && files[selected]) {
        toggleViewed(files[selected].id);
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

  return (
    <div className="app">
      <div className="bar">
        <span className="title">{review?.title ?? "gunk"}</span>
        <span className="keys">[ ] hunk · v viewed · s {layout} · r reload</span>
        <button type="button" onClick={() => setLoadCount((count) => count + 1)}>
          reload
        </button>
      </div>
      <nav className="sidebar" aria-label="Files">
        {files.map((file, index) => (
          <button
            type="button"
            key={file.id}
            className={index === selected ? "selected" : undefined}
            onClick={() => selectFile(index)}
          >
            <input
              type="checkbox"
              aria-label={`viewed ${file.path}`}
              checked={viewed.has(file.id)}
              onClick={(event) => event.stopPropagation()}
              onChange={() => toggleViewed(file.id)}
            />
            <span className="name">{file.path}</span>
            <span className="add">+{file.additions}</span>
            <span className="del">-{file.deletions}</span>
          </button>
        ))}
      </nav>
      <main className="stream" ref={streamRef}>
        {error && <div className="message">{error}</div>}
        {review && files.length === 0 && <div className="message">No changes.</div>}
        {files.map((file, index) => (
          <section
            key={file.id}
            id={`file-${index}`}
            data-index={index}
            className={index === selected ? "file selected" : "file"}
            onClick={() => setSelected(index)}
          >
            {file.isBinary ? (
              <div className="message">{file.path}: binary file</div>
            ) : viewed.has(file.id) ? (
              <div className="message">{file.path}: viewed (v shows it again)</div>
            ) : (
              <PatchDiff patch={file.patch} options={options} disableWorkerPool />
            )}
          </section>
        ))}
      </main>
    </div>
  );
}

/** Distance from the stream top where a hunk lands after `[` / `]`. */
const HUNK_LANDING_PX = 80;

/** Scroll the next or previous hunk start to the landing line and select its file. */
function stepHunk(stream: HTMLElement | null, direction: 1 | -1, onFile: (index: number) => void) {
  if (!stream) return;
  const streamTop = stream.getBoundingClientRect().top;
  const offset = (element: Element) =>
    element.getBoundingClientRect().top - streamTop - HUNK_LANDING_PX;
  const starts = hunkStarts(stream);
  const target =
    direction === 1
      ? starts.find((row) => offset(row.element) > 4)
      : starts.findLast((row) => offset(row.element) < -4);
  if (!target) return;
  onFile(target.fileIndex);
  stream.scrollBy({ top: offset(target.element) });
}

/**
 * List each hunk start in stream order, with its file index. Pierre draws one "N unmodified
 * lines" separator above each hunk that does not start at line 1; a hunk at line 1 starts at the
 * file header. A patch carries no file length, so no separator follows the last hunk.
 */
function hunkStarts(stream: HTMLElement) {
  const starts: { element: Element; fileIndex: number }[] = [];
  for (const section of Array.from(stream.querySelectorAll<HTMLElement>("section.file"))) {
    const fileIndex = Number(section.dataset.index);
    const root = section.querySelector("diffs-container")?.shadowRoot;
    // Split view repeats each separator per column; the first column holds them all.
    const column = root?.querySelector("[data-code]");
    if (!root || !column) continue;
    const separators = Array.from(column.querySelectorAll("[data-content] > [data-separator]"));
    const header = root.querySelector("[data-diffs-header]");
    if (header && !separators[0]?.hasAttribute("data-separator-first")) {
      starts.push({ element: header, fileIndex });
    }
    for (const element of separators) starts.push({ element, fileIndex });
  }
  return starts;
}

createRoot(document.getElementById("root")!).render(<App />);
