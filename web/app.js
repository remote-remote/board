// The fixed renderer. Agents never write any of this; they write markdown blocks.
const root = document.getElementById("root");
const sendBtn = document.getElementById("send");
const conn = document.getElementById("conn");
const summary = document.getElementById("summary");
const tabBar = document.getElementById("tabs");

let view = null;
const TAB_KEY = "board-tab";
/** The board id whose tab is shown. Set by a click, a `#board-<id>` link, or `pickTab` when it is not on the page. */
let selected = null;
/** A linked board whose tab has not reached the page yet, as when the link is opened right after `board ask`. */
let wanted = null;
/** Per-block drafts the user has not queued yet, keyed board/block. */
const drafts = new Map();
const openDetails = new Set();
const closedDetails = new Set();

const draft = (key) => {
  if (!drafts.has(key)) drafts.set(key, { note: undefined, text: undefined, checks: undefined, editing: false });
  return drafts.get(key);
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const STATE_LABEL = { open: "open", queued: "queued", sent: "sent", applied: "applied", changed: "changed since answered" };
const STATE_BADGE = { open: "Needs answer", queued: "Queued", sent: "Sent", applied: "Applied", changed: "Answer again" };
// Each colour means one state: amber needs you, blue is your pick, green is done.
const STATE_TONE = { open: "warning", queued: "primary", sent: "neutral", applied: "success", changed: "warning" };

// The user's call: evidence strength keeps its own colour scale, an exception to colour-means-state.
const EVIDENCE_TONE = { measured: "success", cited: "primary", inferred: "warning", guess: "danger" };
const badge = (tone, text) => `<span class="badge ${tone}"><span class="dot"></span>${esc(text)}</span>`;
const recommended = '<span class="badge primary rec">Recommended</span>';
const APPROVE = { yes: "Approve", no: "Reject", change: "Request changes" };

function valueLabel(block, value) {
  if (value == null) return "";
  if (value === "") return "Skipped";
  if (block.type === "decision") return block.options.find((o) => o.key === value)?.label ?? value;
  if (block.type === "checklist") {
    const labels = value.map((k) => block.items.find((o) => o.key === k)?.label ?? k);
    return labels.length ? labels.join(", ") : "none selected";
  }
  if (block.type === "approve") return APPROVE[value] ?? value;
  return value;
}

function evidenceChip(ev) {
  if (!ev) return "";
  return `<span class="badge ${EVIDENCE_TONE[ev.kind] ?? "neutral"} ev ev-${ev.kind}">${esc(ev.kind)}</span>${ev.source ? `<span class="ev-src">${esc(ev.source)}</span>` : ""}`;
}

function pointerView(key, block, pointer) {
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
  const open = openDetails.has(key) || (!closedDetails.has(key) && lines.length <= 60);
  return `<details class="ptr" data-details="${esc(key)}" ${open ? "open" : ""}>
    <summary><span class="ptr-kind">${esc(block.pointer.kind)}</span> ${esc(block.title ?? pointer.title)} <span class="muted">${lines.length} lines${pointer.truncated ? ", truncated" : ""}</span></summary>
    <pre>${body}</pre></details>`;
}

function replies(block) {
  if (!block.replies.length) return "";
  return `<div class="replies">${block.replies.map((r) => `<div class="reply"><span class="who">agent</span> ${esc(r)}</div>`).join("")}</div>`;
}

function noteBox(key, d, seg) {
  const value = d.note ?? seg.queued?.note ?? "";
  return `<textarea class="note" rows="1" placeholder="Note (optional)" data-field="note" data-key="${esc(key)}" data-focus="${esc(key)}:note">${esc(value)}</textarea>`;
}

/** A blank question answer is sent as "", which means the user skipped it. */
const questionValue = (text) => (text.trim() ? text : "");

function questionButton(text, qv) {
  const value = questionValue(text);
  const label = value === "" ? "Skip" : qv !== undefined ? "Update answer" : "Queue answer";
  return { label, disabled: value === qv };
}

function controls(key, seg, d) {
  const b = seg.block;
  const qv = seg.queued?.value;
  if (b.type === "decision") {
    return `<div class="options">${b.options
      .map(
        (o) => `<button class="opt ${qv === o.key ? "is-selected" : ""}" data-action="pick" data-key="${esc(key)}" data-value="${esc(o.key)}">
          <span class="ctl radio"></span>
          <span class="opt-text"><span class="opt-label">${esc(o.label)}${o.recommended ? recommended : ""}</span>
          ${o.note ? `<span class="opt-note">${esc(o.note)}</span>` : ""}</span></button>`,
      )
      .join("")}</div>
      <button class="btn secondary sm skip ${qv === "" ? "is-selected" : ""}" data-action="pick" data-key="${esc(key)}" data-value="">Skip</button>`;
  }
  if (b.type === "checklist") {
    const checks = d.checks ?? new Set(qv ?? seg.answer?.value ?? b.items.filter((i) => i.recommended).map((i) => i.key));
    d.checks = checks;
    const dirty = !qv || qv.length !== checks.size || qv.some((k) => !checks.has(k));
    return `<div class="options">${b.items
      .map(
        (o) => `<label class="opt ${checks.has(o.key) ? "is-selected" : ""}"><input class="opt-input" type="checkbox" data-action="check" data-key="${esc(key)}" data-value="${esc(o.key)}" ${checks.has(o.key) ? "checked" : ""}>
          <span class="ctl check"></span>
          <span class="opt-text"><span class="opt-label">${esc(o.label)}${o.recommended ? recommended : ""}</span>
          ${o.note ? `<span class="opt-note">${esc(o.note)}</span>` : ""}</span></label>`,
      )
      .join("")}</div>
      <button class="btn primary" data-action="queue-checks" data-key="${esc(key)}" ${dirty ? "" : "disabled"}>${qv ? "Update" : "Queue"} ${checks.size} selected</button>`;
  }
  if (b.type === "question") {
    const text = d.text ?? qv ?? "";
    const btn = questionButton(text, qv);
    return `<textarea class="answer-text" rows="3" placeholder="${esc(b.placeholder ?? "Your answer, or leave blank to skip")}" data-field="text" data-key="${esc(key)}" data-focus="${esc(key)}:text">${esc(text)}</textarea>
      <button class="btn primary" data-action="queue-text" data-key="${esc(key)}" ${btn.disabled ? "disabled" : ""}>${btn.label}</button>`;
  }
  if (b.type === "approve") {
    return `<div class="approve">${Object.entries(APPROVE)
      .map(([v, label]) => `<button class="btn secondary ap-${v} ${qv === v ? "is-selected" : ""}" data-action="approve" data-key="${esc(key)}" data-value="${v}">${label}</button>`)
      .join("")}</div><div class="hint" data-hint="${esc(key)}"></div>`;
  }
  return "";
}

/** A checklist lists every item, so what was left unchecked shows too. Other answers are their label. */
function fullAnswer(b, value) {
  if (b.type !== "checklist" || !Array.isArray(value)) return esc(valueLabel(b, value));
  const picked = new Set(value);
  return `<ul class="pick-list">${b.items
    .map((o) => `<li class="${picked.has(o.key) ? "picked" : ""}"><span class="pick-mark">${picked.has(o.key) ? "✓" : ""}</span>${esc(o.label)}</li>`)
    .join("")}</ul>`;
}

/** An answered block folds to one line, so what still needs the user stands out. It opens to the note, replies, and a change. */
function answeredRow(key, seg) {
  const b = seg.block;
  const a = seg.answer;
  const dk = `${key}:answered`;
  return `<details class="block answer answered-row st-${seg.state}" id="b-${esc(key)}" data-details="${esc(dk)}" ${openDetails.has(dk) ? "open" : ""}>
    <summary><span class="done-mark ${seg.state}" title="${STATE_BADGE[seg.state]}"></span>
      ${
        b.outcome
          ? `<span class="row-q row-outcome" title="${esc(b.outcome)}">${esc(b.outcome)}</span>`
          : `<span class="row-q" title="${esc(b.question)}">${esc(b.question)}</span>
      <span class="row-a" title="${esc(valueLabel(b, a.value))}">${esc(valueLabel(b, a.value))}</span>`
      }
      <span class="muted row-when">${seg.state} ${ago(a.sentAt)}</span></summary>
    <div class="row-body">
      <div class="row-full-q">${esc(b.question)} ${evidenceChip(b.evidence)}</div>
      <div class="row-full-a">${fullAnswer(b, a.value)}${a.note ? `<div class="muted">Note: ${esc(a.note)}</div>` : ""}</div>
      ${replies(b)}
      <button class="btn ghost sm" data-action="edit" data-key="${esc(key)}">Change answer</button>
    </div></details>`;
}

const isAnsweredRow = (boardId, seg) => (seg.state === "sent" || seg.state === "applied") && !draft(`${boardId}/${seg.block.id}`).editing;

function answerBlock(boardId, seg) {
  const b = seg.block;
  const key = `${boardId}/${b.id}`;
  const d = draft(key);
  if (isAnsweredRow(boardId, seg)) return answeredRow(key, seg);
  const prev = seg.answer;
  let status = "";
  if (seg.state === "changed" && prev) {
    status = `<div class="banner warn">The agent changed this after you answered <b>${esc(valueLabel(b, prev.value))}</b> ${ago(prev.sentAt)}. Answer again.</div>`;
  }
  const inner = `${status}${controls(key, seg, d)}${noteBox(key, d, seg)}
       ${seg.state === "queued" ? `<button class="btn ghost sm" data-action="unqueue" data-key="${esc(key)}">Unqueue</button>` : ""}
       ${d.editing ? `<button class="btn ghost sm" data-action="cancel-edit" data-key="${esc(key)}">Keep previous answer</button>` : ""}`;
  return `<section class="block answer st-${seg.state}" id="b-${esc(key)}">
    <div class="block-head"><span class="type">${esc(b.type)}</span>${badge(STATE_TONE[seg.state], STATE_BADGE[seg.state])}
      <span class="bid">${esc(b.id)}</span></div>
    <div class="question">${esc(b.question)} ${evidenceChip(b.evidence)}</div>
    ${b.type === "approve" ? pointerView(key + ":ptr", b, seg.pointer) : ""}
    <fieldset>${inner}</fieldset>
    ${replies(b)}
  </section>`;
}

// Diagrams are drawn after each render. Every SSE push rebuilds the page, so drawn SVGs are
// cached by theme and source and put back synchronously, which keeps them from flickering.
const drawn = new Map();
let mermaidReady;
let mermaidTheme;
let drawing = Promise.resolve();
let diagramSeq = 0;

const diagramKey = (source) => `${document.documentElement.dataset.theme}\n${source}`;

function diagramView(b) {
  const hit = drawn.get(diagramKey(b.source));
  const body = !hit
    ? `<div class="diagram-wait muted">Drawing diagram…</div>`
    : hit.svg
      ? `<div class="diagram-svg">${hit.svg}</div>`
      : `<div class="ptr-err">Cannot draw this diagram.<pre>${esc(hit.error)}</pre></div><pre class="diagram-src">${esc(b.source)}</pre>`;
  return `<figure class="block diagram" ${hit ? "" : `data-diagram="${esc(b.source)}"`}>
    ${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ""}${body}${replies(b)}</figure>`;
}

function loadMermaid() {
  mermaidReady ??= Promise.all([
    new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/vendor/mermaid.min.js";
      s.onload = () => resolve(window.mermaid);
      s.onerror = () => reject(new Error("could not load the Mermaid renderer"));
      document.head.append(s);
    }),
    // Mermaid sizes each label by measuring its text, so the font has to be in before the first render.
    document.fonts.load(`13px ${getComputedStyle(document.documentElement).getPropertyValue("--font-sans")}`).catch(() => {}),
  ]).then(([mermaid]) => mermaid);
  return mermaidReady;
}

/** Mermaid's base theme, coloured from the page's tokens so diagrams match either theme. */
function themeMermaid(mermaid) {
  const theme = document.documentElement.dataset.theme;
  if (theme === mermaidTheme) return;
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: {
      darkMode: theme === "dark",
      fontFamily: v("--font-sans"),
      fontSize: "13px",
      background: v("--surface"),
      primaryColor: v("--surface-2"),
      primaryTextColor: v("--ink"),
      primaryBorderColor: v("--border-strong"),
      secondaryColor: v("--primary-soft"),
      tertiaryColor: v("--surface"),
      lineColor: v("--ink-muted"),
      edgeLabelBackground: v("--surface"),
      textColor: v("--ink"),
      noteBkgColor: v("--warning-soft"),
      noteTextColor: v("--ink"),
      noteBorderColor: v("--warning"),
    },
  });
  mermaidTheme = theme;
}

/** Draws each diagram the cache lacks, one at a time, then renders again to show them. */
function drawDiagrams() {
  const sources = [...new Set([...root.querySelectorAll("[data-diagram]")].map((el) => el.dataset.diagram))];
  if (!sources.length) return;
  drawing = drawing.then(async () => {
    let mermaid;
    try {
      mermaid = await loadMermaid();
    } catch (e) {
      for (const src of sources) drawn.set(diagramKey(src), { error: e.message });
      return render();
    }
    let added = false;
    for (const src of sources) {
      const key = diagramKey(src);
      if (drawn.has(key)) continue;
      themeMermaid(mermaid);
      try {
        const { svg } = await mermaid.render(`diagram-${++diagramSeq}`, src);
        drawn.set(key, { svg });
      } catch (e) {
        drawn.set(key, { error: String(e?.message ?? e) });
      }
      added = true;
    }
    if (added) render();
  });
}

// An html block renders in a sandboxed frame: its scripts run in an opaque origin, and its CSP
// blocks the network, so the mockup and the page cannot reach each other's styles, scripts, or
// storage. The frame gets the page's fonts, tokens, and theme, and its font-src admits only the
// bundled fonts. Frames outlive the innerHTML rebuild on each push (moveBefore keeps their state
// where the browser has it), so they do not reload.
const FRAME_MAX = 2400;
const FRAME_CSP = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: ${location.origin}/vendor/fonts/; media-src data: blob:`;
const frames = new Map();
// Heights are remembered per block, not per content hash, so an edited mockup's new frame
// opens at the old height instead of jumping to the default while it loads.
const frameHeights = new Map();
/** The html blocks of the current render, by slot key, so placeFrames can build a frame. */
const mockupBlocks = new Map();
const parked = document.createElement("div");
parked.hidden = true;
document.body.append(parked);
let frameCss;
const sheet = (href) =>
  fetch(href)
    .then((r) => (r.ok ? r.text() : ""))
    .catch(() => "");
Promise.all([sheet("/vendor/fonts.css"), sheet("tokens.css")]).then((css) => {
  frameCss = css.join("\n");
  render();
});

// Runs inside the frame. Posts the content height so the page can size the frame to it.
const FRAME_SIZER = `(() => {
  let last;
  const post = () => {
    // While the page parks this frame in a hidden holder during a re-render, the document has no
    // layout box and measures 0. The ResizeObserver posts again once the frame is shown.
    if (!document.documentElement.getClientRects().length) return;
    const h = Math.max(document.documentElement.getBoundingClientRect().height, document.body?.scrollHeight ?? 0);
    if (h !== last) parent.postMessage({ boardFrameHeight: (last = h) }, "*");
  };
  // Observing from <head> would report the unparsed document's 0 height and collapse the frame.
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(post).observe(document.documentElement);
    new MutationObserver(post).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  addEventListener("load", post);
})();`;

function frameDoc(html, theme) {
  return `<!DOCTYPE html><html data-theme="${theme}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">
<base target="_blank">
<style>${frameCss}</style>
<style>body { margin: 0; background: transparent; color: var(--ink); font: 14px/21px var(--font-sans); }</style>
<script>${FRAME_SIZER}</script></head><body>${html}</body></html>`;
}

function mockupView(key, sizeKey, b, error) {
  mockupBlocks.set(key, b);
  const body = error
    ? `<div class="ptr-err">Cannot show the mockup: ${esc(error)}</div>`
    : frameCss === undefined
      ? `<div class="diagram-wait muted">Loading mockup…</div>`
      : `<div class="mockup-frame" data-mockup="${esc(key)}" data-size="${esc(sizeKey)}"></div>`;
  return `<figure class="block diagram mockup">${b.title ? `<figcaption>${esc(b.title)}</figcaption>` : ""}${body}${replies(b)}</figure>`;
}

function parkFrames() {
  if (!parked.moveBefore) return;
  for (const f of frames.values()) if (f.isConnected) parked.moveBefore(f, null);
}

/** Puts each mockup's frame in its slot, reusing the frame from the last render when there is one. */
function placeFrames() {
  const theme = document.documentElement.dataset.theme;
  const used = new Set();
  for (const slot of root.querySelectorAll("[data-mockup]")) {
    const key = `${theme}\n${slot.dataset.mockup}`;
    used.add(key);
    let f = frames.get(key);
    if (f?.isConnected && slot.moveBefore) {
      slot.moveBefore(f, null);
      continue;
    }
    if (!f) {
      const b = mockupBlocks.get(slot.dataset.mockup);
      f = document.createElement("iframe");
      f.sandbox = "allow-scripts";
      f.title = b.title ?? "Mockup";
      f.dataset.size = slot.dataset.size;
      f.style.height = `${frameHeights.get(slot.dataset.size) ?? 120}px`;
      f.srcdoc = frameDoc(b.html, theme);
      frames.set(key, f);
    }
    slot.append(f);
  }
  for (const [key, f] of frames) if (!used.has(key)) (f.remove(), frames.delete(key));
}

addEventListener("message", (e) => {
  const h = e.data?.boardFrameHeight;
  if (typeof h !== "number") return;
  for (const f of frames.values()) {
    if (f.contentWindow !== e.source) continue;
    const px = Math.min(Math.ceil(h), FRAME_MAX);
    frameHeights.set(f.dataset.size, px);
    f.style.height = `${px}px`;
  }
});

// A timeline shows the latest closed items; older ones fold behind a toggle so the rail stays short.
const TIMELINE_RECENT = 5;

// A link in a summary opens the PR without toggling the row.
function prLabel(it) {
  if (!it.pr) return "";
  return it.prUrl ? `<a class="tl-pr" href="${esc(it.prUrl)}" target="_blank" rel="noopener noreferrer">${esc(it.pr)}</a>` : `<span class="tl-pr">${esc(it.pr)}</span>`;
}

// An open item's title links to its task's tab while that tab is live; the page re-renders as tabs come and go.
function titleLabel(it) {
  const tab = it.tab && view.tabs.find((t) => t.name === it.tab && !t.ended);
  return tab ? `<a class="tl-title" href="#board-${esc(tab.id)}">${esc(it.title)}</a>` : `<span class="tl-title">${esc(it.title)}</span>`;
}

// The cost alone keeps the row short; the whole line shows on hover and in the opened row.
function usageLabel(it, cls) {
  const u = it.usage;
  if (!u) return "";
  return `<span class="${cls}${u.partial ? " partial" : ""}" title="${esc(u.line)}">${esc(u.partial && u.label !== u.line ? `${u.label}, partial` : u.label)}</span>`;
}

function timelineRow(key, it) {
  const paras = it.note ? it.note.split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join("") : `<p class="muted">No note.</p>`;
  const k = `${key}/${it.state}/${it.id}`;
  return `<details class="tl-row tl-${it.state} ${it.held ? "tl-held" : ""}" data-details="${esc(k)}" ${openDetails.has(k) ? "open" : ""}>
    <summary><span class="tl-dot"></span><span class="tl-when">${esc(it.when)}</span>${titleLabel(it)}${it.tag ? `<span class="tl-tag ${it.tag === "you" || it.tag === "retro" ? it.tag : ""}">${esc(it.tag)}</span>` : ""}${prLabel(it)}${usageLabel(it, "tl-usage")}${it.extra ? `<span class="tl-extra">${esc(it.extra)}</span>` : ""}</summary>
    <div class="tl-note"><code>${esc(it.id)}</code> · ${esc(it.held ? `${it.state}, paused` : it.state)}${it.usage ? `<p class="tl-usage-line">Usage: ${esc(it.usage.line)}</p>` : ""}${paras}</div></details>`;
}

function timelineView(boardId, seg) {
  const b = seg.block;
  const t = seg.timeline;
  const key = `${boardId}/${b.id ?? b.path}`;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block timeline">${head}<div class="ptr-err">Cannot show the timeline: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const closed = t.items.filter((it) => it.state === "done" || it.state === "cancelled").length;
  const fold = Math.max(0, closed - TIMELINE_RECENT);
  const ek = `${key}/earlier`;
  const earlier = fold
    ? `<details class="tl-earlier" data-details="${esc(ek)}" ${openDetails.has(ek) ? "open" : ""}><summary><span class="tl-dot"></span><span class="tl-shut">${fold} earlier</span><span class="tl-open">Hide ${fold} earlier</span></summary>${t.items
        .slice(0, fold)
        .map((it) => timelineRow(key, it))
        .join("")}</details>`
    : "";
  const rows = t.items.slice(fold).map((it) => timelineRow(key, it)).join("");
  const body = t.items.length ? `<div class="tl-rail">${earlier}${rows}</div>` : `<p class="muted">No items yet.</p>`;
  return `<figure class="block timeline">${head}${body}${replies(b)}</figure>`;
}

/** Running work as cards: each shows its item's state and its task tab's headline, and links to the tab while it is live. */
function cardsView(seg) {
  const b = seg.block;
  const t = seg.timeline;
  const head = b.title ? `<figcaption>${esc(b.title)}</figcaption>` : "";
  if (!t?.ok) return `<figure class="block cards">${head}<div class="ptr-err">Cannot show the cards: ${esc(t?.error ?? "not read")}</div>${replies(b)}</figure>`;
  const card = (it) => {
    const tab = it.tab && view.tabs.find((x) => x.name === it.tab && !x.ended);
    const state = it.held ? "paused" : it.state === "review" ? `in review${it.pr ? ` ${it.pr}` : ""}` : "active";
    const line = tab?.headline
      ? `<p class="card-headline">${esc(tab.headline)}</p>`
      : `<p class="card-headline muted">${tab ? "No headline yet." : "No live tab: the session is not running."}</p>`;
    return `<div class="card card-${it.state} ${it.held ? "card-held" : ""}">
      <div class="card-top">${titleLabel(it)}<span class="card-state">${esc(state)}</span></div>
      ${it.tag || it.usage ? `<div class="card-meta">${it.tag ? `<span class="card-tag">${esc(it.tag)}</span>` : ""}${usageLabel(it, "card-usage")}</div>` : ""}${line}${it.extra ? `<p class="card-extra">${esc(it.extra)}</p>` : ""}</div>`;
  };
  const body = t.items.length ? `<div class="card-grid">${t.items.map(card).join("")}</div>` : `<p class="muted">Nothing running.</p>`;
  return `<figure class="block cards">${head}${body}${replies(b)}</figure>`;
}

function infoBlock(boardId, seg, i) {
  const b = seg.block;
  if (b.type === "reply") return ""; // shown on its message's row
  if (b.type === "view") return ""; // drawn as the board's inner tabs
  const key = `${boardId}/${b.id ?? "#" + i}`;
  if (b.type === "timeline") return timelineView(boardId, seg);
  if (b.type === "cards") return cardsView(seg);
  if (b.type === "mermaid") return diagramView(b);
  if (b.type === "html") return mockupView(`${boardId}/${i}/${b.hash}`, `${boardId}/${b.id ?? b.path ?? "#" + i}`, b, seg.error);
  if (b.type === "evidence") {
    return `<div class="block evidence">${evidenceChip(b.evidence)} <span class="claim">${esc(b.claim)}</span>${replies(b)}</div>`;
  }
  return `<div class="block pointer">${pointerView(key, b, seg.pointer)}${replies(b)}</div>`;
}

const VIEW_KEY = "board-views";
/** The view the user last picked on each board, kept in this browser. */
const pickedViews = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");

/** Lays out a board's segments: what comes before its first view marker shows above the inner tabs, and each view runs to the next marker. */
function viewsBody(bd, parts) {
  const marks = bd.segments.flatMap((s, i) => (s.kind === "block" && s.block.type === "view" ? [i] : []));
  if (!marks.length) return parts.join("");
  const views = marks.map((m, k) => {
    const [from, to] = [m + 1, marks[k + 1] ?? parts.length];
    const waiting = bd.segments.slice(from, to).filter((s) => s.state === "open" || s.state === "changed").length;
    return { name: bd.segments[m].block.name, from, to, waiting };
  });
  const shown = views.some((v) => v.name === pickedViews[bd.id]) ? pickedViews[bd.id] : views[0].name;
  const bar = `<nav class="views" role="tablist">${views
    .map((v) => {
      const on = v.name === shown;
      const count = v.waiting ? `<span class="tab-count" title="${v.waiting} waiting on you">${v.waiting}</span>` : "";
      return `<button class="view-pick ${on ? "is-selected" : ""}" role="tab" aria-selected="${on}" data-action="pick-view" data-key="${esc(bd.id)}" data-value="${esc(v.name)}">${esc(v.name)}${count}</button>`;
    })
    .join("")}</nav>`;
  const sections = views.map((v) => `<section class="view" role="tabpanel" ${v.name === shown ? "" : "hidden"}>${parts.slice(v.from, v.to).join("")}</section>`);
  return parts.slice(0, marks[0]).join("") + bar + sections.join("");
}

function boardView(bd) {
  const counts = Object.entries(bd.counts)
    .filter(([, n]) => n)
    .map(([k, n]) => `<span class="count ${STATE_TONE[k]}"><span class="dot"></span>${n} ${STATE_LABEL[k]}</span>`)
    .join("");
  const issues = bd.issues.length
    ? `<div class="banner err">The board file has problems the agent must fix: <ul>${bd.issues.map((i) => `<li>line ${i.line}: ${esc(i.message)}</li>`).join("")}</ul></div>`
    : "";
  // Answered blocks leave the flow for the sidebar, so the main column holds only what still needs the user.
  const aside = [];
  const parts = bd.missing
    ? []
    : bd.segments.map((seg, i) => {
        if (seg.kind === "prose") return `<div class="prose">${seg.html}</div>`;
        if (!seg.state) return infoBlock(bd.id, seg, i);
        const html = answerBlock(bd.id, seg);
        if (!isAnsweredRow(bd.id, seg)) return html;
        aside.push(html);
        return "";
      });
  const body = bd.missing ? `<p class="muted">The board file is gone: ${esc(bd.file)}</p>` : viewsBody(bd, parts);
  const msgs = messagesView(bd);
  const answered = aside.length ? `<h3>Answered <span class="muted">${aside.length}</span></h3>${aside.join("")}` : "";
  const sent = bd.messages.length ? `<h3>Your messages <span class="muted">${bd.messages.length}</span></h3>${msgs.rows}` : "";
  const side = answered || sent ? `<aside class="board-aside" data-scroll="${esc(bd.id)}/aside">${answered}${sent}</aside>` : "";
  return `<article class="board ${side ? "has-aside" : ""}" id="board-${esc(bd.id)}" role="tabpanel" ${bd.id === selected ? "" : "hidden"}>
    <header class="board-head"><div><div class="board-title">${esc(bd.title)}</div>${bd.headline ? `<div class="board-headline">${esc(bd.headline)}</div>` : ""}<div class="path">${esc(bd.file)} · posted ${ago(bd.registeredAt)}</div></div>
      <div class="counts">${counts}</div></header>
    <div class="board-cols"><div class="board-scroll" data-scroll="${esc(bd.id)}/main">${issues}${body}</div>${side}</div>${msgs.composer}</article>`;
}

/** Messages the user sent from this tab, folded like answered blocks, then the box to send another. */
function messagesView(bd) {
  const key = `${bd.id}/:message`;
  const d = draft(key);
  const rows = bd.messages
    .map((m) => {
      const dk = `${bd.id}/:message/${m.id}`;
      const state = m.acked ? "applied" : "sent";
      return `<details class="block answer answered-row message-row" data-details="${esc(dk)}" ${openDetails.has(dk) ? "open" : ""}>
        <summary><span class="done-mark ${state}" title="${STATE_BADGE[state]}"></span>
          <span class="row-q row-outcome message-q" title="${esc(m.text)}">${esc(m.text)}</span>
          ${m.replies.length ? `<span class="muted row-when">${m.replies.length} ${m.replies.length === 1 ? "reply" : "replies"}</span>` : ""}
          <span class="muted row-when">${state} ${ago(m.sentAt)}</span></summary>
        <div class="row-body"><div class="row-full-a message-text">${esc(m.text)}</div>${replies(m)}</div></details>`;
    })
    .join("");
  return { rows, composer: `
    <div class="composer">
      <textarea class="message-box" rows="1" placeholder="Message the agent about this board" data-field="message" data-key="${esc(key)}" data-focus="${esc(key)}">${esc(d.message ?? "")}</textarea>
      <button class="btn primary sm" data-action="send-message" data-key="${esc(key)}" ${d.message?.trim() ? "" : "disabled"}>Send</button>
    </div>` };
}

async function sendMessage(key) {
  const d = draft(key);
  const text = d.message?.trim();
  if (!text) return;
  const r = await fetch("/api/message", { method: "POST", body: JSON.stringify({ board: key.split("/")[0], text }) });
  if (r.ok) d.message = "";
  render();
}

// The page does not scroll; each tab's columns do, and neither a re-render nor a tab switch may reset them.
// A hidden column reads as 0, so only the shown tab's columns are recorded.
const scrolls = new Map();

/** `pick` is a tab the user just chose; render scrolls the tab bar to it. */
function render(pick) {
  if (!view) return;
  const active = document.activeElement?.dataset?.focus;
  const sel = active ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  for (const el of root.querySelectorAll("[data-scroll]")) if (!el.closest("[hidden]")) scrolls.set(el.dataset.scroll, el.scrollTop);

  const tabs = ordered(view.tabs.filter((t) => !t.ended));
  const open = tabs.reduce((n, t) => n + t.open, 0);
  summary.textContent = tabs.length ? `${open} waiting on you` : "";
  sendBtn.disabled = view.queued === 0;
  sendBtn.textContent = view.queued ? `Send ${view.queued} queued` : "Nothing queued";
  document.title = open ? `(${open}) Board` : "Board";

  const was = selected;
  if (pick) selected = pick;
  pickTab(tabs);
  tabBar.hidden = !tabs.length;
  tabBar.innerHTML = tabs.map(tabButton).join("");
  if (selected !== was) tabBar.querySelector(".tab.is-selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  mockupBlocks.clear();
  const html = tabs.length
    ? tabs.map(boardView).join("")
    : `<p class="empty">Nothing waiting. Agents post here with <code>board ask board.md</code>.</p>`;
  parkFrames();
  root.innerHTML = html;
  placeFrames();

  for (const t of root.querySelectorAll("textarea")) autosize(t);
  drawDiagrams();
  if (active) {
    const el = root.querySelector(`[data-focus="${CSS.escape(active)}"]`);
    if (el) {
      el.focus();
      if (sel) el.setSelectionRange(sel[0], sel[1]);
    }
  }
  for (const el of root.querySelectorAll("[data-scroll]")) el.scrollTop = scrolls.get(el.dataset.scroll) ?? 0;
}

const hashBoard = () => /^#board-([0-9a-f]+)$/.exec(location.hash)?.[1];
wanted = hashBoard() ?? null;

/** Takes a linked board once its tab arrives, else keeps the shown tab, else the last tab picked, the first with open questions, or the first. */
function pickTab(tabs) {
  const shown = (id) => id && tabs.some((t) => t.id === id);
  if (shown(wanted)) {
    [selected, wanted] = [wanted, null];
    localStorage.setItem(TAB_KEY, selected);
  }
  if (shown(selected)) return;
  const remembered = localStorage.getItem(TAB_KEY);
  selected = (shown(remembered) ? remembered : (tabs.find((t) => t.open) ?? tabs[0])?.id) ?? null;
}

const ORDER_KEY = "board-tab-order";
/** The user's drag order, kept in this browser. A tab it does not list keeps its posted place after the listed ones. */
function ordered(tabs) {
  const saved = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
  const rank = (t) => {
    const i = saved.indexOf(t.id);
    return i < 0 ? saved.length : i;
  };
  return tabs.map((t, i) => [t, i]).sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).map(([t]) => t);
}

let dragging = null;
tabBar.addEventListener("dragstart", (e) => {
  dragging = e.target.closest(".tab")?.dataset.id ?? null;
  e.dataTransfer.effectAllowed = "move";
});
tabBar.addEventListener("dragover", (e) => {
  if (!dragging) return;
  e.preventDefault();
  const over = e.target.closest(".tab");
  for (const t of tabBar.querySelectorAll(".tab")) t.classList.toggle("drop-before", t === over && over.dataset.id !== dragging);
});
tabBar.addEventListener("dragend", () => {
  dragging = null;
  for (const t of tabBar.querySelectorAll(".drop-before")) t.classList.remove("drop-before");
});
tabBar.addEventListener("drop", (e) => {
  e.preventDefault();
  const over = e.target.closest(".tab")?.dataset.id;
  const ids = [...tabBar.querySelectorAll(".tab")].map((t) => t.dataset.id).filter((id) => id !== dragging);
  if (!dragging) return;
  // Dropped on a tab: the dragged one goes before it. Dropped on the empty end of the bar: it goes last.
  const at = over && over !== dragging ? ids.indexOf(over) : ids.length;
  ids.splice(at, 0, dragging);
  localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
  dragging = null;
  render();
});

function tabButton(t) {
  const on = t.id === selected;
  const count = t.open ? `<span class="tab-count" title="${t.open} waiting on you">${t.open}</span>` : "";
  return `<div class="tab ${on ? "is-selected" : ""}" draggable="true" data-id="${esc(t.id)}">
    <button class="tab-pick" role="tab" aria-selected="${on}" data-tab="${esc(t.id)}" title="${esc(t.file)}"><span class="tab-name">${esc(t.name)}</span>${count}</button>
    <button class="tab-close" data-dismiss="${esc(t.id)}" title="Remove from the page" aria-label="Remove ${esc(t.name)} from the page">×</button></div>`;
}

function selectTab(id) {
  if (!id) return;
  if (!view?.tabs.some((t) => t.id === id && !t.ended)) return void (wanted = id);
  wanted = null;
  if (id === selected) return;
  localStorage.setItem(TAB_KEY, id);
  history.replaceState(null, "", `#board-${id}`);
  render(id);
}

tabBar.addEventListener("click", async (e) => {
  const dismiss = e.target.closest("[data-dismiss]")?.dataset.dismiss;
  if (dismiss) return void (await post("/api/dismiss", { board: dismiss }));
  selectTab(e.target.closest("[data-tab]")?.dataset.tab);
});
addEventListener("hashchange", () => selectTab(hashBoard()));

function autosize(t) {
  t.style.height = "auto";
  t.style.height = t.scrollHeight + 2 + "px";
}

function findSeg(key) {
  const [boardId, blockId] = key.split("/");
  for (const bd of view.tabs)
    if (bd.id === boardId) return { bd, seg: bd.segments.find((x) => x.kind === "block" && x.block.id === blockId) };
  return {};
}

async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) console.error(path, await r.text());
}

async function queue(key, value) {
  const { seg } = findSeg(key);
  if (!seg) return;
  const d = draft(key);
  const [board, block] = key.split("/");
  await post("/api/queue", { board, block, value, note: d.note ?? seg.queued?.note, hash: seg.block.hash });
  if (value === null) {
    d.checks = undefined;
    d.text = undefined;
  }
  d.editing = false;
}

root.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const key = el.dataset.key;
  const action = el.dataset.action;
  if (action === "pick-view") {
    pickedViews[key] = el.dataset.value;
    localStorage.setItem(VIEW_KEY, JSON.stringify(pickedViews));
    return render();
  }
  if (action === "check") {
    const d = draft(key);
    el.checked ? d.checks.add(el.dataset.value) : d.checks.delete(el.dataset.value);
    return render();
  }
  e.preventDefault();
  if (action === "pick") await queue(key, el.dataset.value);
  if (action === "queue-checks") await queue(key, [...draft(key).checks]);
  if (action === "queue-text") await queue(key, questionValue(draft(key).text ?? findSeg(key).seg?.queued?.value ?? ""));
  if (action === "unqueue") await queue(key, null);
  if (action === "approve") {
    const note = draft(key).note ?? findSeg(key).seg?.queued?.note;
    if (el.dataset.value === "change" && !note?.trim()) {
      const hint = root.querySelector(`[data-hint="${CSS.escape(key)}"]`);
      if (hint) hint.textContent = "Say what to change in the note first.";
      root.querySelector(`[data-focus="${CSS.escape(key + ":note")}"]`)?.focus();
      return;
    }
    await queue(key, el.dataset.value);
  }
  if (action === "send-message") return sendMessage(key);
  if (action === "edit") draft(key).editing = true;
  if (action === "cancel-edit") draft(key).editing = false;
  render();
});

let requeueTimer;
root.addEventListener("input", (e) => {
  const t = e.target;
  if (!t.dataset.field) return;
  autosize(t);
  const key = t.dataset.key;
  draft(key)[t.dataset.field] = t.value;
  if (t.dataset.field === "message") t.parentElement.querySelector('[data-action="send-message"]').disabled = !t.value.trim();
  if (t.dataset.field === "text") {
    const btn = t.parentElement.querySelector('[data-action="queue-text"]');
    if (btn) {
      const { label, disabled } = questionButton(t.value, findSeg(key).seg?.queued?.value);
      btn.textContent = label;
      btn.disabled = disabled;
    }
  }
  if (t.dataset.field === "note") {
    const seg = findSeg(key).seg;
    if (seg?.queued) {
      clearTimeout(requeueTimer);
      requeueTimer = setTimeout(() => queue(key, seg.queued.value), 400);
    }
  }
});

root.addEventListener(
  "toggle",
  (e) => {
    const k = e.target.dataset?.details;
    if (!k) return;
    if (e.target.open) (openDetails.add(k), closedDetails.delete(k));
    else (closedDetails.add(k), openDetails.delete(k));
  },
  true,
);

async function send() {
  if (!view?.queued) return;
  sendBtn.disabled = true;
  await post("/api/send", {});
}
sendBtn.addEventListener("click", send);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  // In the message box Enter sends the message and Shift+Enter adds a line. Elsewhere Cmd+Enter sends the queued answers.
  if (e.target.dataset?.field === "message") {
    if (e.shiftKey || e.isComposing) return;
    e.preventDefault();
    return void sendMessage(e.target.dataset.key);
  }
  if (e.metaKey || e.ctrlKey) send();
});

const THEME_KEY = "board-theme";
const themeBtn = document.getElementById("theme");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  themeBtn.textContent = t === "dark" ? "Light theme" : "Dark theme";
  render();
}
themeBtn.addEventListener("click", () => {
  const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  // Choosing the system's own theme goes back to following the system.
  if ((t === "dark") === systemDark.matches) localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, t);
  setTheme(t);
});
systemDark.addEventListener("change", (e) => {
  if (!localStorage.getItem(THEME_KEY)) setTheme(e.matches ? "dark" : "light");
});
setTheme(document.documentElement.dataset.theme);

function connect() {
  const es = new EventSource("/api/events");
  const up = (on) => {
    conn.classList.toggle("up", on);
    conn.title = on ? "Live" : "Disconnected";
  };
  es.onopen = () => up(true);
  // The stream names the server's code version first. A reconnect to a server with another version means new code
  // shipped, and this page still runs the old code.
  let loaded;
  es.addEventListener("version", (m) => {
    loaded ??= m.data;
    if (m.data !== loaded) location.reload();
  });
  es.onmessage = (m) => {
    view = JSON.parse(m.data);
    render();
  };
  es.onerror = () => up(false);
}
connect();
setInterval(render, 60_000);
