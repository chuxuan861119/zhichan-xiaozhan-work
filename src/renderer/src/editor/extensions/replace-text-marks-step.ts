import { Fragment, type Node as ProseMirrorNode, type Schema, Slice } from "@tiptap/pm/model";
import { type Mappable, Step, StepResult } from "@tiptap/pm/transform";

// Formatting only replaces marks. Keep the position map empty so bookmarks,
// references, and selections retain their positions through paint and undo.
export class ReplaceTextMarksStep extends Step {
  constructor(
    readonly from: number,
    readonly before: Fragment,
    readonly after: Fragment,
  ) {
    super();
  }

  apply(doc: ProseMirrorNode) {
    const to = this.from + this.before.size;
    if (!doc.slice(this.from, to).content.eq(this.before))
      return StepResult.fail("The text to format has changed");
    return StepResult.fromReplace(doc, this.from, to, new Slice(this.after, 0, 0));
  }

  invert() {
    return new ReplaceTextMarksStep(this.from, this.after, this.before);
  }

  map(mapping: Mappable) {
    const from = mapping.mapResult(this.from, 1);
    const to = mapping.mapResult(this.from + this.before.size, -1);
    if (!from.deleted && !to.deleted && to.pos - from.pos === this.before.size)
      return new ReplaceTextMarksStep(from.pos, this.before, this.after);

    // A numbering replacement and its undo can restore the entire original
    // range even though the inward boundary still reports a deletion. Keep the
    // restored range only when apply() can verify its exact original content.
    const start = mapping.map(this.from, -1);
    const end = mapping.map(this.from + this.before.size, 1);
    if (end - start !== this.before.size) return null;
    return new ReplaceTextMarksStep(start, this.before, this.after);
  }

  toJSON() {
    return {
      stepType: "workbenchReplaceTextMarks",
      from: this.from,
      before: this.before.toJSON(),
      after: this.after.toJSON(),
    };
  }

  static override fromJSON(schema: Schema, value: ReturnType<ReplaceTextMarksStep["toJSON"]>) {
    return new ReplaceTextMarksStep(
      value.from,
      Fragment.fromJSON(schema, value.before),
      Fragment.fromJSON(schema, value.after),
    );
  }
}

if (!import.meta.hot?.data?.replaceTextMarksRegistered) {
  Step.jsonID("workbenchReplaceTextMarks", ReplaceTextMarksStep);
  if (import.meta.hot?.data) import.meta.hot.data.replaceTextMarksRegistered = true;
}
