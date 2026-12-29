import { useSyncExternalStore } from "react";

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(
    () => listeners.forEach((notify) => notify()),
    MINUTE_MS,
  );
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

// Rounded up: rounded down, an age could be one unit too low.
const readClock = () => Math.ceil(Date.now() / SECOND_MS) * SECOND_MS;

/**
 * The time in ms. It is read at each render, and at least each minute. Use it
 * for each text that depends on the time: the React Compiler keeps the result
 * of a call, so a component that reads the clock itself, or in a helper, can
 * show an old time.
 */
export const useNow = () => useSyncExternalStore(subscribe, readClock);
