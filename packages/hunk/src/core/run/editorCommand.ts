import { basename, win32 } from "node:path";

/** One editor process: the program and its arguments, unquoted. */
export interface EditorCommand {
  command: string;
  args: string[];
}

function splitEditorCommand(editor: string) {
  return (
    editor
      .match(/(?:[^\s"']+|"(?:\\.|[^"])*"|'(?:\\.|[^'])*')+/g)
      ?.map((token) => token.replace(/^(["'])(.*)\1$/, "$2")) ?? []
  );
}

function editorProgram(editor: string) {
  const [firstToken = ""] = splitEditorCommand(editor);
  return basename(win32.basename(firstToken))
    .replace(/\.(?:cmd|exe)$/i, "")
    .toLowerCase();
}

const VI_STYLE_EDITORS = ["vim", "nvim", "vi"];
const CODE_STYLE_EDITORS = ["code", "code-insiders", "cursor"];

/** Suspend for terminal editors. */
export function shouldSuspendForEditor(editor: string) {
  const program = editorProgram(editor);
  if (CODE_STYLE_EDITORS.includes(program)) {
    return false;
  }

  return true;
}

/** Build an editor process invocation without shell quoting so paths stay cross-platform. */
export function buildEditorCommand({
  editor,
  filePath,
  line,
}: {
  editor: string;
  filePath: string;
  line: number;
}): EditorCommand {
  const [command = "", ...editorArgs] = splitEditorCommand(editor);
  const program = editorProgram(editor);

  if (VI_STYLE_EDITORS.includes(program)) {
    return { command, args: [...editorArgs, `+${line}`, filePath] };
  }

  if (CODE_STYLE_EDITORS.includes(program)) {
    return { command, args: [...editorArgs, "--goto", `${filePath}:${line}`] };
  }

  if (program == "hx") {
    return { command, args: [...editorArgs, `${filePath}:${line}`] };
  }

  if (program === "zed" || program === "zeditor") {
    return { command, args: [...editorArgs, `${filePath}:${line}`] };
  }

  return { command, args: [...editorArgs, filePath] };
}
