// The drop-in `<lookalike-widget>` custom element: importing this registers it.

import { LookalikeWidgetElement } from "./core/element"

export { LookalikeWidgetElement, WIDGET_DOM_EVENTS } from "./core/element"
export type { WidgetDOMEvent, WidgetDOMEventMap } from "./core/element"

/** Register `<lookalike-widget>` once (idempotent, SSR-safe). */
export function defineLookalikeWidget(): void {
  if (typeof customElements === "undefined") return
  if (!customElements.get("lookalike-widget")) customElements.define("lookalike-widget", LookalikeWidgetElement)
}

defineLookalikeWidget()
