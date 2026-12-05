// The blocks the user answers: decision, checklist, question, approve. The server's half is src/blocks/answers.ts.
/** @import { Action, AnswerSegment, BlockOf, BlockState, Draft, InputHandler, Option, Renderer } from "../types.d.ts" */
import { queueAnswer } from "../api.js";
import { ago, esc, replies } from "../markup.js";
import { draft, findSeg, ui } from "../state.js";
import { evidenceChip } from "./evidence.js";
import { pointerView } from "./pointers.js";

/** @type {Record<BlockState, string>} */
export const STATE_BADGE = { open: "Needs answer", queued: "Queued", sent: "Sent", applied: "Applied", changed: "Answer again" };

/**
 * A state's mark, the same on an open block, a folded row, and a message. Each state has its own shape, so none
 * leans on colour: a dashed ring needs you, a half is queued, three quarters is sent, a check is applied, and a
 * mark with a bar was changed since you answered. The word is its hover text.
 * @param {BlockState} state
 */
export const stateIcon = (state) => `<span class="st-icon st-i-${state}" title="${STATE_BADGE[state]}" role="img" aria-label="${STATE_BADGE[state]}"></span>`;

const recommended = '<span class="rec">Recommended</span>';
/** @type {Record<string, string>} */
const APPROVE = { yes: "Approve", no: "Reject", change: "Request changes" };
/** The key that gives each approval answer, in web/keys.js. @type {Record<string, string>} */
const APPROVE_KEY = { yes: "Y", no: "X", change: "C" };

/** A key's hint beside the control it clicks. Only the cursor's block shows hints, since the keys act on that block alone. @param {boolean} cur @param {string | number} key */
const hint = (cur, key) => (cur ? `<kbd>${key}</kbd>` : "");

/** An answer as the user reads it: an option's label, a checklist's labels, an approval's verb, or the text. @param {AnswerSegment["block"]} block @param {string | string[] | null | undefined} value */
function valueLabel(block, value) {
  if (value == null) return "";
  if (value === "") return "Skipped";
  if (block.type === "decision") return block.options.find((o) => o.key === value)?.label ?? String(value);
  if (block.type === "checklist") {
    const labels = [value].flat().map((k) => block.items.find((o) => o.key === k)?.label ?? k);
    return labels.length ? labels.join(", ") : "none selected";
  }
  if (block.type === "approve") return APPROVE[String(value)] ?? String(value);
  return String(value);
}

/** The note box once the user opened it or the answer has a note, and the button that opens it until then. @param {string} key @param {Draft} d @param {AnswerSegment} seg */
function noteBox(key, d, seg) {
  const value = d.note ?? seg.queued?.note ?? "";
  if (!d.noteOpen && !value.trim()) return { button: `<button class="btn ghost sm" data-action="note-open" data-key="${esc(key)}">Add note${hint(ui.cursor === key, "N")}</button>`, box: "" };
  return { button: "", box: `<textarea class="note" rows="1" placeholder="Note (optional)" data-field="note" data-key="${esc(key)}" data-focus="${esc(key)}:note">${esc(value)}</textarea>` };
}

/** Puts the caret in a block's note box once the page has drawn it. @param {HTMLElement} root @param {string} key */
const focusNote = (root, key) => requestAnimationFrame(() => /** @type {HTMLElement | null} */ (root.querySelector(`[data-focus="${CSS.escape(key + ":note")}"]`))?.focus());

/** A blank question answer is sent as "", which means the user skipped it. @param {string} text */
const questionValue = (text) => (text.trim() ? text : "");

/** @param {string} text @param {string | string[] | undefined} qv */
function questionButton(text, qv) {
  const value = questionValue(text);
  const label = value === "" ? "Skip" : qv !== undefined ? "Update answer" : "Queue answer";
  return { label, disabled: value === qv };
}

/** @param {Option} o */
const optionText = (o) => `<span class="opt-text"><span class="opt-label">${esc(o.label)}${o.recommended ? recommended : ""}</span>
          ${o.note ? `<span class="opt-note">${esc(o.note)}</span>` : ""}</span>`;

/** Each type's controls. A new answer type adds its entry here and its actions below. */
const CONTROLS = {
  /** @param {string} key @param {AnswerSegment & { block: BlockOf<"decision"> }} seg @param {Draft} _d @param {boolean} cur */
  decision(key, seg, _d, cur) {
    const qv = seg.queued?.value;
    return `<div class="options">${seg.block.options
      .map(
        (o, i) => `<button class="opt ${qv === o.key ? "is-selected" : ""}" data-action="pick" data-key="${esc(key)}" data-value="${esc(o.key)}">
          <span class="ctl radio"></span>
          ${optionText(o)}${i < 9 ? hint(cur, i + 1) : ""}</button>`,
      )
      .join("")}</div>`;
  },
  /** @param {string} key @param {AnswerSegment & { block: BlockOf<"checklist"> }} seg @param {Draft} d @param {boolean} cur */
  checklist(key, seg, d, cur) {
    const qv = seg.queued?.value;
    const queued = qv === undefined ? undefined : [qv].flat();
    const checks = d.checks ?? new Set(queued ?? (seg.answer ? [seg.answer.value].flat() : seg.block.items.filter((i) => i.recommended).map((i) => i.key)));
    d.checks = checks;
    const dirty = !queued || queued.length !== checks.size || queued.some((k) => !checks.has(k));
    return `<div class="options">${seg.block.items
      .map(
        (o, i) => `<label class="opt ${checks.has(o.key) ? "is-selected" : ""}"><input class="opt-input" type="checkbox" data-action="check" data-key="${esc(key)}" data-value="${esc(o.key)}" ${checks.has(o.key) ? "checked" : ""}>
          <span class="ctl check"></span>
          ${optionText(o)}${i < 9 ? hint(cur, i + 1) : ""}</label>`,
      )
      .join("")}</div>
      <button class="btn primary" data-action="queue-checks" data-key="${esc(key)}" ${dirty ? "" : "disabled"}>${queued ? "Update" : "Queue"} ${checks.size} selected</button>`;
  },
  /** @param {string} key @param {AnswerSegment & { block: BlockOf<"question"> }} seg @param {Draft} d */
  question(key, seg, d) {
    const qv = seg.queued?.value;
    const text = d.text ?? (typeof qv === "string" ? qv : "");
    const btn = questionButton(text, qv);
    return `<textarea class="answer-text" rows="3" placeholder="${esc(seg.block.placeholder ?? "Your answer, or leave blank to skip")}" data-field="text" data-key="${esc(key)}" data-focus="${esc(key)}:text">${esc(text)}</textarea>
      <button class="btn primary" data-action="queue-text" data-key="${esc(key)}" ${btn.disabled ? "disabled" : ""}${btn.label === "Skip" ? " data-skips" : ""}>${btn.label}</button>`;
  },
  /** @param {string} key @param {AnswerSegment & { block: BlockOf<"approve"> }} seg @param {Draft} d @param {boolean} cur */
  approve(key, seg, d, cur) {
    const qv = seg.queued?.value;
    return `<div class="approve">${Object.entries(APPROVE)
      .map(([v, label]) => `<button class="btn secondary ap-${v} ${qv === v ? "is-selected" : ""}" data-action="approve" data-key="${esc(key)}" data-value="${v}">${label}${hint(cur, APPROVE_KEY[v])}</button>`)
      .join("")}</div><div class="hint" data-hint="${esc(key)}">${esc(d.hint ?? "")}</div>`;
  },
};

/** A checklist lists every item, so what was left unchecked shows too. Other answers are their label. @param {AnswerSegment["block"]} b @param {string | string[]} value */
function fullAnswer(b, value) {
  if (b.type !== "checklist" || !Array.isArray(value)) return esc(valueLabel(b, value));
  const picked = new Set(value);
  return `<ul class="pick-list">${b.items
    .map((o) => `<li class="${picked.has(o.key) ? "picked" : ""}"><span class="pick-mark">${picked.has(o.key) ? "✓" : ""}</span>${esc(o.label)}</li>`)
    .join("")}</ul>`;
}

/** An answered block folds to one line, so what still needs the user stands out. It opens to the note, replies, and a change. @param {string} key @param {AnswerSegment} seg */
function answeredRow(key, seg) {
  const b = seg.block;
  const a = seg.answer;
  const state = seg.state;
  if (!a || !state) return "";
  const dk = `${key}:answered`;
  return `<details class="block answer answered-row st-${state}" id="b-${esc(key)}" data-details="${esc(dk)}" ${ui.openDetails.has(dk) ? "open" : ""}>
    <summary>${stateIcon(state)}
      ${
        b.outcome
          ? `<span class="row-q row-outcome" title="${esc(b.outcome)}">${esc(b.outcome)}</span>`
          : `<span class="row-q" title="${esc(b.question)}">${esc(b.question)}</span>
      <span class="row-a" title="${esc(valueLabel(b, a.value))}">${esc(valueLabel(b, a.value))}</span>`
      }
      <span class="muted row-when">${state} ${ago(a.sentAt)}</span></summary>
    <div class="row-body">
      <div class="row-full-q">${esc(b.question)} ${evidenceChip(b.evidence)}</div>
      <div class="row-full-a">${fullAnswer(b, a.value)}${a.note ? `<div class="muted">Note: ${esc(a.note)}</div>` : ""}</div>
      ${replies(b)}
      <button class="btn ghost sm" data-action="edit" data-key="${esc(key)}">Change answer</button>
    </div></details>`;
}

/** Whether an answer block shows folded to one row: it is sent or applied, and the user is not changing it. @param {string} boardId @param {AnswerSegment} seg */
const isAnsweredRow = (boardId, seg) => (seg.state === "sent" || seg.state === "applied") && !draft(`${boardId}/${seg.block.id}`).editing;

/** @type {Renderer<"decision" | "checklist" | "question" | "approve">} */
export const answer = (seg, at) => {
  const b = seg.block;
  const state = seg.state ?? "open";
  const key = `${at.boardId}/${b.id}`;
  const d = draft(key);
  if (isAnsweredRow(at.boardId, seg)) return answeredRow(key, seg);
  const prev = seg.answer;
  let status = "";
  if (state === "changed" && prev) {
    status = `<div class="banner warn">The agent changed this after you answered <b>${esc(valueLabel(b, prev.value))}</b> ${ago(prev.sentAt)}. Answer again.</div>`;
  }
  const controls = /** @type {(key: string, seg: AnswerSegment, d: Draft, cur: boolean) => string} */ (CONTROLS[b.type]);
  const cur = ui.cursor === key;
  const note = noteBox(key, d, seg);
  const foot = [
    b.type === "decision" ? `<button class="btn ghost sm skip ${seg.queued?.value === "" ? "is-selected" : ""}" data-action="pick" data-key="${esc(key)}" data-value="">Skip${hint(cur, "S")}</button>` : "",
    note.button,
    state === "queued" ? `<button class="btn ghost sm" data-action="unqueue" data-key="${esc(key)}">Unqueue</button>` : "",
    d.editing ? `<button class="btn ghost sm" data-action="cancel-edit" data-key="${esc(key)}">Keep previous answer</button>` : "",
  ].join("");
  const inner = `${status}${controls(key, seg, d, cur)}${note.box}${foot ? `<div class="answer-foot">${foot}</div>` : ""}`;
  return `<section class="block answer st-${state}${cur ? " is-cursor" : ""}" id="b-${esc(key)}">
    ${stateIcon(state)}
    <div class="answer-main">
    <div class="question-row"><div class="question">${esc(b.question)}</div><span class="bid" title="${esc(b.type)}">${esc(b.id)}</span></div>
    ${b.evidence ? `<div class="answer-ev">${evidenceChip(b.evidence)}</div>` : ""}
    ${b.type === "approve" ? pointerView(key + ":ptr", b, seg.pointer) : ""}
    <fieldset>${inner}</fieldset>
    ${replies(b)}
    </div>
  </section>`;
};

/** Queues an answer, or clears the queued one with null. The note typed on the block goes with it. @param {string} key @param {string | string[] | null} value */
async function queue(key, value) {
  const { seg } = findSeg(key);
  if (!seg) return;
  const d = draft(key);
  const [board, block] = key.split("/");
  await queueAnswer({ board, block, value, note: d.note ?? seg.queued?.note, hash: seg.block.hash });
  if (value === null) {
    d.checks = undefined;
    d.text = undefined;
  }
  d.editing = false;
}

const queuedText = (/** @type {string} */ key) => {
  const qv = findSeg(key).seg?.queued?.value;
  return typeof qv === "string" ? qv : undefined;
};

/** @type {Record<string, Action>} */
export const actions = {
  pick: ({ key, el }) => queue(key, el.dataset.value ?? ""),
  // The checkbox has already toggled; this records it.
  check({ key, el }) {
    const checks = (draft(key).checks ??= new Set());
    const value = el.dataset.value ?? "";
    /** @type {HTMLInputElement} */ (el).checked ? checks.add(value) : checks.delete(value);
  },
  "queue-checks": ({ key }) => queue(key, [...(draft(key).checks ?? [])]),
  "queue-text": ({ key }) => queue(key, questionValue(draft(key).text ?? queuedText(key) ?? "")),
  unqueue: ({ key }) => queue(key, null),
  // Requesting changes needs a note saying what to change, so it opens the note box and queues nothing until there is one.
  async approve({ key, el, root }) {
    const d = draft(key);
    const note = d.note ?? findSeg(key).seg?.queued?.note;
    if (el.dataset.value === "change" && !note?.trim()) {
      d.noteOpen = true;
      d.hint = "Say what to change in the note first.";
      focusNote(root, key);
      return;
    }
    d.hint = undefined;
    await queue(key, el.dataset.value ?? "");
  },
  "note-open"({ key, root }) {
    draft(key).noteOpen = true;
    focusNote(root, key);
  },
  edit: ({ key }) => void (draft(key).editing = true),
  "cancel-edit": ({ key }) => void (draft(key).editing = false),
};

/** @type {ReturnType<typeof setTimeout> | undefined} */
let requeueTimer;

/** @type {Record<string, InputHandler>} */
export const inputs = {
  // The button says what a click would do with the text as typed, without a re-render that would move the caret.
  text(el, key) {
    const btn = /** @type {HTMLButtonElement | null} */ (el.parentElement?.querySelector('[data-action="queue-text"]'));
    if (!btn) return;
    const { label, disabled } = questionButton(el.value, findSeg(key).seg?.queued?.value);
    btn.textContent = label;
    btn.disabled = disabled;
    btn.toggleAttribute("data-skips", label === "Skip");
  },
  // A note typed on an answer that is already queued goes to the queue once the typing pauses.
  note(el, key) {
    // The hint asked for this note, so typing clears it, without a re-render that would move the caret.
    draft(key).hint = undefined;
    const hint = el.closest(".block")?.querySelector("[data-hint]");
    if (hint) hint.textContent = "";
    const seg = findSeg(key).seg;
    const queued = seg?.queued;
    if (!queued) return;
    clearTimeout(requeueTimer);
    requeueTimer = setTimeout(() => queue(key, queued.value), 400);
  },
};
