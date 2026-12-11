# Changelog

## 3.3.0

### Added

- `lookalike:state-change` (`state-change` on `createWidget` and the loader, `onStateChange` and `onEvent` in React) reports what the avatar is doing: `idle`, `listening`, `thinking` or `speaking`. `thinking` lasts while it works on its reply, including tool calls and a holding line such as "Let me check", so the turn is over when the state returns to `listening`. It is `idle` once the conversation ends. Embeds that predate it never send it.
- `resolveTool` takes one object: `{ toolCallId, output }` for a result, `{ toolCallId, state: "output-error", errorText }` for an error and `{ toolCallId, state: "output-denied", reason }` for the visitor's decline.
- `lookalike:tool-call` carries `toolCallId`, `toolName` and `input`.
- `lookalike:message` carries the line's `messageId`.
- `defineTool` accepts `expectsResponse: false` for tools that only change the page, so the avatar keeps talking. The handler still runs and its result is still sent, but nothing waits for it.
- `defineTool` accepts `timeoutSecs`, in whole seconds from 1 to 120, to set how long the avatar waits for a tool's result. Any other value throws a `RangeError`; in a plain `{ description, parameters, handler }` tool it is ignored with a console warning.
- `UserRejectedError`: throw it from a handler when the visitor declines. The avatar learns that nothing was done, and no `lookalike:error` fires. Any error whose `name` is `"UserRejectedError"` counts.
- `injectContext(text, contextId)` replaces the earlier context sent with the same `contextId`, so context that changes, such as a cart or the current page, stays current instead of piling up. Without an ID, context is added exactly as before.
- `lookalike:error` fires when the service refuses `speak(text)` or `injectContext(text)` because the embed lacks the **Scripted speech** or **Page context** permission. Earlier versions of this package ignore the refusal, so a refused command is silent there.
- The teaser has a dismiss button, and Esc inside it dismisses it too.
- A widget dragged off a side edge leaves a tab on screen; tap or pull the tab to bring it back, or press Enter or Space on it.
- The frame's accessible title names the avatar ("Chat with Ava") once the embed sends her name.

### Changed

- The floating widget rests the same distance from both edges of its corner. "Powered by Lookalike" sits in the gap under the avatar, centred on it, and no longer takes a row of its own.
- The teaser no longer moves the widget or the attribution when it shows or hides. While the widget is dragged it fades with the distance from its corner and returns as the widget nears a corner, above the avatar at a bottom corner and below it at a top one.
- A teaser that is due waits for the avatar's greeting instead of being skipped when the greeting arrives late.
- Phones in landscape get the phone layout too. The fullscreen text chat follows the visible part of the screen, so the composer stays above an on-screen keyboard, and the page behind it does not scroll.
- The wire protocol is 2.1.0: tool specs carry `expects_response` and `response_timeout_secs`, `tool-result` carries `errorType: "user_rejected"`, `inject-context` accepts `contextId`, and the embed may send `lookalike-agent-state`, `lookalike-widget-error`, a `messageId` on `lookalike-message` and a `name` on `lookalike-widget-greeting`. Embeds on 2.0.0 do not act on the new fields: the avatar waits for every result with the default timeout, hears a decline as an ordinary error, and context sent with an ID adds to the earlier context instead of replacing it.

### Deprecated

- `resolveTool(id, result, error)` with positional arguments, and `id`, `name` and `args` on `lookalike:tool-call`. Both keep working.

## 3.2.0

### Added

- `setCameraEnabled(enabled)` turns the visitor's camera on or off during a video call so the avatar can see them. The embed needs the **Camera** permission. The iframe now allows `camera` whenever video is offered; the browser still asks the visitor.

## 3.1.0

### Added

- `controls` sets whether in-call controls are `visible`, `autohide`, or `hidden`. Inline widgets default to `autohide`; floating widgets stay `visible`.

## 3.0.0

First open-source release. The source lives at https://github.com/lookalike-labs/widget. Versions before 3.0.0 have no changelog entries.

### Breaking changes since 2.0.1

- The React component takes one `onEvent` callback. It replaces `onReady`, `onConnect`, `onDisconnect`, `onMessage`, `onModeChange`, `onSpeakingChange`, `onResize`, and `onToolCall`. Switch on `event.type`, which uses the same `lookalike:*` names as the DOM events, and read the payload from `event.detail`.
- `useLookalike` and its types are gone. Use `<LookalikeWidget>` to embed the widget, or `createTransport` if you render your own iframe.
- `position` is the only placement option. The `variant` attribute and prop are gone.
- `persistAnchorKey` and `persist-anchor-key` are gone. An embedded widget no longer remembers a dragged position between page loads.
- Floating widgets are draggable by default. Set `draggable="false"` in HTML or `draggable={false}` in React to keep a fixed corner.
- `fetchWidgetConfig`, `mergeWidgetConfig`, and the `ServerWidgetConfig` type are gone. The widget mounts in one step and reads its permitted modes from the avatar data.
- Appearance comes from your embed code and the SDK defaults. Placement, dragging, and teaser settings saved in the dashboard no longer change an installed widget. The service still enforces allowed modes.

### Added

- `@lookalike/widget/element` exports the custom element on its own, and `@lookalike/widget/loader` is the script-tag bundle.
- `defineTool` infers the handler's argument types from the tool's JSON Schema.
- `navigationTool` navigates to HTTP(S) URLs on the same origin or on origins listed in `allowedOrigins`. Pass `navigate` to route through your router instead of a full page load.
- The widget validates client-tool arguments against their JSON Schema before it runs a handler. A failed check returns a tool error to the agent.
- `theme.accent` and `theme["accent-foreground"]` color the send button. Passing `{}` restores the defaults.
- `lookalike:transcript` fires with streaming text updates. `lookalike:message` fires once with the complete message after the stream closes.

### Fixed

- Tool schemas reach the agent intact, including root-level constraints and local `$ref`s.
- Replacing tool properties on the React component or the custom element removes the old handlers.
- `draggable="false"` parses correctly in HTML and React.
- Removing an element or loader instance cancels a pending mount. The widget drops commands sent after teardown and reports initialization errors through `lookalike:error`.
- The widget sends its initial configuration before any queued session-start commands.
- Production bundles keep the custom-element registration after the build moved from tsup to tsdown.
- The ESM and CommonJS builds ship matching type declarations.
- The widget builds the branding link with DOM APIs and accepts only HTTP(S) URLs for it. The iframe has a name, and the teaser works from the keyboard.
- Bundles you host yourself default to the service at lookalike.com, and React placement props override the defaults.
