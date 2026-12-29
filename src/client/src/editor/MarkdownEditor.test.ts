// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { EditorView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";
import { Fragment, Slice } from "@milkdown/kit/prose/model";
import { MarkdownEditor, tightenParagraphBreaks } from "./MarkdownEditor";

let editor: MarkdownEditor | undefined;

async function mountEditor(initialText?: string): Promise<MarkdownEditor> {
  const mount = document.createElement("div");
  document.body.append(mount);
  editor = new MarkdownEditor(initialText === undefined ? { mount } : { mount, initialText });
  await editor.whenReady();
  return editor;
}

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

describe("MarkdownEditor", () => {
  it("mounts and starts blank", async () => {
    const surface = await mountEditor();
    expect(surface.isBlank).toBe(true);
    expect(surface.text).toBe("");
    expect(document.querySelector('[role="textbox"], .ProseMirror')).not.toBeNull();
  });

  it("round trips text through setText and the source getter", async () => {
    const surface = await mountEditor();
    surface.setText("\\>>Aria: a prompt");
    expect(surface.text).toBe("\\>>Aria: a prompt");
    expect(surface.isBlank).toBe(false);
  });

  it("gives a paragraph break for one enter", async () => {
    const surface = await mountEditor("first line");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    surface.insertText("second line");
    expect(surface.text).toBe("first line\n\nsecond line");
  });

  it("keeps one blank line however many empty blocks sit between paragraphs", async () => {
    const surface = await mountEditor("first line");
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    press();
    press();
    surface.insertText("second line");
    expect(surface.text).toBe("first line\n\nsecond line");
  });

  it("restores a draft's backslashes as text", async () => {
    const surface = await mountEditor();
    surface.setText("\\>>Aria: a prompt");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(surface.dom.textContent).toContain("\\>>Aria: a prompt");
    expect(surface.text).toBe("\\>>Aria: a prompt");
    surface.setText("\\<div>");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(surface.dom.textContent).toBe("\\<div>");
    expect(surface.text).toBe("\\<div>");
  });

  it("keeps a restored draft's backslashes visible", async () => {
    const surface = await mountEditor("\\>>Destiny: restored draft");
    expect(surface.dom.textContent).toContain("\\>>Destiny: restored draft");
    expect(surface.text).toBe("\\>>Destiny: restored draft");
  });

  it("backspaces a quote away at the document start, one level at a time", async () => {
    const surface = await mountEditor("> > quoted");
    const view = (surface as unknown as { view: EditorView }).view;
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    press();
    expect(surface.text).toBe("> quoted");
    // The caret stays in the text, so the next press removes the level above it.
    press();
    expect(surface.text).toBe("quoted");
  });

  it("backspaces a code block into a paragraph at the document start", async () => {
    const surface = await mountEditor("```\nfenced\n```");
    const view = (surface as unknown as { view: EditorView }).view;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(surface.text).toBe("fenced");  });

  it("gives a hard break for alt-enter", async () => {
    const surface = await mountEditor("first line");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    surface.insertText("second line");
    // One block, two lines, and the backslash break on the wire — the shape
    // stock Milkdown gives Shift-Enter.
    expect(surface.dom.querySelectorAll("p").length).toBe(1);
    expect(surface.dom.querySelectorAll("br").length).toBe(1);
    expect(surface.text).toBe("first line\\\nsecond line");
  });

  it("undoes and redoes a change", async () => {
    const surface = await mountEditor("first");
    surface.insertText(" second");
    expect(surface.text).toBe("first second");
    // "Mod" is Ctrl on this platform and Cmd on macOS; the keymap decides which.
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    expect(surface.text).toBe("first");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true, bubbles: true }));
    expect(surface.text).toBe("first second");
  });

  it("leaves a pasted image to the host", async () => {
    const surface = await mountEditor("keep");
    const transfer = new DataTransfer();
    transfer.items.add(new File(["png"], "shot.png", { type: "image/png" }));
    let reachedHost = false;
    document.body.addEventListener("paste", () => { reachedHost = true; }, { once: true });
    const event = new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true });
    surface.dom.dispatchEvent(event);
    expect(surface.text).toBe("keep");
    // The event still travels: the host owns attachments and needs to see it.
    expect(reachedHost).toBe(true);
    // And the editor claims pastes that carry files, so it inserts nothing.
    const view = (surface as unknown as { view: EditorView }).view;
    const claimed = (data: DataTransfer) =>
      view.someProp("handlePaste", (handler) => handler(view, { clipboardData: data } as unknown as ClipboardEvent, Slice.empty, false)) === true;
    expect(claimed(transfer)).toBe(true);
    const textOnly = new DataTransfer();
    textOnly.setData("text/plain", "just text");
    expect(claimed(textOnly)).toBe(false);
  });

  it("starts a new list item for shift-enter inside a list", async () => {
    const surface = await mountEditor("- one");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    surface.insertText("two");
    // Milkdown writes list bullets as `-`; the source style follows the editor.
    expect(surface.text).toBe("- one\n- two");
  });

  it("leaves tildes alone inside a fenced block", () => {
    // A shell prompt is full of `~`, and a fence is literal text: a paste of a
    // terminal transcript must arrive as it was typed.
    const line = "val:deciare ~/ai/airi-pi % git -C ~/ai/airi-pi/volumes rev-parse airi-pi";
    const markdown = `\`\`\`\n${line}\n\`\`\``;
    expect(tightenParagraphBreaks(markdown)).toBe(markdown);
  });

  it("leaves literal tildes alone in prose", () => {
    // Outside a fence the serialiser escapes each literal tilde, which is what
    // keeps a pair from reading as a strike; the backslash goes afterwards.
    expect(tightenParagraphBreaks("see \\~/one and \\~/two")).toBe("see ~/one and ~/two");
  });

  it("leaves a single tilde as the reader wrote it", () => {
    // `~x~` is playfulness, not strikethrough: only the serialiser's own `~~x~~`
    // means a strike, and it is left alone.
    expect(tightenParagraphBreaks("~gone~")).toBe("~gone~");
    expect(tightenParagraphBreaks("~~gone~~")).toBe("~~gone~~");
    // A literal tilde arrives escaped, and only loses its backslash afterwards.
    expect(tightenParagraphBreaks("\\~five minutes\\~")).toBe("~five minutes~");
  });

  it("leaves a non-breaking space in the source alone", () => {
    // The composer sends what it holds. A character the reader typed is not
    // rewritten on the way out; whitespace is displayed with `pre-wrap` instead.
    expect(tightenParagraphBreaks("Testing\u00a0~outside")).toBe("Testing\u00a0~outside");
  });

  it("keeps a pasted run of spaces as ordinary spaces", async () => {
    // The default path parses the clipboard through a DOM, which rewrites runs
    // of spaces as U+00A0. A composer sends the characters it was given.
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const parse = view.someProp("clipboardTextParser");
    expect(parse).toBeTypeOf("function");
    const slice = parse!("two  spaces", view.state.selection.$from, true, view);
    expect(slice?.content.textBetween(0, slice.content.size)).toBe("two  spaces");
  });

  it("keeps a pasted non-breaking space as itself", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const parse = view.someProp("clipboardTextParser");
    const slice = parse!("a\u00a0b", view.state.selection.$from, true, view);
    expect(slice?.content.textBetween(0, slice.content.size)).toBe("a\u00a0b");
  });

  it("splits pasted lines into blocks", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const parse = view.someProp("clipboardTextParser");
    const slice = parse!("one\ntwo", view.state.selection.$from, true, view);
    expect(slice?.content.childCount).toBe(2);
  });

  it("writes strikethrough with two tildes", async () => {
    const surface = await mountEditor();
    surface.setText("~~gone~~ kept");
    expect(surface.text).toBe("~~gone~~ kept");
  });

  it("keeps emphasis markers literal inside an unclosed code span", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    // Typing "`_i_" must not let the emphasis rule eat the underscores: a code
    // span is open, and only the closing backtick may convert it.
    const type = (data: string) => {
      const position = view.state.selection.from;
      const beforeInput = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(beforeInput);
      if (!beforeInput.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of ["`", "_", "i", "_"]) type(character);
    expect(view.state.doc.textContent).toContain("_i_");
  });

  it("keeps one backslash before a nametag, not two", async () => {
    const surface = await mountEditor();
    // Text replacement inserts the tag literally, the way the browser does.
    surface.insertText("\\>>Destiny: hello");
    expect(surface.text).toBe("\\>>Destiny: hello");
  });

  it("keeps an escaped angle bracket literal with one backslash", async () => {
    const surface = await mountEditor();
    surface.insertText("\\<div>");
    expect(surface.text).toBe("\\<div>");
  });

  it("escapes a bare tag once, so it renders as text", async () => {
    const surface = await mountEditor();
    surface.insertText("<div>");
    expect(surface.text).toBe("\\<div>");
  });

  it("opens a code block when a fence line is finished with enter", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    for (const character of ["`", "`", "`"]) {
      const position = view.state.selection.from;
      view.dispatch(view.state.tr.insertText(character, position));
    }
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(view.state.doc.firstChild?.type.name).toBe("code_block");
  });

  it("keeps a single tilde literal and converts a double one", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const type = (data: string) => {
      const position = view.state.selection.from;
      const event = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
      if (!event.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of "~five minutes~") type(character);
    expect(surface.text).toBe("~five minutes~");
  });

  it("converts a double tilde to strikethrough", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const type = (data: string) => {
      const position = view.state.selection.from;
      const event = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
      if (!event.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of "~~gone~~") type(character);
    // The delimiters are consumed and a mark applied, not left as literal text.
    expect(view.state.doc.textContent).toBe("gone");
    expect(surface.text).toBe("~~gone~~");
    // And the mark stops at the closing pair: later text is not struck.
    surface.insertText(" after");
    expect(surface.text).toBe("~~gone~~ after");
  });

  it("keeps a newline inside a code block instead of leaving it", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    for (const character of ["`", "`", "`"]) {
      view.dispatch(view.state.tr.insertText(character, view.state.selection.from));
    }
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    surface.insertText("first");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    surface.insertText("second");
    expect(view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(view.state.doc.textContent).toContain("first");
    expect(view.state.doc.textContent).toContain("second");
  });

  it("leaves a code block on a closing fence line", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    for (const character of ["`", "`", "`"]) view.dispatch(view.state.tr.insertText(character, view.state.selection.from));
    press();
    surface.insertText("body line");
    press();
    for (const character of ["`", "`", "`", " "]) view.dispatch(view.state.tr.insertText(character, view.state.selection.from));
    press();
    // The fence's own line is not content: no blank line is left behind.
    expect(view.state.doc.firstChild?.textContent).toBe("body line");
    surface.insertText("after");
    expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(view.state.doc.lastChild?.textContent).toBe("after");
  });

  it("keeps strikethrough markers literal inside a code span", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const type = (data: string) => {
      const position = view.state.selection.from;
      const event = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
      if (!event.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of "`~~strike~~") type(character);
    expect(view.state.doc.textContent).toContain("~~strike~~");
  });

  it("gives the markers back when a struck run is backspaced", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const type = (data: string) => {
      const position = view.state.selection.from;
      const event = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
      if (!event.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of "~~gone~~") type(character);
    expect(view.state.doc.textContent).toBe("gone");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    expect(view.state.doc.textContent).toBe("~~gone~~");
  });

  it("reports typed text without waiting for a debounce", async () => {
    const surface = await mountEditor();
    expect(surface.isBlank).toBe(true);
    surface.insertText("h");
    expect(surface.text).toBe("h");
    expect(surface.isBlank).toBe(false);
  });

  it("keeps typing possible below a horizontal rule", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const type = (data: string) => {
      const position = view.state.selection.from;
      const event = new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
      if (!event.defaultPrevented) {
        const handled = view.someProp("handleTextInput", (handler) => handler(view, position, position, data, () => view.state.tr.insertText(data, position, position)));
        if (handled !== true) view.dispatch(view.state.tr.insertText(data, position, position));
      }
    };
    for (const character of "---") type(character);
    expect(view.state.doc.childCount).toBe(2);
    expect(view.state.doc.firstChild?.type.name).toBe("hr");
    type("after");
    expect(view.state.doc.firstChild?.type.name).toBe("hr");
    expect(view.state.doc.lastChild?.textContent).toBe("after");
    // Asserted on the document: the source is reported by Milkdown's listener,
    // which only runs against a real view. What matters is that the rule is a
    // block of its own and the typed text went below it.
    expect(view.state.doc.firstChild?.type.name).toBe("hr");
    expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
  });

  it("keeps a deliberate blank line above a closing fence", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    for (const character of ["`", "`", "`"]) view.dispatch(view.state.tr.insertText(character, view.state.selection.from));
    press();
    view.dispatch(view.state.tr.insertText("Line 1\nLine 2\n\nLine 4\n\n", view.state.selection.from));
    for (const character of ["`", "`", "`"]) view.dispatch(view.state.tr.insertText(character, view.state.selection.from));
    press();
    // The block holds one newline for the reader's blank line: a trailing
    // newline renders as a line box, so a second would look like two.
    expect(view.state.doc.firstChild?.textContent).toBe("Line 1\nLine 2\n\nLine 4\n");
  });

  it("serialises one blank line at the end of a code block as one", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    view.dispatch(view.state.tr.insertText("Line 1\nLine 2\n\n", view.state.selection.from));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    expect(surface.text).toBe("```\nLine 1\nLine 2\n\n```");
    // And with no deliberate blank line, none appears.
    surface.setText("");
    await new Promise((resolve) => setTimeout(resolve, 0));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    view.dispatch(view.state.tr.insertText("Line 1\nLine 2\n", view.state.selection.from));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    expect(surface.text).toBe("```\nLine 1\nLine 2\n```");
  });

  it("keeps two deliberate blank lines at the end of a code block", async () => {
    const surface = await mountEditor();
    const view = (surface as unknown as { view: EditorView }).view;
    const press = () => surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    view.dispatch(view.state.tr.insertText("Line 1\nLine 2\n\n\n", view.state.selection.from));
    view.dispatch(view.state.tr.insertText("```", view.state.selection.from));
    press();
    expect(surface.text).toBe("```\nLine 1\nLine 2\n\n\n```");
  });

  it("leaves the caret in a new block after enter", async () => {
    const surface = await mountEditor("first line");
    surface.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // An empty block is the caret's own line, not content, until something is
    // typed on it.
    expect(surface.text).toBe("first line");
    surface.insertText("second line");
    expect(surface.text).toBe("first line\n\nsecond line");
  });
});
