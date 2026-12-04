import { requiredText } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/** The agent's replies to a message the user sent from the page, which the page shows on that message's row. */
export interface Reply {
  type: "reply";
  to: string;
}

export const reply: BlockDef<Reply> = {
  fields: { to: requiredText },
  build({ text, replies, at }) {
    if (!replies.length) at("`reply` needs `replies:`, the lines to show on the message");
    return { to: text("to")! };
  },
};
