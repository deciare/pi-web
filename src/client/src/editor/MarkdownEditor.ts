import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { listener, listenerCtx } from "@milkdown/kit/plugin/listener";
import { history } from "@milkdown/kit/plugin/history";
import { getMarkdown, replaceAll } from "@milkdown/kit/utils";
import type { EditorView } from "@milkdown/kit/prose/view";
import { TextSelection, type Command, type EditorState } from "@milkdown/kit/prose/state";
import { chainCommands, liftEmptyBlock, newlineInCode, splitBlock } from "@milkdown/kit/prose/commands";
import { liftListItem, splitListItem } from "@milkdown/kit/prose/schema-list";
import { Fragment, Slice, type Mark, type Node as ProseNode } from "@milkdown/kit/prose/model";

export interface MarkdownEditorOptions {
  /** Element the editor mounts into; the caller owns the surrounding layout. */
  readonly mount: HTMLElement;
  readonly initialText?: string;
  readonly readOnly?: boolean;
  readonly label?: string;
  /** Called with Markdown source whenever the document changes. */
  readonly onChange?: (text: string) => void;
  /** Consulted before the editor's own key handling; return true to consume. */
  readonly onKeyDown?: (event: KeyboardEvent) => boolean;
  readonly onKeyUp?: (event: KeyboardEvent) => boolean;
}

export interface BlockBeforeSelection {
  readonly text: string;
  readonly start: number;
}

/**
 * The composer's editing surface.
 *
 * Milkdown supplies the editor: schema, input rules, keymaps, Markdown parsing
 * and serialisation, and the preset behaviours for headings, lists, quotes,
 * fences, tables and strikethrough. This class owns only what a *chat composer*
 * needs on top of that: the text in and out, the caret queries the completion
 * menu uses, and the keys that mean something different here than in a document.
 */
export class MarkdownEditor {
  private readonly editor: Editor;
  private readonly ready: Promise<void>;
  private currentView: EditorView | undefined;
  private markdown: string;
  private readonly onChange: ((text: string) => void) | undefined;
  private disposed = false;
  /** The run the composer struck itself, so Backspace can give the markers back. */
  private struck: { from: number; to: number } | undefined;
  private fixingUp = false;
  /** A focus request made before Milkdown created the view. */
  private focusWhenReady = false;

  /**
   * The mounted ProseMirror view, or undefined until Milkdown has created it.
   *
   * This is the seam the composer's tests and its host use to reach the
   * document; nothing outside this class should act on it.
   */
  get view(): EditorView | undefined {
    return this.currentView;
  }

  constructor(options: MarkdownEditorOptions) {
    this.markdown = options.initialText ?? "";
    this.onChange = options.onChange;
    this.editor = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, options.mount);
        ctx.set(defaultValueCtx, restoreEscapes(this.markdown));
        // Milkdown's own report, for changes the composer does not make itself.
        ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
          this.apply(markdown);
        });
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(listener);

    this.ready = this.editor.create().then(() => {
      this.currentView = this.editor.ctx.get(editorViewCtx);
      // A restored draft opens with the caret at the end: the next keystroke
      // should continue the text, not start before it.
      const view = this.currentView;
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      // A pasted or dropped file is an attachment, and the host owns those:
      // Milkdown would otherwise insert the image into the text as well, so the
      // reader would send it twice. Claiming the event here stops the editor
      // without stopping the event, which still reaches the host's own handler.
      const carriesFiles = (data: DataTransfer | null): boolean => (data?.files.length ?? 0) > 0;
      view.setProps({
        handlePaste: (_view, event) => carriesFiles(event.clipboardData),
        handleDrop: (_view, event) => carriesFiles(event.dataTransfer),
        // A paste must not go through the parser's whitespace handling. Building
        // the document from a DOM rewrites runs of spaces as U+00A0 to keep
        // them, which is a different byte on the wire — one a shell, a diff, or
        // a signature notices. Splitting the text here keeps every character as
        // it arrived; `white-space: pre-wrap` is what makes a run visible.
        clipboardTextParser: (text, context) => pastedText(text, context, view),
      });
      this.keepCaretPastTrailingRule(view);
      this.installComposerKeys(options);
      this.setLabel(options.label ?? "");
      this.setReadOnly(options.readOnly ?? false);
      // Opening a conversation asks the composer for focus as soon as it
      // exists, which can be a frame before Milkdown is ready to receive it.
      if (this.focusWhenReady) view.focus();
    });
  }

  /**
   * A horizontal rule holds no text, so a rule at the end of the document leaves
   * nowhere to type: the next character replaces the rule and Enter does
   * nothing. A paragraph is kept after a trailing rule, and the caret moves into
   * it when the rule was created at the caret.
   */
  private keepCaretPastTrailingRule(view: EditorView): void {
    const dispatch = view.dispatch.bind(view);
    const finish = (): void => {
      if (this.fixingUp) return;
      const last = view.state.doc.lastChild;
      if (last?.type.name !== "hr") return;
      const paragraph = view.state.schema.nodes["paragraph"];
      if (paragraph === undefined) return;
      const atEnd = view.state.selection.from >= view.state.doc.content.size - 1;
      this.fixingUp = true;
      try {
        const transaction = view.state.tr.insert(
          view.state.doc.content.size,
          paragraph.createAndFill() ?? paragraph.create(),
        );
        if (atEnd) {
          transaction.setSelection(TextSelection.near(transaction.doc.resolve(transaction.doc.content.size - 1)));
        }
        dispatch(transaction);
      } finally {
        this.fixingUp = false;
      }
    };
    view.dispatch = (transaction) => {
      dispatch(transaction);
      this.refreshMarkdown();
      finish();
    };
  }

  /** The contenteditable element, for focus and event ownership checks. */
  get dom(): HTMLElement {
    return this.currentView?.dom ?? document.createElement("div");
  }

  get composing(): boolean {
    return this.currentView?.composing ?? false;
  }

  get hasFocus(): boolean {
    return this.currentView?.hasFocus() ?? false;
  }

  /** Current Markdown source — what the agent would receive. */
  get text(): string {
    return this.markdown;
  }

  get isBlank(): boolean {
    return this.markdown.trim() === "";
  }

  get selection(): { from: number; to: number; empty: boolean } {
    const selection = this.currentView?.state.selection;
    if (selection === undefined) return { from: 0, to: 0, empty: true };
    return { from: selection.from, to: selection.to, empty: selection.empty };
  }

  selectionText(): string {
    const view = this.currentView;
    if (view === undefined) return "";
    const { from, to } = view.state.selection;
    return view.state.doc.textBetween(from, to, "\n\n", "\n");
  }

  blockBeforeSelection(): BlockBeforeSelection {
    const view = this.currentView;
    if (view === undefined) return { text: "", start: 0 };
    const { $from } = view.state.selection;
    return { text: $from.parent.textBetween(0, $from.parentOffset, undefined, "\n"), start: $from.start() };
  }

  /** Replace the whole document and leave the cursor at the end. */
  setText(text: string): void {
    this.markdown = text;
    void this.ready.then(() => {
      if (this.disposed) return;
      this.editor.action(replaceAll(restoreEscapes(text)));
    });
  }

  replaceRange(from: number, to: number, text: string, caret = from + text.length): void {
    const view = this.currentView;
    if (view === undefined) return;
    const transaction = view.state.tr.insertText(text, from, to);
    const position = Math.max(1, Math.min(caret, transaction.doc.content.size));
    transaction.setSelection(TextSelection.create(transaction.doc, position));
    view.dispatch(transaction);
    this.refreshMarkdown();
  }

  insertText(text: string): void {
    const { from, to } = this.selection;
    this.replaceRange(from, to, text);
  }

  /** Resolves once the editor has mounted, for hosts that need to act on the DOM. */
  whenReady(): Promise<void> {
    return this.ready;
  }

  focus(): void {
    if (this.currentView === undefined) {
      this.focusWhenReady = true;
      return;
    }
    this.currentView.focus();
  }

  setLabel(label: string): void {
    this.currentView?.dom.setAttribute("aria-label", label);
  }

  setDomAttributes(attributes: Readonly<Record<string, string>>): void {
    const dom = this.currentView?.dom;
    if (dom === undefined) return;
    for (const [name, value] of Object.entries(attributes)) dom.setAttribute(name, value);
  }

  setReadOnly(readOnly: boolean): void {
    const view = this.currentView;
    if (view === undefined) return;
    view.setProps({ editable: () => !readOnly });
  }

  destroy(): void {
    this.disposed = true;
    void this.editor.destroy();
  }

  /** Keys a chat composer reads differently from a document editor. */
  private installComposerKeys(options: MarkdownEditorOptions): void {
    const view = this.currentView;
    if (view === undefined) return;
    // A fence is finished with Enter, not with the space the library's rule
    // waits for; on a line that is just a fence, Enter opens (or closes) a code
    // block instead of splitting.
    const fenceLine: Command = (state, dispatch) => {
      const codeBlock = state.schema.nodes["code_block"];
      if (codeBlock === undefined) return false;
      const { $from } = state.selection;
      const block = $from.parent.textBetween(0, $from.parentOffset, undefined, "\n");
      // Only the line the caret is on counts; a code block carries many.
      const line = block.slice(block.lastIndexOf("\n") + 1);
      // A closing fence is often typed with a trailing space; inside a code
      // block the fence ends it, outside it opens one.
      if (!/^\s*```[\w+-]*\s*$/u.test(line)) return false;
      if (dispatch === undefined) return true;
      const closed = $from.parent.type === codeBlock;
      const blockStart = $from.before();
      const end = $from.start() + $from.parentOffset;
      // The fence's own line goes with it, newline included: a trailing newline
      // still renders as a line, so keeping one would show a blank line that the
      // Markdown does not contain.
      const start = Math.max($from.start(), end - line.length - (closed ? 1 : 0));
      const transaction = state.tr.delete(start, end);
      if (closed) {
        // Closing fence: continue in a new paragraph after the block. Splitting
        // would only make a second code block.
        const blockEnd = transaction.mapping.map($from.after());
        const paragraph = state.schema.nodes["paragraph"];
        if (paragraph === undefined) return false;
        transaction.insert(blockEnd, paragraph.createAndFill() ?? paragraph.create());
        transaction.setSelection(TextSelection.near(transaction.doc.resolve(Math.min(blockEnd + 1, transaction.doc.content.size))));
      } else {
        transaction.setNodeMarkup(blockStart, codeBlock);
      }
      dispatch(transaction.scrollIntoView());
      return true;
    };

    // A list item splits into a new item, an emptied item leaves the list, an
    // empty quoted line leaves the quote, and everything else starts a block.
    const listItem = view.state.schema.nodes["list_item"];
    // At the very start of the document there is nothing to join to, so
    // Backspace cannot remove a quote or a fence the way it does everywhere
    // else — joinBackward finds no previous block and does nothing. Removing one
    // level is the equivalent: a nested quote loses its innermost layer, and a
    // code block becomes a paragraph holding the same text.
    const unwrapAtStart: Command = (state, dispatch) => {
      const { $from, empty } = state.selection;
      if (!empty || $from.parent.isTextblock !== true || $from.parentOffset !== 0) return false;
      // Descending first children from the document start is what puts the caret
      // here with nothing before it.
      if ($from.before($from.depth) !== $from.depth - 1) return false;
      const paragraph = state.schema.nodes["paragraph"];
      if ($from.parent.type.spec.code === true) {
        if (paragraph === undefined) return false;
        if (dispatch === undefined) return true;
        dispatch(state.tr.setNodeMarkup($from.before(), paragraph).scrollIntoView());
        return true;
      }
      for (let depth = $from.depth - 1; depth >= 1; depth -= 1) {
        const node = $from.node(depth);
        if (node.type.name !== "blockquote") continue;
        const position = $from.before(depth);
        if (dispatch === undefined) return true;
        const transaction = state.tr.replaceWith(position, position + node.nodeSize, node.content);
        // The unwrapped text keeps the caret at its start, ready for the next
        // press to remove the level above it.
        transaction.setSelection(TextSelection.near(transaction.doc.resolve(Math.min(position + 1, transaction.doc.content.size))));
        dispatch(transaction.scrollIntoView());
        return true;
      }
      return false;
    };

    const nextLine = chainCommands(
      fenceLine,
      // Inside a code block Enter is a newline; a fence line is handled above.
      newlineInCode,
      ...(listItem === undefined ? [] : [splitListItem(listItem), liftListItem(listItem)]),
      liftEmptyBlock,
      splitBlock,
    );
    // A hard break is the one line break that does not start a block, so it
    // cannot be either of the keys a reader might have bound to Send. It is
    // Alt-Enter, which does nothing in the editor otherwise. Code blocks hold
    // text only, where a hard break has no meaning: there the key is a newline.
    const hardLine: Command = (state, dispatch) => {
      const hardbreak = state.schema.nodes["hardbreak"];
      const { $from } = state.selection;
      if (hardbreak === undefined || $from.parent.type.spec.code === true) return newlineInCode(state, dispatch);
      if (dispatch === undefined) return true;
      dispatch(state.tr.replaceSelectionWith(hardbreak.create()).scrollIntoView());
      return true;
    };

    const keys: Record<string, Command> = {
      Enter: nextLine,
      "Shift-Enter": nextLine,
      "Alt-Enter": hardLine,
    };

    // Capture on the container so the decision is made before Milkdown's own
    // keymap sees the event.
    options.mount.addEventListener("keydown", (event) => {
      if (options.onKeyDown?.(event) === true) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Backspace") {
        const handled = this.revealStruckRun(view) || unwrapAtStart(view.state, view.dispatch, view);
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
          this.refreshMarkdown();
          return;
        }
      }
      const name = keyName(event);
      const command = name === undefined ? undefined : keys[name];
      if (command === undefined) return;
      if (command(view.state, view.dispatch, view)) {
        event.preventDefault();
        event.stopPropagation();
        this.refreshMarkdown();
      }
    }, true);
    options.mount.addEventListener("beforeinput", (event) => {
      if (!(event instanceof InputEvent) || event.inputType !== "insertText" || event.data === null) return;
      // Strikethrough is a double tilde; a single one is prose. Let the rule
      // see only the keystroke that closes `~~x~~`.
      if (event.data === "~") {
        event.preventDefault();
        event.stopPropagation();
        const { $from } = view.state.selection;
        const line = $from.parent.textBetween(0, $from.parentOffset, undefined, "\n");
        const strike = view.state.schema.marks["strike_through"];
        // Only the keystroke that closes `~~x~~` is strikethrough. A lone tilde is
        // prose, and inside an unclosed code span nothing is syntax.
        const run = insideOpenCodeSpan(view.state) ? null : /~~([^~\n]+)~$/u.exec(line);
        if (run === null || strike === undefined) {
          view.dispatch(view.state.tr.insertText("~"));
          this.refreshMarkdown();
          return;
        }
        // The library reads a single tilde as strikethrough, so the closing pair
        // is applied here instead. Stored marks are cleared, or the mark would
        // follow the caret past the end of the run.
        const transaction = view.state.tr.insertText("~");
        const end = transaction.selection.from;
        const start = end - run[0].length - 1;
        const length = run[0].length - 3;
        transaction.delete(end - 2, end).delete(start, start + 2);
        transaction.addMark(start, start + length, strike.create());
        transaction.setSelection(TextSelection.create(transaction.doc, start + length));
        transaction.setStoredMarks([]);
        this.struck = { from: start, to: start + length };
        view.dispatch(transaction);
        this.refreshMarkdown();
        return;
      }
      // Emphasis rules must not fire inside an unclosed code span: typing `_i_`
      // after a lone backtick would otherwise eat the underscores and leave
      // italics the reader never asked for.
      if (!/^[*_]$/u.test(event.data) || !insideOpenCodeSpan(view.state)) return;
      event.preventDefault();
      event.stopPropagation();
      view.dispatch(view.state.tr.insertText(event.data));
      this.refreshMarkdown();
    }, true);
    options.mount.addEventListener("keyup", (event) => {
      options.onKeyUp?.(event);
    }, true);
  }

  /**
   * Undo a composer-made strikethrough back to its markers, the way the
   * library's own rules do. The mark was applied outside its rule machinery, so
   * the bookkeeping is ours: the range is remembered, and Backspace at its end
   * puts `~~` back around the text.
   */
  private revealStruckRun(view: EditorView): boolean {
    const struck = this.struck;
    if (struck === undefined) return false;
    const { from, to } = view.state.selection;
    if (from !== to || from !== struck.to) return false;
    const node = view.state.doc.nodeAt(struck.from);
    const strike = view.state.schema.marks["strike_through"];
    if (node === null || strike === undefined) return false;
    if (!node.marks.some((mark) => mark.type === strike)) return false;
    this.struck = undefined;
    const text = view.state.doc.textBetween(struck.from, struck.to);
    view.dispatch(view.state.tr.insertText(`~~${text}~~`, struck.from, struck.to));
    this.refreshMarkdown();
    return true;
  }

  /**
   * Re-derive the source from the document and report it.
   *
   * Milkdown's listener is debounced, so between the keystroke and its report
   * the host still holds the previous text — which is why the composer's
   * placeholder stayed visible while the reader typed. Every path that changes
   * the document now goes through here, so the source is current immediately.
   */
  private refreshMarkdown(): void {
    if (this.disposed || this.currentView === undefined) return;
    this.apply(this.editor.action(getMarkdown()));
  }

  /** Normalise, then report — once, and only if the source actually changed. */
  private apply(markdown: string): void {
    if (this.disposed) return;
    const next = tightenParagraphBreaks(markdown);
    if (next === this.markdown) return;
    this.markdown = next;
    this.onChange?.(next);
  }
}

/**
 * While the caret sits after an unmatched backtick there is no code span yet —
 * just a typed backtick — so the emphasis input rules would happily eat the
 * underscores of `_i_` before the closing backtick ever arrives, and only undo
 * brings them back. Catching the character at `beforeinput` and inserting it as
 * plain text keeps the span's contents literal.
 */
function insideOpenCodeSpan(state: EditorState): boolean {
  const { $from } = state.selection;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\n");
  const line = before.slice(before.lastIndexOf("\n") + 1);
  return ((line.match(/(?<!\\)`/gu) ?? []).length % 2) === 1;
}

/**
 * Backslashes in a draft are literal characters the reader typed, not Markdown
 * escapes: `\<` must come back as a backslash and an angle bracket, not as a
 * bare `<`. Parsing would swallow them, so each is doubled before the document
 * is built, and the serialiser's matching collapse turns them back into one.
 * Fenced blocks are literal already and are left alone.
 */
function restoreEscapes(markdown: string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*`{3,}/u.test(line)) {
        fenced = !fenced;
        return line;
      }
      return fenced ? line : line.replace(/\\/gu, "\\\\");
    })
    .join("\n");
}

/**
 * Build the pasted text without normalising a single character.
 *
 * ProseMirror's default plain-text path wraps the clipboard in a DOM and parses
 * it with whitespace preserved, which manufactures U+00A0 for every run of
 * spaces. That substitute is invisible and is a different character, and the
 * composer has no business sending one the reader did not type — nor is it
 * entitled to change one the reader did. So the text is split into paragraphs
 * directly, and every character reaches the document exactly as it arrived.
 */
export function pastedText(
  text: string,
  context: { marks: () => readonly Mark[] },
  view: EditorView,
): Slice {
  const schema = view.state.schema;
  const paragraph = schema.nodes["paragraph"];
  const blocks = text.replace(/\r\n?/gu, "\n").split(/(?:\n)+/u);
  if (paragraph === undefined) {
    return new Slice(Fragment.from(schema.text(text, context.marks())), 0, 0);
  }
  const marks = context.marks();
  const nodes: ProseNode[] = blocks.map((block) =>
    paragraph.create(null, block === "" ? undefined : schema.text(block, marks)),
  );
  return new Slice(Fragment.fromArray(nodes), 0, 0);
}

/**
 * Normalise the serialised Markdown before the host reports it.
 *
 * Enter and Shift-Enter both split the document into blocks (either may be the
 * send key, so both have to behave the same), and each block boundary serialises
 * as a blank line — the ordinary Markdown paragraph break, which is what a
 * reader of the message sees as the spacing they typed. Fenced blocks keep
 * their contents untouched.
 */
export function tightenParagraphBreaks(markdown: string): string {
  // Whitespace is not rewritten here. A character the reader typed is what gets
  // sent; the editor keeps runs of spaces visible with `white-space: pre-wrap`
  // rather than by substituting a non-breaking space, so there is nothing left
  // to undo on the way out.
  // Milkdown serialises an empty paragraph as HTML rather than as a blank line;
  // in a prompt that is noise, and the empty block itself is the blank line.
  const lines = markdown.replace(/^<br\s*\/?>$/gmu, "").split("\n");
  const kept: string[] = [];
  const fencedAt: boolean[] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*`{3,}/u.test(line)) fenced = !fenced;
    // An empty block serialises as `<br />`, which becomes a blank line — but the
    // block boundary either side of it is already one. A run of blank lines
    // carries no meaning in Markdown, so only the first is kept.
    const repeated = !fenced && line.trim() === "" && (kept.at(-1) ?? "").trim() === "";
    if (repeated) continue;
    fencedAt[kept.length] = fenced;
    kept.push(line);
  }
  // A typed backslash is literal text, and the serialiser escapes it — and then
  // escapes the `>` or `<` it precedes as well, so `\>>Name:` comes back as
  // `\\>>Name:` and `\<div>` as `\\\<div>`. Outside code, one backslash is
  // what the reader typed and what reads back as the literal character.
  for (let index = 0; index < kept.length; index += 1) {
    if (fencedAt[index] !== true) kept[index] = (kept[index] ?? "").replace(/\\{2,}/gu, "\\");
  }
  // A typed tilde is literal text, and the serialiser escapes it as `\~` to keep
  // it out of strikethrough syntax; one backslash is what the reader meant.
  // Strikethrough itself needs no help: the serialiser writes `~~x~~` for it,
  // and a single `~x~` is playfulness, which stays as written.
  // Trailing blank blocks are the caret's own line, not content.
  return kept.join("\n").replace(/\n+$/u, "").replace(/\\(?=[~])/gu, "");
}

function keyName(event: KeyboardEvent): string | undefined {
  if (event.key !== "Enter") return undefined;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.metaKey) parts.push("Mod");
  if (event.shiftKey) parts.push("Shift");
  if (event.altKey) parts.push("Alt");
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return [...parts, key].join("-");
}
