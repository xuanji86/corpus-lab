// What every headless Chrome here is started with (tools/check.mjs refuses a browser check that leaves it out).
// When the display goes to sleep macOS reports every window as covered, and a Chrome that was started while the
// display was on stops making frames for its page: requestAnimationFrame never fires and input waits for a frame that
// never comes. A check then hangs without a word, or its gestures do nothing. Seen with the display's idle sleep in
// the middle of a suite; reproduce with `pmset displaysleepnow` a few seconds after starting a check.
export const AWAKE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'];
