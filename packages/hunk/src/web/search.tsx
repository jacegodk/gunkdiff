/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import type { WebSearchHit } from "./types";

export type SearchScope = "source" | "diff";

/** gunk: the search of one review: the query, where it looks, and the hits it found. */
export interface SearchState {
  open: boolean;
  query: string;
  scope: SearchScope;
  hits: WebSearchHit[];
  /** Index of the current hit; -1 before the first jump. */
  index: number;
  truncated: boolean;
  busy: boolean;
  /** True once a search ran for the current query. */
  searched: boolean;
}

export const EMPTY_SEARCH: SearchState = {
  open: false,
  query: "",
  scope: "source",
  hits: [],
  index: -1,
  truncated: false,
  busy: false,
  searched: false,
};

/**
 * gunk: the search bar, as in the TUI: Enter searches, Tab switches all source / diff only,
 * Esc closes the bar and keeps the hits for `n` / `N`.
 */
export function SearchBar({
  search,
  onQuery,
  onToggleScope,
  onSubmit,
  onClose,
}: {
  search: SearchState;
  onQuery: (query: string) => void;
  onToggleScope: () => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (search.open) ref.current?.focus();
  }, [search.open]);
  if (!search.open && search.hits.length === 0) return null;

  const count = search.busy
    ? "searching…"
    : !search.searched
      ? ""
      : search.hits.length === 0
        ? "no matches"
        : `${search.index + 1}/${search.hits.length}${search.truncated ? "+" : ""}`;

  return (
    <div className="search-bar">
      <button type="button" className="scope" title="Tab switches" onClick={onToggleScope}>
        {search.scope === "source" ? "all source" : "diff only"}
      </button>
      <input
        ref={ref}
        value={search.query}
        placeholder="Search…"
        readOnly={!search.open}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") onSubmit();
          else if (event.key === "Escape") onClose();
          else if (event.key === "Tab") {
            event.preventDefault();
            onToggleScope();
          } else return;
        }}
      />
      <span className="count">{count}</span>
      <span className="keys">
        <kbd>n</kbd>
        <kbd>N</kbd> step <kbd>esc</kbd> {search.open ? "close" : "clear"}
      </span>
    </div>
  );
}
