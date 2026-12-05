// The page's renderers are pure: a view and the page's state in, HTML out. So this renders a real board, built by the
// real parser and view builder, with no browser. What needs a DOM (frames, drawing diagrams, focus, drag) is checked
// by hand in the real page, as AGENTS.md describes.
/** @import { AnswerSegment, ViewTab } from "../web/types.d.ts" */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCKS } from "../src/blocks/index.ts";
import * as protocol from "../src/protocol.ts";
import { ack, endSession, readAnswers, readTurn, registerBoard, sendMessage, sendQueued, setQueued, setTurn } from "../src/store.ts";
import { buildView } from "../src/view.ts";
import * as api from "../web/api.js";
import { RENDERERS } from "../web/blocks/index.js";
import { boardView } from "../web/board.js";
import * as copy from "../web/copy.js";
import { clock, emptyState } from "../web/markup.js";
import { draft, ui } from "../web/state.js";
import { ordered, pickTab, tabButton } from "../web/tabs.js";

const FIXTURE = join(import.meta.dirname, "fixture/board.md");
/** @type {string} */
let id;

/** Builds the view as the server does and renders the fixture's tab. */
function render() {
  ui.view = buildView({ skipEnded: true });
  ui.selected = id;
  return boardView(tab());
}

const tab = () => /** @type {ViewTab} */ (ui.view?.tabs[0]);
const segOf = (/** @type {string} */ block) => /** @type {AnswerSegment} */ (tab().segments.find((s) => s.kind === "block" && s.block.id === block));
/** The part of the page from one marker up to the next. */
const between = (/** @type {string} */ html, /** @type {string} */ from, /** @type {string} */ to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from) + 1));

beforeEach(() => {
  process.env.BOARD_HOME = join(mkdtempSync(join(tmpdir(), "board-page-")), "state");
  id = registerBoard(FIXTURE, "s1", import.meta.dirname).id;
  ui.drafts.clear();
  ui.openDetails.clear();
  ui.closedDetails.clear();
  ui.pickedViews = {};
  ui.work.clear();
  ui.cursor = null;
});

describe("the two halves of a seam", () => {
  it("has a renderer for every block type the server defines, and no other", () => {
    expect(Object.keys(RENDERERS).sort()).toEqual(Object.keys(BLOCKS).sort());
  });

  it("uses the protocol's routes", () => {
    const routes = /** @type {Record<string, string>} */ (protocol.ROUTES);
    for (const [name, path] of Object.entries(api.ROUTES)) expect(path, name).toBe(routes[name]);
  });

  it("has every block type on the fixture board, so the checks below cover each", () => {
    const types = new Set(tab().segments.flatMap((s) => (s.kind === "block" ? [s.block.type] : [])));
    expect([...types].sort()).toEqual(Object.keys(BLOCKS).sort());
    expect(tab().issues).toEqual([]);
  });

  beforeEach(render);
});

describe("a rendered board", () => {
  it("draws every block type, with nothing left unfilled", () => {
    const html = render();
    for (const leak of ["undefined", "[object Object]", "NaN"]) expect(html, leak).not.toContain(leak);
    for (const mark of [
      ">Fixture</div>",
      'class="board-headline" title="Showing every block type">Showing every block type<',
      'class="prose"><h1>Fixture</h1>',
      'class="block evidence"',
      'data-action="pick" data-key="' + id + '/pick" data-value="a"',
      'data-action="check" data-key="' + id + '/set" data-value="x" checked',
      'data-action="queue-text" data-key="' + id + '/why"',
      'placeholder="Say more"',
      'data-action="approve" data-key="' + id + '/ship" data-value="yes"',
      '<span class="ptr-kind">file</span> A note',
      '<span class="ptr-kind">log</span> note.txt (last 2 lines)',
      '<span class="ptr-kind">diff</span> diff HEAD -- package.json',
      "<figcaption>Loop</figcaption>",
      'data-diagram="flowchart LR',
      "<figcaption>Inline mockup</figcaption>",
      "<figcaption>Mockup from a file</figcaption>",
      'class="block timeline"',
      'class="block cards"',
      'data-action="send-message"',
    ])
      expect(html, mark).toContain(mark);
  });

  it("lays the board out in its views, counts what waits in each, and shows the one the user picked", () => {
    const first = render();
    expect(first).toContain(`data-action="pick-view" data-key="${id}" data-value="Answers">Answers<span class="tab-count" title="4 waiting on you">4</span>`);
    expect(first).toContain(`aria-selected="false" data-action="pick-view" data-key="${id}" data-value="Shown">Shown</button>`);
    expect(first.match(/<section class="view" role="tabpanel" hidden>/g)).toHaveLength(1);
    // The view tabs sit in the board's head. The evidence block comes before the first marker, so it shows on every view.
    expect(first.indexOf('<nav class="views"')).toBeLessThan(first.indexOf("</header>"));
    expect(first.indexOf('class="block evidence"')).toBeLessThan(first.indexOf('<section class="view"'));
    ui.pickedViews[id] = "Shown";
    expect(render()).toContain(`aria-selected="true" data-action="pick-view" data-key="${id}" data-value="Shown"`);
  });

  it("shows an approval's pointer with line numbers, and the work list's rows by state", () => {
    const html = render();
    expect(between(html, `id="b-${id}/ship"`, "</section>")).toContain('<span class="ln">1</span>one</span><span class="row "><span class="ln">2</span>two</span>');
    const rows = [...html.matchAll(/class="tl-row tl-(\w+) (tl-held)?"/g)].map((m) => m[1] + (m[2] ? " held" : ""));
    // What needs the user comes first, and closed work last, newest first.
    expect(rows).toEqual(["review", "active", "queued held", "cancelled", "done"]);
    expect([...html.matchAll(/class="tl-group-head"><span class="wi wi-(\w+)"><\/span>([\w ]+) <span class="muted">(\d)</g)].map((m) => m.slice(1).join(" "))).toEqual(["review In review 1", "active Active 1", "queued Queued 1"]);
    expect(html).toContain('<span class="wi wi-held" title="Queued, paused" role="img" aria-label="Queued, paused"></span>');
    expect(html).toContain('<a class="tl-pr" href="https://github.com/example/board/pull/7" target="_blank" rel="noopener noreferrer">#7</a>');
    expect(html).toContain('<span class="tl-usage" title="1200 tokens, ~$1.25 at API prices read 2026-12-03">~$1.25</span>');
    expect(html.match(/class="card card-/g)).toHaveLength(2);
    expect(html).toContain("No live tab: the session is not running.");
  });

  it("offers a menu on queued and active items of a block with actions=, and none on closed or review items", () => {
    render();
    const tl = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "timeline")).block;
    const menus = (/** @type {string} */ html) => [...html.matchAll(/data-action="work-menu" data-key="[^"]*\/(\w+)"/g)].map((m) => m[1]);
    expect(menus(render())).toEqual(["running", "next", "running"]);
    expect(render()).not.toContain('role="menu"');
    const cardsLine = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "cards")).block.line;
    for (const k of [`${tl.line}/next`, `${tl.line}/running`, `${cardsLine}/running`]) ui.work.set(`${id}/${k}`, { menu: true });
    const html = render();
    const bars = (/** @type {string} */ item) => [...html.matchAll(new RegExp(`data-key="${id}/(\\d+)/${item}" data-action="([\\w-]+)" data-verb="(\\w+)"`, "g"))].map((m) => `${m[1] === String(tl.line) ? "timeline" : "card"} ${m[3]}`);
    expect(bars("next")).toEqual(["timeline title", "timeline note", "timeline unhold", "timeline owner", "timeline cancel"]);
    expect(bars("running")).toEqual(["timeline title", "timeline note", "timeline hold", "timeline owner", "timeline requeue", "timeline cancel", "card title", "card note", "card hold", "card owner", "card requeue", "card cancel"]);
    for (const closed of ["shipped", "dropped", "reviewed"]) expect(bars(closed), closed).toEqual([]);
    // Each change but Cancel has a letter while its menu is open. A paused item's Resume takes Pause's.
    const hot = (/** @type {string} */ item) => [...html.matchAll(new RegExp(`data-key="${id}/${tl.line}/${item}" data-action="[\\w-]+" data-verb="(\\w+)"[^>]*data-hot="(\\w)"`, "g"))].map((m) => `${m[1]} ${m[2]}`);
    expect(hot("next")).toEqual(["title r", "note n", "unhold p", "owner o"]);
    expect(hot("running")).toEqual(["title r", "note n", "hold p", "owner o", "requeue b"]);
    const plain = RENDERERS.timeline({ .../** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "timeline")), block: { ...tl, actions: undefined } }, { boardId: id, index: 0, key: "" });
    expect(plain).not.toContain("wk-dots");
  });

  it("lets the user drag only queued rows, and only on a block with actions=", () => {
    const html = render();
    const tl = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "timeline"));
    expect([...html.matchAll(/draggable="true" data-drag="([^"]+)"/g)].map((m) => m[1])).toEqual([`${id}/${tl.block.line}/next`]);
    const plain = RENDERERS.timeline({ ...tl, block: { ...tl.block, actions: undefined } }, { boardId: id, index: 0, key: "" });
    expect(plain).not.toContain("draggable");
    ui.work.set(`${id}/${tl.block.line}/next`, { busy: true });
    expect(render()).not.toContain("draggable");
  });

  it("opens one form per item with its draft, marks the current owner, and shows the last error", () => {
    render();
    const tl = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "timeline")).block;
    const key = `${id}/${tl.line}/running`;
    ui.work.set(key, { form: "hold", error: "task: <lock> held" });
    draft(key).work = "waiting on review";
    let html = render();
    expect(html).toContain(`data-focus="${key}:work">waiting on review</textarea><button type="button" class="wk-btn" data-key="${key}" data-action="work-run" data-verb="hold">Pause</button>`);
    expect(html).toContain('<p class="wk-error" role="alert">task: &lt;lock&gt; held</p>');
    ui.work.set(key, { form: "owner" });
    html = render();
    expect(html).toContain('<span class="wk-current">agent</span>');
    expect(html).toContain(`data-verb="owner" data-owner="user">you</button>`);
    ui.work.set(key, { form: "note", busy: true });
    expect(between(render(), `data-key="${key}"`, "</div></div>")).toMatch(/disabled/);
  });

  it("lists a diff of several files as a row per file, each with what it adds and removes", () => {
    render();
    const seg = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "diff"));
    const one = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-old\n+new\n+more";
    const two = `${one}\ndiff --git a/dir/y b/dir/y\n--- a/dir/y\n+++ b/dir/y\n@@ -1 +0,0 @@\n-gone`;
    const draw = (/** @type {string} */ text) => RENDERERS.diff({ ...seg, pointer: { ok: true, title: "d", text, firstLine: 1, truncated: false } }, { boardId: id, index: 0, key: "d" });
    expect(draw(one)).toContain('<span class="ptr-stat"><span class="ptr-add">+2</span> <span class="ptr-del">−1</span></span><span class="muted">7 lines</span>');
    expect(draw(one)).not.toContain("ptr-file");
    const html = draw(two);
    expect(html).toContain('<span class="ptr-add">+2</span> <span class="ptr-del">−2</span></span><span class="muted">2 files</span>');
    expect(html).toContain('<details class="ptr-file" data-details="d:file:x" open><summary><span class="ptr-name">x</span><span class="ptr-stat"><span class="ptr-add">+2</span> <span class="ptr-del">−1</span></span></summary>');
    expect(html).toContain('<details class="ptr-file" data-details="d:file:dir/y" open><summary><span class="ptr-name">dir/y</span><span class="ptr-stat"><span class="ptr-add">+0</span> <span class="ptr-del">−1</span></span></summary>');
    ui.closedDetails.add("d:file:dir/y");
    expect(draw(two)).toContain('<details class="ptr-file" data-details="d:file:dir/y" ><summary>');
    // A file that appears ahead of it leaves it closed, and opens itself.
    const three = `diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n${two}`;
    expect(draw(three)).toContain('<details class="ptr-file" data-details="d:file:a" open><summary>');
    expect(draw(three)).toContain('<details class="ptr-file" data-details="d:file:dir/y" ><summary>');
  });

  it("marks evidence by its kind's shape and word, with its source", () => {
    const html = render();
    expect(html).toContain('<div class="block evidence"><span class="ev ev-measured"><span class="ev-mark"></span>measured</span><span class="ev-src">pnpm test</span>');
    expect(between(html, `id="b-${id}/pick"`, "</section>")).toContain('<div class="answer-ev"><span class="ev ev-inferred"><span class="ev-mark"></span>inferred</span><span class="ev-src">from the code</span></div>');
  });

  it("says what is so and what to do when there is no board to show", () => {
    expect(emptyState("No boards yet", "A session posts one with <code>board ask file.md</code>.")).toBe('<div class="empty"><b>No boards yet</b><span>A session posts one with <code>board ask file.md</code>.</span></div>');
  });

  it("escapes what a board and its files hold", () => {
    draft(`${id}/why`).text = '</textarea><script>alert("x")</script>';
    expect(render()).toContain("&lt;/textarea&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });
});

describe("an answer block's states", () => {
  const queue = (/** @type {string} */ block, /** @type {string | string[]} */ value, /** @type {string} */ note = "") =>
    setQueued({ board: id, block, value, note, hash: segOf(block).block.hash, queuedAt: "" });
  const send = () => sendQueued([{ id, session: "s1", file: FIXTURE, cwd: "", registeredAt: "" }], new Map(tab().segments.flatMap((s) => (s.kind === "block" && s.block.id ? [[`${id}/${s.block.id}`, s.block.type]] : []))));

  beforeEach(render);

  it("marks the queued option, and offers to unqueue it", () => {
    queue("pick", "b");
    const html = render();
    expect(html).toContain(`<section class="block answer st-queued" id="b-${id}/pick">`);
    const block = between(html, `id="b-${id}/pick"`, "</section>");
    expect(block).toContain('<span class="st-icon st-i-queued" title="Queued" role="img" aria-label="Queued"></span>');
    expect(block).toContain(`class="opt is-selected" data-action="pick" data-key="${id}/pick" data-value="b"`);
    expect(block).toContain('data-action="unqueue"');
  });

  it("keeps the note box shut until the user opens it or the answer has a note", () => {
    const pick = () => between(render(), `id="b-${id}/pick"`, "</section>");
    expect(pick()).toContain(`data-action="note-open" data-key="${id}/pick">Add note</button>`);
    expect(pick()).not.toContain("<textarea");
    draft(`${id}/pick`).noteOpen = true;
    expect(pick()).toContain(`data-field="note" data-key="${id}/pick"`);
    expect(pick()).not.toContain('data-action="note-open"');
    draft(`${id}/pick`).noteOpen = false;
    queue("pick", "a", "because");
    expect(pick()).toContain(`data-focus="${id}/pick:note">because</textarea>`);
  });

  it("marks the block the keys act on, and shows each key beside its control on that block alone", () => {
    const block = (/** @type {string} */ name) => between(render(), `id="b-${id}/${name}"`, "</section>");
    expect(render()).not.toContain("<kbd>");
    ui.cursor = `${id}/pick`;
    expect(render()).toContain(`<section class="block answer st-open is-cursor" id="b-${id}/pick">`);
    expect([...block("pick").matchAll(/<kbd>(\w)<\/kbd>/g)].map((m) => m[1])).toEqual(["1", "2", "S", "N"]);
    expect(block("set")).not.toContain("<kbd>");
    ui.cursor = `${id}/set`;
    expect([...block("set").matchAll(/<kbd>(\w)<\/kbd>/g)].map((m) => m[1])).toEqual(["1", "2", "N"]);
    ui.cursor = `${id}/ship`;
    expect([...block("ship").matchAll(/<kbd>(\w)<\/kbd>/g)].map((m) => m[1])).toEqual(["Y", "X", "C", "N"]);
  });

  it("marks a question's button while a click would skip, which is what the S key looks for", () => {
    expect(between(render(), `id="b-${id}/why"`, "</section>")).toContain(" data-skips>Skip</button>");
    draft(`${id}/why`).text = "Because.";
    expect(between(render(), `id="b-${id}/why"`, "</section>")).not.toContain("data-skips");
  });

  it("shows what an approval asked for, from the draft, so a re-render keeps it", () => {
    draft(`${id}/ship`).hint = "Say what to change in the note first.";
    expect(between(render(), `id="b-${id}/ship"`, "</section>")).toContain(`data-hint="${id}/ship">Say what to change in the note first.</div>`);
  });

  it("starts a checklist with its recommended items, and enables its button only when the picks differ from the queue", () => {
    expect(between(render(), `id="b-${id}/set"`, "</section>")).toContain(`data-action="queue-checks" data-key="${id}/set" >Queue 1 selected</button>`);
    queue("set", ["x"]);
    expect(between(render(), `id="b-${id}/set"`, "</section>")).toContain(`data-action="queue-checks" data-key="${id}/set" disabled>Update 1 selected</button>`);
  });

  it("names a question's button by what a click would do", () => {
    expect(between(render(), `id="b-${id}/why"`, "</section>")).toContain(">Skip</button>");
    draft(`${id}/why`).text = "Because.";
    expect(between(render(), `id="b-${id}/why"`, "</section>")).toContain(">Queue answer</button>");
  });

  it("folds a sent answer to one row in place, then to its outcome once applied, and opens it again to change", () => {
    queue("pick", "a", "sure");
    render();
    send();
    const sent = render();
    expect(sent).toContain(`<details class="block answer answered-row st-sent" id="b-${id}/pick"`);
    // It folds where it stands: after the view tabs, before the block that follows it in the file.
    expect(sent).not.toContain("<aside");
    expect(sent.indexOf(`id="b-${id}/pick"`)).toBeLessThan(sent.indexOf(`id="b-${id}/set"`));
    expect(sent).toContain('<span class="row-a" title="Option A">Option A</span>');
    expect(sent).toContain('<div class="muted">Note: sure</div>');
    expect(sent).toContain(`data-value="Answers">Answers<span class="tab-count" title="3 waiting on you">3</span>`);

    ack(readAnswers("s1").map((a) => a.id));
    expect(render()).toContain(`answered-row st-applied" id="b-${id}/pick"`);

    draft(`${id}/pick`).editing = true;
    const editing = render();
    expect(editing).toContain(`<section class="block answer st-applied" id="b-${id}/pick"`);
    expect(editing).toContain('data-action="cancel-edit"');
  });

  it("shows a sent message with its state, and keeps a draft in the box", () => {
    sendMessage({ id, session: "s1", file: FIXTURE, cwd: "", registeredAt: "" }, "Add a rollback step");
    draft(`${id}/:message`).message = "half typed";
    const html = render();
    expect(html).toContain('<h3>Messages <span class="muted">1</span></h3>');
    expect(html).toContain('<span class="st-icon st-i-sent" title="Sent" role="img" aria-label="Sent"></span><span class="who">you</span><span class="message-q message-text">Add a rollback step</span>');
    expect(html).toContain(`data-focus="${id}/:message">half typed</textarea>`);
    expect(html).toContain(`data-action="send-message" data-key="${id}/:message" >Send</button>`);
  });
});

describe("whether a session is working or waiting on the user", () => {
  /** Posts the task tab the fixture's active item names, `board running`, for session s2. */
  function postTask() {
    const file = join(mkdtempSync(join(tmpdir(), "board-task-")), "board.md");
    writeFileSync(file, "---\nheadline: Building it\n---\n\nHi.\n");
    registerBoard(file, "s2", tmpdir(), undefined, "board running");
  }
  const card = (/** @type {string} */ html) => between(html, 'class="card card-active', "</figure>");
  const head = (/** @type {string} */ html) => between(html, 'class="board-head"', "</header>");

  it("shows nothing before either hook has run", () => {
    postTask();
    const html = render();
    expect(head(html)).not.toContain("board-turn");
    expect(card(html)).not.toContain("card-turn");
  });

  it("shows waiting with the time the turn ended, on the tab and on its task's card", () => {
    postTask();
    setTurn("s1", "waiting");
    setTurn("s2", "waiting");
    const html = render();
    const at = clock(/** @type {string} */ (readTurn("s2")?.at));
    expect(head(html)).toContain(`<div class="board-turn turn-waiting"><span class="dot"></span>Waiting on you since ${at}</div>`);
    expect(card(html)).toContain(`<p class="card-turn turn-waiting"><span class="dot"></span>Waiting on you since ${at}</p>`);
  });

  it("shows working with its start, so a turn that never ended shows how long it has run", () => {
    postTask();
    setTurn("s2", "working");
    expect(card(render())).toContain(`Working since ${clock(/** @type {string} */ (readTurn("s2")?.at))}`);
  });

  it("is not sent for an ended session", () => {
    postTask();
    setTurn("s2", "working");
    endSession("s2");
    expect(buildView().tabs.find((t) => t.session === "s2")?.turn).toBeUndefined();
    expect(card(render())).not.toContain("card-turn");
  });

  it("gives the time alone today, and the date with it on another day", () => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5);
    expect(clock(today.toISOString())).toBe("09:05");
    const before = new Date(2026, 0, 3, 14, 30);
    expect(clock(before.toISOString(), today)).toBe("Jan 3 14:30");
  });
});

describe("the tab bar", () => {
  /** @param {string} tabId @param {number} open */
  const fake = (tabId, open) => /** @type {ViewTab} */ ({ ...tab(), id: tabId, name: tabId, open });

  beforeEach(render);

  it("opens the first tab with open questions, then keeps the tab that is shown", () => {
    const tabs = [fake("a", 0), fake("b", 2), fake("c", 1)];
    ui.selected = null;
    pickTab(tabs);
    expect(ui.selected).toBe("b");
    pickTab([fake("c", 1), ...tabs]);
    expect(ui.selected).toBe("b");
    pickTab([fake("a", 0)]);
    expect(ui.selected).toBe("a");
  });

  it("opens a linked board once its tab arrives", () => {
    ui.selected = "a";
    ui.wanted = "z";
    pickTab([fake("a", 0)]);
    expect([ui.selected, ui.wanted]).toEqual(["a", "z"]);
    pickTab([fake("a", 0), fake("z", 0)]);
    expect([ui.selected, ui.wanted]).toEqual(["z", null]);
  });

  it("keeps posted order for tabs the user has not dragged, and marks the shown tab", () => {
    expect(ordered([fake("a", 0), fake("b", 0)]).map((t) => t.id)).toEqual(["a", "b"]);
    ui.selected = "b";
    expect(tabButton(fake("b", 3))).toContain('<div class="tab is-selected" draggable="true" data-id="b">');
    expect(tabButton(fake("b", 3))).toContain('<span class="tab-count" title="3 waiting on you">3</span>');
    expect(tabButton(fake("b", 0))).toContain('<span class="tab-name">b</span><span class="tab-headline">Showing every block type</span>');
    expect(tabButton({ ...fake("b", 0), turn: { state: "waiting", at: "" } })).toContain('<span class="tab-dot turn-waiting" title="Waiting on you"></span>');
  });
});

describe("the folds of older rows", () => {
  /** The ids of the messages a part of the page shows, in order. */
  const shown = (/** @type {string} */ html) => [...html.matchAll(/data-message="([^"]+)"/g)].map((m) => m[1]);

  /** Seven sent messages, a minute apart, oldest first. */
  function sendSeven() {
    const entry = { id, session: "s1", file: FIXTURE, cwd: "", registeredAt: "" };
    return Array.from({ length: 7 }, (_, i) => sendMessage(entry, `m${i + 1}`).id);
  }

  beforeEach(render);

  // The stylesheet shows the thread's rows in reverse, so the newest, written first, sits next to the message box.
  it("writes the newest five messages first, and folds the rest, oldest first, behind 'N earlier'", () => {
    const ids = sendSeven();
    const html = render();
    expect(html).toContain('<h3>Messages <span class="muted">7</span></h3>');
    const fold = between(html, `data-details="${id}/:message/earlier"`, "</section>");
    expect(fold).toContain('<span class="fold-shut">2 earlier</span><span class="fold-open">Hide 2 earlier</span>');
    expect(shown(html)).toEqual([ids[6], ids[5], ids[4], ids[3], ids[2], ids[0], ids[1]]);
    expect(shown(fold)).toEqual([ids[0], ids[1]]);
  });

  it("keeps the fold open across renders once the user opens it", () => {
    sendSeven();
    expect(render()).toContain(`<details class="fold thread-earlier" data-details="${id}/:message/earlier" >`);
    ui.openDetails.add(`${id}/:message/earlier`);
    expect(render()).toContain(`<details class="fold thread-earlier" data-details="${id}/:message/earlier" open>`);
  });

  it("folds nothing while the thread holds five or fewer", () => {
    const entry = { id, session: "s1", file: FIXTURE, cwd: "", registeredAt: "" };
    for (let i = 0; i < 5; i++) sendMessage(entry, `m${i}`);
    expect(render()).not.toContain("earlier");
  });

  it("puts the agent's replies under the message they answer", () => {
    const seg = /** @type {ViewTab} */ ({ ...tab(), messages: [{ id: "m1", text: "Why?", sentAt: new Date().toISOString(), acked: true, replies: ["Because."] }] });
    expect(between(boardView(seg), 'data-message="m1"', "</section>")).toContain('<div class="reply"><span class="who">agent</span> Because.</div>');
  });

  it("folds the work list's closed items at its foot, with their count, and keeps the fold open once opened", () => {
    const seg = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "timeline"));
    const key = `${id}/${seg.block.id ?? seg.block.path}/closed`;
    const draw = () => RENDERERS.timeline(seg, { boardId: id, index: 0, key: "" });
    expect(draw()).toContain(`<details class="fold tl-closed" data-details="${key}" ><summary><span class="tl-group-head">Closed <span class="muted">2</span></span></summary>`);
    expect(draw().indexOf('class="tl-row tl-queued')).toBeLessThan(draw().indexOf('class="fold tl-closed"'));
    ui.openDetails.add(key);
    expect(draw()).toContain(`data-details="${key}" open>`);
    const open = { ...seg, timeline: { ok: true, items: seg.timeline.items.filter((/** @type {any} */ it) => it.state === "queued") } };
    expect(RENDERERS.timeline(open, { boardId: id, index: 0, key: "" })).not.toContain("tl-closed");
  });
});

describe("the copy button", () => {
  /** @type {string[]} */
  let copied;
  /** The copy button's key in the block that starts at a marker. */
  const keyAfter = (/** @type {string} */ html, /** @type {string} */ marker) => {
    const m = html.slice(html.indexOf(marker)).match(/data-action="copy" data-key="([^"]+)"/);
    return m?.[1] ?? "";
  };
  const click = (/** @type {string} */ key) => copy.actions.copy({ key, el: /** @type {any} */ ({}), root: /** @type {any} */ ({}) });

  beforeEach(() => {
    copied = [];
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { clipboard: { writeText: async (/** @type {string} */ t) => void copied.push(t) } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("copies a file's and a log's lines without their line numbers", async () => {
    const html = render();
    await click(keyAfter(html, '<span class="ptr-kind">file</span> A note'));
    await click(keyAfter(html, '<span class="ptr-kind">log</span>'));
    expect(copied).toEqual(["one\ntwo\nthree", "two\nthree"]);
  });

  it("copies a diff as a unified diff that ends in a newline, and a diagram's source", async () => {
    const seg = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "diff"));
    const text = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new";
    const diff = RENDERERS.diff({ ...seg, pointer: { ok: true, title: "d", text, firstLine: 1, truncated: false } }, { boardId: id, index: 0, key: "d" });
    expect(diff).toContain('title="Copy as a unified diff"');
    await click("d");
    await click(keyAfter(render(), "<figcaption>Loop</figcaption>"));
    expect(copied).toEqual([text + "\n", "flowchart LR\n  ask[board ask] --> page[Page] --> wait[board wait]"]);
  });

  it("copies every line of a folded listing", async () => {
    const key = keyAfter(render(), '<span class="ptr-kind">file</span> A note');
    ui.closedDetails.add(key);
    const folded = render();
    expect(folded).toContain(`<details class="ptr" data-details="${key}" >`);
    await click(key);
    expect(copied).toEqual(["one\ntwo\nthree"]);
  });

  it("says Copied until the moment passes, across re-renders", async () => {
    const key = keyAfter(render(), '<span class="ptr-kind">file</span>');
    await click(key);
    expect(render()).toContain(`data-action="copy" data-key="${key}" title="Copy without line numbers">Copied</button>`);
    expect(render()).toContain(`data-action="copy" data-key="${key}" title="Copy without line numbers">Copied</button>`);
    vi.advanceTimersByTime(2000);
    expect(render()).toContain(`data-action="copy" data-key="${key}" title="Copy without line numbers">Copy</button>`);
  });

  it("says so when the browser refuses the copy", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => Promise.reject(new Error("denied")) } });
    const key = keyAfter(render(), '<span class="ptr-kind">file</span>');
    await click(key);
    expect(render()).toContain(`data-key="${key}" title="Copy without line numbers">Copy failed</button>`);
  });

  it("keeps a diagram's caption as its figure's first child, so the figure takes its name", () => {
    expect(render()).toMatch(/<figure class="block diagram"[^>]*>\s*<figcaption>Loop<\/figcaption><button class="btn ghost copy" data-action="copy"/);
  });

  it("offers a copy on an approval's diff, and none on a listing with nothing in it", () => {
    const html = render();
    expect(between(html, `id="b-${id}/ship"`, "</section>")).toContain('data-action="copy"');
    const seg = /** @type {any} */ (tab().segments.find((s) => s.kind === "block" && s.block.type === "file"));
    const empty = RENDERERS.file({ ...seg, pointer: { ...seg.pointer, text: "" } }, { boardId: id, index: 0, key: "k" });
    const failed = RENDERERS.file({ ...seg, pointer: { ok: false, error: "gone" } }, { boardId: id, index: 0, key: "k" });
    expect(empty).not.toContain('data-action="copy"');
    expect(failed).not.toContain('data-action="copy"');
  });
});
