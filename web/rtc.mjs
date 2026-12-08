// WebRTC data channel as a carrier (plans/plan-webrtc.md). The handshake goes as JSON text through the relay room, which
// passes text to everyone and which every voltergeist page and tool ignores. Frames then go over a channel that is
// unordered with no retransmits, so it loses and reorders like UDP, and the receiver's rules cover it. No DOM here.

export const ICE_SERVERS = [{ urls: 'stun:stun.cloudflare.com:3478' }];
const CHANNEL = { ordered: false, maxRetransmits: 0 };

// role 'offer' is the sender, 'answer' the receiver. One receiver per room, as on the relay.
export function rtcCarrier({ ws, role, onFrame, iceServers = ICE_SERVERS }) {
  const id = Math.random().toString(36).slice(2, 10), want = role === 'offer' ? 'answer' : 'offer';
  const st = { state: 'waiting', peer: null };
  let pc = null, dc = null, chain = Promise.resolve();
  const signal = (kind, data, to = st.peer) => { if (ws.readyState === 1) ws.send(JSON.stringify({ vg: 'rtc', from: id, to, kind, role, data })); };

  const attach = (ch) => {
    dc = ch;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => { st.state = 'open'; };
    dc.onclose = () => { if (dc === ch) { dc = null; st.state = 'closed'; } };
    dc.onmessage = (m) => onFrame(m.data);
  };
  const fresh = () => {
    try { pc?.close(); } catch { /* gone */ }
    dc = null;
    pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (e) => { if (e.candidate) signal('ice', e.candidate.toJSON()); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') st.state = 'failed'; };
    if (role === 'offer') attach(pc.createDataChannel('vg', CHANNEL));
    else pc.ondatachannel = (e) => attach(e.channel);
  };

  async function handle(m) {
    if (m.kind === 'hello' && m.role === want) {
      if (role === 'answer') { if (!m.to) signal('hello', null, m.from); return; }   // a sender arrived: tell it we are here
      if (st.peer === m.from && dc?.readyState === 'open') return;
      st.peer = m.from; fresh(); st.state = 'offering';
      await pc.setLocalDescription(await pc.createOffer());
      signal('offer', pc.localDescription.toJSON());
    } else if (m.kind === 'offer' && role === 'answer') {
      st.peer = m.from; fresh(); st.state = 'answering';
      await pc.setRemoteDescription(m.data);
      await pc.setLocalDescription(await pc.createAnswer());
      signal('answer', pc.localDescription.toJSON());
    } else if (m.kind === 'answer' && role === 'offer' && m.from === st.peer) {
      st.state = 'connecting';
      await pc.setRemoteDescription(m.data);
    } else if (m.kind === 'ice' && m.from === st.peer && pc) {
      await pc.addIceCandidate(m.data);
    }
  }

  return {
    st,
    // Text from the relay socket. Handled one at a time, so a candidate never lands before its description.
    onSignal(text) {
      let m;
      try { m = JSON.parse(text); } catch { return; }
      if (m?.vg !== 'rtc' || m.from === id || (m.to && m.to !== id)) return;
      chain = chain.then(() => handle(m)).catch(() => { st.state = 'failed'; });
    },
    hello() { signal('hello', null, null); },
    get open() { return dc?.readyState === 'open'; },
    send(bytes) { dc.send(bytes); },
    close() { try { dc?.close(); pc?.close(); } catch { /* gone */ } },
  };
}
