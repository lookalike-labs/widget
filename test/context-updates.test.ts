import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { createWidget } from "../src/core/createWidget"
import { HOST_COMMAND, PROTO_VERSION, WIDGET_READY } from "../src/protocol"
import { installDOM } from "./dom"

/** A fresh page whose widget ports record every command the host sends, and a way to connect the widget on it. */
function recordedPage(t: TestContext) {
  const dom = installDOM()
  const originalChannel = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")
  const sent: unknown[] = []
  Object.defineProperty(globalThis, "MessageChannel", {
    configurable: true,
    value: class { port1 = { postMessage: (message: unknown) => sent.push(message), close() {} }; port2 = {} },
  })
  t.after(() => {
    if (originalChannel) Object.defineProperty(globalThis, "MessageChannel", originalChannel)
    else Reflect.deleteProperty(globalThis, "MessageChannel")
    dom.restore()
  })
  const connect = () => {
    const frame = dom.document.querySelector("[data-lookalike-host]")?.shadowRoot?.querySelector("iframe")
    assert.ok(frame)
    // Connect without loading a service: the page window stands in for the frame.
    Object.defineProperty(frame, "contentWindow", { value: dom.window })
    Object.defineProperty(dom.window, "postMessage", { configurable: true, value() {} })
    dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
      source: frame.contentWindow, data: { type: WIDGET_READY, version: PROTO_VERSION, instanceId: "test" },
    }))
  }
  return { dom, sent, connect }
}

const injected = (payload: Record<string, unknown>) => ({ type: HOST_COMMAND, action: "inject-context", payload })
const settle = () => new Promise(resolve => setImmediate(resolve))

test("context with an id carries it, and context without one is sent exactly as before", (t) => {
  const page = recordedPage(t)
  const widget = createWidget({ token: "public-token", modes: ["text"] })
  page.connect()
  page.sent.length = 0
  widget.injectContext("Cart: 2 items", "cart")
  widget.injectContext("Cart: 3 items", "cart")
  widget.injectContext("The visitor opened the pricing page")
  widget.injectContext("Viewing: pricing", "")
  widget.destroy()
  assert.deepEqual(page.sent, [
    injected({ text: "Cart: 2 items", contextId: "cart" }),
    injected({ text: "Cart: 3 items", contextId: "cart" }),
    injected({ text: "The visitor opened the pricing page" }),
    injected({ text: "Viewing: pricing" }),
  ])
})

test("the Web Component and the loader pass the context id on", async (t) => {
  const page = recordedPage(t)
  // Imported once the page exists: the element's base class and the loader's global come from it.
  await import("../src/loader")
  const element = page.dom.document.createElement("lookalike-widget")
  element.setAttribute("token", "public-token")
  page.dom.document.body.append(element)
  await settle()
  page.connect()
  page.sent.length = 0
  element.injectContext("Cart: 2 items", "cart")
  element.injectContext("The visitor opened the pricing page")
  element.remove()

  const lookalike = Reflect.get(page.dom.window, "Lookalike")
  lookalike("init", { token: "public-token", modes: ["text"] })
  lookalike("injectContext", "Cart: 3 items", "cart")
  await settle()
  page.connect()
  lookalike("destroy")
  assert.deepEqual(page.sent.filter(message => (message as { action?: string }).action === "inject-context"), [
    injected({ text: "Cart: 2 items", contextId: "cart" }),
    injected({ text: "The visitor opened the pricing page" }),
    injected({ text: "Cart: 3 items", contextId: "cart" }),
  ])
})
