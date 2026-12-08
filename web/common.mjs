// Shared by send.html and receive.html: where the WebSocket goes, and Web MIDI access.

// ?relay=wss://ws.positron.studio&room=x joins that relay room; a relay URL that already names a path is used as given.
// Without ?relay the page talks to its own origin's /ws (tools/bridge.mjs, or web/serve.mjs's room "local").
export function socketUrl(params = new URLSearchParams(location.search)) {
  const relay = params.get('relay'), room = params.get('room') || 'vg-default';
  if (!relay) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const base = relay.replace(/\/+$/, '');
  return /\/ws$/.test(base) ? base : `${base}/room/${encodeURIComponent(room)}/ws`;
}

// The other page (send or receive) in the same room as this socket, for a link: a page opened on its own picks a room of
// its own, so the second page has to be opened from the first. Keeps ?carrier and ?delay.
export function pairUrl(other, wsUrl, params = new URLSearchParams(location.search)) {
  const m = wsUrl.match(/^(wss?:\/\/[^/]+(?:\/[^/]+)*?)\/room\/([^/]+)\/ws$/);
  const q = new URLSearchParams();
  if (m) { q.set('relay', m[1]); q.set('room', decodeURIComponent(m[2])); }
  for (const k of ['carrier']) if (params.get(k)) q.set(k, params.get(k));
  // a repository page (web/serve.mjs, tools/bridge.mjs) links its sibling file; the site has both halves on /try
  if (!location.pathname.endsWith('.html')) { q.set('half', other); return `/try?${q}`; }
  return q.size ? `${other}.html?${q}` : `${other}.html`;
}
export const roomOf = (wsUrl) => decodeURIComponent(wsUrl.match(/\/room\/([^/]+)\/ws$/)?.[1] ?? 'local');

// Web MIDI needs a secure context (https or 127.0.0.1) and a permission; a page without it still works, with no ports.
export async function midiAccess(ms = 4000) {
  if (!navigator.requestMIDIAccess) return { access: null, why: 'this browser has no Web MIDI' };
  try {
    const access = await Promise.race([navigator.requestMIDIAccess({ sysex: false }),
      new Promise((_, no) => setTimeout(() => no(new Error('no answer to the MIDI permission')), ms))]);
    return { access, why: '' };
  } catch (e) { return { access: null, why: e.message || 'MIDI refused' }; }
}

// Per browser memory of a choice; storage can be missing or throw, and the page works without it.
export const remember = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not kept */ } },
};

// A receiver clock in microseconds to a Web MIDI timestamp (performance.now() milliseconds).
export const perfMs = (us) => us / 1000 - performance.timeOrigin;
