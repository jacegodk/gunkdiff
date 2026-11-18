/** @jsxImportSource react */

/** gunk: the page's keys, grouped by task, with the same keys and words as the TUI help. */
const HELP_GROUPS: { title: string; rows: [keys: string[], does: string][] }[] = [
  {
    title: "Move",
    rows: [
      [["j", "k"], "move the cursor down / up a line"],
      [["[", "]"], "previous / next hunk"],
      [["{", "}"], "previous / next note"],
      [[",", "."], "previous / next file"],
      [["K", "J"], "previous / next file"],
      [["U"], "next unviewed file"],
      [["g", "G"], "jump to start / end"],
      [["u", "d"], "half page up / down"],
      [["b", "f"], "page up / down"],
      [["t"], "find a file by name"],
    ],
  },
  {
    title: "Review",
    rows: [
      [["V"], "toggle viewed on the selected file"],
      [["e"], "open the file in your editor at the cursor"],
      [["c"], "add a note on the cursor line"],
      [["v"], "start / end a line selection"],
      [["y"], "copy the selection or the cursor line"],
      [["H"], "hide / show handled notes"],
      [["a"], "hide / show agent notes"],
      [["o"], "single-file mode (esc exits)"],
      [["z", "F"], "show the selected file whole"],
      [["A"], "show every file whole"],
      [["x"], "show 10 more unchanged lines around the hunk"],
      [["X"], "hide the shown unchanged lines again"],
    ],
  },
  {
    title: "Find",
    rows: [
      [["/", "ctrl+f"], "search; tab switches all source / diff only"],
      [["n", "N"], "next / previous match"],
      [["esc"], "clear the search"],
    ],
  },
  {
    title: "View",
    rows: [
      [["0"], "auto layout"],
      [["1"], "unified layout"],
      [["2"], "split layout"],
      [["r"], "reload the review"],
      [["ctrl+t"], "choose theme"],
      [["P"], "pick worktree and base"],
      [["ctrl+alt+p"], "pick a commit to review"],
      [["?"], "toggle this help"],
    ],
  },
];

/** gunk: the `?` help dialog. Esc, `?` or a click outside closes it. */
export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-label="Keys"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-title">Keys</div>
        <div className="help-grid">
          {HELP_GROUPS.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              {group.rows.map(([keys, does]) => (
                <div className="help-row" key={does + keys.join()}>
                  <span className="help-keys">
                    {keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                  <span>{does}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
        <div className="dialog-foot">
          Click a line to put the cursor there. Notes: hover a line number and click <kbd>+</kbd>,
          or press <kbd>c</kbd>. Viewed marks and notes are shared with the TUI.
        </div>
      </div>
    </div>
  );
}
