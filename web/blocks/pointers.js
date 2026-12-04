/** @import { BlockOf, BlockSegment, Renderer } from "../types.d.ts" */
import { copyButton } from "../copy.js";
import { esc, replies } from "../markup.js";
import { ui } from "../state.js";

/** Lines a pointer may have and still start open. */
const OPEN_UP_TO = 60;

/**
 * A pointer's content as a foldable listing: a file or log with line numbers, or a diff with its lines coloured.
 * @param {string} key
 * @param {BlockOf<"diff" | "file" | "log" | "approve">} block
 * @param {BlockSegment["pointer"]} pointer
 */
export function pointerView(key, block, pointer) {
  if (!pointer) return "";
  if (!pointer.ok) return `<div class="ptr-err">Cannot show ${esc(block.pointer.kind)}: ${esc(pointer.error)}</div>`;
  const lines = pointer.text === "" ? [] : pointer.text.split("\n");
  const isDiff = block.pointer.kind === "diff";
  const body = lines.length
    ? lines
        .map((l, i) => {
          const cls = isDiff
            ? l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ")
              ? "meta"
              : l.startsWith("@@")
                ? "hunk"
                : l[0] === "+"
                  ? "add"
                  : l[0] === "-"
                    ? "del"
                    : ""
            : "";
          const n = isDiff ? "" : `<span class="ln">${pointer.firstLine + i}</span>`;
          return `<span class="row ${cls}">${n}${esc(l) || " "}</span>`;
        })
        .join("")
    : `<span class="row muted">${isDiff ? "(no changes)" : "(empty)"}</span>`;
  const open = ui.openDetails.has(key) || (!ui.closedDetails.has(key) && lines.length <= OPEN_UP_TO);
  const title = "title" in block ? block.title : undefined;
  // A diff copies with its final newline so `git apply` takes it. A file or log does not, so a paste into a shell runs nothing.
  const copy = lines.length ? copyButton(key, isDiff ? pointer.text + "\n" : pointer.text, isDiff ? "Copy as a unified diff" : "Copy without line numbers") : "";
  return `<details class="ptr" data-details="${esc(key)}" ${open ? "open" : ""}>
    <summary><span class="ptr-kind">${esc(block.pointer.kind)}</span> ${esc(title ?? pointer.title)} <span class="muted">${lines.length} lines${pointer.truncated ? ", truncated" : ""}</span>${copy}</summary>
    <pre>${body}</pre></details>`;
}

/** @type {Renderer<"diff" | "file" | "log">} */
export const pointer = (seg, at) => `<div class="block pointer">${pointerView(at.key, seg.block, seg.pointer)}${replies(seg.block)}</div>`;
