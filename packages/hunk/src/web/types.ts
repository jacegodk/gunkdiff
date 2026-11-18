/** gunk: one file of a browser review, as `/api/review` sends it. */
export interface WebReviewFile {
  id: string;
  path: string;
  previousPath?: string;
  patch: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
}

/** gunk: the browser review `/api/review` sends for one `?repo=&args=` pair. */
export interface WebReview {
  title: string;
  files: WebReviewFile[];
}
