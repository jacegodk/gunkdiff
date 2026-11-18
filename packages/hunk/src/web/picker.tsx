/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState } from "react";

/** gunk: one row of a picker. */
export interface PickerItem {
  id: string;
  label: string;
  /** Dim text after the label (a date, an author, a path). */
  detail?: string;
}

/**
 * gunk: a filterable list dialog, as the TUI pickers: type to filter, up / down (or ctrl+n /
 * ctrl+p) to move, Enter picks, Esc cancels. `onHighlight` lets a caller preview the row.
 */
export function Picker({
  title,
  items,
  initialId,
  loading,
  onHighlight,
  onPick,
  onCancel,
}: {
  title: string;
  items: PickerItem[];
  initialId?: string;
  loading?: boolean;
  onHighlight?: (item: PickerItem) => void;
  onPick: (item: PickerItem) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const text = `${item.label} ${item.detail ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [items, query]);
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Start on the current choice once the list arrives.
  useEffect(() => {
    const at = items.findIndex((item) => item.id === initialId);
    setIndex(Math.max(0, at));
  }, [items, initialId]);

  const current = shown[Math.min(index, shown.length - 1)];
  useEffect(() => {
    if (current) onHighlight?.(current);
    listRef.current
      ?.querySelector<HTMLElement>(".picker-row.active")
      ?.scrollIntoView({ block: "nearest" });
    // onHighlight is a fresh closure each render; the row is what matters.
  }, [current?.id]);

  const move = (step: number) =>
    setIndex((at) =>
      Math.max(0, Math.min(shown.length - 1, Math.min(at, shown.length - 1) + step)),
    );

  return (
    <div className="overlay" onClick={onCancel}>
      <div className="dialog picker" onClick={(event) => event.stopPropagation()}>
        <div className="dialog-title">{title}</div>
        <input
          autoFocus
          value={query}
          placeholder="Filter…"
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            const down = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n");
            const up = event.key === "ArrowUp" || (event.ctrlKey && event.key === "p");
            if (down || up) {
              event.preventDefault();
              move(down ? 1 : -1);
            } else if (event.key === "Enter" && current) onPick(current);
            else if (event.key === "Escape") onCancel();
          }}
        />
        <div className="picker-list" ref={listRef}>
          {loading && <div className="message">Loading…</div>}
          {!loading && shown.length === 0 && <div className="message">No match.</div>}
          {shown.map((item, at) => (
            <button
              type="button"
              key={item.id}
              className={`picker-row${item === current ? " active" : ""}`}
              onMouseEnter={() => setIndex(at)}
              onClick={() => onPick(item)}
            >
              <span className="picker-label">{item.label}</span>
              {item.detail && <span className="muted">{item.detail}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
