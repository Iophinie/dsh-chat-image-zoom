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
 *
 * Chat images also get a hover `Edit` button (a portal overlay, the host image
 * markup stays untouched) that opens a full-screen annotation editor: a brush
 * with color and marker size, text placed on the image, undo/clear, and a
 * prompt for the change. Sending flattens the image with its annotations and
 * hands them to the real composer (the same draft/attachment path the host uses
 * for a typed message with a picture), so the message reaches the conversation
 * through the ordinary submission flow and the agent sees the marked image.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-chat-image-zoom',
  factory(require) {
    const React = typeof require === 'function' ? require('react') : null
    const h = React === null ? null : React.createElement
    const createPortal = typeof require === 'function' ? require('react-dom').createPortal : null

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
    const NS = 'dsh-chat-image-zoom'
    const EDIT_BUTTON_CLASS = 'dsz-edit-btn'
    const EDIT_MAX_EDGE = 4096
    const EDIT_MAX_AREA = 12000000
    const COLORS = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00c7be', '#007aff', '#af52de', '#ffffff', '#111111']
    const DEFAULT_COLOR = '#ff3b30'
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
    const EDITOR_CSS = `
.${EDIT_BUTTON_CLASS} {
  position: fixed;
  z-index: 1200;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px 0 10px;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-tooltip-bg, #2b2b2b);
  color: var(--dsw-alias-tooltip-label, #ffffff);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: var(--dsw-elevation-panel, 0 6px 20px rgba(0, 0, 0, 0.35));
}
.${EDIT_BUTTON_CLASS}:hover { filter: brightness(1.08); }
.${EDIT_BUTTON_CLASS} svg { display: block; flex: none; }
.dsz-editor-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.6));
}
.dsz-editor-panel {
  display: flex;
  flex-direction: column;
  width: min(1180px, 100%);
  height: min(94vh, 940px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-panel, 16px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-prominent, 0 24px 64px rgba(0, 0, 0, 0.45));
}
.dsz-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dsz-editor-title { font-size: 15px; font-weight: 600; line-height: 22px; }
.dsz-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dsz-icon-btn:hover:not(:disabled),
.dsz-tool:hover:not(:disabled),
.dsz-cancel:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
}
.dsz-icon-btn:disabled,
.dsz-tool:disabled,
.dsz-cancel:disabled { opacity: 0.45; cursor: default; }
.dsz-editor-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 16px;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}
.dsz-editor-message { color: var(--dsw-alias-label-secondary); font-size: 14px; }
.dsz-editor-message.dsz-editor-error { color: var(--dsw-alias-state-error-primary); }
.dsz-canvas-wrap {
  position: relative;
  flex: none;
  line-height: 0;
  border-radius: 10px;
  overflow: hidden;
  box-shadow: var(--dsw-elevation-panel, 0 8px 24px rgba(0, 0, 0, 0.35));
}
.dsz-canvas {
  display: block;
  touch-action: none;
  user-select: none;
  -webkit-user-drag: none;
  background: var(--dsw-alias-bg-layer-1);
}
.dsz-text-entry {
  position: absolute;
  min-width: 140px;
  max-width: 65%;
  margin: 0;
  padding: 2px 6px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.75);
  font-family: inherit;
  font-weight: 600;
  line-height: 1.2;
  outline: none;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
.dsz-text-entry::placeholder { color: rgba(255, 255, 255, 0.55); font-weight: 400; }
.dsz-editor-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.dsz-tool {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}
.dsz-tool-active {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
}
.dsz-tool:focus-visible,
.dsz-icon-btn:focus-visible,
.dsz-send:focus-visible,
.dsz-cancel:focus-visible,
.${EDIT_BUTTON_CLASS}:focus-visible,
.dsz-swatch:focus-visible,
.dsz-color-input:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dsz-tools-sep { width: 1px; height: 20px; background: var(--dsw-alias-border-l2); }
.dsz-tools-spacer { flex: 1 1 auto; }
.dsz-colors { display: inline-flex; align-items: center; gap: 6px; }
.dsz-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  cursor: pointer;
}
.dsz-swatch:disabled { opacity: 0.45; cursor: default; }
.dsz-swatch-active {
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-layer-2), 0 0 0 4px var(--dsw-alias-label-primary);
}
.dsz-custom-color { display: inline-flex; }
.dsz-color-input {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}
.dsz-size {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.dsz-size input[type='range'] {
  width: 110px;
  accent-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
}
.dsz-size-dot { display: inline-block; flex: none; border-radius: 50%; }
.dsz-editor-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 18px;
}
.dsz-editor-confirm > span { flex: 1 1 220px; }
.dsz-confirm-leave { color: var(--dsw-alias-state-error-primary); }
.dsz-editor-hint {
  padding: 0 16px 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsz-editor-failure {
  padding: 0 16px 6px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 18px;
}
.dsz-compose {
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 10px 16px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.dsz-prompt {
  flex: 1 1 auto;
  min-height: 44px;
  max-height: 160px;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.45;
}
.dsz-prompt::placeholder { color: var(--dsw-alias-label-secondary); }
.dsz-prompt:focus { outline: none; border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); }
.dsz-compose-actions {
  display: flex;
  flex: none;
  flex-direction: column;
  justify-content: flex-end;
  gap: 8px;
}
.dsz-send {
  height: 38px;
  padding: 0 18px;
  border: 0;
  border-radius: 12px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-on-color, #ffffff);
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.dsz-send:hover:not(:disabled) { filter: brightness(1.06); }
.dsz-send:disabled { opacity: 0.5; cursor: default; }
.dsz-cancel {
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}
@media (max-width: 760px) {
  .dsz-editor-backdrop { padding: 0; }
  .dsz-editor-panel { width: 100%; height: 100%; border: 0; border-radius: 0; }
  .dsz-compose { flex-direction: column; }
  .dsz-compose-actions { flex-direction: row; justify-content: flex-end; }
}
`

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

    /* ------------------------------------------------------------ editor ---- */

    const EMPTY_INPUT = { draft: '', attachmentIds: [], phase: 'plain', draftRev: 0, occurrences: [], queue: [] }
    const DICT = {
      en: {
        'edit.button': 'Edit',
        'edit.title': 'Edit image',
        'edit.close': 'Close',
        'edit.loading': 'Loading image…',
        'edit.loadFailed': 'Could not load the image for editing.',
        'edit.toolBrush': 'Brush',
        'edit.toolText': 'Text',
        'edit.undo': 'Undo',
        'edit.clear': 'Clear',
        'edit.color': 'Color',
        'edit.customColor': 'Custom color',
        'edit.size': 'Size',
        'edit.promptLabel': 'What to change',
        'edit.promptPlaceholder': 'Describe what to change in the image…',
        'edit.send': 'Send',
        'edit.sending': 'Sending…',
        'edit.cancel': 'Cancel',
        'edit.textPlaceholder': 'Type a note, Enter to place',
        'edit.hint': 'Draw or type on the image, then describe the change below.',
        'edit.draftText': 'The message field already has text; your prompt will be appended to it.',
        'edit.draftAttachments': 'The message field already has attachments; they will be sent together with the edited image.',
        'edit.draftBoth': 'The message field already has text and attachments; the prompt is appended and the attachments are sent with the edited image.',
        'edit.confirmText': 'Close the editor without sending? The annotations and the prompt will be lost.',
        'edit.confirmStay': 'Keep editing',
        'edit.confirmLeave': 'Close without sending',
        'edit.errorEmpty': 'Draw something, add a note, or write what to change.',
        'edit.errorNoComposer': 'The message field is not available.',
        'edit.errorBusy': 'Wait until the current message is sent.',
        'edit.errorAttach': 'Could not attach the edited image to the message.',
        'edit.errorSend': 'Could not send the message. Check the message field.',
        'edit.errorChips': 'The draft has reference chips; the prompt could not be appended without losing them. Send or clear the draft first.',
        'edit.errorSession': 'The chat changed; the send was cancelled.',
        'edit.errorPending': 'The send has started, but the message field did not clear. Check the chat and the message field.',
      },
      ru: {
        'edit.button': 'Редактировать',
        'edit.title': 'Редактировать изображение',
        'edit.close': 'Закрыть',
        'edit.loading': 'Загружаю изображение…',
        'edit.loadFailed': 'Не удалось загрузить изображение для редактирования.',
        'edit.toolBrush': 'Кисть',
        'edit.toolText': 'Текст',
        'edit.undo': 'Шаг назад',
        'edit.clear': 'Очистить',
        'edit.color': 'Цвет',
        'edit.customColor': 'Свой цвет',
        'edit.size': 'Размер',
        'edit.promptLabel': 'Что изменить',
        'edit.promptPlaceholder': 'Опишите, что нужно изменить на изображении…',
        'edit.send': 'Отправить',
        'edit.sending': 'Отправляю…',
        'edit.cancel': 'Отмена',
        'edit.textPlaceholder': 'Надпись, Enter — поставить',
        'edit.hint': 'Нарисуйте или напишите на картинке, затем опишите изменение внизу.',
        'edit.draftText': 'В поле ввода уже есть текст: промпт добавится в конец.',
        'edit.draftAttachments': 'В поле ввода уже есть вложения: они уйдут вместе с отредактированной картинкой.',
        'edit.draftBoth': 'В поле ввода уже есть текст и вложения: промпт добавится в конец, вложения уйдут вместе с картинкой.',
        'edit.confirmText': 'Закрыть редактор без отправки? Разметка и промпт пропадут.',
        'edit.confirmStay': 'Продолжить',
        'edit.confirmLeave': 'Закрыть без отправки',
        'edit.errorEmpty': 'Нарисуйте что-нибудь, добавьте надпись или напишите, что изменить.',
        'edit.errorNoComposer': 'Поле ввода сообщения недоступно.',
        'edit.errorBusy': 'Дождитесь, пока отправится текущее сообщение.',
        'edit.errorAttach': 'Не удалось прикрепить отредактированную картинку к сообщению.',
        'edit.errorSend': 'Не удалось отправить сообщение. Проверьте поле ввода.',
        'edit.errorChips': 'В черновике есть ссылки-чипы, и дописать промпт, не потеряв их, не удалось. Отправьте или очистите черновик.',
        'edit.errorSession': 'Чат сменился, отправка отменена.',
        'edit.errorPending': 'Отправка запущена, но поле ввода не очистилось. Проверьте чат и поле ввода.',
      },
      zh: {
        'edit.button': '编辑',
        'edit.title': '编辑图片',
        'edit.close': '关闭',
        'edit.loading': '正在加载图片…',
        'edit.loadFailed': '无法加载要编辑的图片。',
        'edit.toolBrush': '画笔',
        'edit.toolText': '文字',
        'edit.undo': '撤销',
        'edit.clear': '清除',
        'edit.color': '颜色',
        'edit.customColor': '自定义颜色',
        'edit.size': '大小',
        'edit.promptLabel': '要修改什么',
        'edit.promptPlaceholder': '描述图片需要改什么…',
        'edit.send': '发送',
        'edit.sending': '正在发送…',
        'edit.cancel': '取消',
        'edit.textPlaceholder': '输入文字，回车放置',
        'edit.hint': '在图片上画或写，再在下方描述要改的地方。',
        'edit.draftText': '输入框里已有文字：提示词会追加在后面。',
        'edit.draftAttachments': '输入框里已有附件：它们会和编辑后的图片一起发送。',
        'edit.draftBoth': '输入框里已有文字和附件：提示词会追加在后面，附件会和编辑后的图片一起发送。',
        'edit.confirmText': '不发送就关闭编辑器？标注和提示词会丢失。',
        'edit.confirmStay': '继续编辑',
        'edit.confirmLeave': '关闭且不发送',
        'edit.errorEmpty': '先画点东西、加一句文字，或写下要改什么。',
        'edit.errorNoComposer': '消息输入框不可用。',
        'edit.errorBusy': '请等当前消息发送完。',
        'edit.errorAttach': '无法把编辑后的图片附加到消息。',
        'edit.errorSend': '无法发送消息，请检查消息输入框。',
        'edit.errorChips': '草稿里有引用标签，无法在不丢失它们的情况下追加提示词。请先发送或清空草稿。',
        'edit.errorSession': '聊天已切换，发送已取消。',
        'edit.errorPending': '已开始发送，但输入框没有清空。请检查聊天和输入框。',
      },
    }

    let serviceT = null
    let applyCtx = null

    /**
     * Localized error that the editor may show as-is.
     * @param {string} message - already translated text.
     * @returns {Error} the error.
     */
    function editError(message) {
      const error = new Error(message)
      error.localized = true
      return error
    }

    /**
     * Canvas font for one annotation text size.
     * @param {number} size - font size in canvas pixels.
     * @returns {string} the CSS font shorthand.
     */
    function textFont(size) {
      return `600 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`
    }

    /**
     * Wrap one annotation text so no line is wider than the canvas.
     * @param {CanvasRenderingContext2D} ctx - measuring context.
     * @param {string} text - the typed note.
     * @param {number} size - font size.
     * @param {number} maxWidth - available canvas width.
     * @returns {string[]} the lines.
     */
    function wrapText(ctx, text, size, maxWidth) {
      ctx.font = textFont(size)
      const lines = []
      for (const paragraph of String(text).split(/\r?\n/)) {
        const words = paragraph.split(/\s+/).filter(word => word !== '')
        if (words.length === 0) {
          lines.push('')
          continue
        }
        let line = ''
        const pushLine = () => {
          if (line !== '') lines.push(line)
          line = ''
        }
        for (let word of words) {
          if (ctx.measureText(word).width > maxWidth) {
            pushLine()
            while (word !== '') {
              let cut = word.length
              while (cut > 1 && ctx.measureText(word.slice(0, cut)).width > maxWidth) cut -= 1
              lines.push(word.slice(0, cut))
              word = word.slice(cut)
            }
            continue
          }
          const candidate = line === '' ? word : `${line} ${word}`
          if (ctx.measureText(candidate).width <= maxWidth) {
            line = candidate
          } else {
            pushLine()
            line = word
          }
        }
        pushLine()
      }
      return lines.length === 0 ? [''] : lines
    }

    /**
     * Fill `{name}` placeholders in one dictionary string.
     * @param {string} text - the template.
     * @param {Record<string, unknown> | undefined} params - replacement values.
     * @returns {string} the filled text.
     */
    function fillPlaceholders(text, params) {
      if (!params) return text
      return String(text).replace(/\{(\w+)\}/g, (match, key) => (
        params[key] === undefined ? match : String(params[key])
      ))
    }

    /** @returns {string} the browser language tag. */
    function localeTag() {
      try {
        const lang = (typeof document !== 'undefined' && document.documentElement.getAttribute('lang'))
          || (typeof navigator !== 'undefined' && navigator.language)
          || 'en'
        return String(lang)
      } catch (_error) {
        return 'en'
      }
    }

    /**
     * Translate one editor string, preferring the registered locale service.
     * @param {string} key - the dictionary key.
     * @param {Record<string, unknown> | undefined} params - placeholder values.
     * @returns {string} the translated text.
     */
    function translate(key, params) {
      let text = null
      if (serviceT !== null) {
        try {
          text = serviceT(key)
        } catch (_error) {
          text = null
        }
      }
      if (!text || text === key) {
        const short = String(localeTag()).slice(0, 2).toLowerCase()
        text = (DICT[short] && DICT[short][key]) || DICT.en[key] || key
      }
      return fillPlaceholders(text, params)
    }

    /**
     * Hook wrapper for the editor dictionary.
     * @param {object} props - slot props, possibly carrying the bound `t`.
     * @returns {(key: string, params?: Record<string, unknown>) => string} the translator.
     */
    function useTranslate(props) {
      return React.useCallback((key, params) => {
        const injected = props && typeof props.t === 'function' ? props.t : null
        if (injected) {
          let text = null
          try {
            text = injected(key)
          } catch (_error) {
            text = null
          }
          if (text && text !== key) return fillPlaceholders(text, params)
        }
        return translate(key, params)
      }, [props && props.t])
    }

    /**
     * Working size of an edit canvas: the natural size, capped at EDIT_MAX_EDGE.
     * @param {number} width - natural width.
     * @param {number} height - natural height.
     * @returns {{ width: number, height: number }} the canvas size.
     */
    function fitWorkSize(width, height) {
      const longest = Math.max(width, height)
      const edgeFactor = longest > EDIT_MAX_EDGE ? EDIT_MAX_EDGE / longest : 1
      const area = width * height
      const areaFactor = area > EDIT_MAX_AREA ? Math.sqrt(EDIT_MAX_AREA / area) : 1
      const factor = Math.min(edgeFactor, areaFactor)
      return {
        width: Math.max(1, Math.round(width * factor)),
        height: Math.max(1, Math.round(height * factor)),
      }
    }

    /**
     * Name of the flattened image sent back to the conversation.
     * @param {string | undefined} name - the original image name.
     * @returns {string} the exported file name.
     */
    function editedFileName(name) {
      const raw = typeof name === 'string' && name.trim() !== '' ? name.trim() : 'image'
      const base = raw.replace(/\.[A-Za-z0-9]{1,8}$/, '') || raw
      return `${base}-edit.png`
    }

    /**
     * Prompt for the outgoing message: an existing draft stays, the prompt follows it.
     * @param {string | undefined} draft - the composer's current text.
     * @param {string | undefined} prompt - the editor prompt.
     * @returns {string} the message text.
     */
    function composeEditedPrompt(draft, prompt) {
      const existing = typeof draft === 'string' ? draft.trim() : ''
      const next = typeof prompt === 'string' ? prompt.trim() : ''
      if (existing === '') return next
      if (next === '') return existing
      return `${existing}\n\n${next}`
    }

    /**
     * Load the image as a bitmap or an image element usable by a canvas.
     * Fetching first keeps the canvas origin-clean when the host serves the
     * attachment through the page's own origin.
     * @param {string} src - the image URL.
     * @param {HTMLImageElement | undefined} element - the rendered image, as a fallback.
     * @returns {Promise<ImageBitmap | HTMLImageElement>} the loaded source.
     */
    async function loadEditableBitmap(src, element) {
      if (typeof src === 'string' && src !== '') {
        try {
          const response = await fetch(src)
          if (response.ok) {
            const blob = await response.blob()
            return await createImageBitmap(blob)
          }
        } catch (_error) { /* fall through to the rendered image */ }
      }
      if (element && element.naturalWidth > 0) {
        try {
          return await createImageBitmap(element)
        } catch (_error) {
          return element
        }
      }
      return await new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('image load failed'))
        image.src = src
      })
    }

    /**
     * Poll a predicate until it holds or the timeout expires.
     * @param {() => boolean} predicate - the condition.
     * @param {number} timeout - milliseconds to wait.
     * @param {number} interval - polling interval.
     * @returns {Promise<true>} resolves when the condition holds.
     */
    function waitFor(predicate, timeout = 8000, interval = 100) {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + timeout
        const tick = () => {
          let ok = false
          try {
            ok = predicate() === true
          } catch (_error) {
            ok = false
          }
          if (ok) {
            resolve(true)
            return
          }
          if (Date.now() >= deadline) {
            reject(new Error('timeout'))
            return
          }
          setTimeout(tick, interval)
        }
        tick()
      })
    }

    /**
     * Hand one file to the composer's intake, preferring its file input.
     * @param {HTMLElement} card - the composer card.
     * @param {File} file - the flattened image.
     * @returns {boolean} whether an intake was triggered.
     */
    function attachFileToComposer(card, file) {
      if (card === null || card === undefined) return false
      try {
        const input = card.querySelector('input[type="file"]')
        if (input !== null && input.disabled !== true) {
          const transfer = new DataTransfer()
          transfer.items.add(file)
          input.files = transfer.files
          input.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        }
      } catch (_error) { /* fall through to paste */ }
      try {
        const transfer = new DataTransfer()
        transfer.items.add(file)
        document.dispatchEvent(new ClipboardEvent('paste', {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        }))
        return true
      } catch (_error) {
        return false
      }
    }

    /**
     * Append the prompt to the session draft through the host's rich draft API,
     * which keeps reference chips and quotes that `setDraft` would drop.
     * @param {string} sessionId - the session id.
     * @param {string} prompt - the text to append.
     * @returns {'applied' | 'fallback' | 'failed'} how the append went.
     */
    function appendPromptToDraft(sessionId, prompt) {
      if (prompt === '') return 'applied'
      try {
        const ctx = applyCtx
        if (ctx === null || typeof ctx.get !== 'function') return 'fallback'
        const sessions = ctx.get('sessions')
        if (sessions === undefined) return 'fallback'
        const binding = sessions.binding(sessionId)
        if (binding === undefined) return 'fallback'
        const actx = typeof sessions.scope === 'function' ? sessions.scope(sessionId) : undefined
        const conversation = (actx !== undefined && typeof actx.get === 'function' ? actx.get('conversation') : undefined)
          ?? ctx.get('conversation')
        if (conversation === undefined || conversation === null || conversation.input === undefined) return 'fallback'
        const result = conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'append' })
        return result === 'applied' ? 'applied' : 'failed'
      } catch (error) {
        console.warn(LOG_PREFIX, 'could not append the prompt to the draft', error)
        return 'failed'
      }
    }

    /**
     * Paint the annotation list onto one canvas context.
     * @param {CanvasRenderingContext2D} ctx - the target context.
     * @param {Array<object>} ops - strokes and text entries.
     */
    function drawAnnotations(ctx, ops) {
      for (const op of ops) {
        if (op.type === 'stroke') {
          const points = op.points
          ctx.strokeStyle = op.color
          ctx.fillStyle = op.color
          ctx.lineWidth = op.size
          ctx.lineCap = 'round'
          ctx.lineJoin = 'round'
          if (points.length === 1) {
            ctx.beginPath()
            ctx.arc(points[0].x, points[0].y, Math.max(1, op.size / 2), 0, Math.PI * 2)
            ctx.fill()
            continue
          }
          ctx.beginPath()
          ctx.moveTo(points[0].x, points[0].y)
          for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y)
          ctx.stroke()
        } else if (op.type === 'text') {
          const lines = Array.isArray(op.lines) ? op.lines : [op.text]
          ctx.font = textFont(op.size)
          ctx.textBaseline = 'top'
          ctx.textAlign = 'left'
          ctx.lineJoin = 'round'
          ctx.lineWidth = Math.max(2, op.size * 0.16)
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)'
          ctx.fillStyle = op.color
          const lineHeight = op.size * 1.25
          for (let i = 0; i < lines.length; i += 1) {
            const y = op.y + i * lineHeight
            ctx.strokeText(lines[i], op.x, y)
            ctx.fillText(lines[i], op.x, y)
          }
        }
      }
    }

    /** @returns {object} the pencil glyph for the hover button. */
    function pencilIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M3.5 12.5 4.4 9l6.7-6.7 2.6 2.6L7 11.6l-3.5.9Z' }),
      h('path', { d: 'M10.1 3.3 12.7 5.9' }))
    }

    /** @returns {object} the brush glyph. */
    function brushIcon() {
      return h('svg', {
        width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M4.2 11.8c-.6-1.9.1-3 1.2-3.8l5.8-4.9 2 2-4.9 5.8c-.8 1.1-1.9 1.8-3.8 1.2Z' }),
      h('path', { d: 'M2.9 13.4c1.7.2 3-.4 3.6-1.7' }))
    }

    /** @returns {object} the text-tool glyph. */
    function textIcon() {
      return h('svg', {
        width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M3.5 4h9' }),
      h('path', { d: 'M8 4v8.5' }),
      h('path', { d: 'M6 12.5h4' }))
    }

    /** @returns {object} the undo glyph. */
    function undoIcon() {
      return h('svg', {
        width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M5.2 6.2H10a3.2 3.2 0 0 1 0 6.4H6.4' }),
      h('path', { d: 'M6.9 4.3 5 6.2l1.9 1.9' }))
    }

    /** @returns {object} the clear glyph. */
    function clearIcon() {
      return h('svg', {
        width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M4 5h8' }),
      h('path', { d: 'M6.4 5V3.8h3.2V5' }),
      h('path', { d: 'M5.2 5l.5 7.2h4.6l.5-7.2' }))
    }

    /** @returns {object} the close glyph. */
    function closeIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
      },
      h('path', { d: 'M5 5l6 6' }),
      h('path', { d: 'M11 5l-6 6' }))
    }

    /**
     * Full-screen annotation editor for one chat image.
     * @param {object} props - source, translator, draft flag, close and send callbacks.
     */
    function EditorDialog(props) {
      const { source, t, draftNotice, onClose, onSend } = props
      const stageRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const promptRef = React.useRef(null)
      const canvasRef = React.useRef(null)
      const textInputRef = React.useRef(null)
      const baseRef = React.useRef(null)
      const opsRef = React.useRef([])
      const clearedRef = React.useRef(null)
      const drawingRef = React.useRef(null)
      const sendingRef = React.useRef(false)
      const previousFocusRef = React.useRef(null)
      const [status, setStatus] = React.useState('loading')
      const [work, setWork] = React.useState({ width: 0, height: 0 })
      const [display, setDisplay] = React.useState({ width: 0, height: 0 })
      const [version, setVersion] = React.useState(0)
      const [tool, setTool] = React.useState('brush')
      const [color, setColor] = React.useState(DEFAULT_COLOR)
      const [brushSize, setBrushSize] = React.useState(16)
      const [prompt, setPrompt] = React.useState('')
      const [sending, setSending] = React.useState(false)
      const [failure, setFailure] = React.useState('')
      const [entry, setEntry] = React.useState(null)
      const [confirming, setConfirming] = React.useState(false)
      const scale = work.width > 0 && display.width > 0 ? display.width / work.width : 1
      const textSize = Math.max(12, Math.round(brushSize * 3))

      React.useEffect(() => {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        if (promptRef.current !== null) {
          try { promptRef.current.focus({ preventScroll: true }) } catch (_error) { /* focus is best effort */ }
        }
        return () => {
          const previous = previousFocusRef.current
          if (previous !== null && previous.isConnected !== false && typeof previous.focus === 'function') {
            try { previous.focus({ preventScroll: true }) } catch (_error) { /* focus is best effort */ }
          }
        }
      }, [])

      React.useEffect(() => {
        let live = true
        setStatus('loading')
        setFailure('')
        loadEditableBitmap(source.src, source.element).then(bitmap => {
          if (!live) return
          const naturalWidth = bitmap.naturalWidth !== undefined ? bitmap.naturalWidth : bitmap.width
          const naturalHeight = bitmap.naturalHeight !== undefined ? bitmap.naturalHeight : bitmap.height
          const size = fitWorkSize(naturalWidth, naturalHeight)
          const base = document.createElement('canvas')
          base.width = size.width
          base.height = size.height
          const ctx = base.getContext('2d')
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(bitmap, 0, 0, size.width, size.height)
          if (typeof bitmap.close === 'function') {
            try { bitmap.close() } catch (_error) { /* already closed */ }
          }
          baseRef.current = base
          opsRef.current = []
          drawingRef.current = null
          setEntry(null)
          setWork(size)
          setStatus('ready')
        }).catch(error => {
          console.warn(LOG_PREFIX, 'could not load the edit source', error)
          if (live) setStatus('error')
        })
        return () => { live = false }
      }, [source.src])

      React.useEffect(() => {
        if (status !== 'ready' || work.width <= 0) return undefined
        const stage = stageRef.current
        if (stage === null) return undefined
        const measure = () => {
          const rect = stage.getBoundingClientRect()
          const availableWidth = Math.max(80, rect.width - 32)
          const availableHeight = Math.max(80, rect.height - 24)
          const factor = Math.min(availableWidth / work.width, availableHeight / work.height)
          const next = {
            width: Math.max(1, Math.floor(work.width * factor)),
            height: Math.max(1, Math.floor(work.height * factor)),
          }
          setDisplay(prev => (prev.width === next.width && prev.height === next.height ? prev : next))
        }
        measure()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
        if (observer !== null) observer.observe(stage)
        window.addEventListener('resize', measure)
        return () => {
          if (observer !== null) observer.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [status, work.width, work.height])

      React.useEffect(() => {
        if (status !== 'ready') return
        const canvas = canvasRef.current
        const base = baseRef.current
        if (canvas === null || base === null) return
        const ctx = canvas.getContext('2d')
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(base, 0, 0)
        drawAnnotations(ctx, opsRef.current)
      }, [status, version])

      React.useEffect(() => {
        if (entry !== null && textInputRef.current !== null) {
          try { textInputRef.current.focus() } catch (_error) { /* focus is best effort */ }
        }
      }, [entry !== null])

      const bump = () => setVersion(value => value + 1)
      const addOp = op => {
        opsRef.current = [...opsRef.current, op]
        clearedRef.current = null
        bump()
      }
      const undo = () => {
        if (opsRef.current.length > 0) {
          opsRef.current = opsRef.current.slice(0, -1)
          bump()
          return
        }
        if (clearedRef.current !== null) {
          opsRef.current = clearedRef.current
          clearedRef.current = null
          bump()
        }
      }
      const clearOps = () => {
        if (opsRef.current.length === 0) return
        clearedRef.current = opsRef.current
        opsRef.current = []
        bump()
      }
      const undoRef = React.useRef(undo)
      undoRef.current = undo

      const pointAt = event => {
        const canvas = canvasRef.current
        const rect = canvas.getBoundingClientRect()
        return {
          x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * work.width,
          y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * work.height,
        }
      }

      const commitEntry = current => {
        if (current === null) return
        if (current.committed !== true) {
          current.committed = true
          const value = current.value.trim()
          if (value !== '') {
            const canvas = canvasRef.current
            const ctx = canvas === null ? null : canvas.getContext('2d')
            let lines = [value]
            let x = current.x
            let y = current.y
            if (ctx !== null && work.width > 0) {
              lines = wrapText(ctx, value, textSize, work.width)
              ctx.font = textFont(textSize)
              let widest = 0
              for (const line of lines) widest = Math.max(widest, ctx.measureText(line).width)
              const lineHeight = textSize * 1.25
              x = Math.min(Math.max(0, x), Math.max(0, work.width - widest))
              y = Math.min(Math.max(0, y), Math.max(0, work.height - lines.length * lineHeight))
            }
            addOp({ type: 'text', x, y, lines, size: textSize, color: current.color, text: value })
          }
        }
        setEntry(prev => (prev === current ? null : prev))
      }

      const onCanvasPointerDown = event => {
        if (sending || status !== 'ready') return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const point = pointAt(event)
        if (tool === 'text') {
          if (entry !== null) commitEntry(entry)
          setEntry({ x: point.x, y: point.y, value: '', color })
          return
        }
        event.preventDefault()
        const canvas = canvasRef.current
        try { canvas.setPointerCapture(event.pointerId) } catch (_error) { /* pointer capture is optional */ }
        drawingRef.current = { pointerId: event.pointerId, points: [point], color, size: brushSize }
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(point.x, point.y, Math.max(1, brushSize / 2), 0, Math.PI * 2)
        ctx.fill()
      }

      const onCanvasPointerMove = event => {
        const active = drawingRef.current
        if (active === null || active.pointerId !== event.pointerId) return
        const point = pointAt(event)
        const last = active.points[active.points.length - 1]
        if (Math.abs(point.x - last.x) + Math.abs(point.y - last.y) < 0.75) return
        active.points.push(point)
        const ctx = canvasRef.current.getContext('2d')
        ctx.strokeStyle = active.color
        ctx.lineWidth = active.size
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.beginPath()
        ctx.moveTo(last.x, last.y)
        ctx.lineTo(point.x, point.y)
        ctx.stroke()
      }

      const onCanvasPointerUp = event => {
        const active = drawingRef.current
        if (active === null) return
        if (event !== undefined && event !== null && active.pointerId !== event.pointerId) return
        drawingRef.current = null
        addOp({ type: 'stroke', points: active.points, color: active.color, size: active.size })
      }

      const requestClose = () => {
        if (sendingRef.current || confirming) return
        const hasWork = opsRef.current.length > 0 || prompt.trim() !== ''
          || (entry !== null && entry.value.trim() !== '')
        if (hasWork) {
          setConfirming(true)
          return
        }
        if (entry !== null) setEntry(null)
        onClose()
      }
      const requestCloseRef = React.useRef(requestClose)
      requestCloseRef.current = requestClose

      const send = async () => {
        if (sendingRef.current || status !== 'ready') return
        if (entry !== null) commitEntry(entry)
        const text = prompt.trim()
        if (text === '' && opsRef.current.length === 0) {
          setFailure(t('edit.errorEmpty'))
          return
        }
        setFailure('')
        sendingRef.current = true
        setSending(true)
        try {
          const canvas = canvasRef.current
          const ctx = canvas.getContext('2d')
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(baseRef.current, 0, 0)
          drawAnnotations(ctx, opsRef.current)
          const blob = await new Promise((resolve, reject) => {
            try {
              canvas.toBlob(result => (result === null ? reject(new Error('empty export')) : resolve(result)), 'image/png')
            } catch (error) {
              reject(error)
            }
          })
          await onSend({ blob, prompt: text })
          onClose()
        } catch (error) {
          console.warn(LOG_PREFIX, 'image edit could not be sent', error)
          setFailure(error instanceof Error && error.localized === true ? error.message : t('edit.errorSend'))
          sendingRef.current = false
          setSending(false)
        }
      }

      React.useEffect(() => {
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            if (isElement(event.target) && event.target.closest('.dsz-text-entry') !== null) return
            if (sendingRef.current) return
            event.preventDefault()
            event.stopPropagation()
            if (confirming) setConfirming(false)
            else requestCloseRef.current()
            return
          }
          if (event.key === 'Tab') {
            const panel = panelRef.current
            if (panel === null) return
            const focusables = [...panel.querySelectorAll('button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
              .filter(element => element.offsetParent !== null || element === document.activeElement)
            if (focusables.length === 0) return
            const index = focusables.indexOf(document.activeElement)
            const next = event.shiftKey
              ? (index <= 0 ? focusables.length - 1 : index - 1)
              : (index < 0 || index === focusables.length - 1 ? 0 : index + 1)
            event.preventDefault()
            try { focusables[next].focus() } catch (_error) { /* focus is best effort */ }
            return
          }
          if ((event.ctrlKey || event.metaKey) && !event.shiftKey && String(event.key).toLowerCase() === 'z') {
            if (isElement(event.target) && (event.target.tagName === 'TEXTAREA' || event.target.tagName === 'INPUT')) return
            event.preventDefault()
            undoRef.current()
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [confirming])

      const toolButton = (id, label, glyph) => h('button', {
        type: 'button',
        className: `dsz-tool${tool === id ? ' dsz-tool-active' : ''}`,
        'aria-pressed': tool === id,
        title: label,
        disabled: sending,
        onClick: () => { if (tool !== id) setTool(id) },
      }, glyph, h('span', null, label))

      const swatches = COLORS.map(swatch => h('button', {
        key: swatch,
        type: 'button',
        className: `dsz-swatch${swatch.toLowerCase() === color.toLowerCase() ? ' dsz-swatch-active' : ''}`,
        style: { backgroundColor: swatch },
        'aria-label': swatch,
        title: swatch,
        disabled: sending,
        onClick: () => setColor(swatch),
      }))

      const dotSize = Math.max(4, Math.min(28, brushSize * scale))
      const entryInput = entry === null ? null : h('input', {
        ref: textInputRef,
        className: 'dsz-text-entry',
        type: 'text',
        value: entry.value,
        placeholder: t('edit.textPlaceholder'),
        spellCheck: false,
        style: {
          left: `${entry.x * scale}px`,
          top: `${entry.y * scale}px`,
          fontSize: `${Math.max(12, Math.round(textSize * scale))}px`,
          color: entry.color,
        },
        onChange: event => setEntry(prev => (prev === null ? prev : { ...prev, value: event.target.value })),
        onKeyDown: event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitEntry(entry)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setEntry(null)
          }
        },
        onBlur: () => {
          if (entry !== null && entry.value.trim() !== '') commitEntry(entry)
          else setEntry(null)
        },
      })

      const canvasNode = status === 'ready' ? h('div', {
        className: 'dsz-canvas-wrap',
        style: { width: `${display.width}px`, height: `${display.height}px` },
      },
      h('canvas', {
        ref: canvasRef,
        className: 'dsz-canvas',
        width: work.width,
        height: work.height,
        style: {
          width: `${display.width}px`,
          height: `${display.height}px`,
          cursor: tool === 'text' ? 'text' : 'crosshair',
        },
        onPointerDown: onCanvasPointerDown,
        onPointerMove: onCanvasPointerMove,
        onPointerUp: onCanvasPointerUp,
        onPointerCancel: onCanvasPointerUp,
      }),
      entryInput) : null

      return h('div', {
        className: 'dsz-editor-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('edit.title'),
        onMouseDown: event => {
          if (!sendingRef.current && event.target === event.currentTarget) {
            event.preventDefault()
            requestClose()
          }
        },
      },
      h('div', { className: 'dsz-editor-panel', ref: panelRef },
        h('header', { className: 'dsz-editor-head' },
          h('div', { className: 'dsz-editor-title' }, t('edit.title')),
          h('button', {
            type: 'button',
            className: 'dsz-icon-btn',
            'aria-label': t('edit.close'),
            title: t('edit.close'),
            disabled: sending,
            onClick: requestClose,
          }, closeIcon())),
        h('div', { className: 'dsz-editor-stage', ref: stageRef },
          status === 'loading' ? h('div', { className: 'dsz-editor-message' }, t('edit.loading')) : null,
          status === 'error' ? h('div', { className: 'dsz-editor-message dsz-editor-error' }, t('edit.loadFailed')) : null,
          canvasNode),
        h('div', { className: 'dsz-editor-tools' },
          toolButton('brush', t('edit.toolBrush'), brushIcon()),
          toolButton('text', t('edit.toolText'), textIcon()),
          h('span', { className: 'dsz-tools-sep', 'aria-hidden': true }),
          h('div', { className: 'dsz-colors', role: 'group', 'aria-label': t('edit.color') },
            swatches,
            h('label', { className: 'dsz-custom-color', title: t('edit.customColor') },
              h('input', {
                type: 'color',
                className: 'dsz-color-input',
                value: color,
                disabled: sending,
                'aria-label': t('edit.customColor'),
                onChange: event => setColor(event.target.value),
              }))),
          h('label', { className: 'dsz-size' },
            h('span', null, t('edit.size')),
            h('input', {
              type: 'range',
              min: 4,
              max: 96,
              step: 1,
              value: brushSize,
              disabled: sending,
              'aria-label': t('edit.size'),
              onChange: event => setBrushSize(Number(event.target.value)),
            }),
            h('span', { className: 'dsz-size-dot', style: { width: `${dotSize}px`, height: `${dotSize}px`, backgroundColor: color } })),
          h('span', { className: 'dsz-tools-spacer' }),
          h('button', {
            type: 'button',
            className: 'dsz-tool',
            title: t('edit.undo'),
            disabled: sending || (opsRef.current.length === 0 && clearedRef.current === null),
            onClick: undo,
          }, undoIcon(), h('span', null, t('edit.undo'))),
          h('button', {
            type: 'button',
            className: 'dsz-tool',
            title: t('edit.clear'),
            disabled: sending || opsRef.current.length === 0,
            onClick: clearOps,
          }, clearIcon(), h('span', null, t('edit.clear')))),
        confirming ? h('div', { className: 'dsz-editor-confirm', role: 'alertdialog', 'aria-label': t('edit.confirmText') },
          h('span', null, t('edit.confirmText')),
          h('button', {
            type: 'button',
            className: 'dsz-tool',
            onClick: () => setConfirming(false),
          }, t('edit.confirmStay')),
          h('button', {
            type: 'button',
            className: 'dsz-tool dsz-confirm-leave',
            onClick: onClose,
          }, t('edit.confirmLeave'))) : null,
        h('div', { className: 'dsz-editor-hint' }, draftNotice || t('edit.hint')),
        failure !== '' ? h('div', { className: 'dsz-editor-failure', role: 'alert' }, failure) : null,
        h('div', { className: 'dsz-compose' },
          h('textarea', {
            ref: promptRef,
            className: 'dsz-prompt',
            value: prompt,
            rows: 2,
            placeholder: t('edit.promptPlaceholder'),
            'aria-label': t('edit.promptLabel'),
            disabled: sending,
            onChange: event => setPrompt(event.target.value),
            onKeyDown: event => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void send()
              }
            },
          }),
          h('div', { className: 'dsz-compose-actions' },
            h('button', {
              type: 'button',
              className: 'dsz-cancel',
              disabled: sending,
              onClick: requestClose,
            }, t('edit.cancel')),
            h('button', {
              type: 'button',
              className: 'dsz-send',
              disabled: sending || status !== 'ready',
              onClick: () => { void send() },
            }, sending ? t('edit.sending') : t('edit.send'))))))
    }

    /** @param {(selector: (state: object) => object) => object} selector - input selector. */
    function useNoopInput(selector) {
      return selector(EMPTY_INPUT)
    }

    /**
     * Composer toolbar component: hover button over chat images, and the editor
     * dialog. The dock supplies the current session's composer input state and
     * actions, which is how the flattened image and prompt reach the message.
     * @param {object} props - slot props (sessionId, useInput, inputActions, t).
     */
    function EditDock(props) {
      const t = useTranslate(props)
      const useInput = typeof props.useInput === 'function' ? props.useInput : useNoopInput
      const input = useInput(snapshot => snapshot)
      const inputActions = props.inputActions
      const inputRef = React.useRef(input)
      inputRef.current = input
      const tRef = React.useRef(t)
      tRef.current = t
      const anchorRef = React.useRef(null)
      const hoverRef = React.useRef(null)
      const sourceRef = React.useRef(null)
      const sessionIdRef = React.useRef(props.sessionId)
      sessionIdRef.current = props.sessionId
      const pipelineRef = React.useRef(null)
      const [spot, setSpot] = React.useState(null)
      const [source, setSource] = React.useState(null)
      const [draftNotice, setDraftNotice] = React.useState('')
      sourceRef.current = source

      const closeEditor = React.useCallback(() => { setSource(null) }, [])

      React.useEffect(() => {
        setSource(null)
        setSpot(null)
        hoverRef.current = null
        pipelineRef.current = null
      }, [props.sessionId])

      React.useEffect(() => {
        if (source !== null) return undefined
        const hide = () => setSpot(prev => (prev === null ? prev : null))
        const place = () => {
          if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) {
            hoverRef.current = null
            hide()
            return
          }
          const image = hoverRef.current
          if (image === null || image.isConnected === false) {
            hoverRef.current = null
            hide()
            return
          }
          const rect = image.getBoundingClientRect()
          if (rect.width < 140 || rect.height < 56 || rect.bottom < 64 || rect.top > window.innerHeight - 16) {
            hide()
            return
          }
          const top = Math.min(rect.bottom, window.innerHeight) - 40
          if (top < rect.top + 4) {
            hide()
            return
          }
          const left = Math.min(Math.max(rect.left + 8, 8), Math.max(8, window.innerWidth - 170))
          setSpot(prev => (prev !== null && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5 ? prev : { left, top }))
        }
        const editableImage = target => {
          if (!isElement(target)) return null
          if (target.closest(`.${EDIT_BUTTON_CLASS}`) !== null) return hoverRef.current
          const image = target.closest('img')
          if (image === null || image === undefined) return null
          if (image.closest(COMPOSER_SELECTOR) !== null) return null
          if (image.closest(SCROLL_SELECTOR) === null) return null
          const rect = image.getBoundingClientRect()
          if (rect.width < 140 || rect.height < 56) return null
          return image
        }
        const onMove = event => {
          if (event.pointerType === 'touch') return
          const next = editableImage(event.target)
          if (next === null) {
            if (hoverRef.current !== null) {
              hoverRef.current = null
              hide()
            }
            return
          }
          hoverRef.current = next
          place()
        }
        const onScroll = () => { if (hoverRef.current !== null) place() }
        const onWheel = () => { if (hoverRef.current !== null) place() }
        const onWindowBlur = () => {
          hoverRef.current = null
          hide()
        }
        const onPointerDown = event => {
          if (isElement(event.target) && event.target.closest(`.${EDIT_BUTTON_CLASS}`) !== null) return
          hoverRef.current = null
          hide()
        }
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('wheel', onWheel, true)
        window.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onScroll)
        window.addEventListener('blur', onWindowBlur)
        return () => {
          document.removeEventListener('pointermove', onMove, true)
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('wheel', onWheel, true)
          window.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onScroll)
          window.removeEventListener('blur', onWindowBlur)
          hoverRef.current = null
        }
      }, [source])

      const sendEdited = React.useCallback(async payload => {
        const currentT = tRef.current
        const sessionId = sessionIdRef.current
        const card = anchorRef.current !== null ? anchorRef.current.closest('[data-composer-card]') : null
        if (card === null || inputActions === undefined) {
          throw editError(currentT('edit.errorNoComposer'))
        }
        const ensureSession = () => {
          if (sessionIdRef.current !== sessionId) throw editError(currentT('edit.errorSession'))
        }
        let pipeline = pipelineRef.current
        if (pipeline === null || pipeline.sessionId !== sessionId) {
          pipeline = { sessionId, attached: false, written: false, clicked: false }
          pipelineRef.current = pipeline
        }
        const snapshot = inputRef.current || EMPTY_INPUT
        if (snapshot.phase !== undefined && snapshot.phase !== 'plain') {
          throw editError(currentT('edit.errorBusy'))
        }
        if (pipeline.clicked) {
          const state = inputRef.current || EMPTY_INPUT
          if ((state.draft || '') === '' && (state.attachmentIds || []).length === 0) return
          throw editError(currentT('edit.errorPending'))
        }
        if (!pipeline.attached) {
          const source = sourceRef.current
          const file = new File([payload.blob], editedFileName(source ? source.alt : ''), { type: 'image/png' })
          const before = (snapshot.attachmentIds || []).length
          if (!attachFileToComposer(card, file)) throw editError(currentT('edit.errorAttach'))
          try {
            await waitFor(() => ((inputRef.current && inputRef.current.attachmentIds) || []).length > before, 8000)
          } catch (_error) {
            throw editError(currentT('edit.errorAttach'))
          }
          ensureSession()
          pipeline.attached = true
        }
        const prompt = (payload.prompt || '').trim()
        if (prompt !== '' && !pipeline.written) {
          const mode = appendPromptToDraft(sessionId, prompt)
          if (mode === 'applied') {
            pipeline.written = true
          } else if (mode === 'fallback') {
            const state = inputRef.current || EMPTY_INPUT
            const occurrences = Array.isArray(state.occurrences) ? state.occurrences.length : 0
            const quotes = Array.isArray(state.quotes) ? state.quotes.length : 0
            if (occurrences > 0 || quotes > 0) throw editError(currentT('edit.errorChips'))
            if (inputActions.setDraft === undefined) throw editError(currentT('edit.errorSend'))
            try {
              inputActions.setDraft(composeEditedPrompt(state.draft, prompt))
            } catch (_error) {
              throw editError(currentT('edit.errorSend'))
            }
            pipeline.written = true
          } else {
            throw editError(currentT('edit.errorSend'))
          }
          ensureSession()
        }
        const ready = await waitFor(() => {
          const button = card.querySelector('button[aria-busy]')
          return button !== null && button.disabled !== true
        }, 30000).then(() => true, () => false)
        if (!ready) throw editError(currentT('edit.errorSend'))
        ensureSession()
        pipeline.clicked = true
        try {
          if (typeof inputActions.submit === 'function') inputActions.submit()
          else {
            const button = card.querySelector('button[aria-busy]')
            if (button === null) throw new Error('missing send button')
            button.click()
          }
        } catch (_error) {
          pipeline.clicked = false
          throw editError(currentT('edit.errorSend'))
        }
        try {
          await waitFor(() => {
            const state = inputRef.current || EMPTY_INPUT
            return (state.draft || '') === '' && (state.attachmentIds || []).length === 0
          }, 15000)
        } catch (_error) {
          throw editError(currentT('edit.errorPending'))
        }
      }, [inputActions])

      const openEditor = event => {
        event.preventDefault()
        event.stopPropagation()
        const image = hoverRef.current
        if (image === null) return
        const src = image.currentSrc || image.src
        if (!src) return
        const state = inputRef.current || EMPTY_INPUT
        const hasText = (state.draft || '').trim() !== ''
        const hasAttachments = (state.attachmentIds || []).length > 0
        setDraftNotice(hasText && hasAttachments
          ? t('edit.draftBoth')
          : hasAttachments
            ? t('edit.draftAttachments')
            : hasText ? t('edit.draftText') : '')
        pipelineRef.current = null
        setSource({ src, alt: image.alt || '', element: image })
        setSpot(null)
      }

      const hoverButton = spot !== null && source === null
        ? createPortal(h('button', {
            type: 'button',
            className: EDIT_BUTTON_CLASS,
            style: { left: `${spot.left}px`, top: `${spot.top}px` },
            title: t('edit.title'),
            onMouseDown: event => { event.preventDefault(); event.stopPropagation() },
            onClick: openEditor,
          }, pencilIcon(), h('span', null, t('edit.button'))), document.body)
        : null

      const editor = source !== null
        ? createPortal(h(EditorDialog, {
            source,
            t,
            draftNotice,
            onClose: closeEditor,
            onSend: sendEdited,
          }), document.body)
        : null

      return h(React.Fragment, null,
        h('span', { ref: anchorRef, 'aria-hidden': true, style: { display: 'none' } }),
        hoverButton,
        editor)
    }

    /**
     * Install the stylesheet, the capturing listeners and the Escape reset.
     * @param {object} ctx - Client plugin context.
     */
    function apply(ctx) {
      applyCtx = ctx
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
        style.textContent = `${CSS}\n${EDITOR_CSS}`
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

      if (ctx.locale !== undefined && typeof ctx.locale.register === 'function') {
        try {
          ctx.effect(
            () => ctx.locale.register(NS, { en: DICT.en, ru: DICT.ru, zh: DICT.zh }),
            'dsh-chat-image-zoom: editor dictionaries',
          )
          serviceT = ctx.locale.bind(NS)
        } catch (error) {
          console.warn(LOG_PREFIX, 'locale registration failed', error)
          serviceT = null
        }
      }
      if (ctx.slots !== undefined && typeof ctx.slots.inject === 'function') {
        ctx.effect(
          () => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
            name: 'conversation.input.right',
            id: 'dsh-chat-image-zoom-edit',
            order: 5,
            locale: NS,
          }, EditDock)),
          'dsh-chat-image-zoom: image editor entry',
        )
      }
    }

    return {
      inject: ['slots', 'locale'],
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
        fitWorkSize,
        editedFileName,
        composeEditedPrompt,
        wrapText,
        textFont,
        appendPromptToDraft,
        EditorDialog,
        EditDock,
        EDIT_BUTTON_CLASS,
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
