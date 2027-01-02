// Nodes React portals into another window (the side window) come from that
// window's realm, where `instanceof Node`/`Element` against this window's
// constructors is false.

export const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Partial<Node>).nodeType === "number";

export const isElement = (value: unknown): value is HTMLElement =>
  isNode(value) && value.nodeType === 1;
