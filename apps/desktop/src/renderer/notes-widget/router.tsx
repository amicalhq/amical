import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { trpcClient } from "@/trpc/react";
import { NotesWidgetShell } from "./NotesWidgetShell";

/**
 * The note window shows notes and nothing else. The parts of the note page
 * that it uses have links to other pages: those open in the main window, and
 * the note stays here.
 */
export function createNotesWidgetRouter(noteId: string | null) {
  let shown = "/";
  const root = createRootRoute({ component: NotesWidgetShell });
  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({
        getParentRoute: () => root,
        path: "/notes/$noteId",
        beforeLoad: ({ location, params: { noteId } }) => {
          shown = location.href;
          // A reload of the window opens this note again.
          window.history.replaceState(null, "", `#noteId=${noteId}`);
        },
      }),
      createRoute({
        getParentRoute: () => root,
        path: "$",
        beforeLoad: ({ location }) => {
          void trpcClient.widget.navigateMainWindow.mutate({
            route: location.href,
          });
          throw redirect({ href: shown });
        },
      }),
    ]),
    history: createMemoryHistory({
      initialEntries: [noteId ? `/notes/${noteId}` : "/"],
    }),
  });
}

/** The note that the main process opens this window with; null = a new one. */
export function noteIdOfHash(hash: string): string | null {
  const id = new URLSearchParams(hash.replace(/^#/, "")).get("noteId");
  const parsed = SyncIdSchema.safeParse(id);
  return parsed.success ? parsed.data : null;
}
