/** gunk: the line cursor: one file, one side, one line, as the TUI cursor names a row. */
export interface Cursor {
  fileIndex: number;
  side: "old" | "new";
  line: number;
}

interface CursorRow extends Cursor {
  element: HTMLElement;
}

/** Return the shadow root Pierre renders one file of the stream into. */
export function fileRoot(fileIndex: number) {
  return document.getElementById(`file-${fileIndex}`)?.querySelector("diffs-container")?.shadowRoot;
}

/**
 * List the visible rows of one file top to bottom. Pierre gives each row a `data-line-index`
 * ("unified,split") that both halves of a split row share; rows sort by the index of the shown
 * layout. A split row with an old and a new half takes the new half, as the TUI does.
 */
export function fileRows(fileIndex: number): CursorRow[] {
  const root = fileRoot(fileIndex);
  if (!root) return [];
  const split = root.querySelector('[data-diff-type="split"]') !== null;
  const byRow = new Map<number, CursorRow>();
  for (const element of Array.from(
    root.querySelectorAll<HTMLElement>("[data-content] > [data-line][data-line-index]"),
  )) {
    const [unified, splitRow] = (element.dataset.lineIndex ?? "").split(",").map(Number);
    const key = split ? splitRow : unified;
    if (key === undefined || Number.isNaN(key)) continue;
    // In split view the column names the side (a context line on the left carries its old line
    // number); unified view has one column, where only removed lines are old.
    const side = split
      ? element.closest("[data-deletions]")
        ? "old"
        : "new"
      : element.dataset.lineType === "change-deletion"
        ? "old"
        : "new";
    const row = { fileIndex, side, line: Number(element.dataset.line), element } as const;
    const held = byRow.get(key);
    if (!held || (held.side === "old" && side === "new")) byRow.set(key, row);
  }
  return [...byRow.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

/** Find the row the cursor stands on, or null when that row is not rendered. */
export function cursorRow(cursor: Cursor) {
  return (
    fileRows(cursor.fileIndex).find(
      (row) => row.side === cursor.side && row.line === cursor.line,
    ) ?? null
  );
}

/** The first row of `fileIndex` whose top shows below `top`; else its first row. */
export function firstRowInView(fileIndex: number, top: number) {
  const rows = fileRows(fileIndex);
  const row = rows.find((candidate) => candidate.element.getBoundingClientRect().top >= top);
  return toCursor(row ?? rows[0]);
}

/** Drop the element from a row. */
function toCursor(row: CursorRow | undefined): Cursor | null {
  return row ? { fileIndex: row.fileIndex, side: row.side, line: row.line } : null;
}

/**
 * Move the cursor one row down (1) or up (-1), into the next or previous file with rows at an
 * edge. Folded (viewed) files have no rows and are skipped. Returns null at the review's ends.
 */
export function stepCursor(cursor: Cursor, direction: 1 | -1, fileCount: number) {
  const rows = fileRows(cursor.fileIndex);
  const at = rows.findIndex((row) => row.side === cursor.side && row.line === cursor.line);
  const next = rows[at + direction];
  if (at >= 0 && next) return toCursor(next);
  for (
    let fileIndex = cursor.fileIndex + direction;
    fileIndex >= 0 && fileIndex < fileCount;
    fileIndex += direction
  ) {
    const other = fileRows(fileIndex);
    if (other.length > 0) return toCursor(direction === 1 ? other[0] : other.at(-1));
  }
  return null;
}

/** Return the text of the rows from `anchor` to `cursor` (one file), top to bottom. */
export function selectedText(anchor: Cursor, cursor: Cursor) {
  const rows = fileRows(cursor.fileIndex);
  const indexOf = (target: Cursor) =>
    rows.findIndex((row) => row.side === target.side && row.line === target.line);
  const [from, to] = [indexOf(anchor), indexOf(cursor)].sort((a, b) => a - b);
  if (from === undefined || to === undefined || from < 0) return "";
  return rows
    .slice(from, to + 1)
    .map((row) => row.element.textContent ?? "")
    .join("\n");
}
