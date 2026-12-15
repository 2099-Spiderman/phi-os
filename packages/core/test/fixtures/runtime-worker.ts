import { detectRuntime } from '../../src/runtime.ts'

// Day 2 puts the Phi Core in a Web Worker. This fixture checks the core's
// runtime detection from inside a real module worker.
postMessage(detectRuntime())
