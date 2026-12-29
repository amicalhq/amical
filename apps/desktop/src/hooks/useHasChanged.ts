import { useState } from "react";

const NOTHING = Symbol();

/**
 * True in the first render, and in each render in which `value` is new. For
 * state that follows a value: set the state in that render, because in an
 * effect it is one render late.
 */
export function useHasChanged(value: unknown): boolean {
  const [last, setLast] = useState<unknown>(NOTHING);
  if (Object.is(last, value)) return false;
  setLast(value);
  return true;
}
