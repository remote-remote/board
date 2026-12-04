// The page's side of the wire in src/protocol.ts. Every request the page makes is here.
/** @import { QueueRequest, View } from "./types.d.ts" */

/** The routes the page uses. `test/page.test.js` fails when one differs from `ROUTES` in src/protocol.ts. */
export const ROUTES = { events: "/api/events", queue: "/api/queue", send: "/api/send", message: "/api/message", dismiss: "/api/dismiss" };

/** @param {string} path @param {unknown} body */
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) console.error(path, await r.text());
  return r.ok;
}

/** Picks or clears an answer. The server pushes the new view. @param {QueueRequest} request */
export const queueAnswer = (request) => post(ROUTES.queue, request);

export const sendQueued = () => post(ROUTES.send, {});

/** @param {string} board @param {string} text */
export const sendMessage = (board, text) => post(ROUTES.message, { board, text });

/** @param {string} board */
export const dismissBoard = (board) => post(ROUTES.dismiss, { board });

/**
 * Opens the event stream. The browser reconnects it on its own.
 * @param {{ onView: (view: View) => void, onStatus: (connected: boolean) => void }} handlers
 */
export function connect({ onView, onStatus }) {
  const es = new EventSource(ROUTES.events);
  es.onopen = () => onStatus(true);
  // The stream names the server's code version first. A reconnect to a server with another version means new code
  // shipped, and this page still runs the old code.
  /** @type {string | undefined} */
  let loaded;
  es.addEventListener("version", (m) => {
    loaded ??= m.data;
    if (m.data !== loaded) location.reload();
  });
  es.onmessage = (m) => onView(JSON.parse(m.data));
  es.onerror = () => onStatus(false);
}
