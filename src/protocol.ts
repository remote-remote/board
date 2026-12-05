import type { Block } from "./blocks/index.ts";
import type { Resolved } from "./blocks/pointers.ts";
import type { TimelineResult, WorkVerb } from "./blocks/work.ts";
import type { Issue } from "./format/fields.ts";
import type { Answer, AnswerValue, Queued, Turn } from "./store.ts";

/**
 * The wire between the server and its two clients, the page in `web/` and the CLI. Every route, request body, and
 * response shape is here, and `src/server/index.ts` implements exactly these. The page is plain JS, so a change to a
 * shape here must be made in `web/` in the same commit.
 */
export const ROUTES = {
  /** GET: `Ping`. How the CLI finds the server, and learns whether it runs the CLI's code. */
  ping: "/api/ping",
  /** GET: the current `View`. */
  state: "/api/state",
  /** GET, server-sent events: first `event: version` with the server's code version, then a `View` as each default event, whenever it changes. */
  events: "/api/events",
  /** POST `QueueRequest`: picks or clears an answer the user has not sent yet. */
  queue: "/api/queue",
  /** POST, no body: sends every answer queued on a live tab. Answers `SendResponse`. */
  send: "/api/send",
  /** POST `MessageRequest`: sends a message to a board's session at once. Answers `MessageResponse`. */
  message: "/api/message",
  /** POST `DismissRequest`: removes a board from the page. Answers `DismissResponse`. */
  dismiss: "/api/dismiss",
  /** POST `WorkRequest`: runs one work verb through a `timeline` or `cards` block's `actions=`. Answers `WorkResponse`, or an `ErrorResponse` with what the program printed. Refused from any other page's origin. */
  work: "/api/work",
} as const;

export interface Ping {
  board: true;
  pid: number;
  /** Missing on a server that predates the version check. */
  version?: string;
  /** The checkout the server runs from. */
  root?: string;
}

export interface QueueRequest {
  board: string;
  block: string;
  /** null clears the queued answer. "" is an answer: the user skipped the block. */
  value: AnswerValue | null;
  note?: string;
  /** The block's hash as the page showed it. Required with a value. */
  hash?: string;
}

export interface MessageRequest {
  board: string;
  text: string;
}

export interface DismissRequest {
  board: string;
}

/** One change to a work item, which the server turns into the arguments of the block's `actions=` program. */
export interface WorkRequest {
  board: string;
  /** The `timeline` or `cards` block's line in its board file, as the view gives it. */
  line: number;
  verb: WorkVerb;
  id: string;
  /** The reason, title, note, or owner. */
  text?: string;
  /** Where `move` puts the item, relative to `other`. */
  where?: "before" | "after";
  other?: string;
}

export type SendResponse = { sent: number };
export type MessageResponse = { id: string };
export type DismissResponse = { ok: true; dismissed: boolean };
export type WorkResponse = { ok: true };
export type ErrorResponse = { error: string };

export type BlockState = "open" | "queued" | "sent" | "applied" | "changed";

/** What a block shows from outside the board file. Each block type's `load` in `src/blocks/` fills its own. */
export interface SegmentData {
  /** A `diff`, `file`, `log`, or `approve` block's content. */
  pointer?: Resolved;
  /** A `timeline` block's items, or a `cards` block's active and review items. */
  timeline?: TimelineResult;
  /** Why an `html` block's `path=` file cannot be shown. */
  error?: string;
}

export type ViewSegment =
  | { kind: "prose"; html: string }
  | ({
      kind: "block";
      block: Block;
      /** Set on answer blocks only. */
      state?: BlockState;
      queued?: Queued;
      /** The latest sent answer, kept when the block changed since so the page can show it. */
      answer?: Answer & { acked: boolean };
    } & SegmentData);

export interface ViewMessage {
  id: string;
  text: string;
  sentAt: string;
  acked: boolean;
  /** From the board's `reply to=<id>` block. */
  replies: string[];
}

export interface ViewBoard {
  id: string;
  file: string;
  title: string;
  headline?: string;
  registeredAt: string;
  missing: boolean;
  issues: Issue[];
  segments: ViewSegment[];
  counts: Record<BlockState, number>;
  /** Messages the user sent from this tab to its current session, oldest first. */
  messages: ViewMessage[];
}

/** One board file. Tabs keep the order their files were first posted. */
export interface ViewTab extends ViewBoard {
  name: string;
  session: string;
  cwd: string;
  /** The page hides an ended session's tab: whatever is left on it, nobody will act on. The server sends it without content. */
  ended: boolean;
  /** Blocks waiting on the user: open or changed since answered. */
  open: number;
  /** Whether the session is mid-turn or waiting on the user, once one of the plugin's hooks has said. Not sent for an ended session. */
  turn?: Turn;
}

export interface View {
  tabs: ViewTab[];
  /** Answers queued on live tabs: what Send would send. */
  queued: number;
}
