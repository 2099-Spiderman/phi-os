# The desktop shell (Day 8)

The shell is the page a person opens. It starts the Phi Core, shows a dock, opens apps from a
launcher in windows, and asks the person before an app may see anything. Apps never run in the
shell's page: each one runs in a sandboxed frame on its own origin and talks to the Core only
through the app bridge (see [PERMISSIONS.md](PERMISSIONS.md)).

## What is on screen

- **Top bar:** Phi's status ("Ready" once a Core answers) and **Export my data**.
- **Storage banner:** shown when the browser has not promised to keep Phi's data
  (`navigator.storage.persisted()` is false). It offers **Keep my data** (asks the browser with
  `navigator.storage.persist()`), **Export a copy**, and dismiss. Safari may clear script-written
  data after 7 days without a visit unless storage is persistent (MDN, "Storage quotas and
  eviction criteria").
- **Desktop:** the app windows.
- **Dock:** the Apps button, then one button per open window, in the order opened. A click on
  the focused window's button minimizes it; a click on any other brings it to the front.
- **Launcher:** a dialog with a search box. Typing filters apps; Enter opens the first match.
- **Approval dialog:** "Allow Welcome? Welcome wants to: See your notes, people and tasks."
  **Allow** or **Not now**. The lines come from the manifest's missing grants
  (`src/words.ts`), in plain words with no type or link names. Escape is the same as Not now.

## Windows

`src/windows.ts` holds the window state with no DOM, so it is unit tested in Node.

- Windows **tile**: one fills the desktop, two sit side by side (stacked on a tall screen),
  more form a grid as square as the screen allows, and the last row stretches to the full width.
  Tiles never overlap (tested for 1 to 9 windows).
- **Maximize** makes one window fill the desktop; only one can be maximized.
- **Minimize** hides a window; its app keeps running and its button stays in the dock.
- Below **720 px** wide the shell shows **one window at a time**, full screen, as on a phone.
  Phi assumes no screen size (Day 1 hardware-ready rule); the layout is recomputed from the
  space available on every change and every resize.
- Closing the focused window focuses the window used before it.

## Keyboard

Every action works without a mouse (Day 2 design). With the focus on the shell:

| Keys | Action |
|---|---|
| Alt+L | Open the launcher |
| Alt+W | Close the focused window |
| Alt+M | Minimize the focused window |
| Alt+Enter | Maximize or restore the focused window |
| Alt+→ / Alt+← | Next or previous window |
| Alt+1 … Alt+9 | The nth window in the dock |

The shell reads `event.code`, not `event.key`, because on a Mac Option changes the letter typed.
Keys typed inside an app go to the app; Tab or a click on the dock moves the focus back.

## Security

The production server sends (see `packages/shell/vite.config.ts`):

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self';
  frame-src <each app origin>; object-src 'none'; base-uri 'none'; form-action 'none';
  frame-ancestors 'none'
Cross-Origin-Opener-Policy: same-origin
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

- No inline scripts or styles anywhere, so the policy needs no `unsafe-inline`.
  `'wasm-unsafe-eval'` lets SQLite's WebAssembly compile; it does not allow JavaScript `eval`.
- Only the configured app origins may be framed, and nothing may frame the shell.
- No `Cross-Origin-Embedder-Policy`: the opfs-sahpool storage does not need cross-origin
  isolation, and COEP would stop the shell framing apps from their own origins.
- Each app frame has `sandbox="allow-scripts allow-same-origin"` and
  `referrerpolicy="no-referrer"`. Because every app has its own origin, `allow-same-origin`
  gives it its own storage, never the shell's or another app's.
- The frame is registered with the bridge before its page loads, so its first message is
  accepted, and any message from an unregistered frame is refused.
- Each app's own server sends `frame-ancestors <shell origin>`, so only Phi may frame it.

The end-to-end test checks the headers and that no CSP violation happens in the shell or in
any app frame.

## Where apps live

The shell learns each app's origin when it is built:

```sh
PHI_APPS='{"app:welcome":"https://welcome.apps.example"}' pnpm --filter @phi/shell build
PHI_SHELL_ORIGIN=https://phi.example pnpm --filter @phi/app-welcome build
```

`PHI_APPS` goes into the CSP's `frame-src` and into a `<meta name="phi-apps">` tag that
`src/catalog.ts` reads. Anything that is not a plain `http(s)://host[:port]` origin is dropped.
Without it, `pnpm dev` uses `http://localhost:5174` for Welcome.

## Welcome, the first app

`apps/welcome` stands in until the Week 2 apps. It connects through the SDK, asks for read
access to notes, people and tasks, shows live counts that update when anything changes
anywhere in Phi, and says in plain words what it may see. It cannot write.

## Tests

- `packages/shell/test/windows.test.ts`: focus, minimize, maximize, cycling, tiling without
  overlap for 1 to 9 windows, single-window mode.
- `packages/shell/test/words.test.ts`: approval wording, catalog origins.
- `packages/shell/e2e/desktop.e2e.test.ts` (Chromium, Firefox, WebKit, on the production build):
  launcher, approval and Not now, live updates through the bridge, tiling, dock, every
  shortcut, narrow screen, CSP headers with no violations, storage banner, export download.

## Not yet

Resizing or dragging windows by hand, app icons, the permissions panel screen (its data has
come from the Core since Day 6), and notifications. None of these are in the Day 8 plan.
