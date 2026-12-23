import { syncKeyOf } from "../../types/settings-sync";
import type { SyncItemState, SyncOutbox } from "../schema";
import { headOf } from "./canonical";

/** A waiting change, and the state of its item that the server last confirmed. */
export interface WaitingChange {
  pending: SyncOutbox;
  accepted: SyncItemState["acceptedPayload"];
}

/**
 * Orders the changes for the upload, so that a change that gives up a name goes
 * before the change that takes it. In the other order, the server deletes the
 * item that still has the name.
 *
 * `ready` has the changes that can upload now, in the order of the edits. A
 * change whose name is not free after this upload is left out: it waits until
 * the item that has the name uploads its newer edit.
 *
 * Items that swap names must be in one push. `withPrevious` marks a change that
 * must be in the same push as the change before it.
 */
export function orderByKey(
  waiting: readonly WaitingChange[],
  ready: readonly SyncOutbox[],
): { pending: SyncOutbox; withPrevious: boolean }[] {
  const owners = new Map<string, Set<SyncOutbox>>();
  const keyOf = (
    pending: SyncOutbox,
    payload: WaitingChange["accepted"] | SyncOutbox["headPayload"],
  ) => {
    const key = syncKeyOf(pending.collection, payload);
    return key === null ? null : `${pending.collection}:${key}`;
  };
  // The server can have the confirmed state, or a head whose reply was lost.
  for (const { pending, accepted } of waiting) {
    for (const payload of [accepted, pending.headPayload]) {
      const key = keyOf(pending, payload);
      if (key === null) continue;
      owners.set(key, (owners.get(key) ?? new Set()).add(pending));
    }
  }

  const uploadKey = (pending: SyncOutbox) =>
    keyOf(pending, headOf(pending).headPayload);
  /** The items that can have this name on the server and give it up. */
  const giversOf = (taker: SyncOutbox): SyncOutbox[] => {
    const key = uploadKey(taker);
    if (key === null) return [];
    return [...(owners.get(key) ?? [])].filter(
      (owner) => owner !== taker && keyOf(owner, owner.desiredPayload) !== key,
    );
  };

  const uploads = new Set(ready);
  let size: number;
  do {
    size = uploads.size;
    for (const change of uploads) {
      const mustWait =
        !change.headPresent &&
        giversOf(change).some(
          (giver) =>
            !uploads.has(giver) || uploadKey(giver) === uploadKey(change),
        );
      if (mustWait) uploads.delete(change);
    }
  } while (uploads.size < size);

  // Related changes go first: then fewer pushes are cut short to keep a swap.
  const takers = [...uploads].filter((change) => giversOf(change).length > 0);
  const visited = new Set<SyncOutbox>();
  const ordered: SyncOutbox[] = [];
  const add = (change: SyncOutbox) => {
    if (visited.has(change)) return;
    visited.add(change);
    giversOf(change)
      .filter((giver) => uploads.has(giver))
      .forEach(add);
    ordered.push(change);
  };
  [...takers, ...uploads].forEach(add);

  // Only in a circle of names does a giver come after its taker.
  const position = new Map(ordered.map((change, index) => [change, index]));
  let circleEnd = -1;
  return ordered.map((pending, index) => {
    const withPrevious = index <= circleEnd;
    for (const giver of giversOf(pending))
      circleEnd = Math.max(circleEnd, position.get(giver) ?? -1);
    return { pending, withPrevious };
  });
}
