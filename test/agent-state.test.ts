import assert from "node:assert/strict"
import { test } from "node:test"
import { createTransport } from "../src/core/transport"
import { AGENT_STATE, MESSAGE, PROTO_VERSION, SESSION_END, WIDGET_READY } from "../src/protocol"
import { installDOM } from "./dom"

/** A transport connected to a stub channel, with a way to push embed messages into it. */
function connected() {
  const dom = installDOM()
  const originalChannel = Object.getOwnPropertyDescriptor(globalThis, "MessageChannel")
  class Port {
    onmessage: ((event: { data: unknown }) => void) | null = null
    postMessage() {}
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
  const frame = dom.document.createElement("iframe")
  frame.src = "https://lookalike.com/embed/test"
  dom.document.body.append(frame)
  Object.defineProperty(frame.contentWindow, "postMessage", { value() {} })
  const transport = createTransport({ getFrame: () => frame })
  dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
    source: frame.contentWindow, data: { type: WIDGET_READY, version: PROTO_VERSION, instanceId: "test" },
  }))
  assert.equal(ports.length, 1)
  return {
    transport,
    push: (data: Record<string, unknown>) => ports[0].onmessage?.({ data }),
    restore() {
      transport.destroy()
      if (originalChannel) Object.defineProperty(globalThis, "MessageChannel", originalChannel)
      else Reflect.deleteProperty(globalThis, "MessageChannel")
      dom.restore()
    },
  }
}

test("the avatar's state reaches the page as one of four values, and anything else is dropped", (t) => {
  const { transport, push, restore } = connected()
  t.after(restore)
  const states: string[] = []
  transport.emitter.on("state-change", state => states.push(state))
  for (const state of ["listening", "thinking", "speaking", "initializing", 3, "idle"]) push({ type: AGENT_STATE, state })
  assert.deepEqual(states, ["listening", "thinking", "speaking", "idle"])
})

test("the end of a conversation is idle, said once", (t) => {
  const { transport, push, restore } = connected()
  t.after(restore)
  const states: string[] = []
  transport.emitter.on("state-change", state => states.push(state))
  // A hang-up tears the embed's session down before it can report its last state.
  for (const data of [{ type: AGENT_STATE, state: "speaking" }, { type: SESSION_END }, { type: AGENT_STATE, state: "idle" }]) push(data)
  assert.deepEqual(states, ["speaking", "idle"])
})

test("a message reaches the page as role, content and its id only", (t) => {
  const { transport, push, restore } = connected()
  t.after(restore)
  const messages: unknown[] = []
  transport.emitter.on("message", message => messages.push(message))
  push({ type: MESSAGE, role: "assistant", content: "Let me check.", messageId: "m1", reply: false, extra: { internal: true } })
  push({ type: MESSAGE, role: "user", content: "Thanks" })
  push({ type: MESSAGE, role: "system", content: "dropped" })
  assert.deepEqual(messages, [
    { role: "assistant", content: "Let me check.", messageId: "m1" },
    { role: "user", content: "Thanks" },
  ])
})
