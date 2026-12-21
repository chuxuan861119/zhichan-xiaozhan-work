import type { Node } from "@tiptap/pm/model";

export function hasFirstRowHeader(table: Node): boolean {
  const row = table.firstChild;
  if (!row?.childCount) return false;
  let header = true;
  row.forEach((cell) => {
    if (cell.type.spec.tableRole !== "header_cell") header = false;
  });
  return header;
}

export function countTableHeaderRows(table: Node): number {
  let count = 0;
  for (let index = 0; index < table.childCount; index++) {
    const row = table.child(index);
    if (!row.childCount && index >= (table.attrs.headerRowCount ?? 0)) break;
    let header = true;
    row.forEach((cell) => {
      if (cell.type.spec.tableRole !== "header_cell") header = false;
    });
    if (!header) break;
    count++;
  }
  return count;
}
