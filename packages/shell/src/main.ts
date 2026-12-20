/**
 * Phi shell entry (Day 8): start the Core, then the desktop.
 */
import { catalog, originsFromPage } from './catalog.ts'
import { startPhi } from './core.ts'
import { Desktop } from './desktop.ts'
import './styles.css'

const root = document.querySelector<HTMLElement>('#phi')
if (!root) throw new Error('The page has no #phi element')

const rejected: string[] = []
const phi = startPhi((reason) => rejected.push(reason))
const desktop = new Desktop({
  root,
  person: phi.person,
  apps: catalog(originsFromPage(document)),
  mount: (appId, frame, origin) => phi.bridge.mount(appId, frame, origin).unmount,
})

phi.ready.then(
  async () => {
    desktop.setStatus('Ready')
    await desktop.checkStorage()
    // First visit: open the launcher so there is something to do.
    if (desktop.windows.list().length === 0) desktop.openLauncher()
  },
  (error: unknown) => desktop.setStatus(`Phi could not start: ${phi.error() ?? String(error)}`),
)

// For the end-to-end tests and for curious people in the console.
;(window as unknown as { phi: unknown }).phi = { ...phi, desktop, rejected }
