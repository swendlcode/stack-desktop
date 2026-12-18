import { isTauri } from '../lib/tauri-core';

/**
 * macOS, in the desktop app — not merely a Mac.
 *
 * The `isTauri` half is load bearing. Browser mode served to Safari on a Mac
 * reports the same user agent and has no native window buttons at all, so
 * keeping room for them there would be a hole in the layout.
 */
export const isMacDesktop =
  isTauri && /Macintosh|Mac OS X/i.test(navigator.userAgent);

/**
 * How much of the title bar's left edge belongs to macOS, not to us.
 *
 * `titleBarStyle: "Overlay"` with `hiddenTitle` draws the traffic lights *on
 * top of* the webview rather than above it, at `trafficLightPosition` in
 * tauri.conf.json — x: 16. Three 12px buttons with 8px between them end at
 * 68px, and nothing of ours may be drawn before that.
 *
 * It has to be a constant: the buttons are not in the DOM, so there is
 * nothing to measure. Anything placed at the left of the title bar must
 * apply it, and it must be kept in step with `trafficLightPosition`.
 *
 * Measured from the window edge. The title bar carries its own padding, so
 * subtract that where it is applied.
 */
export const MAC_TRAFFIC_LIGHTS_END = 68;
