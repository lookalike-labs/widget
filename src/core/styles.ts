// Shadow-DOM styles for floating and inline widgets.
//
// Per-mode frame sizing:
//  - default (collapsed pill): 168×224 desktop, 96×128 mobile.
//  - .mode-text / .mode-audio / .mode-video: 320×~427 desktop, 280×~373 mobile.
//  - .mode-min (minimized live call): 132×176 desktop, 108×144 mobile.
//  - Mobile text escapes its corner and goes edge-to-edge fullscreen.

import type { EmbedAnchor } from "../protocol"

export interface AnchorEdges {
  isTop: boolean
  isLeft: boolean
}

export function anchorEdges(anchor: EmbedAnchor): AnchorEdges {
  return { isTop: anchor.startsWith("top"), isLeft: anchor.includes("left") }
}

function bubbleRadius(isTop: boolean, isLeft: boolean): string {
  const tl = isTop && isLeft ? 6 : 16
  const tr = isTop && !isLeft ? 6 : 16
  const br = !isTop && !isLeft ? 6 : 16
  const bl = !isTop && isLeft ? 6 : 16
  return `${tl}px ${tr}px ${br}px ${bl}px`
}

/**
 * Phones: a narrow portrait screen, or a short landscape one with a touch screen. Desktop windows (fine pointer) keep
 * the desktop layout however short they are. The host's JS uses the same query (fullscreen text chat).
 */
export const PHONE_MEDIA = "(max-width: 639px), (max-height: 500px) and (pointer: coarse)"

// The phone layout. Text chat takes the whole screen, positioned by the host's JS from the visual viewport (on-screen
// keyboard aware). In portrait a call gets a near full-width frame; in landscape the call frame fits the short
// screen. Desktop is untouched: every rule sits in these media blocks.
export const PORTRAIT_MQ = "(max-width:639px)"
export const LANDSCAPE_MQ = "(min-width:640px) and (max-height:500px) and (pointer:coarse)"
function phoneCss(): string {
  const phone =
    `.lk-frame{width:96px}` +
    `.lk-frame.mode-min{width:108px}` +
    `.lk-frame.mode-text{position:fixed;top:0;left:0;right:auto;bottom:auto;width:100vw;height:100dvh;aspect-ratio:auto;border-radius:0;box-shadow:none;max-width:none;max-height:none;transition:none}` +
    // The fullscreen chat covers the corner the caption rests in.
    `.lk-wrap.lk-fs .lk-powered{display:none!important}`
  const portrait =
    // A call frame as wide as the screen allows, short enough to leave the page visible above it.
    `.lk-frame.mode-audio,.lk-frame.mode-video{width:min(calc(100vw - 32px),calc((100dvh - 132px) * .75),420px);max-width:none}`
  // Landscape: the desktop 320 x 427 frame runs off the top of a 390 px screen (no End/mode controls). The call
  // frame takes the screen's height and a squarer shape (the avatar is object-cover), so the composer keeps its width.
  const landscape = `.lk-frame.mode-audio,.lk-frame.mode-video{width:min(360px,calc(100vw - 32px));height:calc(100dvh - 32px);aspect-ratio:auto}`
  return `@media ${PORTRAIT_MQ},${LANDSCAPE_MQ}{${phone}}@media ${PORTRAIT_MQ}{${portrait}}@media ${LANDSCAPE_MQ}{${landscape}}` +
    // Touch screens: a bigger hit area for the teaser's ×.
    `@media (pointer:coarse){.lk-bubble-x{position:relative}.lk-bubble-x::after{content:"";position:absolute;inset:-11px}}`
}

/** Fixed-position host box pinning the widget to one viewport corner. */
export function floatingHostCss(anchor: EmbedAnchor): string {
  const { isTop, isLeft } = anchorEdges(anchor)
  // display:block is explicit so a theme's `div:empty{display:none}` reset cannot hide the host — its UI lives in
  // the shadow DOM, so the host is empty in the light DOM. Inline styles outrank any such selector rule.
  return `display:block;position:fixed;${isTop ? "top" : "bottom"}:16px;${isLeft ? "left" : "right"}:16px;z-index:2147483000;pointer-events:none`
}

// "Powered by Lookalike" sits in the 16px gap between the frame and the screen edge, so it takes no room of its own
// and the widget rests the same distance from both edges of its corner.
export const CAPTION_PX = 14

// The tab left on screen when the widget is docked off a side edge: pull or tap it to bring the widget back.
const PEEK_CSS =
  `.lk-peek{appearance:none;border:0;padding:0;margin:0;font:inherit;position:absolute;top:50%;transform:translateY(-50%);display:none;align-items:center;justify-content:center;height:96px;overflow:hidden;color:#fff;background:radial-gradient(120% 80% at 50% 0%,#3a3a44,#0b0b0f);box-shadow:0 10px 15px -3px rgba(0,0,0,.3);cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;pointer-events:auto}` +
  `.lk-peek.on{display:flex}` +
  `.lk-peek-left{left:calc(100% - 1px);border-radius:0 16px 16px 0}` +
  `.lk-peek-right{right:calc(100% - 1px);border-radius:16px 0 0 16px}` +
  `.lk-peek:focus-visible{outline:2px solid #2563eb;outline-offset:1px}`

/** The `<style>` text for the floating widget's shadow root. */
export function floatingShadowCss(anchor: EmbedAnchor): string {
  const { isTop, isLeft } = anchorEdges(anchor)
  const align = isLeft ? "flex-start" : "flex-end"
  const edgeX = isLeft ? "left" : "right"
  // The teaser hangs off the frame on the side facing the screen: above it at a bottom corner, below it (and below
  // the caption) at a top one. Positioned, so showing or hiding it moves nothing else.
  const bubbleY = isTop ? `top:calc(100% + ${CAPTION_PX + 8}px)` : "bottom:calc(100% + 8px)"
  return `.lk-wrap{position:relative;display:flex;flex-direction:column;align-items:${align};gap:8px;pointer-events:none}.lk-frame{width:168px;aspect-ratio:3/4;border:0;border-radius:24px;background:transparent;box-shadow:0 14px 44px -10px rgba(0,0,0,.42);pointer-events:auto;transition:width .28s cubic-bezier(.4,0,.2,1),height .28s cubic-bezier(.4,0,.2,1)}.lk-frame.mode-text,.lk-frame.mode-audio,.lk-frame.mode-video{width:320px;max-width:calc(100vw - 32px)}.lk-frame.mode-min{width:132px}.lk-bubble{position:absolute;${bubbleY};${edgeX}:0;filter:opacity(var(--lk-near,1));scale:calc(.9 + .1 * var(--lk-near,1));transform-origin:${isTop ? "top" : "bottom"} ${edgeX};display:flex;align-items:flex-start;width:max-content;max-width:min(260px,calc(100vw - 32px));box-sizing:border-box;background:#fff;color:#111;font:500 13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;border-radius:${bubbleRadius(isTop, isLeft)};box-shadow:0 10px 34px -8px rgba(0,0,0,.28);pointer-events:auto;transition:opacity .4s ease}.lk-bubble-main{appearance:none;border:0;background:none;margin:0;text-align:left;font:inherit;color:inherit;padding:9px 2px 9px 13px;border-radius:inherit;cursor:pointer;min-width:0}.lk-bubble-text{display:block}.lk-bubble-x{appearance:none;flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:24px;height:24px;margin:6px 6px 0 2px;padding:0;border:0;border-radius:50%;background:transparent;color:#777;font:400 16px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;cursor:pointer}.lk-bubble-x:hover{background:rgba(0,0,0,.07);color:#111}.lk-bubble-main:focus-visible,.lk-bubble-x:focus-visible{outline:2px solid #2563eb;outline-offset:1px}@media (prefers-reduced-motion:reduce){.lk-bubble{transition:none}}.lk-powered{position:absolute;left:0;right:0;top:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:center;height:${CAPTION_PX}px;font:500 10px/${CAPTION_PX}px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:-.01em;color:rgba(0,0,0,.3);white-space:nowrap;pointer-events:auto}${PEEK_CSS}.lk-powered a{color:inherit;text-decoration:underline;text-underline-offset:2px}${phoneCss()}`
}

/** The `<style>` text for the inline widget's shadow root (no corner anchoring). */
export function inlineShadowCss(): string {
  return `.lk-wrap{display:block;width:100%;max-width:360px}.lk-frame{display:block;width:100%;aspect-ratio:3/4;border:0;border-radius:24px;box-shadow:0 14px 44px -10px rgba(0,0,0,.42);background:transparent}.lk-powered{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;height:28px;font:500 10px/26px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:-.01em;color:rgba(0,0,0,.3);white-space:nowrap}.lk-powered a{color:inherit;text-decoration:underline;text-underline-offset:2px}`
}

// Links the chat offers (checkout, maps, calendars) open in a new tab; without `allow-popups-to-escape-sandbox` that
// tab inherits the sandbox and Chrome then enforces the site's X-Frame-Options on it (ERR_BLOCKED_BY_RESPONSE on a
// checkout page). The frame itself stays sandboxed.
export const IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"
