// Phone layout of the floating widget: the fullscreen text chat sits flush on the screen, follows the visual
// viewport (on-screen keyboard) and locks the page behind it. Desktop keeps its corner layout.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createWidget } from "../src/core/createWidget"
import { floatingShadowCss, PHONE_MEDIA } from "../src/core/styles"
import { HOST_FULLSCREEN, PROTO_VERSION, WIDGET_READY, WIDGET_RESIZE } from "../src/protocol"
import { installDOM } from "./dom"

type Dom = ReturnType<typeof installDOM>

function stubChannel() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")
  const sent: unknown[] = []
  class Port {
    onmessage: ((event: { data: unknown }) => void) | null = null
    postMessage(data: unknown) { sent.push(data) }
    close() {}
  }
  const ports: Port[] = []
  Object.defineProperty(globalThis, "MessageChannel", {
    configurable: true,
    value: class {
      port1 = new Port()
      port2 = new Port()
      constructor() { ports.push(this.port1) }
    },
  })
  return {
    ports,
    sent,
    restore: () => {
      if (original) Object.defineProperty(globalThis, "MessageChannel", original)
      else Reflect.deleteProperty(globalThis, "MessageChannel")
    },
  }
}

/** A visual viewport the test can shrink, as an on-screen keyboard does (iOS keeps the layout viewport). */
function fakeViewport(dom: Dom, height: number) {
  const target = new dom.window.EventTarget()
  const vv = Object.assign(target, { height, width: 390, offsetTop: 0, offsetLeft: 0, scale: 1 })
  Object.defineProperty(dom.window, "visualViewport", { configurable: true, value: vv })
  return {
    set(h: number, top = 0) {
      vv.height = h
      vv.offsetTop = top
      vv.dispatchEvent(new dom.window.Event("resize"))
    },
  }
}

function page(phone: boolean, run: (dom: Dom) => void) {
  const dom = installDOM()
  dom.window.matchMedia = ((q: string) => ({
    matches: phone && q === PHONE_MEDIA,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof dom.window.matchMedia
  try {
    run(dom)
  } finally {
    dom.restore()
  }
}

function mount(dom: Dom) {
  const channel = stubChannel()
  const widget = createWidget({ token: "public-token", modes: ["text", "audio", "video"] })
  const host = dom.document.querySelector("[data-lookalike-host]") as HTMLElement
  const shadow = host.shadowRoot as ShadowRoot
  const frame = shadow.querySelector("iframe") as HTMLIFrameElement
  const wrap = shadow.querySelector(".lk-wrap") as HTMLElement
  Object.defineProperty(frame, "contentWindow", { value: dom.window, configurable: true })
  Object.defineProperty(dom.window, "postMessage", { configurable: true, value() {} })
  dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    source: dom.window as unknown as Window, data: { type: WIDGET_READY, version: PROTO_VERSION, instanceId: "test" },
  }))
  const port = channel.ports[channel.ports.length - 1]
  const push = (data: unknown) => port.onmessage?.({ data })
  const fullscreen = () => channel.sent
    .map((m) => m as { type?: string; fullscreen?: boolean })
    .filter((m) => m.type === HOST_FULLSCREEN)
    .map((m) => m.fullscreen)
  return {
    host, frame, wrap, push, fullscreen,
    done: () => {
      widget.destroy()
      channel.restore()
    },
  }
}

test("phone text chat: flush on the screen, no transform, page locked; minimize restores the corner", () => {
  page(true, (dom) => {
    const w = mount(dom)
    assert.equal(w.host.style.bottom, "16px")
    w.push({ type: WIDGET_RESIZE, collapsed: false, mode: "text", minimized: false })
    assert.deepEqual(w.fullscreen().slice(-1), [true])
    assert.ok(w.wrap.classList.contains("lk-fs"))
    // The host is the frame's containing block: pinned to the corner with no transform, so the panel is not shifted.
    assert.equal(w.host.style.transform, "none")
    assert.equal(w.host.style.bottom, "0px")
    assert.equal(w.host.style.right, "0px")
    assert.equal(w.frame.style.top, "0px")
    assert.equal(w.frame.style.height, `${dom.window.innerHeight}px`)
    assert.equal(dom.document.documentElement.style.overflow, "hidden")
    assert.equal(dom.document.body.style.overflow, "hidden")

    w.push({ type: WIDGET_RESIZE, collapsed: false, mode: "text", minimized: true })
    assert.deepEqual(w.fullscreen().slice(-1), [false])
    assert.ok(!w.wrap.classList.contains("lk-fs"))
    assert.equal(w.frame.style.height, "")
    assert.equal(dom.document.documentElement.style.overflow, "")
    assert.equal(dom.document.body.style.overflow, "")
    assert.notEqual(w.host.style.transform, "none")
    w.done()
  })
})


test("phone text chat follows the visual viewport, so the composer stays above an on-screen keyboard", () => {
  page(true, (dom) => {
    const vv = fakeViewport(dom, 844)
    const w = mount(dom)
    w.push({ type: WIDGET_RESIZE, collapsed: false, mode: "text", minimized: false })
    assert.equal(w.frame.style.height, "844px")
    // iOS: the keyboard shrinks the visual viewport and may scroll it; the chat stays above the keys.
    vv.set(508, 120)
    assert.equal(w.frame.style.top, "120px")
    assert.equal(w.frame.style.height, "508px")
    // Leaving fullscreen stops following the viewport.
    w.push({ type: WIDGET_RESIZE, collapsed: true, mode: null, minimized: false })
    vv.set(300, 0)
    assert.equal(w.frame.style.height, "")
    w.done()
  })
})

test("desktop text chat never goes fullscreen nor touches the page", () => {
  page(false, (dom) => {
    const w = mount(dom)
    w.push({ type: WIDGET_RESIZE, collapsed: false, mode: "text", minimized: false })
    assert.deepEqual(w.fullscreen().slice(-1), [false])
    assert.ok(!w.wrap.classList.contains("lk-fs"))
    assert.equal(w.frame.style.height, "")
    assert.equal(dom.document.documentElement.style.overflow, "")
    w.done()
  })
})


test("destroy while fullscreen gives the page its scroll back", () => {
  page(true, (dom) => {
    const w = mount(dom)
    w.push({ type: WIDGET_RESIZE, collapsed: false, mode: "text", minimized: false })
    assert.equal(dom.document.documentElement.style.overflow, "hidden")
    w.done()
    assert.equal(dom.document.documentElement.style.overflow, "")
  })
})


test("phone rules live only in phone/touch media blocks (desktop CSS unchanged)", () => {
  const css = floatingShadowCss("bottom-right")
  const media = "@media (max-width:639px),(min-width:640px) and (max-height:500px) and (pointer:coarse){"
  assert.ok(css.includes(media))
  // The fullscreen frame is placed from the top-left so the host's JS can size it from the visual viewport.
  assert.ok(css.includes(".lk-frame.mode-text{position:fixed;top:0;left:0;"))
  // Outside the media blocks the desktop frame sizes are what they were.
  const desktop = css.slice(0, css.indexOf("@media (max-width:639px)"))
  assert.ok(desktop.includes(".lk-frame.mode-text,.lk-frame.mode-audio,.lk-frame.mode-video{width:320px;max-width:calc(100vw - 32px)}"))
  assert.ok(!desktop.includes("lk-fs"))
})
