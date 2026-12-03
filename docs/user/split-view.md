# Split view

Show up to four threads side by side in one window: the thread you have open, plus up to three more in columns to its right. Each column has its own composer, so you can watch and answer several agents without switching threads.

Split view is available on desktop and web when the window is at least 1024px wide. Each column needs about 340px, and the main thread keeps more room while its right panel is open. Columns that don't fit are hidden, not closed, and come back when there is room again. The mobile app keeps its own layout.

## Opening a thread in split view

- **Header button**: choose the split view button (two columns) next to the panel toggles at the top right of the thread, then pick a thread. Type to search by title or project.
- **Sidebar**: hold `Alt` (`Option` on macOS) and click a thread.
- **Thread menu**: right-click a thread in the sidebar, or open its menu, and choose **Open in split view**.

Once three columns are open, opening another one replaces the rightmost column.

## Working in a column

- Click into a column's composer to type there. Typing, sending and composer shortcuts act on that column's thread. Typing while focus is elsewhere goes to the main thread, as before. The right panel shortcuts always act on the main thread.
- **Move to main view** (the arrow in a column's header) opens that thread as the main thread. The thread you had open takes its place in the column, so nothing closes.
- **Close split pane** (the `×`) closes the column. The thread itself is not changed.
- Drag the line between two columns to resize them, or focus it and use the arrow keys. Double-click it to make every column the same width.

The diff panel, terminal drawer, and right panel belong to the main view. Choosing a tool's diff or a command's run button in a column moves that thread to the main view; choose it again there to open the diff or run the command.

Your columns and their widths are remembered in this browser or desktop app. They are not synced to other devices.

## Design notes

For contributors changing this feature.

- **Boundaries.** Web and desktop only. No server, contract, or mobile changes. State is per browser in `localStorage` (`t3code:split-view:v1`) via `apps/web/src/splitViewStore.ts`, holding scoped thread keys and column shares.
- **Layout.** `ThreadRouteView` wraps the routed `ChatView` in `SplitThreadRow`. The routed view keeps the same parent and slot with or without columns, so opening or closing one never remounts it. A thread already shown as the main view is filtered out of the columns at render time, so a thread never mounts twice.
- **Columns.** Each column (`components/split/SplitThreadPane.tsx`) is an embedded `ChatView`, the same path side chats and workflow transcripts use. It is wrapped in `data-side-chat-pane`, `BackgroundThreadContext` and a null `ComposerHandleContext`, which keep the main view's window-level shortcuts, paste-to-focus, and shared composer handle away from it. Columns apply the same checks as the thread route: snapshot loaded, deleted, unreachable environment, and tag filters.
- **Fit.** `SplitThreadRow` measures its width and shows only the panes that fit (`fittingPaneCount`), keeping the rest stored. While the main view's right panel is open it marks itself with `data-split-right-panel-open` and its column claims more room.
- **Title bar.** While columns are open, `SplitViewActiveContext` pins the main view's window-corner controls to its own column instead of the window, where they would cover the rightmost column.
- **How we know it's right.** `splitViewStore.test.ts` covers opening, the cap, swapping, and resizing. `components/split/SplitView.browser.test.tsx` renders the app with a column open, types in it, moves it to the main view, and closes it.
