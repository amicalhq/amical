import type { SyncCollection, SyncScopeType } from "../schema";
import type { AdvertisedSyncScope, SyncContext } from "./types";

type ActiveScopeAccess = { canWrite: boolean; role: string | null };

let localMutationHandler: (() => void) | null = null;
let activeUserId: string | null = null;
let activeCollections: readonly SyncCollection[] = [];
const activeSyncScopes = new Map<string, ActiveScopeAccess>();

export const activeScopeKey = (
  scopeType: SyncScopeType,
  scopeId: string,
): string => `${scopeType}:${scopeId}`;

export function registerLocalSyncMutationHandler(
  handler: () => void,
): () => void {
  localMutationHandler = handler;
  return () => {
    if (localMutationHandler === handler) localMutationHandler = null;
  };
}

export function notifyLocalSyncMutation(): void {
  localMutationHandler?.();
}

export function activateScope(
  userId: string,
  scopeType: SyncScopeType,
  scopeId: string,
  access: ActiveScopeAccess,
): void {
  activeUserId = userId;
  activeSyncScopes.set(activeScopeKey(scopeType, scopeId), access);
}

export function replaceActiveScopes(
  userId: string,
  scopes: readonly AdvertisedSyncScope[],
): boolean {
  if (activeUserId !== userId) return false;
  activeSyncScopes.clear();
  for (const scope of scopes) {
    activeSyncScopes.set(activeScopeKey(scope.scopeType, scope.scopeId), {
      canWrite: scope.canWrite,
      role: scope.role,
    });
  }
  return true;
}

/** The collections that the server listed at the last sync. */
export function setActiveCollections(
  collections: readonly SyncCollection[],
): void {
  activeCollections = collections;
}

export const isActiveCollection = (collection: SyncCollection): boolean =>
  activeCollections.includes(collection);

export function isActiveAccount(userId: string): boolean {
  return activeUserId === userId;
}

export function contextIsActive(context: SyncContext): boolean {
  return (
    context.userId === activeUserId &&
    activeSyncScopes.has(activeScopeKey(context.scopeType, context.scopeId))
  );
}

export function pauseActiveSyncSession(): void {
  activeUserId = null;
  activeCollections = [];
  activeSyncScopes.clear();
}

export function deactivateActiveOrganizationScopes(): boolean {
  let changed = false;
  for (const key of activeSyncScopes.keys()) {
    if (!key.startsWith("org:")) continue;
    activeSyncScopes.delete(key);
    changed = true;
  }
  return changed;
}

export function removeActiveScope(
  scopeType: SyncScopeType,
  scopeId: string,
): void {
  activeSyncScopes.delete(activeScopeKey(scopeType, scopeId));
}

export function activeUserIdentity(): {
  scopeType: "user";
  scopeId: string;
} | null {
  if (!activeUserId) return null;
  return { scopeType: "user", scopeId: activeUserId };
}

export function activeWritableOrganizationIdentity(): {
  scopeType: "org";
  scopeId: string;
} | null {
  for (const [key, access] of activeSyncScopes) {
    if (!key.startsWith("org:") || !access.canWrite) continue;
    return { scopeType: "org", scopeId: key.slice(4) };
  }
  return null;
}

export function isActiveScope(
  scopeType: SyncScopeType,
  scopeId: string,
): boolean {
  return activeSyncScopes.has(activeScopeKey(scopeType, scopeId));
}
