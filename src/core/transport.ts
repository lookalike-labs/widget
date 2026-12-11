// Host–iframe messaging shared by the application and embedded widget.
// Handles the MessageChannel handshake, typed events, and commands.

import {
  HOST_COMMAND,
  PROTO_VERSION,
  HOST_INIT_CHANNEL,
  HOST_READY,
  HOST_FULLSCREEN,
  WIDGET_READY,
  WIDGET_RESIZE,
  WIDGET_GREETING,
  WIDGET_PAINTED,
  SESSION_START,
  SESSION_END,
  MESSAGE,
  QUESTION_TRANSCRIPTION,
  ANSWER_TRANSCRIPTION,
  RESPONSE_START,
  RESPONSE_END,
  TOOL_CALL,
  WIDGET_ERROR,
  AGENT_STATE,
  DRAG_START,
  DRAG_UPDATE,
  DRAG_END,
  type ChatMode,
  type CommandAction,
  type CommandPayloads,
  type AgentState,
} from "../protocol"
import { CLIENT_TOOLS, type ClientToolSpec } from "../tools"
import { isTimeoutSecs, validateToolArguments } from "./tool-validation"
import { Emitter } from "./emitter"
import type { ClientTool, ClientTools, ClientToolWireSpec, WidgetEventMap } from "./types"

export interface ResizeState {
  collapsed: boolean
  mode: ChatMode | null
  minimized: boolean
  brand: boolean
}

export interface DragSignal {
  screenX: number
  screenY: number
  t: number
}

export interface TransportOptions {
  /** Resolve the live iframe element (re-read per event so it survives reloads). */
  getFrame: () => HTMLIFrameElement | null
  /** Host-page tools the avatar can call, keyed by name (defs or preset handlers). */
  clientTools?: () => ClientTools
  /** Frame size class changed. */
  onResize?: (state: ResizeState) => void
  /** Teaser greeting text arrived, with the avatar's first name when the embed sends one (validated host-side). */
  onGreeting?: (text: string, name: string) => void
  /** Collapsed avatar painted (reveal signal). */
  onPainted?: () => void
  /** Handshake complete. */
  onReady?: (version: string) => void
  /** Drag forwarded from inside the iframe. */
  onDrag?: (kind: "start" | "update" | "end", signal?: DragSignal) => void
}

export interface Transport {
  readonly emitter: Emitter<WidgetEventMap>
  send<A extends CommandAction>(action: A, payload?: CommandPayloads[A]): void
  setFullscreen(fullscreen: boolean): void
  /** Re-derive tool specs from `clientTools()` and push them to the iframe (call after config updates). */
  syncClientTools(): void
  /** Re-ping the iframe to (re)establish the channel (e.g. after a host remount). */
  ping(): void
  destroy(): void
}

/** What a wrapper built on this package adds to the transport. Not part of the public API. */
export interface TransportHooks {
  /** Every message from the embed, before the transport reads it. */
  onWireMessage?: (data: Record<string, unknown>) => void
  /** A host-run client tool finished: its name and whether it succeeded (a visitor's refusal counts as not ok). */
  onClientToolDone?: (name: string, ok: boolean) => void
  /** The specs a bare handler may be registered under. Default: this package's presets. */
  presets?: Record<string, ClientToolSpec>
}

export interface OpenTransport extends Transport {
  /** Send a command this package does not list. */
  sendRaw(action: string, payload?: unknown): void
}

/** The avatar's first name from the embed, plain text only: anything odd is dropped rather than shown. */
function firstName(value: unknown): string {
  if (typeof value !== "string") return ""
  const first = value.trim().split(/\s+/)[0] ?? ""
  return first.length <= 30 && /^[\p{L}\p{M}'’.-]+$/u.test(first) ? first : ""
}

/** The spec half of a `clientTools` entry: the def's own spec, or the preset
 *  spec for a bare handler registered under a preset name. Invalid options are
 *  dropped with a warning, so one tool cannot fail the whole conversation. */
function specOf(
  presets: Record<string, ClientToolSpec>, name: string, entry: ClientTools[string], warn?: (message: string) => void,
): ClientToolWireSpec | null {
  if (typeof entry === "function") return Object.hasOwn(presets, name) ? presets[name] : null
  const { description, parameters, expectsResponse, timeoutSecs } = entry
  const spec: ClientToolWireSpec = { description, parameters }
  if (typeof expectsResponse === "boolean") spec.expects_response = expectsResponse
  else if (expectsResponse !== undefined) warn?.(`clientTools.${name}.expectsResponse must be true or false, so it was ignored.`)
  if (isTimeoutSecs(timeoutSecs)) spec.response_timeout_secs = timeoutSecs
  else if (timeoutSecs !== undefined) warn?.(`clientTools.${name}.timeoutSecs must be whole seconds from 1 to 120, so it was ignored.`)
  return spec
}

function isAgentState(value: unknown): value is AgentState {
  return value === "idle" || value === "listening" || value === "thinking" || value === "speaking"
}

/** The handler half of a `clientTools` entry. */
function handlerOf(entry: ClientTools[string] | undefined): ClientTool | null {
  if (!entry) return null
  return typeof entry === "function" ? entry : entry.handler
}

export function createTransport(opts: TransportOptions): Transport {
  return openTransport(opts)
}

export function openTransport(opts: TransportOptions, hooks: TransportHooks = {}): OpenTransport {
  const presets = hooks.presets ?? CLIENT_TOOLS
  const emitter = new Emitter<WidgetEventMap>()
  let port: MessagePort | null = null
  let instanceId: string | null = null
  let lastLiveMode: ChatMode | null = null
  // A conversation that ends is idle whatever its last report said: a hang-up tears the frame's session down at once.
  let agentState: AgentState = "idle"
  const setAgentState = (state: AgentState) => {
    if (state === agentState) return
    agentState = state
    emitter.emit("state-change", state)
  }
  let destroyed = false

  function frameWindow(): Window | null {
    return opts.getFrame()?.contentWindow ?? null
  }

  // Target the iframe's known origin (derived from its src) for host→iframe
  // posts, so commands + the MessageChannel port transfer can't be delivered to a
  // different origin if the frame is ever navigated away. Falls back to "*" only
  // if the src can't be parsed. (iframe→parent stays "*" — embedder origin is
  // unknown — guarded instead by the e.source === frameWindow() check.)
  function frameOrigin(): string {
    const src = opts.getFrame()?.src
    if (!src) return "*"
    try {
      return new URL(src, typeof location !== "undefined" ? location.href : undefined).origin
    } catch {
      return "*"
    }
  }

  // Commands sent before the handshake completes are buffered and flushed once
  // the port is live. A raw postMessage into a still-loading iframe is silently
  // lost (no document, no listener yet), which broke the documented
  // `Lookalike('init', …); Lookalike('start')` ordering. Queue-only (no
  // best-effort window post) so nothing can be delivered twice. Bounded so a
  // dead iframe can't grow it without limit.
  const prePortQueue: unknown[] = []
  const MAX_QUEUED_COMMANDS = 64

  function send<A extends CommandAction>(action: A, payload?: CommandPayloads[A]) {
    sendRaw(action, payload)
  }

  function sendRaw(action: string, payload?: unknown) {
    if (destroyed) return
    const msg = payload === undefined ? { type: HOST_COMMAND, action } : { type: HOST_COMMAND, action, payload }
    if (port) {
      port.postMessage(msg)
      return
    }
    if (prePortQueue.length < MAX_QUEUED_COMMANDS) prePortQueue.push(msg)
  }

  async function runClientTool(id: string, name: string, args: unknown) {
    const tools = opts.clientTools?.()
    const entry = tools && Object.hasOwn(tools, name) ? tools[name] : undefined
    const tool = handlerOf(entry)
    if (!tool) {
      emitter.emit("tool-call", { toolCallId: id, toolName: name, input: args, id, name, args })
      return
    }
    try {
      const spec = entry && specOf(presets, name, entry)
      if (!spec) throw new Error(`Tool "${name}" has no parameter schema`)
      validateToolArguments(spec.parameters, args)
      const result = await tool(args)
      // Fire-and-forget tools reply too: an agent that is not waiting ignores it.
      send("tool-result", { id, result })
      hooks.onClientToolDone?.(name, true)
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      // Matched by name so the class from another copy of this package still counts.
      const rejected = e.name === "UserRejectedError"
      send("tool-result", rejected ? { id, error: e.message, errorType: "user_rejected" } : { id, error: e.message })
      if (!rejected) emitter.emit("error", e)
      hooks.onClientToolDone?.(name, false)
    }
  }

  // Push the LLM-facing specs into the iframe, which forwards them to the
  // server at session start. Bare handlers under non-preset names have no
  // schema to expose — warn once each and skip.
  const warned = new Set<string>()
  function warnOnce(message: string) {
    if (warned.has(message) || typeof console === "undefined") return
    warned.add(message)
    console.warn(`[lookalike] ${message}`)
  }
  let specsSentOnce = false
  function syncClientTools() {
    const entries = opts.clientTools?.() ?? {}
    const tools: Record<string, ClientToolWireSpec> = {}
    for (const [name, entry] of Object.entries(entries)) {
      const spec = specOf(presets, name, entry, warnOnce)
      if (spec) tools[name] = spec
      else warnOnce(
        `clientTools.${name} is a bare function but "${name}" is not a preset. ` +
          `Pass { description, parameters, handler } so the avatar knows how to call it.`,
      )
    }
    // Nothing to declare and nothing previously declared ⇒ skip the message
    // entirely (the common no-tools embed stays two-message cheap).
    if (Object.keys(tools).length > 0 || specsSentOnce) {
      specsSentOnce = true
      send("set-client-tools", { tools })
    }
  }

  function onPortMessage(ev: MessageEvent) {
    if (destroyed) return
    const d = ev.data || {}
    hooks.onWireMessage?.(d)
    switch (d.type) {
      case WIDGET_RESIZE: {
        const collapsed = !!d.collapsed
        const mode: ChatMode | null = collapsed ? null : (d.mode ?? null)
        const minimized = !collapsed && !!d.minimized
        const brand = "brand" in d ? !!d.brand : true
        opts.onResize?.({ collapsed, mode, minimized, brand })
        emitter.emit("resize", { collapsed, mode, minimized })
        if (mode && mode !== lastLiveMode) {
          lastLiveMode = mode
          emitter.emit("mode-change", mode)
        }
        break
      }
      case WIDGET_GREETING:
        opts.onGreeting?.(typeof d.text === "string" ? d.text : "", firstName(d.name))
        break
      case WIDGET_PAINTED:
        opts.onPainted?.()
        break
      case SESSION_START:
        emitter.emit("connect", { mode: (d.mode as ChatMode) ?? "text" })
        break
      case SESSION_END:
        lastLiveMode = null
        emitter.emit("disconnect")
        setAgentState("idle")
        break
      case MESSAGE:
        if (d.role === "user" || d.role === "assistant") {
          // Rebuilt from the three fields, so nothing else in the message reaches the page.
          emitter.emit("message", {
            role: d.role as "user" | "assistant",
            content: (d.content as string) ?? "",
            ...(typeof d.messageId === "string" && d.messageId ? { messageId: d.messageId } : {}),
          })
        }
        break
      case QUESTION_TRANSCRIPTION:
      case ANSWER_TRANSCRIPTION:
        if (d.role === "user" || d.role === "assistant")
          emitter.emit("transcript", {
            role: d.role,
            content: d.content ?? "",
            messageId: typeof d.messageId === "string" ? d.messageId : "",
            timestamp: typeof d.timestamp === "number" ? d.timestamp : 0,
          })
        break
      case RESPONSE_START:
        emitter.emit("speaking-change", true)
        break
      case RESPONSE_END:
        emitter.emit("speaking-change", false)
        break
      case TOOL_CALL:
        void runClientTool(d.id, d.name, d.args)
        break
      case AGENT_STATE:
        if (isAgentState(d.state)) setAgentState(d.state)
        break
      case WIDGET_ERROR:
        if (typeof d.message === "string") emitter.emit("error", new Error(d.message))
        break
      case DRAG_START:
        if (typeof d.screenX === "number") opts.onDrag?.("start", { screenX: d.screenX, screenY: d.screenY, t: d.t })
        break
      case DRAG_UPDATE:
        if (typeof d.screenX === "number") opts.onDrag?.("update", { screenX: d.screenX, screenY: d.screenY, t: d.t })
        break
      case DRAG_END:
        opts.onDrag?.("end")
        break
    }
  }

  function establish(announcedId: string | null, version: string) {
    // One channel per embed document; a repeat ready with the same id is ignored
    // (avoids orphaning the live port), a reload (new id) rebuilds.
    if (port && instanceId === announcedId) return
    port?.close()
    instanceId = announcedId
    // Warn on a host/iframe protocol major-version mismatch (published package vs
    // deployed embed) — silent drift otherwise manifests as features quietly
    // failing.
    if (version.split(".")[0] !== PROTO_VERSION.split(".")[0]) {
      const e = new Error(`protocol version mismatch: host ${PROTO_VERSION}, iframe ${version}`)
      if (typeof console !== "undefined") console.warn(`[lookalike] ${e.message}`)
      emitter.emit("error", e)
    }
    const ch = new MessageChannel()
    port = ch.port1
    ch.port1.onmessage = onPortMessage
    frameWindow()?.postMessage({ type: HOST_INIT_CHANNEL }, frameOrigin(), [ch.port2])
    // Tool specs first, then the buffered backlog: a queued `start-session`
    // must find the declared tools already in place. (Re-establishes after an
    // iframe reload re-send too — the new document starts blank.)
    specsSentOnce = false
    syncClientTools()
    // Session configuration must arrive before an eagerly queued start/send.
    opts.onReady?.(version)
    while (prePortQueue.length) port?.postMessage(prePortQueue.shift())
    emitter.emit("ready", { version })
  }

  function onWindowMessage(e: MessageEvent) {
    if (destroyed) return
    if (e.source !== frameWindow()) return
    if (e.data?.type === WIDGET_PAINTED) {
      // Fallback path before the port is up — still reveal.
      opts.onPainted?.()
      return
    }
    if (e.data?.type !== WIDGET_READY) return
    const announced = typeof e.data.instanceId === "string" ? e.data.instanceId : null
    const version = typeof e.data.version === "string" ? e.data.version : PROTO_VERSION
    establish(announced, version)
  }

  window.addEventListener("message", onWindowMessage)
  function ping() {
    if (destroyed) return
    frameWindow()?.postMessage({ type: HOST_READY }, frameOrigin())
  }
  ping()

  return {
    emitter,
    send,
    sendRaw,
    setFullscreen: (fullscreen: boolean) => {
      port?.postMessage({ type: HOST_FULLSCREEN, fullscreen })
    },
    syncClientTools,
    ping,
    destroy: () => {
      if (destroyed) return
      destroyed = true
      window.removeEventListener("message", onWindowMessage)
      port?.close()
      port = null
      prePortQueue.length = 0
      emitter.clear()
    },
  }
}
