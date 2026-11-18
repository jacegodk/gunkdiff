/** @jsxImportSource react */

/** gunk: the "commit your edit?" prompt after an `e` save, as in the TUI. */
export interface CommitPrompt {
  path: string;
  message: string;
  /** "suggesting" while Claude writes the message, "committing" while git runs. */
  busy: "suggesting" | "committing" | null;
}

/**
 * gunk: ask whether to commit the edited file. Enter commits only that file with the message,
 * Esc keeps the edit uncommitted. Both wait while git commits.
 */
export function CommitDialog({
  prompt,
  onMessage,
  onCommit,
  onKeep,
}: {
  prompt: CommitPrompt;
  onMessage: (message: string) => void;
  onCommit: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="overlay">
      <div className="dialog commit" role="dialog" aria-label="Commit your edit?">
        <div className="dialog-title">Commit your edit?</div>
        <div className="muted">
          This review ends at a commit, so it cannot show the edit to {prompt.path} until it is
          committed.
        </div>
        <input
          autoFocus
          value={prompt.message}
          disabled={prompt.busy !== null}
          placeholder={prompt.busy === "suggesting" ? "Claude writes a message…" : "Commit message"}
          onChange={(event) => onMessage(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") onCommit();
            else if (event.key === "Escape") onKeep();
          }}
        />
        <div className="note-actions">
          <button
            type="button"
            className="primary"
            disabled={prompt.busy !== null || !prompt.message.trim()}
            onClick={onCommit}
          >
            commit <kbd>enter</kbd>
          </button>
          <button type="button" disabled={prompt.busy === "committing"} onClick={onKeep}>
            keep uncommitted <kbd>esc</kbd>
          </button>
          {prompt.busy === "committing" && <span className="muted">committing…</span>}
        </div>
      </div>
    </div>
  );
}
