import assert from "node:assert/strict"
import { floatingShadowCss } from "../src/core/styles"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createWidget } from "../src/core/createWidget"
import { HOST_COMMAND, PROTO_VERSION, WIDGET_READY } from "../src/protocol"
import { LookalikeWidget } from "../src/react/LookalikeWidget"
import { installDOM } from "./dom"

test("the React component renders its custom element without a browser", () => {
  const markup = renderToStaticMarkup(createElement(LookalikeWidget, {
    token: "public-token",
    modes: ["text"],
    position: "inline",
  }))
  assert.match(markup, /<lookalike-widget[^>]*token="public-token"/)
  assert.match(markup, /position="inline"/)
  assert.match(markup, /modes="text"/)
})

test("widget creates accessible, injection-safe branding and removes its DOM on destroy", () => {
  const dom = installDOM()
  try {
    const widget = createWidget({
      token: "public-token",
      modes: ["text"],
      brandHref: 'https://example.com/" onclick="alert(1)',
    })
    const host = dom.document.querySelector("[data-lookalike-host]")
    assert.ok(host?.shadowRoot)
    const frame = host.shadowRoot.querySelector("iframe")
    const link = host.shadowRoot.querySelector("a")
    assert.ok(frame?.title.trim(), "iframe must have an accessible title")
    assert.ok(link)
    assert.equal(link.hasAttribute("onclick"), false, "configuration must not become HTML attributes")
    assert.equal(host.shadowRoot.querySelectorAll("a").length, 1)
    assert.equal(link.textContent, "Lookalike")
    assert.match(link.rel, /noopener/)
    assert.equal(frame.hasAttribute("allow"), false, "text-only embeds do not request microphone access")
    widget.destroy()
    widget.destroy()
    assert.equal(dom.document.querySelector("[data-lookalike-host]"), null)
  } finally {
    dom.restore()
  }
})

test("the floating widget's caption and teaser take no room, so only the frame sets the box the corner margin is measured from", () => {
  for (const anchor of ["bottom-right", "bottom-left", "top-right", "top-left"] as const) {
    const css = floatingShadowCss(anchor)
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector}{`)
      return at < 0 ? "" : css.slice(at + selector.length + 1, css.indexOf("}", at))
    }
    const side = anchor.endsWith("left") ? "left" : "right"
    // The caption hangs in the gap under the frame, across its width, so it is centred on the frame alone.
    assert.ok(rule(".lk-powered").startsWith("position:absolute;left:0;right:0;top:100%;"), anchor)
    // The teaser faces the screen: above the frame at a bottom corner, below the caption at a top one.
    const y = anchor.startsWith("top") ? "top:calc(100% + 22px)" : "bottom:calc(100% + 8px)"
    assert.ok(rule(".lk-bubble").startsWith(`position:absolute;${y};${side}:0;`), anchor)
  }
})

test("branding rejects executable URLs", () => {
  const dom = installDOM()
  try {
    assert.throws(() => createWidget({ token: "public-token", brandHref: "javascript:alert(1)" }), /HTTP\(S\)/)
    assert.equal(dom.document.querySelector("[data-lookalike-host]"), null)
  } finally {
    dom.restore()
  }
})

test("only embeds that offer video delegate the camera", () => {
  const dom = installDOM()
  try {
    for (const [modes, allow] of [[["audio"], "microphone; autoplay"], [["text", "video"], "microphone; camera; autoplay"]] as const) {
      const widget = createWidget({ token: "public-token", modes: [...modes] })
      const frame = dom.document.querySelector("[data-lookalike-host]")?.shadowRoot?.querySelector("iframe")
      assert.equal(frame?.allow, allow)
      widget.destroy()
    }
  } finally {
    dom.restore()
  }
})

test("resolveTool answers a tool-call event with an output, an error or the visitor's decline", () => {
  const dom = installDOM()
  const originalChannel = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")
  const sent: unknown[] = []
  Object.defineProperty(globalThis, "MessageChannel", {
    configurable: true,
    value: class { port1 = { postMessage: (message: unknown) => sent.push(message), close() {} }; port2 = {} },
  })
  try {
    const widget = createWidget({ token: "public-token", modes: ["text"] })
    const frame = dom.document.querySelector("[data-lookalike-host]")?.shadowRoot?.querySelector("iframe")
    assert.ok(frame)
    // Connect without loading a service: the page window stands in for the frame.
    Object.defineProperty(frame, "contentWindow", { value: dom.window })
    Object.defineProperty(dom.window, "postMessage", { value() {} })
    dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
      source: frame.contentWindow, data: { type: WIDGET_READY, version: PROTO_VERSION, instanceId: "test" },
    }))
    sent.length = 0
    widget.resolveTool({ toolCallId: "call-1", output: "Booked" })
    widget.resolveTool({ toolCallId: "call-2", state: "output-error", errorText: "Calendar unavailable" })
    widget.resolveTool({ toolCallId: "call-3", state: "output-denied", reason: "Not now" })
    widget.resolveTool({ toolCallId: "call-4", state: "output-denied" })
    // The form published in 3.0–3.2 keeps working.
    widget.resolveTool("call-5", "Booked")
    widget.resolveTool("call-6", undefined, "Calendar unavailable")
    assert.deepEqual(sent, [
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-1", result: "Booked" } },
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-2", error: "Calendar unavailable" } },
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-3", error: "Not now", errorType: "user_rejected" } },
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-4", error: "The visitor declined.", errorType: "user_rejected" } },
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-5", result: "Booked", error: undefined } },
      { type: HOST_COMMAND, action: "tool-result", payload: { id: "call-6", result: undefined, error: "Calendar unavailable" } },
    ])
    widget.destroy()
  } finally {
    if (originalChannel) Object.defineProperty(globalThis, "MessageChannel", originalChannel)
    else Reflect.deleteProperty(globalThis, "MessageChannel")
    dom.restore()
  }
})
