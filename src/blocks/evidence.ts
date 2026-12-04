import { parseEvidence, requiredText, text, type Evidence } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/** A claim with how strongly it is known. Answer blocks write the same thing inline, as `evidence: <kind>, <source>`. */
export interface EvidenceBlock {
  type: "evidence";
  claim: string;
  evidence: Evidence;
}

export const evidence: BlockDef<EvidenceBlock> = {
  fields: { claim: requiredText, kind: requiredText, source: text },
  build({ fields, text, at }) {
    const ev = parseEvidence({ kind: fields.kind, source: fields.source }, at);
    return ev && { claim: text("claim")!, evidence: ev };
  },
};
