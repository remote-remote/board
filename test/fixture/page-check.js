// Checks the real page against the fixture board. It covers what the Node tests cannot: events, focus, frames,
// diagrams, and the round trip to the server. Run it as AGENTS.md describes, with the fixture posted as the tab
// "Fixture" on a throwaway server. It is one expression with no closing semicolon, so a tool that evaluates an
// expression takes it as is, and it evaluates to a report: `{ failed: [...], passed: n }`.
(async () => {
  const failed = [];
  let passed = 0;
  const check = (name, ok) => (ok ? passed++ : failed.push(name));
  const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms = 4000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (test()) return true;
    return false;
  };
  const $ = (sel, from = document) => from.querySelector(sel);
  const $$ = (sel, from = document) => [...from.querySelectorAll(sel)];
  const type = (el, text) => {
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const tabButton = $$(".tab").find((t) => $(".tab-name", t)?.textContent === "Fixture");
  if (!tabButton) return { failed: ["no tab named Fixture: post test/fixture/board.md with --tab Fixture"], passed };
  const id = tabButton.dataset.id;
  const wasShown = tabButton.classList.contains("is-selected");
  $(".tab-pick", tabButton).click();
  await wait();
  const board = () => $(`#board-${id}`);
  const block = (name) => $(`[id="b-${id}/${name}"]`);
  const view = (name) => $$(".view-pick", board()).find((b) => b.textContent.startsWith(name));
  const shownView = () => $$("section.view", board()).filter((s) => !s.hidden);
  // Picking the tab that is already shown changes nothing, the hash included.
  check("the picked tab is shown, and the hash names a newly picked one", !board().hidden && (wasShown || location.hash === `#board-${id}`));
  check("the headline shows under the title", $(".board-headline", board())?.textContent === "Showing every block type");

  // Clear what an earlier run left queued, so the script can run again.
  view("Answers").click();
  await wait();
  for (const b of $$('[data-action="unqueue"]', board())) {
    b.click();
    await wait();
  }

  $('[data-action="pick"][data-value="b"]', block("pick")).click();
  check("picking an option queues it", await until(() => block("pick")?.classList.contains("st-queued")));
  check("the queued option is marked", $(".opt.is-selected", block("pick"))?.dataset.value === "b");
  check("Send counts the queued answer", /^Send \d+ queued$/.test($("#send").textContent));
  $('[data-action="unqueue"]', block("pick")).click();
  check("unqueue reopens the block", await until(() => block("pick")?.classList.contains("st-open")));

  $('input[data-value="y"]', block("set")).click();
  await wait();
  check("checking an item counts it", /2 selected/.test($('[data-action="queue-checks"]', block("set")).textContent));
  $('input[data-value="y"]', block("set")).click();
  await wait();

  const answer = $("textarea.answer-text", block("why"));
  check("an empty question offers to skip", $('[data-action="queue-text"]', block("why")).textContent === "Skip");
  type(answer, "Because.");
  check("typing renames the button without a re-render", $('[data-action="queue-text"]', block("why")).textContent === "Queue answer" && document.activeElement === answer);
  // Any re-render must keep the caret where it was. A theme change re-renders the whole page.
  answer.setSelectionRange(3, 3);
  $("#theme").click();
  await wait();
  const again = $("textarea.answer-text", block("why"));
  check("a re-render keeps the text, the focus, and the caret", again.value === "Because." && document.activeElement === again && again.selectionStart === 3);
  $("#theme").click();
  await wait();
  type($("textarea.answer-text", block("why")), "");

  $('[data-action="approve"][data-value="change"]', block("ship")).click();
  await wait();
  check("requesting changes without a note asks for one and queues nothing", $(`[data-hint="${id}/ship"]`).textContent !== "" && block("ship").classList.contains("st-open"));
  check("an approval shows its pointer", !!$("details.ptr .ln", block("ship")));

  view("Shown").click();
  await wait();
  check("picking a view shows it and hides the other", shownView().length === 1 && !!$(".timeline", shownView()[0]));
  check("the diagram is drawn", await until(() => !!$(".diagram-svg svg", board())));
  check("both mockups have a frame", await until(() => $$("iframe", board()).length === 2));
  check("a frame is sized to its content", await until(() => $$("iframe", board()).every((f) => parseInt(f.style.height) > 0 && parseInt(f.style.height) < 120)));
  const frame = $$("iframe", board())[0];
  $("#theme").click();
  await wait(600);
  check("a theme change gives a mockup a new frame", $$("iframe", board()).length === 2 && $$("iframe", board())[0] !== frame);
  $("#theme").click();
  await wait(600);
  const kept = $$("iframe", board())[0];
  $$(".tl-row summary", board())[0].click();
  await wait();
  check("a timeline row opens", $$(".tl-row", board())[0].open);
  view("Answers").click();
  await wait();
  view("Shown").click();
  await wait();
  check("an open row stays open across re-renders", $$(".tl-row", board())[0].open);
  check("a frame survives a re-render where the browser can move it", !Element.prototype.moveBefore || $$("iframe", board())[0] === kept);
  $$(".tl-row summary", board())[0].click();
  check("the timeline has every state in order", $$(".tl-row", board()).map((r) => r.className.match(/tl-(done|cancelled|review|active|queued)/)[1]).join() === "done,cancelled,review,active,queued");
  check("the cards show the active and review items", $$(".card", board()).length === 2);
  check("pointers show their content", $$("details.ptr", shownView()[0]).length === 3);

  // The copy button copies a listing without its line numbers, keeps saying so across a re-render, and leaves the listing as it was.
  const note = () => $$("details.ptr", shownView()[0]).find((d) => /A note/.test($("summary", d).textContent));
  const copyNote = () => $('[data-action="copy"]', note());
  const wasOpen = note().open;
  copyNote().click();
  check("the copy button says Copied", await until(() => copyNote().textContent === "Copied"));
  check("copying leaves the listing open or shut as it was", note().open === wasOpen);
  // Reading the clipboard needs a permission the browser may not grant to a script, so a refused read passes.
  check("the clipboard holds the lines without their numbers", await navigator.clipboard.readText().then((t) => t === "one\ntwo\nthree", () => true));
  $("#theme").click();
  await wait();
  check("Copied survives a re-render", copyNote().textContent === "Copied");
  $("#theme").click();
  check("the button goes back to Copy", await until(() => copyNote().textContent === "Copy", 3000));
  // The browser lends this script a user gesture only for its first seconds, and a script's click carries none, so by
  // now it may refuse the write and the button says "Copy failed". Either way the click after a re-render reached the copy.
  copyNote().click();
  check("a click after a re-render copies again", await until(() => copyNote().textContent !== "Copy"));
  check("the diagram has a copy button", !!$('.diagram [data-action="copy"]', shownView()[0]));

  const before = $$(".message-row", board()).length;
  type($("textarea.message-box", board()), "page-check message");
  check("typing a message enables Send", !$('[data-action="send-message"]', board()).disabled);
  $("textarea.message-box", board()).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  check("Enter sends the message and clears the box", (await until(() => $$(".message-row", board()).length === before + 1)) && $("textarea.message-box", board()).value === "");

  // Past five messages the sidebar folds the older ones, newest first, and the fold stays open across renders.
  let newest = "page-check message";
  for (let n = $$(".message-row", board()).length; n < 7; n++) {
    newest = `page-check fold ${n}`;
    type($("textarea.message-box", board()), newest);
    $('[data-action="send-message"]', board()).click();
    await until(() => $$(".message-row", board()).length === n + 1);
  }
  const fold = () => $(".aside-earlier", board());
  check("older messages fold behind 'N earlier'", !!fold() && /^\d+ earlier$/.test($(".fold-shut", fold()).textContent) && getComputedStyle($(".fold-open", fold())).display === "none");
  check("the newest message shows first", $(".message-row .message-q", board()).textContent === newest);
  $("summary", fold()).click();
  await wait();
  check("an open fold reads 'Hide N earlier'", fold().open && getComputedStyle($(".fold-shut", fold())).display === "none" && /^Hide \d+ earlier$/.test($(".fold-open", fold()).textContent));
  $("#theme").click();
  await wait();
  $("#theme").click();
  await wait();
  check("the fold stays open across re-renders", fold().open);
  $("summary", fold()).click();
  await wait();

  // Work item controls. The fixture's actions= names a stub that fails and prints its arguments, so nothing changes on disk.
  view("Shown").click();
  await wait();
  // A row loses its drag handle while a change runs, so the row is found by its key.
  const next = () => $('.timeline details[data-details$="/queued/next"]', board());
  check("a queued row of a block with actions= can be dragged", !!$('summary[data-drag$="/next"]', next()));
  const dots = () => $('[data-action="work-menu"]', next());
  dots().click();
  await wait();
  check("the ⋯ opens the row's menu without opening the row", !!$('.wk-menu', next()) && !next().open);
  check("the menu's first item has focus", document.activeElement === $(".wk-item", next()));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait();
  check("Escape closes the menu", !$(".wk-menu", board()));
  dots().click();
  await wait();
  $('[data-action="work-run"][data-verb="unhold"]', next()).click();
  check("a failed change opens its row and shows the program's error", await until(() => next().open && $(".wk-error", next())?.textContent === "work-stub: unhold next"));
  check("the menu is usable again after the change fails", !dots().disabled && !$(".wk-menu", board()));
  dots().click();
  await wait();
  $('[data-action="work-open"][data-verb="title"]', next()).click();
  await wait();
  const titleBox = $("textarea[data-field=work]", next());
  check("Rename opens a box holding the title, focused", titleBox?.value === $(".tl-title", next()).textContent && document.activeElement === titleBox);
  $('[data-action="work-close"]', next()).click();
  await wait();
  check("Close shuts the form and clears the error", !$(".wk-form", next()) && !$(".wk-error", next()));
  next().open = false;
  const card = () => $(".card-active", board());
  $('[data-action="work-menu"]', card()).click();
  await wait();
  check("a card's ⋯ opens its menu", !!$(".wk-menu", card()));
  const shown = $(".wk-menu", card()).getBoundingClientRect();
  const pane = card().closest(".board-scroll").getBoundingClientRect();
  check("the opened menu is scrolled fully into view", shown.top >= pane.top && shown.bottom <= pane.bottom);
  $(".card-headline", card()).click();
  await wait();
  check("a click outside closes the menu", !$(".wk-menu", board()));

  check("no block failed to draw", $$(".ptr-err", board()).length === 0);
  check("nothing unfilled reached the page", !/undefined|\[object Object\]|NaN/.test(board().textContent));
  return { failed, passed };
})()
