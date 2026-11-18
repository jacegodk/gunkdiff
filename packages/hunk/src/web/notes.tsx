/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import type { WebAgentNote, WebNote } from "./types";

/** gunk: where a note editor is open: a new note on a line, a reply, or an edit. */
export interface NoteDraft {
  filePath: string;
  side: "old" | "new";
  line: number;
  parentId?: string;
  /** Set when editing an existing note. */
  noteId?: string;
  body: string;
}

/** Edit one note body. Ctrl+Enter (or Cmd+Enter) saves, Esc cancels. */
export function NoteEditor({
  draft,
  onSave,
  onCancel,
}: {
  draft: NoteDraft;
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const [body, setBody] = useState(draft.body);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const save = () => {
    if (body.trim()) onSave(body.trim());
  };
  return (
    <div className="note-card editing">
      <textarea
        ref={ref}
        value={body}
        rows={3}
        placeholder={draft.parentId ? "Reply…" : "Note…"}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save();
          if (event.key === "Escape") onCancel();
        }}
      />
      <div className="note-actions">
        <button type="button" className="primary" onClick={save}>
          save <kbd>ctrl+enter</kbd>
        </button>
        <button type="button" onClick={onCancel}>
          cancel <kbd>esc</kbd>
        </button>
      </div>
    </div>
  );
}

/** Format a note time as the local date and time without seconds. */
function noteTime(at: string) {
  return new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

/**
 * gunk: show one note with its replies under the line it hangs from. Handled notes are dimmed and
 * marked, like the TUI shows them.
 */
export function NoteThread({
  root,
  replies,
  draft,
  onDraft,
  onSave,
  onDelete,
  onToggleHandled,
}: {
  root: WebNote;
  replies: WebNote[];
  draft: NoteDraft | null;
  onDraft: (draft: NoteDraft | null) => void;
  onSave: (draft: NoteDraft, body: string) => void;
  onDelete: (note: WebNote) => void;
  onToggleHandled: (note: WebNote) => void;
}) {
  const place = { filePath: root.filePath, side: root.side, line: root.line };
  const editorFor = (match: (candidate: NoteDraft) => boolean) =>
    draft && match(draft) ? (
      <NoteEditor
        draft={draft}
        onSave={(body) => onSave(draft, body)}
        onCancel={() => onDraft(null)}
      />
    ) : null;

  const card = (note: WebNote, isReply: boolean) =>
    editorFor((candidate) => candidate.noteId === note.id) ?? (
      <div
        key={note.id}
        className={`note-card${isReply ? " reply" : ""}${note.handled ? " handled" : ""}`}
      >
        <div className="note-meta">
          <span>{noteTime(note.at)}</span>
          {note.handled && <span className="badge">handled</span>}
        </div>
        <div className="note-body">{note.body}</div>
        <div className="note-actions">
          {!isReply && (
            <button
              type="button"
              onClick={() => onDraft({ ...place, parentId: note.id, body: "" })}
            >
              reply
            </button>
          )}
          <button
            type="button"
            onClick={() => onDraft({ ...place, noteId: note.id, body: note.body })}
          >
            edit
          </button>
          {!isReply && (
            <button type="button" onClick={() => onToggleHandled(note)}>
              {note.handled ? "reopen" : "handled"}
            </button>
          )}
          <button type="button" className="danger" onClick={() => onDelete(note)}>
            delete
          </button>
        </div>
      </div>
    );

  return (
    <div className="note-thread">
      {card(root, false)}
      {replies.map((reply) => card(reply, true))}
      {editorFor((candidate) => candidate.parentId === root.id && !candidate.noteId)}
    </div>
  );
}

/** gunk: one agent note, read-only, styled apart from the reviewer's own notes. */
export function AgentCard({ note }: { note: WebAgentNote }) {
  return (
    <div className="note-card agent">
      <div className="note-meta">
        <span className="badge agent">agent</span>
        {note.author && <span>{note.author}</span>}
        {note.confidence && <span>{note.confidence} confidence</span>}
      </div>
      {note.title && <div className="note-title">{note.title}</div>}
      <div className="note-body">{note.summary}</div>
      {note.rationale && <div className="note-body muted">{note.rationale}</div>}
    </div>
  );
}
