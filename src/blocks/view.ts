import { requiredText } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/** Starts a view: the page shows a board with views as inner tabs, each running to the next marker. */
export interface ViewMarker {
  type: "view";
  name: string;
}

export const view: BlockDef<ViewMarker> = {
  fields: { name: requiredText },
  build: ({ text }) => ({ name: text("name")! }),
};
