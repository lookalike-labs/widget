// The vanilla host controller. Owns the `/embed/<token>` iframe, the shadow-DOM
// chrome (teaser, "Powered by", positioning, optional drag), and the imperative
// API — over the shared headless transport (handshake + typed events live in
// `transport.ts`). The runtime UI itself lives in the iframe.

import { embedUrlFor, type ChatMode, type EmbedAnchor } from "../protocol"
import { attachDragHarness, PEEK_WIDTH, type DragHandle } from "../drag"
import { scriptOrigin } from "./origin"
import { openTransport, type OpenTransport, type ResizeState, type TransportHooks } from "./transport"
import { anchorEdges, floatingHostCss, floatingShadowCss, inlineShadowCss, IFRAME_SANDBOX, PHONE_MEDIA } from "./styles"
import type { ChatMode as Mode, ToolResult, WidgetConfig, Widget } from "./types"

const ALL_MODES: ChatMode[] = ["text", "audio", "video"]

/** How long the teaser stays before it hides on its own. */
const TEASER_TTL_MS = 5000

function resolveTarget(target: WidgetConfig["target"]): HTMLElement | null {
  if (!target) return null
  if (typeof target === "string") return document.querySelector<HTMLElement>(target)
  return target
}

/** How far (px) the widget travels from its corner before the teaser is fully gone. */
const TEASER_REACH_PX = 60

function chevron(direction: "left" | "right"): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(NS, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("width", "24")
  svg.setAttribute("height", "24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "2")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  const path = document.createElementNS(NS, "path")
  path.setAttribute("d", direction === "right" ? "m9 18 6-6-6-6" : "m15 18-6-6 6-6")
  svg.append(path)
  return svg
}

/** What a wrapper built on this package can reach inside a widget. Not part of the public API. */
export interface WidgetParts {
  readonly host: HTMLElement
  readonly wrap: HTMLElement
  readonly frame: HTMLIFrameElement
  readonly powered: HTMLElement
  readonly brandLink: HTMLAnchorElement
  readonly bubble: HTMLElement
  readonly bubbleMain: HTMLButtonElement
  readonly inline: boolean
  /** Set once the wrapper's setup has returned. */
  readonly transport: OpenTransport
  config(): WidgetConfig
  state(): {
    anchor: EmbedAnchor
    mode: ChatMode | null
    minimized: boolean
    opened: boolean
    teased: boolean
    fullscreen: boolean
    narrow: boolean
    agentName: string
  }
  /** A timeout that `destroy()` clears. */
  later(fn: () => void, ms: number): ReturnType<typeof setTimeout>
  /** A click outside the widget does not minimize it for this long. */
  holdOpen(ms: number): void
  /** Place the phone fullscreen chat again, after the room the wrapper needs under it changed. */
  layoutFullscreen(): void
}

/** The moments a wrapper can act on. */
export interface WidgetHooks extends TransportHooks {
  /** Rules appended to the shadow root's styles. */
  css?(anchor: EmbedAnchor): string
  /** Declarations appended to the floating host's inline style. */
  hostCss?(): string
  /** The widget is built: `transport` is set. */
  onMount?(): void
  /** The handshake completed, after the theme and overrides were sent. */
  onReady?(): void
  /** The frame changed size class; `wasMinimized` is the state before it. */
  onResize?(state: ResizeState, wasMinimized: boolean): void
  /** The phone/desktop layout was worked out again. */
  onLayout?(): void
  /** The phone fullscreen chat is being placed: returns the height to keep free under it. */
  onFullscreenLayout?(view: { top: number; height: number }): number
  onFullscreenExit?(): void
  /** `false` keeps the teaser away. */
  canTease?(): boolean
  /** The teaser is about to show: may return how long it stays, in ms. */
  onTeaserShow?(text: string): number | void
  onTeaserClick?(): void
  onTeaserDismiss?(): void
  onUpdate?(partial: Partial<WidgetConfig>): void
  onDestroy?(): void
}

export type WidgetExtension = (parts: WidgetParts) => WidgetHooks

export function createWidget(config: WidgetConfig): Widget {
  return buildWidget(config)
}

export function buildWidget(config: WidgetConfig, extend?: WidgetExtension): Widget {
  if (!config.token) throw new Error("[lookalike] createWidget: `token` is required")

  let cfg: WidgetConfig = { ...config }
  const origin = scriptOrigin(cfg.origin)
  const brandUrl = new URL(cfg.brandHref ?? origin, origin)
  if (brandUrl.protocol !== "https:" && brandUrl.protocol !== "http:") {
    throw new Error("[lookalike] brandHref must be an HTTP(S) URL")
  }
  const modes = cfg.modes && cfg.modes.length > 0 ? cfg.modes : ALL_MODES
  const needsMic = modes.includes("audio") || modes.includes("video")
  const position = cfg.position ?? "floating"
  const inline = position === "inline"
  const embedUrl = embedUrlFor(cfg.token, origin, modes, cfg.controls ?? (inline ? "autohide" : "visible"))
  let anchor: EmbedAnchor = cfg.anchor ?? "bottom-right"
  let clientTools = { ...(cfg.clientTools ?? {}) }

  // ── DOM ────────────────────────────────────────────────────────────────────
  const host = document.createElement("div")
  host.setAttribute("data-lookalike-host", "")
  const root = host.attachShadow({ mode: "open" })
  const style = document.createElement("style")
  root.appendChild(style)

  const wrap = document.createElement("div")
  wrap.className = "lk-wrap"

  const frame = document.createElement("iframe")
  frame.className = "lk-frame"
  frame.title = "Lookalike conversation"
  frame.src = embedUrl
  frame.setAttribute("sandbox", IFRAME_SANDBOX)
  if (needsMic) frame.allow = modes.includes("video") ? "microphone; camera; autoplay" : "microphone; autoplay"

  const powered = document.createElement("div")
  powered.className = "lk-powered"
  const brandLink = document.createElement("a")
  brandLink.href = brandUrl.href
  brandLink.target = "_blank"
  brandLink.rel = "noopener noreferrer"
  brandLink.textContent = "Lookalike"
  powered.append("Powered by\u00a0", brandLink)

  // The teaser bubble: the greeting as one button that opens the widget, and a × that hides it. Two real buttons
  // side by side (never one inside the other).
  const bubble = document.createElement("div")
  bubble.className = "lk-bubble"
  bubble.style.display = "none"
  const bubbleMain = document.createElement("button")
  bubbleMain.type = "button"
  bubbleMain.className = "lk-bubble-main"
  const bubbleText = document.createElement("span")
  bubbleText.className = "lk-bubble-text"
  bubbleMain.append(bubbleText)
  const bubbleX = document.createElement("button")
  bubbleX.type = "button"
  bubbleX.className = "lk-bubble-x"
  bubbleX.setAttribute("aria-label", "Dismiss")
  bubbleX.textContent = "\u00d7"
  bubble.append(bubbleMain, bubbleX)

  // Phone fullscreen text chat (see setFullscreen) and the page overflow it locked.
  let fsOn = false
  let lockedOverflow: [string, string] | null = null
  let suppressMinimizeUntil = 0

  if (inline) {
    wrap.append(frame, powered)
  } else {
    // Only the frame is in the flow; the caption and the teaser are positioned around it (see the CSS).
    wrap.append(bubble, frame, powered)
  }
  root.appendChild(wrap)

  // ── State ────────────────────────────────────────────────────────────────────
  let greeting = ""
  let agentName = ""
  let opened = false
  let teased = false
  let mode: ChatMode | null = null
  let minimized = false
  let teaserTimer: ReturnType<typeof setTimeout> | null = null
  // The delay has elapsed; the teaser shows as soon as it has text (configured, or the Lookalike's greeting).
  let teaserDue = false
  let drag: DragHandle | null = null
  let destroyed = false

  // Tracked timeouts so destroy() can clear every pending callback (otherwise a
  // teaser fade/auto-hide could fire against a detached node after teardown).
  const timers = new Set<ReturnType<typeof setTimeout>>()
  function later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      timers.delete(t)
      fn()
    }, ms)
    timers.add(t)
    return t
  }

  // A phone, portrait or landscape (see PHONE_MEDIA): compact pill, fullscreen text chat.
  const mqNarrow =
    typeof window !== "undefined" ? window.matchMedia(PHONE_MEDIA) : null

  let transport!: OpenTransport
  const hooks: WidgetHooks = extend?.({
    host, wrap, frame, powered, brandLink, bubble, bubbleMain, inline,
    get transport() {
      return transport
    },
    config: () => cfg,
    state: () => ({ anchor, mode, minimized, opened, teased, fullscreen: fsOn, narrow: !!mqNarrow?.matches, agentName }),
    later,
    holdOpen: (ms) => {
      suppressMinimizeUntil = Date.now() + ms
    },
    layoutFullscreen,
  }) ?? {}

  const shadowCss = (a: EmbedAnchor) => (inline ? inlineShadowCss() : floatingShadowCss(a)) + (hooks.css?.(a) ?? "")
  const hostCss = () => floatingHostCss(anchor) + (hooks.hostCss ? `;${hooks.hostCss()}` : "")
  style.textContent = shadowCss(anchor)

  const mountTarget = resolveTarget(cfg.target)
  if (inline) {
    ;(mountTarget ?? document.body).appendChild(host)
  } else {
    host.style.cssText = hostCss()
    document.body.appendChild(host)
  }

  // ── Teaser ────────────────────────────────────────────────────────────────────
  function hideTeaser() {
    if (bubble.style.display === "none") return
    bubble.style.opacity = "0"
    later(() => {
      bubble.style.display = "none"
    }, 400)
  }
  function showTeaser() {
    if (teased || opened || inline || hooks.canTease?.() === false) return
    const text = cfg.teaser?.text?.trim() || greeting
    if (!text) return
    bubbleText.textContent = text
    bubbleMain.setAttribute("aria-label", text)
    const ttl = hooks.onTeaserShow?.(text) ?? TEASER_TTL_MS
    bubble.style.display = ""
    bubble.style.opacity = "1"
    teased = true
    later(hideTeaser, ttl)
  }
  // Hidden for this page: the teaser shows once.
  function dismissTeaser() {
    hideTeaser()
    hooks.onTeaserDismiss?.()
  }

  // ── Transport (shared handshake + typed events) ──────────────────────────────
  function pushFullscreen() {
    if (inline) return
    const fs = !!mqNarrow?.matches && mode === "text" && !minimized
    setFullscreen(fs)
    hooks.onLayout?.()
    transport.setFullscreen(fs)
  }

  // ── Phone fullscreen (text chat) ──────────────────────────────────────────────
  // The frame is position:fixed inside the host, and a host with a transform (the drag harness) or a corner inset is
  // its containing block, which would leave the panel 16 px up-left of the screen. While fullscreen the host is
  // pinned to the screen corner with no transform; the frame is placed from the VISUAL viewport, so the composer
  // stays above an on-screen keyboard (iOS does not shrink 100dvh for it) and the page behind does not scroll.
  function layoutFullscreen() {
    if (!fsOn) return
    const vv = window.visualViewport
    const h = Math.round(vv ? vv.height : window.innerHeight)
    const top = Math.round(vv ? vv.offsetTop : 0)
    const under = hooks.onFullscreenLayout?.({ top, height: h }) ?? 0
    frame.style.top = `${top}px`
    frame.style.height = `${Math.max(h - under, 0)}px`
  }
  function setFullscreen(fs: boolean) {
    if (fs === fsOn) return
    fsOn = fs
    wrap.classList.toggle("lk-fs", fs)
    const vv = window.visualViewport
    if (fs) {
      drag?.setEnabled(false)
      const { isTop, isLeft } = anchorEdges(anchor)
      host.style.top = isTop ? "0px" : "auto"
      host.style.bottom = isTop ? "auto" : "0px"
      host.style.left = isLeft ? "0px" : "auto"
      host.style.right = isLeft ? "auto" : "0px"
      host.style.transform = "none"
      host.style.willChange = "auto"
      const root = document.documentElement
      lockedOverflow = [root.style.overflow, document.body.style.overflow]
      root.style.overflow = "hidden"
      document.body.style.overflow = "hidden"
      vv?.addEventListener("resize", layoutFullscreen)
      vv?.addEventListener("scroll", layoutFullscreen)
      window.addEventListener("resize", layoutFullscreen)
      layoutFullscreen()
    } else {
      hooks.onFullscreenExit?.()
      vv?.removeEventListener("resize", layoutFullscreen)
      vv?.removeEventListener("scroll", layoutFullscreen)
      window.removeEventListener("resize", layoutFullscreen)
      frame.style.top = ""
      frame.style.height = ""
      frame.style.bottom = ""
      if (lockedOverflow) {
        document.documentElement.style.overflow = lockedOverflow[0]
        document.body.style.overflow = lockedOverflow[1]
        lockedOverflow = null
      }
      if (drag) drag.setEnabled(true)
      else if (!destroyed) host.style.cssText = hostCss()
    }
  }

  function reskinForAnchor(next: EmbedAnchor) {
    if (next === anchor) return
    anchor = next
    style.textContent = shadowCss(anchor)
  }

  transport = openTransport({
    getFrame: () => frame,
    clientTools: () => clientTools,
    onGreeting: (text, name) => {
      greeting = text
      if (name) {
        agentName = name
        frame.title = `Chat with ${name}`
      }
      // The text can land after the delay already elapsed (the Lookalike loads after the handshake): show then.
      if (teaserDue) showTeaser()
    },
    onReady: () => {
      if (cfg.theme) transport.send("set-theme", { tokens: cfg.theme })
      if (cfg.overrides) transport.send("set-overrides", { overrides: cfg.overrides })
      hooks.onReady?.()
      // The frame is on screen from the handshake, so the teaser's delay counts from here: "0" means together
      // with the widget. (The embed's "painted" signal can lag by seconds — it waits on the avatar media, with a
      // timeout fallback — so it is not the trigger.) The bubble still waits for its text, which the embed sends
      // right after the handshake once the Lookalike resolves.
      if (cfg.teaser?.delaySeconds == null || teaserDue || teased) return
      if (teaserTimer) clearTimeout(teaserTimer)
      const fire = () => {
        teaserDue = true
        showTeaser()
      }
      if (cfg.teaser.delaySeconds <= 0) fire()
      else teaserTimer = setTimeout(fire, cfg.teaser.delaySeconds * 1000)
    },
    onResize: ({ collapsed, mode: m, minimized: min, brand }) => {
      mode = collapsed ? null : m
      // A live frame shrinking to the pill or growing back; the collapse (session over) is not a minimize.
      const wasMinimized = minimized
      minimized = min
      let cls = "lk-frame"
      if (!collapsed) {
        if (minimized) cls += " mode-min"
        else if (mode) cls += " mode-" + mode
      }
      frame.className = cls
      powered.style.display = brand ? "flex" : "none"
      hooks.onResize?.({ collapsed, mode: m, minimized: min, brand }, wasMinimized)
      if (!collapsed) {
        opened = true
        hideTeaser()
      }
      pushFullscreen()
    },
    onDrag: (kind, s) => {
      if (!drag) return
      if (kind === "start" && s) drag.beginDrag(s.screenX, s.screenY, s.t)
      else if (kind === "update" && s) drag.updateDrag(s.screenX, s.screenY, s.t)
      else if (kind === "end") drag.endDrag()
    },
  }, hooks)
  hooks.onMount?.()

  bubbleMain.addEventListener("click", () => {
    hooks.onTeaserClick?.()
    transport.send("expand")
  })
  bubbleX.addEventListener("click", (e) => {
    e.stopPropagation()
    dismissTeaser()
  })
  bubble.addEventListener("keydown", (e) => {
    if (e.key === "Escape") dismissTeaser()
  })
  mqNarrow?.addEventListener("change", pushFullscreen)

  // ── Drag (floating) ──────────────────────────────────────────────────
  if (!inline && cfg.draggable !== false) {
    // Docked off a side edge, the widget leaves a tab on screen: tap it to bring the widget back, or pull it.
    const peeks = (["left", "right"] as const).map((side) => {
      const el = document.createElement("button")
      el.type = "button"
      el.className = `lk-peek lk-peek-${side}`
      el.tabIndex = -1
      el.setAttribute("aria-label", "Show the chat")
      el.append(chevron(side === "left" ? "right" : "left"))
      let progress = 0
      let grab: { startX: number; startY: number; prevX: number; virtualX: number; t: number; dragging: boolean } | null = null
      // A pull can end in a click too: that one must not bring the widget back.
      let pulled = false
      // Inside the ramp the widget moves twice as fast as the pointer, so the grab point passes from the tab to it.
      const factor = () => (progress > 0 && progress < 1 ? 2 : 1)
      el.addEventListener("pointerdown", (e) => {
        el.setPointerCapture?.(e.pointerId)
        grab = { startX: e.screenX, startY: e.screenY, prevX: e.screenX, virtualX: e.screenX, t: e.timeStamp, dragging: false }
      })
      el.addEventListener("pointermove", (e) => {
        if (!grab || !drag) return
        if (!grab.dragging) {
          if (Math.hypot(e.screenX - grab.startX, e.screenY - grab.startY) <= 6) return
          grab.dragging = true
          drag.beginDrag(grab.startX, grab.startY, grab.t)
          grab.virtualX = grab.startX
          grab.prevX = grab.startX
        }
        grab.virtualX += (e.screenX - grab.prevX) * factor()
        grab.prevX = e.screenX
        drag.updateDrag(grab.virtualX, e.screenY, e.timeStamp)
      })
      el.addEventListener("pointerup", (e) => {
        const g = grab
        grab = null
        try {
          el.releasePointerCapture?.(e.pointerId)
        } catch { /* not captured */ }
        if (!g?.dragging || !drag) return
        pulled = true
        setTimeout(() => (pulled = false))
        drag.endDrag()
      })
      el.addEventListener("pointercancel", () => {
        const g = grab
        grab = null
        if (g?.dragging) drag?.cancelDrag()
      })
      // A tap, Enter, Space and a screen reader's activation all arrive as a click.
      el.addEventListener("click", () => {
        if (!pulled) drag?.snapToNearestCorner()
      })
      wrap.append(el)
      return {
        set(p: number) {
          progress = p
          el.classList.toggle("on", p > 0)
          // 1px tucks under the frame, so the visible tab is exactly its share of PEEK_WIDTH.
          el.style.width = `${p * PEEK_WIDTH + 1}px`
          el.tabIndex = p > 0 ? 0 : -1
        },
      }
    })
    drag = attachDragHarness({
      target: host,
      container: "viewport",
      initialAnchor: anchor,
      onAnchorChange: (a) => {
        if (a === "left-peek" || a === "right-peek") return
        reskinForAnchor(a)
      },
      onPeekProgress: ({ left, right }) => {
        peeks[0].set(left)
        peeks[1].set(right)
      },
      // The teaser belongs to the corner the widget rests in: it fades and shrinks as the widget leaves, and comes
      // back, on the side facing the screen, as the widget nears a corner again.
      onMove: ({ corner, distance }) => {
        reskinForAnchor(corner)
        const near = Math.max(0, 1 - distance / TEASER_REACH_PX)
        wrap.style.setProperty("--lk-near", near.toFixed(3))
        bubble.inert = near < 0.5
      },
    })
  }

  // Click off a live widget → minimize to the corner pill (session keeps running).
  const onOutsidePointer = (e: PointerEvent) => {
    if (!opened || minimized || !mode || inline) return
    if (Date.now() < suppressMinimizeUntil) return
    const path = e.composedPath ? e.composedPath() : []
    if (path.indexOf(host) >= 0 || host.contains(e.target as Node)) return
    transport.send("minimize")
  }
  if (!inline && typeof document !== "undefined") {
    document.addEventListener("pointerdown", onOutsidePointer, true)
  }

  // ── Public API ────────────────────────────────────────────────────────────────
  const widget: Widget = {
    on: (type, cb) => transport.emitter.on(type, cb),
    off: (type, cb) => transport.emitter.off(type, cb),
    start: (m?: Mode) => (m ? transport.send("start-session", { mode: m }) : transport.send("expand")),
    stop: () => transport.send("end-session"),
    sendMessage: (text: string) => transport.send("send-text", { text }),
    injectContext: (text: string, contextId?: string) => transport.send("inject-context", contextId ? { text, contextId } : { text }),
    speak: (text: string) => transport.send("speak", { text }),
    setMode: (m: Mode) => transport.send("set-mode", { mode: m }),
    setMuted: (muted: boolean) => transport.send("set-muted", { muted }),
    setCameraEnabled: (enabled: boolean) => transport.send("set-camera", { enabled }),
    expand: () => transport.send("expand"),
    minimize: () => transport.send("minimize"),
    open: () => transport.send("expand"),
    close: () => transport.send("end-session"),
    resolveTool: (first: string | ToolResult, result?: unknown, error?: string) => {
      if (typeof first === "string") return transport.send("tool-result", { id: first, result, error })
      const id = first.toolCallId
      if (first.state === "output-error") return transport.send("tool-result", { id, error: first.errorText })
      if (first.state === "output-denied") {
        return transport.send("tool-result", { id, error: first.reason || "The visitor declined.", errorType: "user_rejected" })
      }
      transport.send("tool-result", { id, result: first.output })
    },
    update: (partial) => {
      cfg = { ...cfg, ...partial }
      if ("clientTools" in partial) {
        clientTools = partial.clientTools ? { ...clientTools, ...partial.clientTools } : {}
        transport.syncClientTools()
      }
      if ("theme" in partial) transport.send("set-theme", { tokens: partial.theme ?? {} })
      if (partial.overrides) transport.send("set-overrides", { overrides: partial.overrides })
      hooks.onUpdate?.(partial)
      if (partial.teaser?.text != null) bubbleText.textContent = partial.teaser.text
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      if (!inline) document.removeEventListener("pointerdown", onOutsidePointer, true)
      hooks.onDestroy?.()
      mqNarrow?.removeEventListener("change", pushFullscreen)
      if (teaserTimer) clearTimeout(teaserTimer)
      timers.forEach(clearTimeout)
      timers.clear()
      setFullscreen(false)
      drag?.destroy()
      transport.destroy()
      host.remove()
    },
  }
  return widget
}
