import { describe, expect, it } from 'vitest'
import { detectRuntime } from '../src/runtime.ts'

const inNode = detectRuntime() === 'node'

describe('detectRuntime', () => {
  it.runIf(inNode)('reports node under Node', () => {
    expect(detectRuntime()).toBe('node')
  })

  it.skipIf(inNode)('reports browser on a page', () => {
    expect(detectRuntime()).toBe('browser')
  })

  it.skipIf(inNode)(
    'reports worker inside a module Web Worker, where the core will run',
    async () => {
      const worker = new Worker(new URL('./fixtures/runtime-worker.ts', import.meta.url), {
        type: 'module',
      })
      const result = await new Promise<unknown>((resolve, reject) => {
        worker.onmessage = (event) => resolve(event.data)
        worker.onerror = (event) => reject(new Error(event.message))
      })
      worker.terminate()
      expect(result).toBe('worker')
    },
  )

  it('classifies each kind of host from its globals', () => {
    expect(detectRuntime({ window: {}, document: {} })).toBe('browser')
    expect(detectRuntime({ WorkerGlobalScope: () => {}, importScripts: () => {} })).toBe('worker')
    expect(detectRuntime({ process: { versions: { node: '26.0.0' } } })).toBe('node')
    expect(detectRuntime({ process: { versions: {} } })).toBe('unknown')
    expect(detectRuntime({})).toBe('unknown')
  })
})
