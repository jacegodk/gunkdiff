/** gunk: one hunk's line ranges, read from its `@@ -a,b +c,d @@` header. */
interface HunkRange {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;

/** List the hunk ranges of one file patch in order. */
export function parseHunkRanges(patch: string): HunkRange[] {
  return Array.from(patch.matchAll(HUNK_HEADER), (match) => ({
    oldStart: Number(match[1]),
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
  }));
}

/**
 * Return the index of the hunk that holds `line` on `side`, as the TUI stores it with a note.
 * A line outside every hunk (shown by expanded context) belongs to the nearest hunk above it.
 */
export function hunkIndexForLine(patch: string, side: "old" | "new", line: number) {
  let index = 0;
  parseHunkRanges(patch).forEach((hunk, candidate) => {
    const start = side === "old" ? hunk.oldStart : hunk.newStart;
    if (start <= line) index = candidate;
  });
  return index;
}

/** Distance from the stream top where a hunk lands after `[` / `]`. */
const HUNK_LANDING_PX = 80;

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
    if (!root || !column) {
      // A folded (viewed) or binary file is one stop.
      starts.push({ element: section, fileIndex });
      continue;
    }
    const separators = Array.from(column.querySelectorAll("[data-content] > [data-separator]"));
    if (!separators[0]?.hasAttribute("data-separator-first")) {
      starts.push({ element: section, fileIndex });
    }
    // Land on the hunk's first row: with hunk headers off (`m`) Pierre's separators are
    // sticky, so their own position does not move with the scroll.
    for (const separator of separators)
      starts.push({ element: separator.nextElementSibling ?? separator, fileIndex });
  }
  return starts;
}

/** Scroll the next or previous hunk start to the landing line; return its file index. */
export function stepHunk(stream: HTMLElement, direction: 1 | -1) {
  const streamTop = stream.getBoundingClientRect().top;
  const offset = (element: Element) =>
    element.getBoundingClientRect().top - streamTop - HUNK_LANDING_PX;
  const starts = hunkStarts(stream);
  const target =
    direction === 1
      ? starts.find((row) => offset(row.element) > 4)
      : starts.findLast((row) => offset(row.element) < -4);
  if (!target) return null;
  stream.scrollBy({ top: offset(target.element) });
  return target.fileIndex;
}
