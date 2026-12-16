import test from 'node:test'
import assert from 'node:assert/strict'

/** The client module registers itself on the page loader; capture it instead of running a page. */
let registered = null
globalThis.window = {
  __ModuleLoader__: {
    load(module) { registered = module },
  },
}

globalThis.document = { querySelector: () => null }

await import('../client.js')

assert.equal(registered?.id, '@local/dsh-chat-image-zoom')
const api = registered.factory()
const {
  zoomTargetOf,
  clampScale,
  wheelDelta,
  nextScale,
  planZoom,
  planPreview,
  previewMaximum,
  clampTranslation,
  setScale,
  clearScale,
  setPreview,
  clearPreview,
  clearAll,
  stateOf,
  previewStateOf,
  fitWorkSize,
  editedFileName,
  composeEditedPrompt,
  wrapText,
  textFont,
  appendPromptToDraft,
  EDIT_BUTTON_CLASS,
  FRAME_ATTRIBUTE,
  PREVIEW_ATTRIBUTE,
  DRAG_ATTRIBUTE,
  SCROLL_SELECTOR,
  MIN_SCALE,
  MAX_SCALE,
} = api.internals

/** A rectangle in viewport coordinates, shaped like a DOMRect. */
function rectOf({ left = 0, top = 0, width = 240, height = 135 } = {}) {
  return { left, top, width, height, right: left + width, bottom: top + height }
}

/** Recorded attributes and inline custom properties of one fake element. */
function fakeFrame(getRect, { width = 240, height = 135 } = {}) {
  const frame = {
    nodeType: 1,
    isConnected: true,
    offsetWidth: width,
    offsetHeight: height,
    attributes: new Map(),
    styles: new Map(),
    closest: () => null,
    getBoundingClientRect: () => getRect(),
    style: {
      setProperty(name, value) { frame.styles.set(name, value) },
      removeProperty(name) { frame.styles.delete(name) },
    },
    setAttribute(name, value) { frame.attributes.set(name, value) },
    removeAttribute(name) { frame.attributes.delete(name) },
  }
  return frame
}

/** A conversation image: an `img` inside the host's frame button inside the scroller. */
function fakeTree({ scrollWidth = 1000, scrollHeight = 800, scrollTop = 0, composer = false, frameRect = () => rectOf({ left: 380, top: 100 }) } = {}) {
  const scroll = {
    nodeType: 1,
    clientHeight: scrollHeight,
    scrollTop,
    getBoundingClientRect: () => rectOf({ left: 0, top: 0, width: scrollWidth, height: scrollHeight }),
  }
  const seat = { nodeType: 1, composer: true }
  const button = fakeFrame(frameRect)
  const image = {
    nodeType: 1,
    isConnected: true,
    closest(selector) {
      if (selector === 'img') return image
      if (selector === 'button') return button
      if (selector === '[data-composer-seat]') return composer ? seat : null
      if (selector === SCROLL_SELECTOR) return scroll
      return null
    },
  }
  button.closest = selector => {
    if (selector === SCROLL_SELECTOR) return scroll
    if (selector === '[data-composer-seat]') return composer ? seat : null
    if (selector === 'button') return button
    return null
  }
  button.querySelector = selector => (selector === 'img' ? image : null)
  return { scroll, button, image }
}

/** A lightbox preview: an image inside the stage of an aria-modal dialog. */
function fakePreview({
  width = 1400,
  height = 788,
  naturalWidth = 1916,
  left = 260,
  top = 146,
  view = rectOf({ left: 0, top: 0, width: 1920, height: 1080 }),
} = {}) {
  const dialog = { nodeType: 1 }
  const stage = {
    nodeType: 1,
    clientHeight: view.height,
    getBoundingClientRect: () => view,
  }
  const image = fakeFrame(() => rectOf({ left, top, width, height }), { width, height })
  image.naturalWidth = naturalWidth
  image.parentElement = stage
  image.closest = selector => {
    if (selector === 'img') return image
    if (selector === '[role="dialog"][aria-modal="true"]') return dialog
    return null
  }
  return { image, stage, view }
}

/** A scroller over a fixed viewport rectangle. */
function scrollOf(rect, scrollTop = 0) {
  return {
    nodeType: 1,
    clientHeight: rect.height,
    scrollTop,
    getBoundingClientRect: () => rect,
  }
}

/** A wheel event with the fields the module reads. */
function wheel(overrides = {}) {
  return {
    type: 'wheel',
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    deltaY: -100,
    deltaMode: 0,
    clientX: 500,
    clientY: 160,
    target: null,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    ...overrides,
  }
}

/** A pointer event with the fields the drag handlers read. */
function press(overrides = {}) {
  return {
    type: 'pointerdown',
    button: 0,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    clientX: 960,
    clientY: 540,
    target: null,
    defaultPrevented: false,
    stopped: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.stopped = true },
    ...overrides,
  }
}

/** Install the plugin against recording fakes and return its handles. */
function install(frames = [], previews = []) {
  const windowListeners = []
  const removed = []
  const styles = []
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  globalThis.window = {
    addEventListener(type, listener, options) { windowListeners.push({ type, listener, options }) },
    removeEventListener(type, listener, options) { removed.push({ type, listener, options }) },
  }
  globalThis.document = {
    createElement(tag) {
      return { tag, dataset: {}, textContent: '', removed: false, remove() { this.removed = true } }
    },
    head: {
      appendChild(node) { styles.push(node); return node },
    },
    querySelectorAll(selector) {
      if (selector === `[${FRAME_ATTRIBUTE}]`) return frames.filter(frame => frame.attributes.has(FRAME_ATTRIBUTE))
      if (selector === `[${PREVIEW_ATTRIBUTE}]`) return previews.filter(image => image.attributes.has(PREVIEW_ATTRIBUTE))
      return []
    },
  }
  let cleanup = null
  api.apply({
    effect(fn) {
      cleanup = fn()
      return () => { cleanup() }
    },
  })
  const listener = type => windowListeners.find(entry => entry.type === type)
  return {
    windowListeners,
    removed,
    styles,
    cleanup,
    wheel: event => listener('wheel').listener(event),
    key: event => listener('keydown').listener(event),
    pointerDown: event => listener('pointerdown').listener(event),
    pointerMove: event => listener('pointermove').listener(event),
    pointerUp: event => listener('pointerup').listener(event),
    wheelListener: listener('wheel'),
    keyListener: listener('keydown'),
    restore() {
      globalThis.window = previousWindow
      globalThis.document = previousDocument
    },
  }
}

test('zoomTargetOf: chat images, composer, foreign and preview images resolve correctly', () => {
  const tree = fakeTree()
  assert.deepEqual(zoomTargetOf(tree.image), { kind: 'chat', element: tree.button })
  assert.deepEqual(zoomTargetOf(tree.button), { kind: 'chat', element: tree.button })
  assert.equal(zoomTargetOf(null), null)
  assert.equal(zoomTargetOf({ nodeType: 3 }), null)
  assert.equal(zoomTargetOf(fakeTree({ composer: true }).image), null)

  const preview = fakePreview()
  assert.deepEqual(zoomTargetOf(preview.image), { kind: 'preview', element: preview.image })

  const outside = {
    nodeType: 1,
    closest(selector) {
      return selector === 'img' ? outside : null
    },
  }
  assert.equal(zoomTargetOf(outside), null)

  const scroller = { nodeType: 1 }
  const loose = {
    nodeType: 1,
    closest(selector) {
      if (selector === 'img') return loose
      if (selector === 'button' || selector === '[data-composer-seat]' || selector === '[role="dialog"][aria-modal="true"]') return null
      return scroller
    },
  }
  assert.deepEqual(zoomTargetOf(loose), { kind: 'chat', element: loose })
})

test('clampScale: keeps the scale inside 100%..maximum', () => {
  assert.equal(clampScale(1.7), 1.7)
  assert.equal(clampScale(0.2), MIN_SCALE)
  assert.equal(clampScale(9), MAX_SCALE)
  assert.equal(clampScale(9, 6), 6)
  assert.equal(clampScale(Number.NaN), MIN_SCALE)
  assert.equal(clampScale(1 + 1e-12), MIN_SCALE)
})

test('wheelDelta: normalizes line and page modes and bounds the notch', () => {
  assert.equal(wheelDelta({ deltaY: -100, deltaMode: 0 }, 800), -60)
  assert.equal(wheelDelta({ deltaY: 100, deltaMode: 0 }, 800), 60)
  assert.equal(wheelDelta({ deltaY: -2, deltaMode: 1 }, 800), -32)
  assert.equal(wheelDelta({ deltaY: -1, deltaMode: 2 }, 700), -60)
  assert.equal(wheelDelta({ deltaY: 0, deltaMode: 0 }, 800), 0)
  assert.equal(wheelDelta({ deltaMode: 0 }, 800), 0)
})

test('nextScale: exponential notches stay symmetric and bounded', () => {
  const up = nextScale(1, -60)
  assert.ok(Math.abs(up - 1.1618) < 0.001)
  assert.equal(nextScale(up, 60), MIN_SCALE)
  assert.equal(nextScale(3.9, -60), MAX_SCALE)
  assert.equal(nextScale(1, 60), MIN_SCALE)
  assert.equal(nextScale(2, -60, 8), 2 * Math.exp(0.15))
})

test('planZoom: a centred image keeps the pointer anchor and reaches the cap', () => {
  const frame = fakeFrame(() => rectOf({ left: 380, top: 100 }))
  const scroll = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }))
  const plan = planZoom(frame, scroll, { scale: 1, x: 50, y: 50 }, 2, 500, 167.5)
  assert.equal(plan.scale, 2)
  assert.ok(Math.abs(plan.origin.x - 50) < 1e-9)
  assert.ok(Math.abs(plan.origin.y - 50) < 1e-9)
})

test('planZoom: an image at the left edge fills the visible width instead of stopping at 1.2x', () => {
  const frame = fakeFrame(() => rectOf({ left: 124, top: 100 }))
  const scroll = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }))
  const plan = planZoom(frame, scroll, { scale: 1, x: 50, y: 50 }, 4, 244, 160)
  assert.equal(plan.scale, 4)
  assert.ok(Math.abs(plan.origin.x - 17.22) < 0.01)
  assert.ok(Math.abs(plan.origin.y - 24.69) < 0.01)
  const paintedLeft = 124 - (plan.origin.x / 100) * 240 * 3
  assert.ok(paintedLeft >= -1e-6)
  assert.ok(paintedLeft + 240 * 4 <= 1000 + 1e-6)
})

test('planZoom: an image wider than the viewport is capped by the visible width', () => {
  const frame = fakeFrame(() => rectOf({ left: 200, top: 100, width: 600, height: 300 }), { width: 600, height: 300 })
  const scroll = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }))
  const plan = planZoom(frame, scroll, { scale: 1, x: 50, y: 50 }, 2, 500, 200)
  assert.ok(Math.abs(plan.scale - 1000 / 600) < 1e-9)
  assert.ok(Math.abs(plan.origin.x - 50) < 1e-9)
})

test('planZoom: the top edge stays reachable at the start of the history and grows upward when scrolled', () => {
  const frame = fakeFrame(() => rectOf({ left: 380, top: 100 }))
  const atStart = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }), 0)
  const clamped = planZoom(frame, atStart, { scale: 1, x: 50, y: 50 }, 3, 500, 200)
  assert.equal(clamped.scale, 3)
  assert.ok(Math.abs(clamped.origin.y - (50 / 135) * 100) < 1e-9)

  const scrolled = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }), 300)
  const free = planZoom(frame, scrolled, { scale: 1, x: 50, y: 50 }, 3, 500, 200)
  assert.ok(Math.abs(free.origin.y - (100 / 135) * 100) < 1e-9)
})

test('planZoom: shrinking follows the pointer and returns exact 100%', () => {
  const painted = rectOf({ left: 260, top: 32.5, width: 480, height: 270 })
  const frame = fakeFrame(() => painted)
  const scroll = scrollOf(rectOf({ left: 0, top: 0, width: 1000, height: 800 }))
  const plan = planZoom(frame, scroll, { scale: 2, x: 50, y: 50 }, 1.5, 500, 167.5)
  assert.equal(plan.scale, 1.5)
  assert.ok(Math.abs(plan.origin.x - 50) < 1e-9)
  assert.ok(Math.abs(plan.origin.y - 50) < 1e-9)

  const cleared = planZoom(frame, scroll, { scale: 1.5, x: 50, y: 50 }, 1, 500, 167.5)
  assert.equal(cleared.scale, 1)
})

test('previewMaximum: twice the native resolution, clamped to 2x..8x', () => {
  const image = fakePreview({ width: 1400, height: 788, naturalWidth: 1916 }).image
  assert.ok(Math.abs(previewMaximum(image, 1400) - (1916 / 1400) * 2) < 1e-9)
  assert.equal(previewMaximum({ naturalWidth: 300 }, 300), 2)
  assert.equal(previewMaximum({ naturalWidth: 0 }, 100), 2)
  assert.equal(previewMaximum({ naturalWidth: 100000 }, 100), 8)
})

test('clampTranslation: keeps a fitting image inside and a larger one covering the stage', () => {
  assert.equal(clampTranslation(500, 100, 800, 0, 1000), 100)
  assert.equal(clampTranslation(-50, 100, 800, 0, 1000), -50)
  assert.equal(clampTranslation(200, 100, 1600, 0, 1000), -100)
  assert.equal(clampTranslation(-900, 100, 1600, 0, 1000), -700)
})

test('planPreview: the point under the pointer stays put and the image stays inside the stage', () => {
  const preview = fakePreview()
  const plan = planPreview(preview.image, preview.stage, { scale: 1, tx: 0, ty: 0 }, 2, 960, 540)
  assert.equal(plan.scale, 2)
  assert.ok(Math.abs(plan.tx - -700) < 1e-9)
  assert.ok(Math.abs(plan.ty - -394) < 1e-9)
  assert.ok(260 + plan.tx <= 0 + 1e-9)
  assert.ok(260 + plan.tx + 1400 * 2 >= 1920 - 1e-9)

  const back = planPreview(preview.image, preview.stage, plan, 1, 960, 540)
  assert.deepEqual(back, { scale: 1, tx: 0, ty: 0 })
})

test('setPreview and clearPreview: mirror the transform in attributes and custom properties', () => {
  const preview = fakePreview()
  setPreview(preview.image, 2, 10, -20)
  assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), true)
  assert.equal(preview.image.styles.get('--dsh-preview-zoom-scale'), '2')
  assert.equal(preview.image.styles.get('--dsh-preview-zoom-x'), '10.00px')
  assert.equal(preview.image.styles.get('--dsh-preview-zoom-y'), '-20.00px')
  assert.deepEqual(previewStateOf(preview.image), { scale: 2, tx: 10, ty: -20 })

  setPreview(preview.image, 1, 0, 0)
  assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), false)
  assert.equal(preview.image.styles.size, 0)
  assert.deepEqual(previewStateOf(preview.image), { scale: 1, tx: 0, ty: 0 })

  setPreview(preview.image, 2, 0, 0)
  preview.image.setAttribute(DRAG_ATTRIBUTE, '')
  clearPreview(preview.image)
  assert.equal(preview.image.attributes.size, 0)
})

test('wheel: Ctrl+wheel in the preview zooms around the pointer and a reverse notch restores fit', () => {
  const preview = fakePreview()
  const page = install([], [preview.image])
  try {
    const zoomIn = wheel({ target: preview.image, clientX: 960, clientY: 540 })
    page.wheel(zoomIn)
    assert.equal(zoomIn.defaultPrevented, true)
    assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), true)
    assert.ok(Math.abs(Number.parseFloat(preview.image.styles.get('--dsh-preview-zoom-scale')) - 1.1618) < 0.001)
    assert.ok(preview.image.styles.get('--dsh-preview-zoom-x').endsWith('px'))

    const zoomOut = wheel({ target: preview.image, deltaY: 100, clientX: 960, clientY: 540 })
    page.wheel(zoomOut)
    assert.equal(zoomOut.defaultPrevented, true)
    assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), false)
    assert.equal(preview.image.styles.size, 0)
  } finally {
    page.restore()
  }
})

test('pointer: a zoomed preview pans with the primary button and clamps to the stage', () => {
  const preview = fakePreview()
  const page = install([], [preview.image])
  try {
    setPreview(preview.image, 2, 0, 0)
    const down = press({ target: preview.image })
    page.pointerDown(down)
    assert.equal(down.defaultPrevented, true)
    assert.equal(down.stopped, true)
    assert.equal(preview.image.attributes.has(DRAG_ATTRIBUTE), true)

    page.pointerMove(press({ target: preview.image, clientX: 960 + 50, clientY: 540 - 30 }))
    assert.equal(previewStateOf(preview.image).tx, 50)
    assert.equal(previewStateOf(preview.image).ty, -30)

    page.pointerMove(press({ target: preview.image, clientX: 960 + 5000, clientY: 540 }))
    assert.equal(previewStateOf(preview.image).tx, 260)
    assert.equal(previewStateOf(preview.image).ty, 0)

    page.pointerUp(press({ target: preview.image }))
    assert.equal(preview.image.attributes.has(DRAG_ATTRIBUTE), false)
  } finally {
    page.restore()
  }
})

test('pointer: an unzoomed preview and the close button keep the host behavior', () => {
  const preview = fakePreview()
  const page = install([], [preview.image])
  try {
    const unzoomed = press({ target: preview.image })
    page.pointerDown(unzoomed)
    assert.equal(unzoomed.defaultPrevented, false)

    setPreview(preview.image, 2, 0, 0)
    const close = {
      nodeType: 1,
      closest: () => null,
    }
    const button = press({ target: close })
    page.pointerDown(button)
    assert.equal(button.defaultPrevented, false)
  } finally {
    page.restore()
  }
})

test('wheel: plain wheel, other modifiers and foreign images keep their native behavior', () => {
  const { button, image } = fakeTree()
  const page = install([button])
  try {
    for (const overrides of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const event = wheel({ ...overrides, target: image })
      page.wheel(event)
      assert.equal(event.defaultPrevented, false)
    }
    const outside = {
      nodeType: 1,
      closest(selector) {
        return selector === 'img' ? outside : null
      },
    }
    const event = wheel({ target: outside })
    page.wheel(event)
    assert.equal(event.defaultPrevented, false)

    assert.equal(page.styles.length, 1)
    assert.equal(page.styles[0].dataset.pluginCss, '@local/dsh-chat-image-zoom/frame.css')
    assert.equal(page.styles[0].textContent.includes(`[${FRAME_ATTRIBUTE}]`), true)
    assert.equal(page.styles[0].textContent.includes(`[${PREVIEW_ATTRIBUTE}]`), true)
  } finally {
    page.restore()
  }
})

test('wheel: Ctrl+wheel in the chat zooms around the pointer and one reverse notch returns to 100%', () => {
  const { button, image } = fakeTree()
  const page = install([button])
  try {
    const zoomIn = wheel({ target: image })
    page.wheel(zoomIn)
    assert.equal(zoomIn.defaultPrevented, true)
    assert.equal(button.attributes.has(FRAME_ATTRIBUTE), true)
    assert.ok(Math.abs(Number.parseFloat(button.styles.get('--dsh-image-zoom-scale')) - 1.1618) < 0.001)
    assert.equal(button.styles.get('--dsh-image-zoom-x'), '50.00%')
    assert.ok(button.styles.get('--dsh-image-zoom-y').startsWith('44.4'))

    const zoomOut = wheel({ target: image, deltaY: 100 })
    page.wheel(zoomOut)
    assert.equal(zoomOut.defaultPrevented, true)
    assert.equal(button.attributes.has(FRAME_ATTRIBUTE), false)
    assert.equal(button.styles.size, 0)
  } finally {
    page.restore()
  }
})

test('apply: installs capture listeners and Escape resets chat and preview zooms', () => {
  const { button, image } = fakeTree()
  const preview = fakePreview()
  const page = install([button], [preview.image])
  try {
    assert.equal(page.wheelListener.options.capture, true)
    assert.equal(page.wheelListener.options.passive, false)
    assert.equal(page.keyListener.options, true)

    page.wheel(wheel({ target: image }))
    page.wheel(wheel({ target: preview.image, clientX: 960, clientY: 540 }))
    assert.equal(button.attributes.has(FRAME_ATTRIBUTE), true)
    assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), true)

    page.key({ key: 'Escape' })
    assert.equal(button.attributes.has(FRAME_ATTRIBUTE), false)
    assert.equal(button.styles.size, 0)
    assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), false)
    assert.equal(preview.image.styles.size, 0)
  } finally {
    page.restore()
  }
})

test('cleanup: removes the listeners, the stylesheet and every zoom', () => {
  const { button, image } = fakeTree()
  const preview = fakePreview()
  const page = install([button], [preview.image])
  try {
    page.wheel(wheel({ target: image }))
    page.wheel(wheel({ target: preview.image, clientX: 960, clientY: 540 }))

    page.cleanup()

    for (const type of ['wheel', 'keydown', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragstart']) {
      assert.equal(page.removed.some(entry => entry.type === type), true, `missing cleanup of ${type}`)
    }
    assert.equal(page.styles[0].removed, true)
    assert.equal(button.attributes.has(FRAME_ATTRIBUTE), false)
    assert.equal(preview.image.attributes.has(PREVIEW_ATTRIBUTE), false)
  } finally {
    page.restore()
  }
})

test('clearAll: drops a zoom that is still mounted', () => {
  const previousDocument = globalThis.document
  const mounted = fakeFrame(() => rectOf())
  globalThis.document = {
    querySelectorAll: selector => (selector === `[${FRAME_ATTRIBUTE}]` && mounted.attributes.has(FRAME_ATTRIBUTE) ? [mounted] : []),
  }
  try {
    setScale(mounted, 2, { x: 10, y: 10 })
    clearAll()
    assert.equal(mounted.attributes.size, 0)
    clearScale(mounted)
    assert.equal(mounted.styles.size, 0)
  } finally {
    globalThis.document = previousDocument
  }
})

test('editor helpers: working size, exported name and outgoing prompt', () => {
  assert.deepEqual(fitWorkSize(1916, 1080), { width: 1916, height: 1080 })
  assert.deepEqual(fitWorkSize(8000, 4000), { width: 4096, height: 2048 })
  assert.deepEqual(fitWorkSize(10, 4000), { width: 10, height: 4000 })
  assert.deepEqual(fitWorkSize(5000, 5000), { width: 3464, height: 3464 })

  assert.equal(editedFileName('graph.png'), 'graph-edit.png')
  assert.equal(editedFileName('graph'), 'graph-edit.png')
  assert.equal(editedFileName(''), 'image-edit.png')
  assert.equal(editedFileName(undefined), 'image-edit.png')
  assert.equal(editedFileName('my.plot.v2.jpeg'), 'my.plot.v2-edit.png')

  assert.equal(composeEditedPrompt('', 'Make it blue'), 'Make it blue')
  assert.equal(composeEditedPrompt('Already here', 'Make it blue'), 'Already here\n\nMake it blue')
  assert.equal(composeEditedPrompt('  Already here  ', '  Make it blue  '), 'Already here\n\nMake it blue')
  assert.equal(composeEditedPrompt('Already here', ''), 'Already here')
  assert.equal(composeEditedPrompt(undefined, undefined), '')
})

test('wrapText: wraps notes to the canvas width and hard-splits long words', () => {
  const ctx = { font: '', measureText: text => ({ width: [...text].length * 10 }) }
  assert.deepEqual(wrapText(ctx, 'alpha beta gamma delta', 20, 100), ['alpha beta', 'gamma', 'delta'])
  assert.deepEqual(wrapText(ctx, 'abcdefghij', 20, 30), ['abc', 'def', 'ghi', 'j'])
  assert.deepEqual(wrapText(ctx, 'short', 20, 1000), ['short'])
  assert.equal(textFont(20).startsWith('600 20px'), true)
})

test('apply: registers the editor dock and its dictionaries', () => {
  const hadLine = []
  const registered = []
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
  }
  globalThis.document = {
    createElement() {
      return { dataset: {}, textContent: '', remove() {} }
    },
    head: { appendChild() {} },
    querySelectorAll: () => [],
  }
  try {
    api.apply({
      effect(fn) {
        fn()
        return () => {}
      },
      slots: {
        inject(key, callback) {
          hadLine.push(key)
          return callback()
        },
        register(options, component) {
          registered.push({ options, component })
          return () => {}
        },
      },
      locale: {
        register() { return () => {} },
        bind() { return key => key },
      },
    })
    assert.deepEqual(hadLine, ['conversation.input.right'])
    assert.equal(registered.length, 1)
    assert.equal(registered[0].options.name, 'conversation.input.right')
    assert.equal(registered[0].options.id, 'dsh-chat-image-zoom-edit')
    assert.equal(typeof registered[0].component, 'function')
    assert.equal(EDIT_BUTTON_CLASS, 'dsz-edit-btn')
  } finally {
    globalThis.window = previousWindow
    globalThis.document = previousDocument
  }
})

test('appendPromptToDraft: appends through the host rich draft API and preserves chips', () => {
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const calls = []
  const binding = { sessionId: 's1' }
  const conversation = {
    input: {
      requestDraftInitialization(target, options) {
        calls.push({ target, options })
        return 'applied'
      },
    },
  }
  const sessions = {
    binding(id) { return id === 's1' ? binding : undefined },
    scope(id) { return id === 's1' ? { get: name => (name === 'conversation' ? conversation : undefined) } : undefined },
  }
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.document = {
    createElement() { return { dataset: {}, textContent: '', remove() {} } },
    head: { appendChild() {} },
    querySelectorAll: () => [],
  }
  try {
    api.apply({
      effect(fn) { fn(); return () => {} },
      get(name) {
        if (name === 'sessions') return sessions
        if (name === 'conversation') return conversation
        return undefined
      },
      slots: {
        inject(key, callback) { return callback() },
        register() { return () => {} },
      },
      locale: {
        register() { return () => {} },
        bind() { return key => key },
      },
    })
    assert.equal(appendPromptToDraft('s1', 'Make it blue'), 'applied')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].target, binding)
    assert.deepEqual(calls[0].options, { prompt: 'Make it blue', whenDraftExists: 'append' })
    assert.equal(appendPromptToDraft('s1', ''), 'applied')
    assert.equal(calls.length, 1)
    assert.equal(appendPromptToDraft('missing', 'x'), 'fallback')
  } finally {
    globalThis.window = previousWindow
    globalThis.document = previousDocument
  }
})
