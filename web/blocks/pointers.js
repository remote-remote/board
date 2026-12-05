/** @import { BlockOf, BlockSegment, Renderer } from "../types.d.ts" */
import { copyButton } from "../copy.js";
import { esc, replies } from "../markup.js";
import { ui } from "../state.js";

/** Lines a pointer, or one file of a diff, may have and still start open. */
const OPEN_UP_TO = 60;

/** Whether a foldable listing shows open: as the user left it, else by its length. @param {string} key @param {number} lines */
const isOpen = (key, lines) => ui.openDetails.has(key) || (!ui.closedDetails.has(key) && lines <= OPEN_UP_TO);

/** @param {string} l */
const diffClass = (l) =>
  l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ") ? "meta" : l.startsWith("@@") ? "hunk" : l[0] === "+" ? "add" : l[0] === "-" ? "del" : "";

/** A diff's lines as rows coloured by what each is. @param {string[]} lines */
const diffRows = (lines) => lines.map((l) => `<span class="row ${diffClass(l)}">${esc(l) || " "}</span>`).join("");

/** How many lines a diff adds and removes, as "+n −m". @param {string[]} lines */
function diffStat(lines) {
  const count = (/** @type {string} */ cls) => lines.filter((l) => diffClass(l) === cls).length;
  return `<span class="ptr-stat"><span class="ptr-add">+${count("add")}</span> <span class="ptr-del">−${count("del")}</span></span>`;
}

/**
 * A unified diff split at each `diff ` line into its files. Lines before the first one stay with the first file.
 * @param {string[]} lines @returns {{ name: string, lines: string[] }[]}
 */
function diffFiles(lines) {
  /** @type {{ name: string, lines: string[] }[]} */
  const files = [];
  for (const l of lines) {
    if (l.startsWith("diff ") || !files.length) files.push({ name: /^diff --git a\/.+ b\/(.+)$/.exec(l)?.[1] ?? l, lines: [] });
    files[files.length - 1].lines.push(l);
  }
  return files;
}

/**
 * A pointer's content as a row that folds: a file or log with line numbers, or a diff with its lines coloured. A diff
 * of several files lists each as its own row inside, so the user sees what changed before opening any of it.
 * @param {string} key
 * @param {BlockOf<"diff" | "file" | "log" | "approve">} block
 * @param {BlockSegment["pointer"]} pointer
 */
export function pointerView(key, block, pointer) {
  if (!pointer) return "";
  if (!pointer.ok) return `<div class="ptr-err">Cannot show ${esc(block.pointer.kind)}: ${esc(pointer.error)}</div>`;
  const lines = pointer.text === "" ? [] : pointer.text.split("\n");
  const isDiff = block.pointer.kind === "diff";
  const files = isDiff ? diffFiles(lines) : [];
  const body = !lines.length
    ? `<pre><span class="row muted">${isDiff ? "(no changes)" : "(empty)"}</span></pre>`
    : files.length > 1
      ? files
          .map((f) => {
            const fk = `${key}:file:${f.name}`;
            return `<details class="ptr-file" data-details="${esc(fk)}" ${isOpen(fk, f.lines.length) ? "open" : ""}><summary><span class="ptr-name">${esc(f.name)}</span>${diffStat(f.lines)}</summary><pre>${diffRows(f.lines)}</pre></details>`;
          })
          .join("")
      : `<pre>${isDiff ? diffRows(lines) : lines.map((l, i) => `<span class="row "><span class="ln">${pointer.firstLine + i}</span>${esc(l) || " "}</span>`).join("")}</pre>`;
  // A diff of several files starts open however long it is, since its files fold themselves.
  const open = files.length > 1 ? !ui.closedDetails.has(key) : isOpen(key, lines.length);
  const title = "title" in block ? block.title : undefined;
  // A diff copies with its final newline so `git apply` takes it. A file or log does not, so a paste into a shell runs nothing.
  const copy = lines.length ? copyButton(key, isDiff ? pointer.text + "\n" : pointer.text, isDiff ? "Copy as a unified diff" : "Copy without line numbers") : "";
  const size = files.length > 1 ? `${files.length} files` : `${lines.length} lines`;
  return `<details class="ptr" data-details="${esc(key)}" ${open ? "open" : ""}>
    <summary><span class="ptr-kind">${esc(block.pointer.kind)}</span> ${esc(title ?? pointer.title)} ${isDiff && lines.length ? diffStat(lines) : ""}<span class="muted">${size}${pointer.truncated ? ", truncated" : ""}</span>${copy}</summary>
    ${body}</details>`;
}

/** @type {Renderer<"diff" | "file" | "log">} */
export const pointer = (seg, at) => `<div class="block pointer">${pointerView(at.key, seg.block, seg.pointer)}${replies(seg.block)}</div>`;
