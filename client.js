/**
 * Browser half of `@local/dsh-chat-image-zoom`.
 *
 * Two surfaces take Ctrl+wheel:
 *
 * 1. Conversation images. They render as a fixed-size `button` frame around an
 *    `img` (dsh-client-ui-attachment MessageImage), and the frame scales around
 *    the pointer so the detail under the cursor stays under the cursor while the
 *    rest of the chat stays put. Layout is untouched. Scale is bounded to
 *    100%..400% and to the visible width of the conversation viewport, because
 *    that viewport clips horizontal overflow: when the pointer anchor would push
 *    an edge out of the viewport, the anchor slides inside the feasible range
 *    instead. The same clamp keeps the top edge reachable at the start of the
 *    history. Scrolling back returns the image to 100% exactly, and Escape drops
 *    every zoomed image.
 *
 * 2. The full-screen preview opened by clicking an image (ImageLightbox). The
 *    preview image is transformed around the pointer with `translate` +
 *    `scale`, up to twice its natural resolution, and the enlarged image can be
 *    dragged with the primary button; both zoom and drag clamp so the image
 *    never leaves the stage with an unreachable part. The wheel works over the
 *    preview image only — the close button and the mask keep the host behavior
 *    (a click on the mask still closes the preview).
 *
 * Both wheel listeners run in the capture phase on `window`, before the host
 * handles the event, and call preventDefault only when the gesture belongs to
 * an image; plain wheel, other modifiers and every other surface are untouched.
 * Composer attachments are excluded explicitly (`[data-composer-seat]` lives
 * inside the conversation scroller) and the sidebar document preview keeps its
 * own Ctrl+wheel zoom.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-chat-image-zoom',
  factory() {
    const SCROLL_SELECTOR = '[data-conversation-scroll]'
    const COMPOSER_SELECTOR = '[data-composer-seat]'
    const PREVIEW_SELECTOR = '[role="dialog"][aria-modal="true"]'
    const FRAME_ATTRIBUTE = 'data-dsh-image-zoom'
    const PREVIEW_ATTRIBUTE = 'data-dsh-image-zoom-preview'
    const DRAG_ATTRIBUTE = 'data-dsh-image-zoom-dragging'
    const SCALE_VARIABLE = '--dsh-image-zoom-scale'
    const ORIGIN_X_VARIABLE = '--dsh-image-zoom-x'
    const ORIGIN_Y_VARIABLE = '--dsh-image-zoom-y'
    const PREVIEW_SCALE_VARIABLE = '--dsh-preview-zoom-scale'
    const PREVIEW_X_VARIABLE = '--dsh-preview-zoom-x'
    const PREVIEW_Y_VARIABLE = '--dsh-preview-zoom-y'
    const STYLE_ID = '@local/dsh-chat-image-zoom/frame.css'
    const MIN_SCALE = 1
    const MAX_SCALE = 4
    const PREVIEW_MAX_SCALE = 8
    /** Exponential step: the 60 px delta cap is about one 1.16x notch. */
    const WHEEL_RESPONSE = 0.0025
    const MAX_WHEEL_DELTA = 60
    const LINE_HEIGHT_PX = 16
    /** Scales closer than this to 100% count as 100%; also guards divisions by growth. */
    const FLAT_SCALE = 1e-6
    const LOG_PREFIX = '[dsh-chat-image-zoom]'
    const CSS = [
      `[${FRAME_ATTRIBUTE}] {`,
      '  position: relative;',
      '  z-index: 3;',
      `  transform-origin: var(${ORIGIN_X_VARIABLE}, 50%) var(${ORIGIN_Y_VARIABLE}, 50%);`,
      `  transform: scale(var(${SCALE_VARIABLE}, ${MIN_SCALE}));`,
      '}',
      `[${PREVIEW_ATTRIBUTE}] {`,
      '  transform-origin: 0 0;',
      `  transform: translate(var(${PREVIEW_X_VARIABLE}, 0px), var(${PREVIEW_Y_VARIABLE}, 0px)) scale(var(${PREVIEW_SCALE_VARIABLE}, 1));`,
      '  cursor: grab;',
      '  touch-action: none;',
      '  user-select: none;',
      '  -webkit-user-drag: none;',
      '}',
      `[${PREVIEW_ATTRIBUTE}][${DRAG_ATTRIBUTE}] {`,
      '  cursor: grabbing;',
      '}',
    ].join('\n')

    /** Scale and `transform-origin` percentages of every zoomed chat frame. */
    const zooms = new WeakMap()
    /** Scale and translation of every zoomed preview image (`transform-origin: 0 0`). */
    const previews = new WeakMap()

    /**
     * Whether a value is a DOM element that can be searched with `closest`.
     * @param {unknown} node - the value to test.
     * @returns {boolean} true for an element node.
     */
    function isElement(node) {
      return node !== null && typeof node === 'object' && node.nodeType === 1 && typeof node.closest === 'function'
    }

    /**
     * Resolve the zoomable target under the pointer.
     * @param {EventTarget | null} target - the wheel or drag event target.
     * @returns {{ kind: 'chat' | 'preview', element: HTMLElement } | null} the target.
     */
    function zoomTargetOf(target) {
      if (!isElement(target)) return null
      const image = target.closest('img')
      if (image === null || image === undefined) {
        const frame = overlayFrameOf(target)
        return frame === null ? null : { kind: 'chat', element: frame }
      }
      if (image.closest(PREVIEW_SELECTOR) !== null) return { kind: 'preview', element: image }
      const frame = imageFrameOf(image)
      return frame === null ? null : { kind: 'chat', element: frame }
    }

    /**
     * Frame that owns one conversation image: its host `button`, or the bare image.
     * @param {HTMLElement} image - the image under the pointer.
     * @returns {HTMLElement | null} the zoomable frame.
     */
    function imageFrameOf(image) {
      if (isExcluded(image)) return null
      const frame = image.closest('button')
      return frame === null || frame === undefined ? image : frame
    }

    /**
     * Frame under the pointer when an overlay, not the image itself, received the
     * wheel; a host overlay must not hide the gesture.
     * @param {HTMLElement} target - the event target.
     * @returns {HTMLElement | null} the frame button around an image.
     */
    function overlayFrameOf(target) {
      const frame = target.closest('button')
      if (frame === null || frame === undefined || typeof frame.querySelector !== 'function') return null
      if (frame.querySelector('img') === null) return null
      return isExcluded(frame) ? null : frame
    }

    /**
     * Whether an element is a composer attachment or lies outside the chat history.
     * The composer seat lives inside the conversation scroller, so it is excluded
     * explicitly; those thumbnails are not history images.
     * @param {HTMLElement} element - the element to test.
     * @returns {boolean} true when the gesture must ignore it.
     */
    function isExcluded(element) {
      if (element.closest(COMPOSER_SELECTOR) !== null) return true
      return element.closest(SCROLL_SELECTOR) === null
    }

    /**
     * The element whose box bounds the preview image: the lightbox stage around
     * it, or the dialog when the image sits directly in the backdrop.
     * @param {HTMLElement} image - the preview image.
     * @returns {HTMLElement | null} the stage, or null outside a preview.
     */
    function stageOf(image) {
      const dialog = image.closest(PREVIEW_SELECTOR)
      if (dialog === null || dialog === undefined) return null
      const parent = image.parentElement
      if (parent === null || parent === undefined || typeof parent.getBoundingClientRect !== 'function') return dialog
      return parent
    }

    /**
     * Clamp a scale to the supported range; a value that lands on 100% within
     * rounding noise snaps to exactly MIN_SCALE so a reverse notch clears the zoom.
     * @param {number} scale - the requested scale.
     * @param {number} maximum - the largest scale allowed on this surface.
     * @returns {number} a scale inside MIN_SCALE..maximum.
     */
    function clampScale(scale, maximum = MAX_SCALE) {
      if (!Number.isFinite(scale)) return MIN_SCALE
      const bounded = Math.min(maximum, Math.max(MIN_SCALE, scale))
      return Math.abs(bounded - MIN_SCALE) < FLAT_SCALE ? MIN_SCALE : bounded
    }

    /**
     * Convert one wheel event to a bounded delta in pixels.
     * @param {WheelEvent} event - the wheel event.
     * @param {number} pageHeight - the surface height, used for page mode.
     * @returns {number} the delta in pixels, bounded to ±MAX_WHEEL_DELTA.
     */
    function wheelDelta(event, pageHeight) {
      const raw = typeof event.deltaY === 'number' && Number.isFinite(event.deltaY) ? event.deltaY : 0
      const unit = event.deltaMode === 1 ? LINE_HEIGHT_PX : event.deltaMode === 2 ? Math.max(1, pageHeight) : 1
      return Math.max(-MAX_WHEEL_DELTA, Math.min(MAX_WHEEL_DELTA, raw * unit))
    }

    /**
     * Scale after one wheel notch; exponential so a notch feels equal at every size.
     * @param {number} current - the scale before the notch.
     * @param {number} delta - the pixel delta from `wheelDelta` (negative zooms in).
     * @param {number} maximum - the largest scale allowed on this surface.
     * @returns {number} the next scale inside MIN_SCALE..maximum.
     */
    function nextScale(current, delta, maximum = MAX_SCALE) {
      return clampScale(current * Math.exp(-delta * WHEEL_RESPONSE), maximum)
    }

    /**
     * Zoom state of one chat frame; untouched frames sit at 100% around their centre.
     * @param {HTMLElement} frame - the image frame.
     * @returns {{ scale: number, x: number, y: number }} scale and origin percentages.
     */
    function stateOf(frame) {
      const state = zooms.get(frame)
      return state === undefined ? { scale: MIN_SCALE, x: 50, y: 50 } : state
    }

    /**
     * Zoom state of one preview image; untouched images sit at fit size, untranslated.
     * @param {HTMLElement} image - the preview image.
     * @returns {{ scale: number, tx: number, ty: number }} scale and translation in px.
     */
    function previewStateOf(image) {
      const state = previews.get(image)
      return state === undefined ? { scale: MIN_SCALE, tx: 0, ty: 0 } : state
    }

    /**
     * Clamp a translation so a painted image stays inside its stage: it is kept
     * whole while it fits, and covers the stage once it is larger.
     * @param {number} translate - the wanted translation on one axis.
     * @param {number} layoutStart - the untranslated box start on that axis.
     * @param {number} paintedSize - the painted size on that axis.
     * @param {number} viewStart - the stage start on that axis.
     * @param {number} viewEnd - the stage end on that axis.
     * @returns {number} the clamped translation.
     */
    function clampTranslation(translate, layoutStart, paintedSize, viewStart, viewEnd) {
      const first = Math.min(viewStart, viewEnd - paintedSize) - layoutStart
      const last = Math.max(viewStart, viewEnd - paintedSize) - layoutStart
      return Math.min(last, Math.max(first, translate))
    }

    /**
     * Largest preview scale: twice the image's native resolution, never below
     * 2x and never above PREVIEW_MAX_SCALE.
     * @param {HTMLElement} image - the preview image.
     * @param {number} layoutWidth - its layout width in CSS px.
     * @returns {number} the maximum scale.
     */
    function previewMaximum(image, layoutWidth) {
      const natural = typeof image.naturalWidth === 'number' && image.naturalWidth > 0 ? image.naturalWidth : layoutWidth
      const ratio = layoutWidth > 0 ? natural / layoutWidth : 1
      return Math.min(PREVIEW_MAX_SCALE, Math.max(2, ratio * 2))
    }

    /**
     * Plan one chat-frame gesture: the reachable scale and the anchor that keeps
     * the frame inside the conversation viewport.
     *
     * The frame keeps its layout box and is only painted larger, so the painted
     * left is `left - originX * (scale - 1)`. Growth is capped by the visible width
     * and the anchor is slid into the range that keeps both horizontal edges inside
     * the viewport; the top edge is held to the start of the scrollable content,
     * because overflow above it cannot be scrolled to. Shrinking has no bounds.
     * @param {HTMLElement} frame - the frame to scale.
     * @param {HTMLElement} scroll - the conversation scroller clipping it.
     * @param {{ scale: number, x: number, y: number }} from - the current state.
     * @param {number} requested - the scale this notch asks for.
     * @param {number} clientX - the pointer position.
     * @param {number} clientY - the pointer position.
     * @returns {{ scale: number, origin: { x: number, y: number } }} the gesture.
     */
    function planZoom(frame, scroll, from, requested, clientX, clientY) {
      const painted = frame.getBoundingClientRect()
      const view = scroll.getBoundingClientRect()
      const scaleNow = Math.max(from.scale, FLAT_SCALE)
      const width = frame.offsetWidth > 0 ? frame.offsetWidth : painted.width / scaleNow
      const height = frame.offsetHeight > 0 ? frame.offsetHeight : painted.height / scaleNow
      if (!(width > 0) || !(height > 0) || !(view.width > 0)) {
        return { scale: clampScale(requested), origin: { x: 50, y: 50 } }
      }
      const fit = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.width / width))
      const scale = requested > from.scale
        ? Math.min(requested, Math.max(from.scale, fit))
        : clampScale(requested)
      const originX = (from.x / 100) * width
      const originY = (from.y / 100) * height
      const left = painted.left + originX * (from.scale - 1)
      const top = painted.top + originY * (from.scale - 1)
      const localX = (clientX - painted.left) / scaleNow
      const localY = (clientY - painted.top) / scaleNow
      const percentX = value => Math.min(100, Math.max(0, (value / width) * 100))
      const percentY = value => Math.min(100, Math.max(0, (value / height) * 100))
      const growth = scale - 1
      if (growth <= FLAT_SCALE) {
        return { scale, origin: { x: percentX(localX), y: percentY(localY) } }
      }
      const minX = Math.max(0, (left + width * scale - view.right) / growth)
      const maxX = Math.min(width, (left - view.left) / growth)
      const x = between(localX, minX, maxX)
      const contentTop = view.top - (typeof scroll.scrollTop === 'number' ? scroll.scrollTop : 0)
      const maxY = Math.min(height, (top - contentTop) / growth)
      const y = between(localY, 0, Math.max(0, maxY))
      return { scale, origin: { x: percentX(x), y: percentY(y) } }
    }

    /**
     * Plan one preview gesture: the scale and translation that keep the point
     * under the pointer while the painted image stays inside its stage.
     * @param {HTMLElement} image - the preview image.
     * @param {HTMLElement} stage - the lightbox stage bounding it.
     * @param {{ scale: number, tx: number, ty: number }} from - the current state.
     * @param {number} requested - the scale this notch asks for.
     * @param {number} clientX - the pointer position.
     * @param {number} clientY - the pointer position.
     * @returns {{ scale: number, tx: number, ty: number } | null} the gesture.
     */
    function planPreview(image, stage, from, requested, clientX, clientY) {
      const painted = image.getBoundingClientRect()
      const view = stage.getBoundingClientRect()
      const scaleNow = Math.max(from.scale, FLAT_SCALE)
      const width = image.offsetWidth > 0 ? image.offsetWidth : painted.width / scaleNow
      const height = image.offsetHeight > 0 ? image.offsetHeight : painted.height / scaleNow
      if (!(width > 0) || !(height > 0) || !(view.width > 0) || !(view.height > 0)) return null
      const scale = clampScale(requested, previewMaximum(image, width))
      if (scale <= MIN_SCALE) return { scale: MIN_SCALE, tx: 0, ty: 0 }
      const left = painted.left - from.tx
      const top = painted.top - from.ty
      const localX = (clientX - painted.left) / scaleNow
      const localY = (clientY - painted.top) / scaleNow
      const tx = clampTranslation(clientX - left - localX * scale, left, width * scale, view.left, view.right)
      const ty = clampTranslation(clientY - top - localY * scale, top, height * scale, view.top, view.bottom)
      return { scale, tx, ty }
    }

    /**
     * Clamp a value into a range that may be inverted by rounding.
     * @param {number} value - the value to clamp.
     * @param {number} lower - one bound.
     * @param {number} upper - the other bound.
     * @returns {number} the clamped value.
     */
    function between(value, lower, upper) {
      if (lower > upper) return upper
      return Math.min(upper, Math.max(lower, value))
    }

    /**
     * Scale one chat frame around an anchor; 100% clears the zoom instead.
     * @param {HTMLElement} frame - the frame to scale.
     * @param {number} scale - the requested scale.
     * @param {{ x: number, y: number }} origin - `transform-origin` percentages.
     */
    function setScale(frame, scale, origin) {
      const settled = clampScale(scale)
      if (settled <= MIN_SCALE) {
        clearScale(frame)
        return
      }
      zooms.set(frame, { scale: settled, x: origin.x, y: origin.y })
      frame.setAttribute(FRAME_ATTRIBUTE, '')
      frame.style.setProperty(SCALE_VARIABLE, String(settled))
      frame.style.setProperty(ORIGIN_X_VARIABLE, `${origin.x.toFixed(2)}%`)
      frame.style.setProperty(ORIGIN_Y_VARIABLE, `${origin.y.toFixed(2)}%`)
    }

    /**
     * Drop the zoom of one chat frame and restore its paint.
     * @param {HTMLElement} frame - the frame to restore.
     */
    function clearScale(frame) {
      zooms.delete(frame)
      frame.removeAttribute(FRAME_ATTRIBUTE)
      frame.style.removeProperty(SCALE_VARIABLE)
      frame.style.removeProperty(ORIGIN_X_VARIABLE)
      frame.style.removeProperty(ORIGIN_Y_VARIABLE)
    }

    /**
     * Apply one preview transform; fit size clears the zoom instead.
     * @param {HTMLElement} image - the preview image.
     * @param {number} scale - the requested scale.
     * @param {number} tx - the translation on x, in px.
     * @param {number} ty - the translation on y, in px.
     */
    function setPreview(image, scale, tx, ty) {
      const settled = clampScale(scale, previewMaximum(image, image.offsetWidth > 0 ? image.offsetWidth : 1))
      if (settled <= MIN_SCALE) {
        clearPreview(image)
        return
      }
      previews.set(image, { scale: settled, tx, ty })
      image.setAttribute(PREVIEW_ATTRIBUTE, '')
      image.style.setProperty(PREVIEW_SCALE_VARIABLE, String(settled))
      image.style.setProperty(PREVIEW_X_VARIABLE, `${tx.toFixed(2)}px`)
      image.style.setProperty(PREVIEW_Y_VARIABLE, `${ty.toFixed(2)}px`)
    }

    /**
     * Drop the zoom of one preview image and restore its paint.
     * @param {HTMLElement} image - the preview image to restore.
     */
    function clearPreview(image) {
      previews.delete(image)
      image.removeAttribute(PREVIEW_ATTRIBUTE)
      image.removeAttribute(DRAG_ATTRIBUTE)
      image.style.removeProperty(PREVIEW_SCALE_VARIABLE)
      image.style.removeProperty(PREVIEW_X_VARIABLE)
      image.style.removeProperty(PREVIEW_Y_VARIABLE)
    }

    /** Drop every zoom; images whose messages unmounted are already gone. */
    function clearAll() {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return
      for (const frame of document.querySelectorAll(`[${FRAME_ATTRIBUTE}]`)) {
        if (isElement(frame)) clearScale(frame)
      }
      for (const image of document.querySelectorAll(`[${PREVIEW_ATTRIBUTE}]`)) {
        if (isElement(image)) clearPreview(image)
      }
    }

    /**
     * Install the stylesheet, the capturing listeners and the Escape reset.
     * @param {object} ctx - Client plugin context.
     */
    function apply(ctx) {
      /** @type {{ image: HTMLElement, stage: HTMLElement, state: { scale: number, tx: number, ty: number }, startX: number, startY: number, left: number, top: number, width: number, height: number } | null} */
      let drag = null

      /** @param {WheelEvent} event - the capturing wheel. */
      const onWheel = (event) => {
        if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
        try {
          const target = zoomTargetOf(event.target)
          if (target === null) return
          if (target.kind === 'preview') {
            const stage = stageOf(target.element)
            if (stage === null) return
            const height = stage.clientHeight > 0 ? stage.clientHeight : stage.getBoundingClientRect().height
            const delta = wheelDelta(event, height)
            if (delta === 0) return
            const state = previewStateOf(target.element)
            const plan = planPreview(
              target.element, stage, state,
              state.scale * Math.exp(-delta * WHEEL_RESPONSE),
              event.clientX, event.clientY,
            )
            if (plan === null) return
            event.preventDefault()
            setPreview(target.element, plan.scale, plan.tx, plan.ty)
            return
          }
          const frame = target.element
          const scroll = frame.closest(SCROLL_SELECTOR)
          if (scroll === null) return
          const delta = wheelDelta(event, scroll.clientHeight)
          if (delta === 0) return
          const state = stateOf(frame)
          const plan = planZoom(frame, scroll, state, nextScale(state.scale, delta), event.clientX, event.clientY)
          // The wheel belongs to the image now: the page must not zoom the whole UI.
          event.preventDefault()
          setScale(frame, plan.scale, plan.origin)
        } catch (error) {
          console.warn(LOG_PREFIX, 'could not zoom the image', error)
        }
      }

      /** @param {PointerEvent} event - the capturing press. */
      const onPointerDown = (event) => {
        if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
        const target = zoomTargetOf(event.target)
        if (target === null || target.kind !== 'preview') return
        const state = previews.get(target.element)
        if (state === undefined) return
        const stage = stageOf(target.element)
        if (stage === null) return
        const painted = target.element.getBoundingClientRect()
        event.preventDefault()
        event.stopPropagation()
        drag = {
          image: target.element,
          stage,
          state,
          startX: event.clientX,
          startY: event.clientY,
          left: painted.left - state.tx,
          top: painted.top - state.ty,
          width: painted.width,
          height: painted.height,
        }
        target.element.setAttribute(DRAG_ATTRIBUTE, '')
      }

      /** @param {PointerEvent} event - the pointer move during a drag. */
      const onPointerMove = (event) => {
        if (drag === null) return
        const view = drag.stage.getBoundingClientRect()
        const tx = clampTranslation(
          drag.state.tx + (event.clientX - drag.startX), drag.left, drag.width, view.left, view.right,
        )
        const ty = clampTranslation(
          drag.state.ty + (event.clientY - drag.startY), drag.top, drag.height, view.top, view.bottom,
        )
        setPreview(drag.image, drag.state.scale, tx, ty)
      }

      /** Release one preview drag. */
      const onPointerUp = () => {
        if (drag === null) return
        drag.image.removeAttribute(DRAG_ATTRIBUTE)
        drag = null
      }

      /** Keep a zoomed preview image from starting a native file drag instead of panning. */
      const onDragStart = (event) => {
        if (drag !== null) {
          event.preventDefault()
          return
        }
        if (isElement(event.target) && event.target.closest(`[${PREVIEW_ATTRIBUTE}]`) !== null) event.preventDefault()
      }

      /** @param {KeyboardEvent} event - the capturing keydown. */
      const onKeyDown = (event) => {
        if (event.key === 'Escape') clearAll()
      }

      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = '@local/dsh-chat-image-zoom'
        style.dataset.pluginCss = STYLE_ID
        style.textContent = CSS
        document.head.appendChild(style)
        window.addEventListener('wheel', onWheel, { capture: true, passive: false })
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('pointermove', onPointerMove, true)
        window.addEventListener('pointerup', onPointerUp, true)
        window.addEventListener('pointercancel', onPointerUp, true)
        window.addEventListener('dragstart', onDragStart, true)
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
          window.removeEventListener('wheel', onWheel, { capture: true })
          window.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('pointermove', onPointerMove, true)
          window.removeEventListener('pointerup', onPointerUp, true)
          window.removeEventListener('pointercancel', onPointerUp, true)
          window.removeEventListener('dragstart', onDragStart, true)
          window.removeEventListener('keydown', onKeyDown, true)
          drag = null
          clearAll()
          style.remove()
        }
      }, 'dsh-chat-image-zoom: Ctrl+wheel image zoom')
    }

    return {
      apply,
      internals: {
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
        FRAME_ATTRIBUTE,
        PREVIEW_ATTRIBUTE,
        DRAG_ATTRIBUTE,
        SCROLL_SELECTOR,
        PREVIEW_SELECTOR,
        MIN_SCALE,
        MAX_SCALE,
        PREVIEW_MAX_SCALE,
      },
    }
  },
})
