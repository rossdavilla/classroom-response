// The pop-out window for the projector (present.html).
//
// The dashboard stays on the instructor's own screen; questions and
// attendance show in a second window that can be dragged to the projector
// and made full screen. One window is reused for everything.
//
// The two windows talk over a BroadcastChannel. While the pop-out is full
// screen the dashboard must only send it messages: reloading it, focusing it
// or calling window.open() on it makes the browser drop out of full screen.
import { el } from './common.js';

const NAME = 'monocle-present';
const channel = new BroadcastChannel(NAME);

// ------------------------------------------------------------ dashboard side
const popOut = { open: false, fullscreen: false };
let unanswered = null; // timer: a message the pop-out hasn't confirmed yet
channel.addEventListener('message', ({ data }) => {
  if (data.type === 'here') Object.assign(popOut, { open: true, fullscreen: data.fullscreen });
  else if (data.type === 'gone') popOut.open = false;
  else if (data.type === 'got-it') clearTimeout(unanswered);
});
channel.postMessage({ type: 'hello' }); // is one already open (dashboard reloaded)?

// what: { view: 'question', session, question } or { view: 'attendance', session }
// Must be called straight from a click, or the browser blocks the window.
// Returns false if it was blocked.
export function openPopOut(what) {
  const query = new URLSearchParams(what).toString();
  const openNew = () => {
    const win = window.open(`/present.html?${query}`, NAME, 'popup,width=1280,height=760');
    win?.focus();
    return !!win;
  };
  if (!popOut.open) return openNew();

  if (!popOut.fullscreen) {
    // Bring it to the front. An empty address finds it without reloading it;
    // if another dashboard tab opened it, this makes a blank one: close that.
    const win = window.open('', NAME, 'popup,width=1280,height=760');
    if (win?.location.href === 'about:blank') win.close(); else win?.focus();
  }
  clearTimeout(unanswered);
  unanswered = setTimeout(() => { popOut.open = false; openNew(); }, 800); // it crashed or froze
  channel.postMessage({ type: 'show', query });
  return true;
}

// Calls back when something ended in the pop-out, so the dashboard refreshes.
export function onPopOutChange(callback) {
  const listener = ({ data }) => { if (data.type === 'changed' || data.type === 'gone') callback(); };
  channel.addEventListener('message', listener);
  return () => channel.removeEventListener('message', listener);
}

// -------------------------------------------------------------- pop-out side
export const announceChange = () => channel.postMessage({ type: 'changed' });

export function listenToDashboard(show) {
  const here = () => channel.postMessage({ type: 'here', fullscreen: !!document.fullscreenElement });
  channel.addEventListener('message', ({ data }) => {
    if (data.type === 'hello') here();
    else if (data.type === 'show') { channel.postMessage({ type: 'got-it' }); show(data.query); }
  });
  document.addEventListener('fullscreenchange', here);
  window.addEventListener('pagehide', () => channel.postMessage({ type: 'gone' }));
  here();
}

// --------------------------------------------------------------------- both
// Full screen covers the whole page, not one element, so it survives moving
// from one question to the next.
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

// In the pop-out, a labeled button with a tip; both shrink to an icon once
// the window is full screen (see .fs-text in style.css).
export function fullscreenButton({ popOut = false } = {}) {
  return el('span', { class: 'fs' },
    popOut ? el('span', { class: 'fs-text fs-tip' }, 'Drag this window to the projector, then click') : null,
    el('button', { type: 'button', class: 'p-icon', title: 'Full screen', 'aria-label': 'Full screen', onClick: toggleFullscreen },
      '⛶', popOut ? el('span', { class: 'fs-text' }, ' Full screen') : null));
}
