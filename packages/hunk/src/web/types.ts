/** gunk: one file of a browser review, as `/api/review` sends it. */
export interface WebReviewFile {
  id: string;
  path: string;
  previousPath?: string;
  patch: string;
  /** sha256 of the patch; a viewed mark counts only while its hash matches. */
  patchHash: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
  /** Agent notes from `--agent-context`, or null when the review has none for this file. */
  agent: WebAgentContext | null;
}

/** gunk: one agent-authored note, hung from the first line of its range. */
export interface WebAgentNote {
  title?: string;
  summary: string;
  rationale?: string;
  author?: string;
  confidence?: "low" | "medium" | "high";
  /** The line the note hangs from; null for a note on the whole file. */
  at: { side: "old" | "new"; line: number } | null;
}

/** gunk: the agent context of one file. */
export interface WebAgentContext {
  summary?: string;
  notes: WebAgentNote[];
}

/** gunk: one saved note, in the notes file format the TUI writes. */
export interface WebNote {
  id: string;
  parentId?: string;
  filePath: string;
  hunkIndex: number;
  side: "old" | "new";
  line: number;
  body: string;
  at: string;
  handled?: boolean;
}

/** gunk: the browser review `/api/review` sends for one `?repo=&args=` pair. */
export interface WebReview {
  title: string;
  /** The newest commit's subject and the commit count; null when the review ends at the working tree. */
  commit: { subject: string; count: number } | null;
  files: WebReviewFile[];
  /** Viewed marks by file path, shared with the TUI's hunk-viewed marks. */
  viewed: Record<string, { hash: string; at: string }>;
  /** Saved notes of this worktree and branch; null when the review has no git worktree. */
  notes: WebNote[] | null;
  preferences: WebPreferences;
}

/** gunk: the TUI's config.toml view settings, and page colors from its theme. */
export interface WebPreferences {
  /** A Shiki theme id; unknown ids fall back to github-dark-dimmed. */
  theme: string;
  appearance: "dark" | "light";
  /** Page colors from the theme; a color the theme lacks keeps the page default. */
  colors: Partial<
    Record<"bg" | "panel" | "raised" | "border" | "text" | "muted" | "accent", string>
  >;
  mode: "auto" | "split" | "unified";
  lineNumbers: boolean;
  wrapLines: boolean;
  /** Show the `@@` line above each hunk (`hunk_headers`); `m` toggles it. */
  hunkHeaders: boolean;
  /** Show agent notes at start (`agent_notes`); `a` toggles them. */
  agentNotes: boolean;
}

/** gunk: one search hit: the file, the side and line it is on, and the line text. */
export interface WebSearchHit {
  path: string;
  side: "old" | "new";
  line: number;
  text: string;
}
