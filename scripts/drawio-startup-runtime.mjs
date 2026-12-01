import { parse } from "@babel/parser";

// These constructors are already replaced with no-ops by the runtime library policy.
// Keep shape/stencil registries intact so imported diagrams render identically.
const HIDDEN_PALETTE =
  /^add(?:AWS|GCP|Azure|Cisco|Cumulus|Citrix|IBM|Kubernetes|Office|OpenStack|Salesforce|Atlassian|Alibaba|AlliedTelesis|Veeam|Vvd|ActiveDirectory|MSCAE|Dynamics365|SAP|Ios|Mockup).*Palette$/i;

export function pruneHiddenDrawioPalettes(source) {
  const tree = parse(source, { sourceType: "script" });
  const replacements = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (
      node.type === "AssignmentExpression" &&
      node.operator === "=" &&
      node.left.type === "MemberExpression" &&
      !node.left.computed &&
      node.left.object.type === "MemberExpression" &&
      !node.left.object.computed &&
      node.left.object.object.name === "Sidebar" &&
      node.left.object.property.name === "prototype" &&
      HIDDEN_PALETTE.test(node.left.property.name) &&
      node.right.type === "FunctionExpression" &&
      node.right.body.body.length
    ) {
      replacements.push([node.right.start, node.right.end]);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key === "extra") continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  }
  visit(tree.program);
  let result = source;
  for (const [start, end] of replacements.reverse())
    result = `${result.slice(0, start)}function(){}${result.slice(end)}`;
  return result.replace(/\r\n/g, "\n");
}
