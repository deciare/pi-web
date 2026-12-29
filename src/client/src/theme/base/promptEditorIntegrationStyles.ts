import { css } from "lit";

/**
 * The composer's ProseMirror integration.
 *
 * The editor renders ordinary block elements, so this file is mostly a
 * presentation of Markdown structure rather than an integration shim: headings
 * read as headings, inline code as code, quotes with a rule of their own. The
 * surrounding layout stays in `promptEditorStyles`.
 */
export const promptEditorIntegrationStyles = css`
  /* Runs of spaces render as typed. Without this the browser collapses them and
     substitutes U+00A0 to keep one, which is a different character on the wire. */
  .markdown-editor .ProseMirror { white-space: pre-wrap; box-sizing: border-box; width: 100%; min-height: 54px; max-height: 220px; overflow-y: auto; border-radius: 0; border: 0; background: var(--pi-bg); color: var(--pi-text); font: var(--pi-control-font-size, 16px)/1.45 var(--pi-control-font-family, var(--pi-font, system-ui, sans-serif)); padding: 12px 52px 12px 16px; text-align: start; unicode-bidi: plaintext; }
  :host(:dir(rtl)) .markdown-editor .ProseMirror { padding: 12px 16px 12px 52px; }
  .editor-input:has(.editor-chat-navigation) .ProseMirror { min-height: max(50px, 2.8em); padding-right: 66px; }
  :host(:dir(rtl)) .editor-input:has(.editor-chat-navigation) .ProseMirror { padding: 12px 66px 12px 16px; }
  .markdown-editor .ProseMirror:focus { outline: none; }

  /* The host's placeholder sits over the empty editor; the editor itself stays
     untouched, so the caret and composition behaviour are the browser's. */
  .editor-input .prompt-placeholder { position: absolute; inset-block-start: 12px; inset-inline-start: 16px; max-inline-size: calc(100% - 68px); color: var(--pi-dim); pointer-events: none; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font: var(--pi-control-font-size, 16px)/1.45 var(--pi-control-font-family, var(--pi-font, system-ui, sans-serif)); }
  .editor-input .prompt-placeholder::before { content: attr(data-placeholder); }

  .shell-mode .markdown-editor .ProseMirror { background: var(--pi-success-bg); }
  .markdown-editor-disabled .ProseMirror { opacity: .5; cursor: not-allowed; }

  /* Markdown shown as itself, not as source: the markers stay in the document
     because that is what gets sent, but the shape of the text says what it is. */
  .markdown-editor .ProseMirror > * + * { margin-top: .5em; }
  /* A block is a paragraph, and a paragraph keeps the browser's own spacing: one
     Enter reads as a new block rather than as a new line. The first and last
     block sit flush so the composer's own frame does not grow. */
  .markdown-editor .ProseMirror p { margin: 1em 0; }
  .markdown-editor .ProseMirror > :first-child { margin-top: 0; }
  .markdown-editor .ProseMirror > :last-child { margin-bottom: 0; }
  .markdown-editor .ProseMirror h1,
  .markdown-editor .ProseMirror h2,
  .markdown-editor .ProseMirror h3,
  .markdown-editor .ProseMirror h4,
  .markdown-editor .ProseMirror h5,
  .markdown-editor .ProseMirror h6 { margin: 0; font-weight: 600; line-height: 1.3; }
  .markdown-editor .ProseMirror h1 { font-size: 1.4em; }
  .markdown-editor .ProseMirror h2 { font-size: 1.25em; }
  .markdown-editor .ProseMirror h3 { font-size: 1.12em; }
  .markdown-editor .ProseMirror h4,
  .markdown-editor .ProseMirror h5,
  .markdown-editor .ProseMirror h6 { font-size: 1em; }
  .markdown-editor .ProseMirror code { font-family: var(--pi-mono, ui-monospace, monospace); font-size: .92em; padding: 0 .2em; border-radius: 3px; border: 1px solid var(--pi-border); background: color-mix(in srgb, var(--pi-text) 10%, transparent); }
  .markdown-editor .ProseMirror pre { margin: 0; padding: 8px 10px; border: 1px solid var(--pi-border); border-radius: 6px; background: var(--pi-terminal-bg, var(--pi-surface)); color: var(--pi-terminal-text, var(--pi-text)); font-family: var(--pi-mono, ui-monospace, monospace); font-size: .92em; line-height: 1.45; white-space: pre-wrap; overflow-x: auto; }
  .markdown-editor .ProseMirror pre code { padding: 0; border: 0; background: none; font-size: 1em; }
  .markdown-editor .ProseMirror blockquote { margin: 0; padding-inline-start: 10px; border-inline-start: 3px solid var(--pi-border); color: var(--pi-text-secondary); }
  .markdown-editor .ProseMirror blockquote blockquote { border-inline-start-color: var(--pi-border-muted); }
  .markdown-editor .ProseMirror ul,
  .markdown-editor .ProseMirror ol { margin: 0; padding-inline-start: 1.4em; }
  .markdown-editor .ProseMirror li > p { margin: 0; }
  .markdown-editor .ProseMirror strong { font-weight: 600; color: var(--pi-text-bright, var(--pi-text)); }
  .markdown-editor .ProseMirror em { font-style: italic; }
  .markdown-editor .ProseMirror del,
  .markdown-editor .ProseMirror s { text-decoration: line-through; opacity: .85; }
  .markdown-editor .ProseMirror hr { margin: .6em 0; border: 0; border-top: 1px solid var(--pi-border); }
  .markdown-editor .ProseMirror a { color: var(--pi-accent); }
`;
