import { Fragment, type Node, type Schema, Slice } from "@tiptap/pm/model";
import { type Mappable, Step, StepResult } from "@tiptap/pm/transform";

export type TableSizingEdit = { pos: number; attrs: Record<string, unknown> };

/** Apply width/height attributes without deleting or moving any content position. */
export class TableSizingStep extends Step {
  constructor(
    readonly from: number,
    readonly edits: readonly TableSizingEdit[],
  ) {
    super();
  }

  apply(doc: Node): StepResult {
    const table = doc.nodeAt(this.from);
    if (table?.type.spec.tableRole !== "table")
      return StepResult.fail("Table sizing target missing");
    const pending = new Map(this.edits.map(({ pos, attrs }) => [pos, attrs]));
    const apply = (node: Node, pos: number, children: Node[] | null): Node => {
      const attrs = pending.get(pos);
      pending.delete(pos);
      return attrs || children
        ? node.type.create(
            { ...node.attrs, ...attrs },
            children ? Fragment.fromArray(children) : node.content,
            node.marks,
          )
        : node;
    };
    const rows: Node[] = [];
    table.forEach((row, rowOffset) => {
      const rowPos = this.from + 1 + rowOffset;
      const cells: Node[] = [];
      let changed = false;
      row.forEach((cell, cellOffset) => {
        const next = apply(cell, rowPos + 1 + cellOffset, null);
        changed ||= next !== cell;
        cells.push(next);
      });
      rows.push(apply(row, rowPos, changed ? cells : null));
    });
    const replacement = apply(table, this.from, rows);
    if (pending.size) return StepResult.fail("Table sizing cell missing");
    return StepResult.fromReplace(
      doc,
      this.from,
      this.from + table.nodeSize,
      new Slice(Fragment.from(replacement), 0, 0),
    );
  }

  invert(doc: Node): Step {
    return new TableSizingStep(
      this.from,
      this.edits.map(({ pos, attrs }) => ({
        pos,
        attrs: Object.fromEntries(
          Object.keys(attrs).map((key) => [key, doc.nodeAt(pos)?.attrs[key]]),
        ),
      })),
    );
  }

  map(mapping: Mappable): Step | null {
    const table = mapping.mapResult(this.from, 1);
    if (table.deleted) return null;
    return new TableSizingStep(
      table.pos,
      this.edits.flatMap(({ pos, attrs }) => {
        const mapped = mapping.mapResult(pos, 1);
        return mapped.deleted ? [] : [{ pos: mapped.pos, attrs }];
      }),
    );
  }

  toJSON() {
    return { stepType: "patentTableSizing", from: this.from, edits: this.edits };
  }
  static override fromJSON(
    _schema: Schema,
    json: { from: number; edits: TableSizingEdit[] },
  ): TableSizingStep {
    if (!Number.isInteger(json.from) || !Array.isArray(json.edits))
      throw new RangeError("Invalid table sizing step");
    return new TableSizingStep(json.from, json.edits);
  }
}
Step.jsonID("patentTableSizing", TableSizingStep);
