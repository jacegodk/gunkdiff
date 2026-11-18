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
  files: WebReviewFile[];
  /** Viewed marks by file path, shared with the TUI's hunk-viewed marks. */
  viewed: Record<string, { hash: string; at: string }>;
  /** Saved notes of this worktree and branch; null when the review has no git worktree. */
  notes: WebNote[] | null;
}

/** gunk: one search hit: the file, the side and line it is on, and the line text. */
export interface WebSearchHit {
  path: string;
  side: "old" | "new";
  line: number;
  text: string;
}
