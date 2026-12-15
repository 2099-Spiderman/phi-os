import { detectRuntime, PHI_CORE_VERSION } from '@phi/core'

// Placeholder only: the shell is designed on Day 8. This proves the shell can
// import the core across the workspace and that the build works in CI.
const root = document.querySelector('#phi')
if (root) {
  root.textContent = `Phi OS core ${PHI_CORE_VERSION} running in: ${detectRuntime()}`
}
