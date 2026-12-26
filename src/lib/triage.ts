export type TriageAction = "accept" | "next" | "delete" | "skip" | "back";

const shortcuts: Record<string, TriageAction> = {
  a: "accept",
  n: "next",
  d: "delete",
  s: "skip",
  j: "skip",
  k: "back"
};

export function triageActionForKey(event: Pick<KeyboardEvent, "key" | "repeat">): TriageAction | undefined {
  const action = shortcuts[event.key];
  return action === "delete" && event.repeat ? undefined : action;
}
