import test from 'node:test'
import assert from 'node:assert/strict'
import { runWallRecognition } from '../../src/recognition/recognitionService.ts'

// Isolate the browser error branch. Pixel data, ownership transfer, service and detector are real.
test('worker error after transfer returns the same proposals as synchronous fallback', async () => {
  const width = 480, height = 320
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let y = 60; y <= 240; y++) {
    for (let x = 70; x <= 410; x++) {
      if (x < 78 || x > 402 || y < 68 || y > 232) pixels.fill(20, (y*width+x)*4, (y*width+x)*4+3)
    }
  }
  globalThis.Image = class { set src(_) { this.onload() } }
  globalThis.document = { createElement: () => ({ getContext: () => ({
    fillRect() {}, drawImage() {}, getImageData: () => ({ data: pixels.slice() })
  }) }) }
  globalThis.window = { setTimeout }
  const background = { imageDataUrl: '', widthPx: width, heightPx: height, sourcePage: 1 }
  const reference = await runWallRecognition(background)
  assert.equal(reference.segments.length, 4)
  globalThis.Worker = class {
    postMessage(input, transfer) {
      structuredClone(input, { transfer })
      queueMicrotask(() => this.onerror())
    }
    terminate() {}
  }
  const fallback = await runWallRecognition(background)
  assert.equal(fallback.segments.length, reference.segments.length, 'post-transfer fallback: ' + fallback.message)
  assert.deepEqual(fallback.segments, reference.segments)
})
