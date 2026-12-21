import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createWidget } from "../src/core/createWidget"
import { floatingShadowCss } from "../src/core/styles"
import { HOST_COMMAND, PROTO_VERSION, WIDGET_GREETING, WIDGET_READY } from "../src/protocol"
import { installDOM } from "./dom"

const GREETING = "Hi, I'm Ava, your digital assistant. Ask me anything!"

/** A MessageChannel stub whose host-side port the test can push widget messages into; records what the host sends. */
function stubChannel() {
  const originalChannel = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")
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
  const restore = () => {
    if (originalChannel) Object.defineProperty(globalThis, "MessageChannel", originalChannel)
    else Reflect.deleteProperty(globalThis, "MessageChannel")
  }
  return { ports, sent, restore }
}

type Dom = ReturnType<typeof installDOM>

/** Mount a widget whose teaser is due at once, finish the handshake, and hand back its parts. */
function mount(dom: Dom) {
  const channel = stubChannel()
  const widget = createWidget({ token: "public-token", modes: ["text"], teaser: { delaySeconds: 0 } })
  const hosts = dom.document.querySelectorAll("[data-lookalike-host]")
  const shadow = hosts[hosts.length - 1]?.shadowRoot
  assert.ok(shadow)
  const frame = shadow.querySelector("iframe") as HTMLIFrameElement
  const wrap = shadow.querySelector(".lk-wrap") as HTMLElement
  const bubble = shadow.querySelector(".lk-bubble") as HTMLElement
  const main = shadow.querySelector(".lk-bubble-main") as HTMLButtonElement
  const close = shadow.querySelector(".lk-bubble-x") as HTMLButtonElement
  Object.defineProperty(frame, "contentWindow", { value: dom.window, configurable: true })
  Object.defineProperty(dom.window, "postMessage", { configurable: true, value() {} })
  dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    source: dom.window as unknown as Window, data: { type: WIDGET_READY, version: PROTO_VERSION, instanceId: "test" },
  }))
  const port = channel.ports[channel.ports.length - 1]
  const greet = () => port.onmessage?.({ data: { type: WIDGET_GREETING, text: GREETING } })
  const done = () => {
    widget.destroy()
    channel.restore()
  }
  return { frame, wrap, bubble, main, close, greet, sent: channel.sent, done }
}

/** Run on a fresh page with the clock mocked. */
function withPage(fn: (dom: Dom) => void) {
  const dom = installDOM()
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 1) })
  try {
    fn(dom)
  } finally {
    mock.timers.reset()
    dom.restore()
  }
}

const shown = (b: HTMLElement) => b.style.display !== "none" && b.style.opacity === "1"

test("with no delay the teaser shows as soon as the frame is up and the greeting is known", () => {
  withPage((dom) => {
    const w = mount(dom)
    // Handshake done but the Lookalike not resolved yet: nothing to say, so no empty bubble.
    assert.equal(shown(w.bubble), false)
    // The greeting lands: shown at once, no further delay.
    w.greet()
    assert.ok(shown(w.bubble))
    assert.equal(w.bubble.querySelector(".lk-bubble-text")?.textContent, GREETING)
    w.done()
  })
})

test("the teaser is the greeting and a dismiss button: one button opens the widget, nothing rings", () => {
  withPage((dom) => {
    const w = mount(dom)
    w.greet()
    assert.equal(w.main.textContent, GREETING, "the text is all the button holds")
    assert.equal(w.main.getAttribute("aria-label"), GREETING)
    assert.equal(w.main.type, "button")
    assert.equal(w.close.type, "button")
    assert.equal(w.close.getAttribute("aria-label"), "Dismiss")
    assert.equal(w.wrap.className, "lk-wrap")
    assert.doesNotMatch(floatingShadowCss("bottom-right"), /@keyframes|animation:/)
    w.main.click()
    assert.deepEqual(w.sent.at(-1), { type: HOST_COMMAND, action: "expand" })
    w.done()
  })
})

test("the teaser hides on its own after 5 seconds", () => {
  withPage((dom) => {
    const w = mount(dom)
    w.greet()
    mock.timers.tick(4999)
    assert.ok(shown(w.bubble), "still up just before 5 s")
    mock.timers.tick(1)
    assert.equal(w.bubble.style.opacity, "0", "fades at 5 s")
    mock.timers.tick(400)
    assert.equal(w.bubble.style.display, "none")
    // Shown once per widget: a greeting sent again does not bring it back.
    w.greet()
    assert.equal(shown(w.bubble), false)
    w.done()
  })
})

test("× and Escape hide the teaser for this page and remember nothing", () => {
  for (const dismiss of ["click", "escape"] as const) {
    withPage((dom) => {
      const w = mount(dom)
      w.greet()
      if (dismiss === "click") w.close.click()
      else w.bubble.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      assert.equal(w.bubble.style.opacity, "0")
      mock.timers.tick(400)
      assert.equal(w.bubble.style.display, "none")
      w.greet()
      assert.equal(shown(w.bubble), false, "dismissed for this widget")
      assert.deepEqual(w.sent.filter((m) => (m as { action?: string }).action !== "set-client-tools"), [], "nothing is sent for a dismissal")
      assert.equal(dom.window.localStorage.length + dom.window.sessionStorage.length, 0, "nothing is stored")
      w.done()
      // The next page (a new widget) shows its teaser again.
      const next = mount(dom)
      next.greet()
      assert.ok(shown(next.bubble))
      next.done()
    })
  }
})
