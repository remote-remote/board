import { relative } from "node:path";
import { fail, type Command } from "./command.ts";
import { sessionFrom } from "../sessions.ts";
import { boardId, endSession } from "../store.ts";
import { buildView } from "../view.ts";
import { dismissBoard } from "./server-control.ts";

/** `board status`, `board end`, and `board dismiss`: what a session's boards hold, and taking them off the page. */

export const status: Command = ({ values }) => {
  const session = values.all ? undefined : sessionFrom(values.session);
  for (const [s, tabs] of Map.groupBy(buildView().tabs, (t) => t.session)) {
    if (session && s !== session) continue;
    console.log(`session ${s.slice(0, 8)} ${tabs.at(-1)!.cwd}${tabs[0].ended ? " (ended)" : ""}`);
    for (const b of tabs) {
      const c = Object.entries(b.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
      console.log(`  [${b.name}] ${b.title} (${relative(process.cwd(), b.file) || b.file})${b.missing ? " MISSING" : ""}: ${c.join(", ") || "no answer blocks"}`);
      for (const seg of b.segments) {
        if (seg.kind === "block" && seg.state) console.log(`    ${seg.block.id}: ${seg.state}`);
      }
      for (const i of b.issues) console.log(`    ! line ${i.line}: ${i.message}`);
    }
  }
};

export const end: Command = ({ values }) => {
  endSession(sessionFrom(values.session));
  console.log("session marked ended");
};

export const dismiss: Command = async ({ args }) => {
  if (args.length !== 1) return fail("usage: board dismiss <file.md>");
  console.log((await dismissBoard(boardId(args[0]))) ? "dismissed" : "not posted");
};
