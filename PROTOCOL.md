# voltergeist, draft v1

A binary wire format for control voltage (continuous sampled signals) and events (gates, triggers, notes) between
machines, over UDP datagrams or WebSocket binary messages. One frame is one datagram or one message. On a byte stream
(TCP, serial) each frame carries a length prefix (section 1.1).

Status: draft v1, 2026-12-06, with the v1 freeze decisions of 2026-12-06 and the clarifications of 2026-12-07 in it.
Nothing is frozen until the owner says so.

There is no negotiation: a reader accepts version 1 and rejects anything else (section 2.3).

This document states the rules. How each one was decided, and why, is in `notebook/spec-history.md` (section 10).
Appendix A walks a minimal sender and receiver, and is not normative.

The words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Conventions

- Every multi-byte number is **little endian**.
- `u8 u16 u32` are unsigned, `i16 i24 i32` are two's complement signed, `f32 f64` are IEEE 754.
- `i24` is three bytes, least significant first, sign in the top bit of the third byte.
- Clocks are `f64` **microseconds** on the sender's own clock. The epoch is the sender's business (the reference
  library uses Unix time). Only differences and the offset between two clocks matter.
- Offsets in a frame are `i32` microseconds relative to the head's clock.
- A frame's length is known from the transport (the datagram or message length, or on a byte stream the prefix of
  section 1.1). A frame MUST be exactly the length its fields say. A byte more or a byte less is a reject, also on a
  WebSocket relay. Nothing pads a frame.

### 1.1 Byte streams

A transport that carries bytes rather than messages (TCP without WebSocket, a serial line) puts each frame's length in
front of it as a `u16`, little endian, and the frame follows:

| offset | size | field |
| --- | --- | --- |
| 0 | u16 | L, the frame's length in bytes, 16 to 65535 |
| 2 | L bytes | one frame, read exactly as a datagram of length L |

A reader collects bytes until it has L of them, whatever the chunks the transport hands it. An L under 16 cannot be a
frame, and a byte stream cannot be resynchronised after one, so the reader stops reading that connection. A frame
longer than 65535 bytes does not exist (section 1.2). Datagrams and WebSocket messages never carry the prefix.

The length prefix is the framing for TCP and for USB CDC serial, which deliver bytes intact and in order. A **raw UART**
(a DIN or RS-485 line, a UART between two boards) can corrupt bytes, and a corrupted prefix misframes everything after
it (section 7.1). Such a link MAY use **COBS and CRC-16** instead:

1. Take the frame's bytes and append its CRC-16 as a `u16`, little endian. The CRC is CRC-16/CCITT-FALSE:
   - polynomial 0x1021
   - initial value 0xFFFF
   - input and output not reflected
   - no final XOR
   - check: the nine bytes `123456789` give 0x29B1
2. Encode those bytes with COBS (Consistent Overhead Byte Stuffing, Cheshire and Baker, 1999). COBS leaves no zero
   byte in them, at a cost of at most one byte of overhead per 254 bytes.
3. Send them followed by one zero byte.

A reader collects bytes up to each zero and decodes the COBS. It then checks the result:

- it is at least 18 bytes
- it is at most 65,537 bytes
- the CRC over all but its last two bytes equals them

A packet that fails any check is dropped (the reference counts it), and the reader goes on at the next zero. So a
corrupted byte costs one frame and never the connection.

- A zero with nothing before it is an empty packet and is ignored. So a writer MAY send a zero first to resynchronise a
  reader that joined mid packet.
- A reader MAY bound the packet it keeps and drop a longer one at its zero.

The framing is chosen per link by configuration, never guessed from the bytes. Both ends of a link use the same one.
The prefix stays the default and the only framing on USB CDC. Frames are the same bytes under either framing.

### 1.2 Frame size

A frame is at most **65535 bytes**, on every transport, so that every frame fits the byte stream's prefix.

- A writer MUST NOT produce a longer one.
- A reader rejects one (the reference says `length`), whatever its type, unknown types included.

The fields allow more: a SAMPLES frame of 255 channels and 255 samples of `f32` would be 260,124 bytes. Such a frame is
split into several.

The frame limit is not a datagram limit. A UDP datagram carries at most:

- **65,507 bytes** over IPv4: 65,535 less the 20 byte IP head and the 8 byte UDP head
- 65,527 over IPv6 without jumbograms

A frame of 65,508 to 65,535 bytes fits a byte stream or a WebSocket message. It cannot be sent as one IPv4 datagram at
all, and a UDP sender MUST NOT produce one.

Advice, not a rule: on UDP keep a frame under about **1,200 bytes**, so that it fits one datagram on any path without
IP fragmentation. A fragmented datagram is lost when any fragment is. Section 7 gives the sizes that fit.

## 2. The head (every frame, 16 bytes)

| offset | size | field | meaning |
| --- | --- | --- | --- |
| 0 | u8 | version and flags | high 4 bits: version, `1`. Low 4 bits: flags, below |
| 1 | u8 | type | the frame type, section 3 |
| 2 | u16 | stream | the stream id. One per stream, as RTP's SSRC. A sender MAY have several streams, and picks each id at random when it starts |
| 4 | u32 | seq | for SAMPLES the index of the first sample in the frame, for EVENTS of the first event, for MIDI of the first message; they are numbered one by one and wrap at 2^32 (49.7 days at 1 kHz; a receiver extends it past the wrap, section 6.2). Other types say what they put here |
| 8 | f64 | clock | for SAMPLES the clock of the first sample in the frame; for EVENTS and MIDI the clock their offsets count from (a writer puts the first item's clock here, so its offset is 0). On the sender's clock, in microseconds. Other types say what they put here. MUST be finite |

**Stream ids.** A sender picks each stream id at random from 1 to 65535 when it starts. A receiver keys streams by
source and id, so two senders on one id only clash where sources merge, at a relay or at a receiver that is told one
source.

**A relay MUST detect clashes.** A relay sees each frame's source address. A room is one set of receivers it forwards
to. When frames of one stream id reach one room from two source addresses, the relay:

- MUST NOT forward the later source's frames of that id to that room
- MUST tell the later source with a HELLO of role 4, *clash* (section 5.1), whose `stream` is the clashing id

The later source is the one whose first frame on that id arrived second.

A sender that receives a clash HELLO for one of its streams picks a new random id for it and sends its MAP again. The
relay keeps refusing the old id from that source until it falls silent for the relay's stale timeout.

A relay never rewrites a frame (section 5.4), so refusing is the only remedy in band. A receiver that is told one source
for several senders SHOULD do the same.

Where sources do merge, n streams on random u16 ids clash with probability about 1 - exp(-n(n-1)/131070):

| streams | clash probability |
| --- | --- |
| 10 | 0.07 % |
| 32 | 0.75 % |
| 100 | **7.3 %** |

A receiver behind a relay cannot see a clash itself. The relay's rule above is what keeps two senders on one id from
interleaving into one stream.

Random means random at every start. A device whose generator is seeded the same way at every boot picks the same id
every time. Its restarts then depend on the restart rules of section 6.3.

Flags (byte 0, low nibble):

| bit | value | name | meaning |
| --- | --- | --- | --- |
| 0 | 0x1 | X | an extension follows the head (section 2.1) |
| 1 | 0x2 | I | irregular timing: a SAMPLES frame carries one offset per sample |
| 2 | 0x4 | R | redundant: the first r samples, events or MIDI messages repeat the end of the previous frame |
| 3 | 0x8 | reserved | MUST be 0. A reader rejects a frame with it set |

`I` is allowed only on SAMPLES, `R` only on SAMPLES, EVENTS and MIDI (section 4.4). Either flag on another known type
is a reject.

On a type the reader does not know (section 2.2) the reader checks the head and nothing after it:

- the frame size (section 1.2)
- the version
- the reserved bit 3: set is a reject
- the clock: finite
- with X, the extension's length: its words must fit in the frame, else a reject

`I` and `R` are not checked and the body is not read.

So byte 0 reads `0x10` for a plain frame, `0x12` irregular, `0x14` redundant, `0x16` both, `0x11` with an extension.

### 2.1 Extension (only when X is set)

| offset | size | field |
| --- | --- | --- |
| 16 | u16 | extension type |
| 18 | u16 | length in 32 bit words, `w` |
| 20 | 4w bytes | extension data |

The body starts at `B = 20 + 4w`. A reader that does not know the extension type skips its data and reads the body as
usual (RTP's idea, RFC 3550 5.3.1). There is at most one extension block per frame. An extension type that needs
several items defines its own layout inside its data. Without X, `B = 16`.

| extension type | name | status |
| --- | --- | --- |
| 0 | | unassigned |
| 1 | auth | reserved: a key id and a MAC over the frame. The layout is not defined yet |
| 2 to 65535 | | unassigned |

**Authentication.** v1 frames carry none and no encryption. Anything beyond a trusted local network MUST run over
transport security, one of:

- WSS (WebSocket over TLS) for WebSocket
- DTLS for UDP
- a relay that holds keys outside the frame, on a link that is itself protected. The v2in relay put an 8 byte key in
  front of each datagram.

A receiver that drives hardware MUST NOT accept frames from the internet without one of these.

Implementations MUST NOT invent cryptography for this protocol. A MAC, if one is ever defined for type 1, uses an
established construction and key management. Type 1 stays reserved. A reader that does not implement it skips it like
any extension.

**No extension is critical, and none ever will be.** Every unknown extension is skipped and the frame is read. So a
skipped extension fails open: an old reader plays the frame as if the extension were not there.

Anything that a reader must understand before it may act on the data is a **new frame type** (section 2.2), never an
extension. Examples are a MAC that must be checked, or a meaning that changes how values are read. An unknown type
fails safe: an old reader skips it and plays nothing.

So type 1 protects nothing for a reader that does not check it. A protected stream that needs old readers to stay
silent is sent as a new type.

### 2.2 Unknown types

A frame whose version is 1 and whose type the reader does not know is **skipped, not rejected**: the reader ignores it
and keeps the connection. This lets v1.x add types without a version change.

### 2.3 Versions

- **v1.x** is any addition an old v1 reader can skip without misreading: a new type (skipped, section 2.2), a new
  extension type (skipped, section 2.1), a new MAP key (ignored), a new event kind (ignored by a player). A new flag
  comes only as an extension type, because flag bit 3 is a reject.
- **v2** is any change to the meaning of bytes v1 already defines: a field moved, widened or reinterpreted, a rule
  relaxed in a way an old reader would reject or misread.
- A reader rejects a frame whose version it does not know, whatever follows the head.

## 3. Types

| type | name | section | kind |
| --- | --- | --- | --- |
| 0 | reserved | | |
| 1 | SAMPLES | 4.1 | data |
| 2 | EVENTS | 4.2 | data |
| 3 | MAP | 4.3 | data |
| 4 | MIDI | 4.4 | data, v1.x |
| 5 to 15 | unassigned data types | | |
| 16 | HELLO | 5.1 | transport |
| 17 | PING | 5.2 | transport |
| 18 | PONG | 5.3 | transport |
| 19 | CLOCK | 5.4 | transport |
| 20 | REPORT | 5.5 | transport |
| 21 to 255 | unassigned | | |

The data types are the format. The transport messages (section 5) are a separate, optional layer. A relay, a file
recorder or a receiver that is told its offset another way does not need them.

## 4. Data types

### 4.1 SAMPLES (type 1)

k consecutive samples of n channels. Body at `B`:

| offset | size | field | rule |
| --- | --- | --- | --- |
| B+0 | u8 | n, channels | 1 to 255 |
| B+1 | u8 | format | 1 `f32`, 2 `i16`, 3 `i24`; anything else is a reject |
| B+2 | u16 | map id | 1 to 65535 names a MAP; 0 means no map, raw values (below) |
| B+4 | u8 | k, samples in this frame, repeats included | 1 to 255 |
| B+5 | u8 | r, how many of the k are repeats | 0 unless R; with R, 1 to floor(k/2) |
| B+6 | u16 | reserved | MUST be 0 on send; a reader ignores it |
| B+8 | 4k bytes, only with I | k x i32 offsets | the first MUST be 0; never decreasing |
| then | k x n x size | values | sample major: sample 0 channel 0, sample 0 channel 1, ... |

The length MUST be exactly `B + 8 + (I ? 4k : 0) + k x n x size`, where size is 4, 2 or 3.

- **Numbering.** Sample i of the frame is `seq + i` (mod 2^32).
- **Timing.** Without I, sample i is at `clock + i x 1e6 / rate`, with `rate` from the stream's map. With I, sample i
  is at `clock + offset[i]`.
  - **A sender of regular frames (no I, k above 1) MUST describe the stream with a MAP that gives a rate.**
  - **A sender of map id 0 MUST set I on every frame of k above 1.**
  - A frame of k 1 needs no period.
  - Sample clocks are computed in f64 exactly as written above, with no rounding to whole microseconds. f64 resolves a
    Unix epoch clock in microseconds to 0.25 us. That is the timestamp's resolution, not how closely two machines
    agree (section 6.5).
- **Deprecated: a regular frame with map id 0.** A receiver still accepts a regular frame of k above 1 with map id 0.
  - It learns the period from two frames of the stream: their clock difference divided by their seq difference.
  - It holds the frame until a second one gives the period.
  - The pair that gives the period is the first frame held and the first later one with a higher seq (within 2^31)
    and a later clock.
  - If the first two arrive swapped, the swapped pair gives nothing and playing starts with a third frame.
  - A later version may stop accepting such frames.
- **Redundancy (R).** The first r samples repeat the last r samples of the stream's previous frame, so `seq` and
  `clock` are those of the first repeated sample.
  - r MUST NOT exceed the new samples (`2r <= k`). Redundancy never costs more than the new data (RFC 2198's rule).
  - A receiver keeps the first copy of each seq and drops the rest.
- **Values.**
  - `f32` carries the value in the channel's unit and MUST be finite. NaN and infinity are rejects.
  - `i16` and `i24` carry a normalised value: `x = raw / 32767` or `raw / 8388607`, clamped to -1.
  - With `min` and `max` in the map the value is `min + (x + 1) / 2 x (max - min)`.
  - Otherwise (no min and max, or map id 0) it is x, in -1..1.
  - A channel with only one of min and max is treated as having neither.
  - max below min is allowed and inverts the scale. max equal to min makes every value min. Both follow from the
    formula.
- **n and format** repeat what the map says, so a frame can be parsed and skipped with no map.
  - A frame whose map id, n or format does not match the receiver's current map for the stream is **held** until a
    matching map arrives. This is how a stale map is detected.
  - The hold is bounded: the reference keeps 64 frames per stream and drops the oldest, counting them stale.
- **No map (map id 0).** The frame is played without a map and never held for one.
  - `f32` values play as they are. `i16` and `i24` are scaled to -1..1.
  - Channels are known by their index from 0, the stream by its id. The OSC bridge sends
    `/<stream id>/<channel index>`.
  - A MAP that arrives later for the stream takes over from its first matching frame.

Size at 1 kHz, 4 channels f32, k 10: 16 + 8 + 160 = 184 bytes a frame, 100 frames a second.

### 4.2 EVENTS (type 2)

Gates, triggers and notes at exact times, on their own stream id. Body at `B`:

| offset | size | field | rule |
| --- | --- | --- | --- |
| B+0 | u8 | m, events in this frame, repeats included | 1 to 255 |
| B+1 | u8 | r, repeats | as for SAMPLES: 0 unless R; with R 1 to floor(m/2) |
| B+2 | u16 | map id | 1 to 65535 names a MAP; 0 means no map, and the channel is just an index |
| B+4 | m x 12 | events | below |

Each event, 12 bytes:

| offset | size | field | rule |
| --- | --- | --- | --- |
| 0 | i32 | offset, microseconds from the head clock | 0 or more, never decreasing within the frame |
| 4 | u8 | channel | index into the map's channels |
| 5 | u8 | kind | 1 gate, 2 trigger, 3 note on, 4 note off; 0 is a reject; 5 to 255 are valid and ignored by a player that does not know them |
| 6 | u16 | note | the note number for kinds 3 and 4, else 0 |
| 8 | f32 | value | gate: 0 off, anything else on at that level; trigger: amplitude; note on: velocity 0 to 1; note off: release velocity. MUST be finite |

The length MUST be exactly `B + 4 + 12m`. Event i is number `seq + i`, at `clock + offset`. The I flag is a reject.
A writer gives the first event offset 0 (section 2). A reader accepts any first offset of 0 or more and times every
event by `clock + offset` alike.

There are four kinds and no more are planned for v1. Any other MIDI message travels in a MIDI frame (section 4.4),
not as an event kind. The note field is a u16 so a note number can index an MPE or microtonal table.

A value that steps at an exact time is not an event. It is a SAMPLES value:

- **On a hold channel**, whose map says `interp: "hold"` (section 4.3), each sample takes effect at its own clock and
  holds until the next one. One sample makes the step.
- **On a linear channel** (the default), a single sample at the step's time would ramp toward the new value from the
  previous sample, starting before the step. There a step is two samples at one clock, the old value and the new
  value: an I frame with offsets 0 and 0. At and after that clock the later of them plays (section 6.2).

A reader that predates `interp` ramps a hold channel. That is the old behaviour, not a misreading.

**Redundancy.** A single event cannot carry a repeat under `2r <= m`. So on a datagram transport a sender SHOULD send
every EVENTS frame twice, a few milliseconds apart.

- The copy carries the same seq and the receiver drops it.
- This is the recommended practice. The reference sender does it with a 5 ms gap.
- R on EVENTS keeps the `2r <= m` rule and stays available for frames of several events.

Events are sent when they happen. So a receiver cannot see a lost last event until the next one, or until the next MAP
of the stream (its seq is the next event number, section 4.3). Seeing the loss does not recover the event. Section 6.4
says what a lost gate off or note off leaves behind.

### 4.3 MAP (type 3)

What a stream is. Sent when a stream starts, when it changes (with a new map id), and re-sent periodically for UDP (the
reference sends it every second). Body at `B`:

| offset | size | field | rule |
| --- | --- | --- | --- |
| B+0 | u16 | map id | 1 to 65535; 0 is a reject, since 0 means no map |
| B+2 | u16 | L, JSON length in bytes | |
| B+4 | L bytes | UTF-8 JSON object | MUST be valid UTF-8 and a JSON object (RFC 8259), with no byte order mark |

The length MUST be exactly `B + 4 + L`. The head's `stream` is the stream described, `seq` is the stream's next sample
or event number at the time of sending (so a receiver counts trailing loss), and `clock` is the sender's clock when sent.

The JSON:

```json
{ "name": "desk", "kind": "samples", "rate": 1000, "format": "f32",
  "channels": [
    { "name": "pitch", "node": "keys", "port": "cv-out", "unit": "V", "min": -5, "max": 5, "voct": 1 },
    { "name": "cutoff", "unit": "V", "min": 0, "max": 10 } ] }
```

| key | required | meaning |
| --- | --- | --- |
| name | yes | the stream's name, a non empty string (the OSC bridge uses it as the first address part) |
| kind | yes | `"samples"` or `"events"` |
| rate | samples | samples per second, a finite number above 0 (a JSON number too large for a double, such as `1e999`, is infinite and a reject) |
| format | samples | `"f32"`, `"i16"` or `"i24"` |
| channels | yes | 1 to 255 objects; for samples their count is n |
| channels[].name | yes | non empty string |
| channels[].node, port, unit | no | strings: where the channel comes from, and its unit |
| channels[].min, max | no | finite numbers: the channel's range in its unit (and the integer formats' scale) |
| channels[].voct | no | volts per octave, a finite number |
| channels[].clamp | no | `[lo, hi]`, two finite numbers with lo <= hi, in the channel's unit: a safety limit (section 6.1) |
| channels[].slew | no | a finite number above 0: the most the channel may change per second, in its unit (section 6.1) |
| channels[].interp | no | a string: `"hold"` holds each sample until the next (a step at the sample's clock); `"linear"` and any other string interpolate linearly (section 6) |
| channels[].rest | no | a finite number, in the channel's unit: the value the channel rests at, which a receiver MAY use as its fallback when the stream goes silent (section 6.3) |

A MAP that breaks a rule in this table is a reject. Keys not listed are allowed and ignored, so a studio can add its own.

Keys added in v1.x:

- `clamp` and `slew`. A reader that predates them ignores them as unknown keys and limits nothing. A reader that knows
  them rejects a MAP whose `clamp` or `slew` breaks its rule, because a safety limit that cannot be read must not be
  dropped quietly.
- `interp` and `rest`, the same way. An `interp` that is not a string is a reject. A `rest` that is not a finite number
  is a reject. An unknown `interp` string interpolates, so a value added later degrades to a ramp in this reader.

Two more rules for the JSON:

- **A key given twice** in one object keeps its **last** value, at every level (the map and each channel), as
  `JSON.parse` does. RFC 8259 section 4 leaves it open. A scanner records each key it cares about as it passes and
  overwrites it, which needs no memory of the other keys. A writer SHOULD NOT write a key twice.
- **A byte order mark** has no special meaning. U+FEFF (`EF BB BF`) is not JSON whitespace, so a MAP whose JSON
  starts with one is a reject (`json`). RFC 8259 section 8.1 says a writer MUST NOT add one. Nothing has to strip it.
- **Nesting** is at most **32** objects and arrays deep, the outer object counting 1. Deeper is a reject (`json`), so a
  reader with a fixed stack and one with none judge every MAP alike. A map needs 3.

**Map ids are immutable.** Within a stream, a sender MUST NOT send different JSON under a map id it has used.

- A changed map gets a new map id. Re-sending the same map keeps its id.
- A MAP's `clock` is its send time and MUST NOT go backwards within a stream (section 6.5).
- A receiver orders maps by `clock`, never by id (the lifecycle below). So ids need not increase and nothing wraps.
- A sender that has used all 65,535 ids in one stream starts a new stream id.

**Lifecycle.** What a receiver does with each MAP frame, in this order:

1. **A restart.** If the MAP's `clock` is more than R before the newest clock the receiver has seen on the stream (any
   sample, event or MAP), the sender has restarted with a clock that went back (a clock counted from boot). The
   receiver starts the stream afresh, as at the stale timeout (section 6.3), and takes the MAP.

   R is a receiver setting. The reference uses 1 second (`restartBack`).

2. **A delayed copy.** Otherwise, a MAP whose `clock` is earlier than the current map's is a copy delayed past a newer
   one, and is ignored. It changes nothing, not even the stream's next seq.
3. **A change of shape.** A MAP whose kind differs from the current map's, or for samples whose channel count or
   format differs, starts the stream's playout afresh. Samples and events buffered under the old map and not yet
   played are dropped. The output is empty until a sample of the new map plays.
4. **Otherwise** (the same shape, under the same or a new map id) the MAP replaces the JSON (names, ranges, limits,
   `interp`) and keeps the buffer, so a deliberate change plays on without a gap. Samples already buffered keep the
   values they were scaled to when they arrived.

- Frames of a map id other than the current one are held (section 4.1) and played when a MAP with their id arrives.
- A MAP whose clock equals the current one's is taken, so a sender whose clock does not advance between re-sends is
  not ignored.
- Rule 1 and the stale timeout together catch a restart on the same id (section 6.3).
- Rule 2 assumes that a copy is delayed by less than R. A copy delayed by more than R looks like a restart.

### 4.4 MIDI (type 4, v1.x)

Any MIDI 1.0 message except a SysEx message longer than 1024 bytes, timed on the shared clock, on its own stream id. An
old v1 reader skips the type (section 2.2).
Body at `B`:

| offset | size | field | rule |
| --- | --- | --- | --- |
| B+0 | u8 | m, messages in this frame, repeats included | 1 to 255 |
| B+1 | u8 | r, repeats | as for EVENTS: 0 unless R; with R 1 to floor(m/2) |
| B+2 | u16 | reserved | MUST be 0 on send; a reader ignores it |
| B+4 | m records | messages | below, one after another, no padding |

Each record, 6 + L bytes:

| offset | size | field | rule |
| --- | --- | --- | --- |
| 0 | i32 | offset, microseconds from the head clock | 0 or more, never decreasing within the frame |
| 4 | u16 | L, the message's length in bytes | 1 to 1024 |
| 6 | L bytes | one whole MIDI 1.0 message | below |

The length MUST be exactly `B + 4 + sum(6 + L)`. Message i is number `seq + i`, at `clock + offset`. The I flag is a
reject. A frame of 1024 byte messages holds at most 63 of them (section 1.2).

A message is one complete MIDI message, as the MIDI 1.0 Detailed Specification defines it:

- **It starts with its status byte** (80 to FF). **Running status is not allowed**. These are rejects (`status`):
  - a record whose first byte is a data byte (00 to 7F)
  - an undefined status (F4, F5, F9, FD)
  - a lone F7
- **Its length is the status's**:
  - 3 for 8n, 9n, An, Bn, En and F2
  - 2 for Cn, Dn, F1 and F3
  - 1 for F6 and the real-time bytes F8, FA, FB, FC, FE, FF

  Every byte after the status is a data byte. Anything else is a reject (`midi`), so two messages in one record are a
  reject.

- **SysEx** starts with F0, ends with F7, holds only data bytes between them and is at most **1024 bytes**, F0 and F7
  included. Anything else is a reject (`sysex`). A real-time byte goes in a record of its own, never inside a SysEx.

**SysEx is off by default in every receiver.** A receiver drops a valid SysEx message and counts it unless its owner
allowed SysEx (the reference: `receive --midi-sysex`). SysEx can overwrite an instrument's memory: patches, sessions,
firmware.

The 1024 byte limit keeps a frame small and still carries a patch dump of most instruments. A larger dump is not a live
control and does not belong on this wire.

A receiver plays MIDI out as it plays events (section 6):

- each message at `clock + offset + D` on the shared clock
- late ones by the same rule
- repeats (by seq) dropped

A MIDI output passes the bytes through unchanged. An output that cannot carry MIDI (OSC, a DAC) ignores the stream. On
UDP a sender SHOULD send each MIDI frame twice, as EVENTS.

**Why this layout.** The 12 byte event slot holds at most 3 MIDI bytes (channel and note). An f32 value cannot carry
raw bytes because it must be finite.

The alternative is a MIDI event kind for 3 byte messages plus a second frame type for SysEx. That gives a C implementer
two paths and two sets of rules for one stream.

One record shape (offset, length, bytes) carries every MIDI message. A reader:

- walks the records with one loop
- checks each message with one function
- skips a frame without knowing MIDI

The length is a u16 because a u8 cannot hold a 1024 byte SysEx. There is no padding, because nothing in a frame is
padded (section 1) and every field is read byte by byte. A MIDI frame needs no MAP: the bytes describe themselves, and
a stream's id names it.

## 5. Transport messages (optional)

These carry the clock and the receiver's feedback. They are not needed to read data frames. Each has a fixed length
(except HELLO). The X flag is allowed. I and R are rejects.

### 5.1 HELLO (type 16)

| offset | size | field |
| --- | --- | --- |
| B+0 | u8 | role: 1 sender, 2 receiver, 3 both, 4 clash (from a relay, below); 0 is a reject; 5 to 255 are valid and mean a role this reader does not know |
| B+1 | 3 bytes | reserved, 0 |
| B+4 | rest | a name, UTF-8 (may be empty; invalid UTF-8 is a reject; a leading U+FEFF is part of the name, not stripped) |

A receiver behind NAT sends HELLO to a relay or a sender so that frames can come back to it. A sender sends it to keep
its address fresh at a relay. `stream`, `seq` and `clock` are the sender's choice (the reference sends 0, 0, now).

Role 4, **clash**, is sent by a relay to a source whose stream id is already in use in a room by another source
(section 2).

- Its `stream` is that id.
- `seq` counts the relay's clash messages.
- `clock` is the relay's send time.
- The name MAY say which room.

Role 4 is a v1.x addition. A reader that predates it reads it as a role it does not know and ignores it. So a sender
that predates it is refused without being told, as before.

### 5.2 PING (type 17)

The head alone (16 bytes, or 16 plus an extension).

- `stream` names the asker's stream (or 0).
- `seq` is the ping's number.
- `clock` is the asker's send time t0.

### 5.3 PONG (type 18)

| offset | size | field |
| --- | --- | --- |
| B+0 | f64 | t0, the ping's clock, copied |
| B+8 | f64 | t1, when the ping arrived, on the answerer's clock |

The head's `stream` and `seq` are the ping's. Its `clock` is t2, when the answer left. t0 and t1 MUST be finite (a
reject, `value`). With t3 the arrival of the PONG on the asker's clock (NTP, RFC 5905):

    rtt    = (t3 - t0) - (t2 - t1)
    offset = ((t1 - t0) + (t2 - t3)) / 2      the answerer's clock minus the asker's

**Estimator.**

1. Keep the last 120 results.
2. Take the third with the smallest rtt.
3. The offset is the median of their offsets.

The single fastest ping is not used alone. With jitter in both directions it is often fast one way only. v2in measured
that as a -3.1 to +10.6 ms error on a jittered line where the truth was 0.05 ms.

### 5.4 CLOCK (type 19)

| offset | size | field |
| --- | --- | --- |
| B+0 | f64 | offset, microseconds: the peer's clock minus this sender's clock |
| B+8 | f64 | rtt, microseconds, of the fastest ping the estimate used |

A sender that pinged a receiver (or a relay) tells it the result, so the receiver can put the sender's clocks on its
own: `receiver time = sender clock + offset`.

- `stream` 0 means every stream from this source. Another value applies to that stream only.
- `seq` counts CLOCK messages.
- `clock` is the send time.
- The reference sends it after the first estimate and then every second.
- offset and rtt MUST be finite (a reject, `value`). Nothing else about them is checked.

The CLOCK that arrived last gives the offset the receiver moves toward. There is no comparison of its `seq` with the
previous one's and no expiry, so a delayed CLOCK can briefly pull toward an older offset. Section 6.5 says how fast
playout follows a change.

**Through a relay** the clock has two legs. The sender pings the relay and the relay pings the receiver (or each end
pings the relay), and the receiver adds the two offsets.

A relay never rewrites a frame, clocks included. So a frame is the same bytes at both ends, and a MAC over it
(section 2.1) can survive the relay.

### 5.5 REPORT (type 20)

A receiver's report on one stream (the head's `stream`), sent back to its sender, as RTCP's receiver report (RFC 3550
6.4.1), so a sender can raise its batching or redundancy when a line gets worse.

| offset | size | field | meaning |
| --- | --- | --- | --- |
| B+0 | u8 | fraction lost | samples lost since the previous report, in 1/256, 0 when none or when duplicates outnumber losses |
| B+1 | u8 | reserved, 0 | |
| B+2 | u16 | late fired | events that arrived late but within the receiver's threshold and were still fired (section 6), cumulative, wraps at 2^16 |
| B+4 | i32 | cumulative lost | expected minus received since the stream began (signed, as RTCP's) |
| B+8 | u32 | highest seq | the extended highest sample or event number received, mod 2^32 |
| B+12 | u32 | jitter, microseconds | RFC 3550 A.8 on the transit of each frame's last sample: `J += (|D| - J) / 16` |
| B+16 | u32 | late | samples that arrived after their playout time, and events dropped for arriving more than the threshold late, cumulative |
| B+20 | u32 | recovered | samples or events received only as a repeat, cumulative |

`seq` counts reports. `clock` is the receiver's send time. The reference sends one per stream twice a second.

Counting, as the reference does it:

- A sample or event whose seq was already received is not counted again. That covers a repeat, a redundant copy and a
  duplicate datagram. So duplicates never make `cumulative lost` negative in the reference. The field stays signed for
  RTCP's reason.
- A sample that arrives after its play time is counted received and `late`.
- An event dropped for lateness is counted received and `late`.
- An event fired late is counted received and `late fired`.
- `recovered` counts samples and events whose first copy to arrive was a repeat.

## 6. Playout

A receiver plays a stream out a **fixed delay** D after its clock, on the shared clock:

    play time (receiver clock) = sample clock + offset + D

- `offset` comes from CLOCK. Until one arrives, a receiver MAY use the smallest `arrival - clock` seen on the stream
  (good on one machine, wrong by the line's minimum delay elsewhere), and SHOULD say so.
- **Between consecutive samples** the value is interpolated linearly, unless the channel's map says `interp: "hold"`.
  Then each sample's value takes effect at its clock and holds until the next sample (zero order hold). On a linear
  channel every sample is a point the line passes through, regular or irregular (section 4.2 says how to step one).
- **On loss** (a gap in seq at the playhead) the receiver either **holds** the last value or **interpolates** to the
  next sample when that sample is already in the buffer. The reference does either (`--mode hold|interpolate`). Hold
  is the default because a held gate stays a gate.
- **Underrun** (nothing after the playhead yet): hold the last value, until the channel's fallback takes over
  (section 6.3).
- **Late**: a sample whose arrival is after its play time is counted late (REPORT) and is not played if the playhead
  has passed it.
- **Events** fire when the playhead reaches their clock. An event that arrives after its play time:
  - fires on the next read when it is at most 10 ms late, and is counted in REPORT's `late fired`
  - is dropped and counted `late` when it is later than that

  A gate off or note off a few milliseconds late is better played than left stuck. A trigger tens of milliseconds late
  is a wrong beat. The threshold is a receiver setting (the reference's `--event-late`, default 10 ms).

- **Choosing D.** It has to cover:
  - the line's jitter
  - the batch wait: (k - 1) / rate for the first sample of a batch
  - with redundancy, the wait for the next frame: a repeated sample arrives up to one frame period later

  On v2in's emulated lines, 20 ms of playout over the line's own delay left 0.80 % of arrived frames late on the worst
  (35 ms, 5 % loss). 40 ms left 0.01 % or less on every line.

### 6.1 Safety limits

A channel MAY carry limits:

- `clamp`: a value outside `[lo, hi]` becomes `lo` or `hi`
- `slew`: the most the value may change per second, in the channel's unit

A receiver applies them to every samples channel **before any output** (a DAC, MIDI, OSC, anything), after the playout
of section 6 and on the receiver's clock:

    y = the previous output moved toward x by at most slew x (now - then)    (no previous output, or no slew: y = x)
    y = min(hi, max(lo, y))                                                    (with clamp)

**Start value.** A receiver MAY give a channel a start value of its own (the reference: `receive --limit
<channel>:<lo>..<hi>@<slew>=<start>`). It is the channel's previous output before the first sample. The first output is
the start value (clamped), and from the next output on the channel slews from there.

A receiver that drives hardware SHOULD set one on every channel with a slew, at the value the hardware rests at. Then
the first sample ramps instead of stepping from whatever the hardware held.

So a step becomes a ramp, the clamp is the hard bound, and a channel without limits passes unchanged. Limits apply to
samples channels only. An event's value is not limited, because a clamp would turn a gate off into a gate on.

**The instrument's owner decides, not the remote player.** A receiver that drives hardware **MUST apply limits of its
own**, configured by the instrument's owner, to every channel it outputs. Driving hardware means a DAC, a MIDI port to
an instrument, anything with a physical output. The `clamp` and `slew` a sender puts in its MAP are advisory metadata.

- Any receiver MAY be given limits of its own. The reference: `receive --limit <channel>:<lo>..<hi>[@<slew>][=<start>]`,
  the channel by index or name.
- For a channel it names, the receiver's limit replaces the map's clamp and slew together.
- The map's limits apply only to channels the receiver did not name.
- A receiver keeps each channel's last output when a MAP is re-sent or its limits change. So a new limit slews on from
  where the channel is and never lets a step through.

**Limits are not a safety guarantee.** They are three different things, and only the last protects anything physical:

1. *Sender metadata*: `clamp` and `slew` in the MAP. Advisory:
   - a receiver that predates them ignores them
   - a sender can change them
   - a receiver that has not yet received a MAP (map id 0, or frames released from the hold) has none
2. *Receiver-local limits*: the receiver's own setting, which replaces the map's for the channels it names and which
   nothing on the wire can change or switch off. This is the layer an instrument's owner configures.
3. *Hardware protection*: resistors, clamping diodes, a limited supply on the output stage. A receiver cannot replace
   it: software can crash, stall with an output held (section 6.3), or be the wrong version.

Where the limits do not reach, as specified and as the reference does it:

- Without a start value the **first** output of a channel is not slewed (there is no previous output), only clamped.
  So its first value can step from whatever the hardware held before.
- Events are not limited at all.
- A held value under an underrun stays where it is, inside the clamp, until the channel's fallback (section 6.3). The
  limits then slew and clamp the fallback like any value.

A clamp and a slew on one channel combine in the order above (slew, then clamp), so the clamp always wins. Nothing here
is a certification of any kind.

### 6.2 Order, repeats and sequence numbers

- **Extending seq.** A receiver turns each u32 seq into an unbounded number by taking the value nearest the highest
  extended seq seen so far, from the cycle below, the same cycle or the cycle above (RFC 3550 A.1's idea).
  - The first seq of a stream is placed one cycle up (the reference adds 2^32). So a frame from just before a wrap
    that arrives after the first one still extends below it rather than 2^32 above.
  - Samples are ordered by extended seq.
- **Repeats.** A receiver keeps the first copy of each extended seq and drops every later one (section 4.1), so an
  event fires at most once however many copies arrive. A seq more than a window behind the highest is dropped as
  old.
  - The reference's window is 65,536 (`src/stats.mjs`).
  - Its event playout remembers the last 4,096 event seqs. The C core's `vg_event_playout` remembers 256 by default
    (`VG_EVENT_SEEN`).
  - A conforming receiver MAY use a smaller window and SHOULD remember at least the seqs that can still arrive within D
    plus the event threshold.
- **Equal clocks, events.** Events due at one read fire in clock order, and events with equal clocks in seq order,
  whatever order they arrived in. One frame's events are numbered in their order in the frame.
- **Equal clocks, samples.** Two samples at one clock (irregular offsets may repeat) are a step. Before that clock the
  line runs toward the first of them. At and after it the later one (by seq) plays.

### 6.3 Stream lifecycle

These are receiver behaviours, the same in every conforming receiver unless marked as the reference's choice.

- **Start.** A stream exists from its first frame. Data frames that arrive before their MAP are held (section 4.1)
  and played when it arrives, each by the late rules of section 6. So a receiver that joins late starts at the next
  MAP re-send (at most a second in the reference). It plays from the first sample that is not yet behind its playhead.
- **Late join and state.** A receiver that joins after a gate opened or a note started has not seen it and does not
  know it is on. It learns the state only from the next event on that channel. v1 sends no snapshot of state.
- **Silence.** A stream is silent from the arrival of its last frame (any data frame or MAP). Three receiver settings,
  all the instrument's owner's, apply to it:
  - **Fallback, per output channel**: a timeout and what the channel does after it. The timeout defaults to the stale
    timeout. What it does is one of:
    - *hold*: keep the last value
    - *a value* in the channel's unit
    - *rest*: the `rest` value its map gives (section 4.3), and hold when the map gives none

    The fallback value goes through the channel's limits (section 6.1), so a slew turns the move into a ramp. A
    receiver that drives hardware SHOULD configure a fallback for every output. The reference's default is hold, so a
    receiver configured with nothing behaves as before.

  - **Stale timeout** (the reference: 3 seconds, `stale`): after this much silence the stream is stale.
    - A samples read reports the state `stale`.
    - Every gate and note the receiver holds open on an events stream is closed (section 6.4).
    - The next frame to arrive starts the stream afresh. Its sequence numbers, its buffers, its held frames, its learned
      period and its transit estimate are dropped, so a new sender on the same id is not taken for repeats.
    - The map, the limits (each channel's last output) and the last values played are kept. So an output holds where
      it was until the first new sample plays, and then slews on from there.

    A stale timeout SHOULD be longer than the MAP re-send period (a second in the reference), so that a quiet events
    stream is not taken for a dead one.

  - **Forget timeout** (the reference: 60 seconds, `forget`): after this much silence the receiver drops the stream
    whole, map and limits included. A later frame on the id starts a new stream with nothing held over.

  The reference receivers follow these settings: the JS receiver, `vgrx` on Linux, the Pico firmware and VCV RX.
- **Restart.** A sender that restarts picks a new random stream id (section 2), and its old stream simply falls silent
  at the receiver.

  It may instead restart on the **same** id (a fixed id, or a generator seeded the same at every boot) and number from
  0 again. Then two rules start the stream afresh:

  - the stale timeout above, when the restart took longer than it
  - the MAP rule of section 4.3, when the sender's clock went back by more than R (a clock counted from boot), since a
    sender sends its MAP first (section 7)

  **One case is left, as a limitation**: a sender that restarts within the stale timeout with a clock that kept
  counting (a Unix epoch clock).

  - It is not detected.
  - Its new samples and events are dropped as repeats until its seq passes the old stream's highest.
  - The output glides from the old stream's last value to the first new sample it accepts.

  A sender avoids it by picking a new random id at every start.

### 6.4 State carried by events, and losing it

A trigger is momentary. A gate and a note are state: a gate on stays on until a gate off, a note on sounds until its
note off.

Sending each EVENTS frame twice (section 4.2) makes losing an event rarer. It does not make it impossible, and a gate
off or note off arriving more than the late threshold after its play time is dropped (section 6).

A receiver knows an event was lost only when a later event or MAP shows the gap in seq. v1 does not tell it what the
lost event was, so v1 cannot replay it. What a receiver can do is make a lost state fail safe: close.

**Closing on loss.** A receiver has a setting, on by default, that closes what it holds open when it detects that
state was lost (the reference: `closeOnLoss`). Per events stream it keeps:

- every gate it has fired on: a gate event with a value other than 0
- every note it has fired on, by channel and note number

It forgets each one at its gate off or note off. Loss is detected in three ways:

1. **A gap that repeats did not repair.** An event, or a MAP's `seq` (section 4.3), shows that event numbers are
   missing. The gap is lost if it is still missing when the playhead reaches the clock of what showed it (the event
   after the gap, or the MAP's `clock`). A copy that arrives before then fills it and nothing is closed.
2. **A gate or note event dropped for lateness** (more than the late threshold after its play time, section 6), at
   that event's clock.
3. **Silence past the stale timeout** (section 6.3), at the play time of the moment the stream went stale, and a
   restart detected by the MAP rule (section 4.3), at the play time of the MAP's arrival.

At the moment of loss the receiver fires, with the events due:

- a gate off (kind 1, value 0) for every gate it holds open
- a note off (kind 4, value 0) for every note it holds open

They go in order of channel, gates before notes, then note number. They are ordered after events due before that
moment and before events at or after it. So the event that showed a gap fires after the closing: a note on after a
lost note off sounds, and is not closed by its own arrival.

- The reference marks them `lost: true`, with no seq.
- A closing gate off or note off for something that is no longer open is not sent.
- With the setting off, a receiver closes nothing. A lost gate off or note off leaves the gate open or the note
  sounding until the next event on that channel or note.

**Panic.** v1 has no panic or reset on the wire. A frame that closes everything would be a remote control of the
outputs, which section 6.1 leaves with the instrument's owner. A receiver that drives hardware SHOULD give its owner a
local way to do the same at once:

- close every gate and note it holds open as above
- send all notes off on its MIDI outputs
- move every samples output to its fallback (section 6.3)

The reference receivers do not have one yet.

Closing on loss covers gates and notes of EVENTS streams. MIDI streams (section 4.4) are not tracked in v1. A receiver
that plays MIDI MAY send its own all notes off on the same three conditions.

Proposed for v1.x, not part of v1: a periodic state snapshot per events stream, so that state converges after loss
without closing anything that was meant to stay on. plans/plan-v1-freeze.md has its intended shape. RTP-MIDI's
recovery journal (RFC 6295) is the prior art.

### 6.5 Clocks

- **Monotonic.** A sender's clock MUST NOT go backwards within a stream, and SHOULD come from a monotonic source (not
  a wall clock that NTP or a user can step). Its epoch is free (section 1).
  - A receiver's clock, against which play times are computed, has the same requirement.
  - A sender clock that jumps backwards makes its samples late.
  - One that jumps forwards puts samples far in the future, with section 6.6's effect.
- **Offset only.** v1 models the two clocks as differing by an offset: `receiver time = sender clock + offset`. It does
  not model a rate difference.
  - Two crystals 50 ppm apart drift 3 ms a minute, 30 ms in ten minutes. So the offset has to be estimated again and
    again (the reference sends CLOCK every second).
  - A slew of 1 ms per second follows a drift of up to 1,000 ppm.
- **What a new offset does.**
  - The first offset a stream gets from CLOCK applies at once.
  - The transit guess used before any CLOCK (section 6) is never slewed.
  - After that a receiver **slews** a correction. The offset it plays by moves toward the new one by at most S
    microseconds per second of its own clock. The reference uses 1,000, that is 1 ms per second (`offsetSlew`). 0
    applies every correction at once.
  - A correction larger than a step threshold applies at once, as NTP steps rather than slews a large error. It is a
    new clock (a restarted sender), not drift. The reference's threshold is 100 ms (`offsetStep`).
  - While slewing at S below one second per second, play time never runs backwards.
  - When an offset does move the playhead back (a step, or S 0), samples already played are not played again and
    events already fired do not fire again. A samples read **holds** at the playhead (the value there, never empty)
    until the read time passes it again.
  - When it moves the playhead forward, every event in between fires at the next read, in clock order (section 6.2),
    each once.
- **Rate.** A receiver MAY also estimate a rate (a line fitted to its offset history) and correct for it. v1 does not
  specify one, and the reference does not.
- **Asymmetry.** PING and PONG measure the round trip and assume each way takes half. When the two directions differ,
  the offset is wrong by half the difference, and no filtering over many pings can see it. This is a limitation of
  any four timestamp exchange (NTP's too).
- **Resolution is not accuracy.** Clocks are written in microseconds with sub-microsecond resolution (section 4.1).
  None of these is a microsecond:
  - how well a receiver knows the sender's clock, which depends on the line's jitter and asymmetry
  - how well it plays a sample at its play time, which depends on its own scheduling
  - the latency end to end, which is the line's delay plus D
- **Several receivers.** Each receiver plays a stream at its own D on its own estimate of the offset.
  - v1 promises timing that is faithful at each receiver, not that two receivers play an event at the same moment.
  - Receivers that are given the same D and whose offsets are good agree to within the sum of their offset errors.
  - v1 has no shared presentation clock and does not try to.
  - The clock exchange is between two peers. CLOCK carries one offset, so a sender that pings several receivers
    directly sends each its own CLOCK.
  - Where every receiver in a relay room answers one sender's PING, the answers mix in one estimator and the offset
    is wrong. The reference tools keep one estimator per receiver address, so a multicast group on a LAN works, but
    a relay room shows them one address, so they run one receiver per room.

### 6.6 Bounds

A receiver MUST bound everything it keeps per stream, because a sender (or a corrupted but valid frame) decides how
much arrives and when it plays. The reference's bounds:

- 64 held frames per stream, the oldest dropped and counted stale
- a playout of 16,384 samples and 4,096 events per stream in JavaScript. The C core uses whatever buffer the caller
  passes.

When a playout is full:

- the sample playout drops the oldest sample, unless the newcomer would be the oldest
- the event playout refuses the newcomer

Both are counted (`overflow`).

A sample stamped far in the future (a sender clock jump, a bad frame) has a limitation the traces show. Samples play
in seq order, so it stays next in line.

The output creeps toward it while later samples wait behind it, until the buffer fills and pushes it out. With a small
buffer that is short. With a large one it is long.

A receiver MAY drop a sample whose play time is further ahead than its buffer can hold. A horizon rule is open
(plans/plan-v1-freeze.md).

## 7. Senders

- Pick each stream id at random when starting (section 2), and pick again on a clash.
- Number samples one by one per stream from any start. The reference starts at 0.
- Stamp each sample with its own clock. For a regular stream, the sample's nominal time (start + i / rate), so the
  rate in the map is exact. For an irregular one (a sensor read when it reads), set I.
- Send MAP first, again a few times in the first 100 ms on UDP, then periodically. A stream without a map uses map
  id 0, sends none, and sets I on every frame of more than one sample (section 4.1). Never reuse a map id for different
  JSON within a stream (section 4.3).
- On UDP send every EVENTS frame twice (section 4.2).
- Keep a frame under about 1200 bytes so it fits one datagram on any path without fragmentation (section 1.2). Never
  go over 65535, and over UDP never over 65,507. At 8 channels f32, k up to 36 fits.
- Stamp from a monotonic clock (section 6.5), and pick a stream id from a generator that differs between boots. On a
  relay's clash HELLO (section 5.1), pick a new id for that stream and send its MAP again.

### 7.1 Transports

One frame format runs on every transport. The transports differ in what they do under load, and v1 adds nothing to
them.

- **UDP.** Loss, duplication and reordering are expected and handled by the receiver (sections 4.1, 6.2).
  - A stream's rate is fixed by its source, so v1 has no congestion control. A sender does not slow down when the path
    is congested.
  - A REPORT only lets it trade more redundancy or bigger batches for latency.
  - Keep frames small (section 1.2) and pace them as the source produces them rather than in bursts.
- **WebSocket and TCP.** Nothing is lost, but a lost packet holds back everything after it (head of line blocking), and
  a slow path builds a queue.
  - Reliable is not realtime. Samples that arrive after their play time are late (section 6) and are not played,
    however reliably they came.
  - A sender on a reliable transport SHOULD bound its send queue and drop the oldest samples rather than let latency
    grow.
- **Serial and other byte streams.** The u16 prefix (section 1.1) cannot be resynchronised. There is no checksum.
  - A corrupted length under 16 stops the connection.
  - A corrupted length of 16 or more misframes everything after it. The reader goes on taking lengths from the wrong
    bytes, and its frames are rejected (or, by chance, decode as something else) until a length under 16 stops the
    connection.
  - Recovery is closing and reopening the connection. That is enough on USB CDC, which delivers bytes intact.
  - A raw UART uses COBS and CRC-16 (section 1.1), which drops a corrupted frame and resynchronises at the next zero
    byte.

## 8. Conformance

A **reader** conforms when, for the files in `vectors/`:

1. every entry of `valid.json` decodes to exactly its `frame` (an extension's data written as `hex`),
2. every entry of `skip.json` is skipped as an unknown type, not rejected,
3. every entry of `reject.json` is rejected. The `error` field is the reason the reference reader gives; matching it is
   recommended, not required.

**The order of the checks is not normative.** A frame with several faults may be rejected for any of them, so two
conforming readers can give different reasons for one frame. The vectors carry one fault each where it matters.

For EVENTS the reference checks, in order: the flags, the count, the repeats, the length, then each event's kind and
value in order, then the offsets. A reader that checks the offsets first conforms.

A `valid.json` entry marked `decodeOnly` holds bytes no writer produces (a MAP key given twice). It is decoded, not
encoded.

A **writer** conforms when encoding each `valid.json` frame (except `decodeOnly` ones) gives its `hex`. For MAP the JSON
is written compactly with the keys in the vector's order. A writer that orders keys differently conforms when its MAP
decodes to the same object.

The vectors are built by `vectors/make.mjs` from this document's tables with a byte writer of its own, so they are not
the reference encoder's output checked against itself.

### 8.1 Behavioural traces

Decoding is not behaviour. `vectors/traces.json` (built by `vectors/traces.mjs`) holds traces. A trace is a receiver
setting and steps on one virtual receiver clock.

The setting is D, hold or interpolate, the late threshold, and the bounds of section 6.6. Each step is one of:

- a frame arriving: its bytes, and what the receiver makes of it (`map`, `data`, `held`, `clock`, `ignored` or
  `reject:<reason>`)
- a read of a samples stream: values and state (`ok`, `hold`, `gap` or `empty`)
- a due call on an events stream: the events fired, in order
- a probe of a stream's buffers

The expected outputs were worked out from this document, not recorded from an implementation. A receiver's values
match within 1e-6.

A trace's config also carries the receiver settings of sections 6.1 to 6.5: `closeOnLoss`, `stale`, `forget`,
`fallback` and `fallbacks`, `limits` with start values, `restartBack`, `offsetSlew`, `offsetStep`. They are at the
reference defaults unless the trace is about one of them. A receiver under test is configured with them.

Each trace has a status:

- **defined**: this document states the behaviour and means it.
- **limitation**: this document states the behaviour and states it as a limitation (sections 6.3, 6.6), open to change.
- **pending**: this document does not decide. The trace runs, with nothing expected. None is pending since the v1
  freeze decisions (`notebook/spec-history.md`).

A receiver conforms when it matches every defined trace of its profiles (section 8.2). Matching the limitation traces
says it behaves as the reference does today.

`test/traces.test.mjs` runs them through the JavaScript receiver, and `c/trace.c` through a receiver built on the C
core. Both pass every trace. Each fails a trace when the behaviour that trace pins is broken on purpose.

### 8.2 Profiles

A profile is a set of features that an implementation either has whole or does not claim. There is no negotiation.

- A peer learns another's profiles from what it sends. A sender that sends MAP frames has the MAP profile.
- A reader skips what it does not implement by the rules of section 2.

**Core sender.** It sends SAMPLES frames:

- of one stream id
- numbered by seq
- stamped from a monotonic clock
- in `f32` or `i16`
- with map id 0 and the I flag set on every frame of more than one sample, or with a MAP, which then makes it a MAP
  sender too

It needs no JSON writer, no MIDI, no PING, CLOCK or REPORT. It conforms when it can encode the `valid.json` SAMPLES
vectors of its formats byte for byte (section 8).

**Core receiver.** It:

- decodes every type's head and skips unknown types and unknown extensions (section 2)
- plays SAMPLES with map id 0, and with a MAP for `rate`, `format`, the channel count, `min` and `max`, `interp` and
  `rest`
- takes an offset from CLOCK and otherwise from the smallest transit
- extends seq and drops repeats (section 6.2)
- holds frames for their map within a bound (sections 4.1, 6.6)
- plays out at a fixed delay with hold over loss and underrun
- follows the MAP lifecycle (section 4.3)
- applies the stale and forget timeouts, fallbacks, restart and the offset slew (sections 6.3, 6.5)
- when it drives hardware, applies limits of its own with start values (section 6.1)

It conforms when it passes every defined trace whose profile is `core` (28 of the 39 in `vectors/traces.json`) and
decodes every SAMPLES, MAP and CLOCK vector as section 8 says.

Appendix A walks a core sender and the parts every receiver has, from this document alone.

`docs/minimal-receive.mjs` is those parts in about 100 lines with no library, checked against the SAMPLES and MAP
vectors by `test/minimal.test.mjs`. It holds rather than interpolates, guesses the offset from transit and has no lifecycle,
timeouts or limits. So it is not a conforming core receiver.

**Optional profiles**, each of which adds to the core:

| profile | adds | traces |
| --- | --- | --- |
| events | EVENTS frames, the late event rule (section 6), closing on loss (section 6.4) | every trace whose profile is `events` |
| MIDI | MIDI frames (section 4.4), SysEx off by default | the MIDI vectors |
| clock exchange | PING, PONG, CLOCK sending, the estimator (section 5.3) | none; the estimator's answers are in `c/vectors.h` |
| report | REPORT (section 5.5) | none |
| redundancy | sending R repeats and EVENTS twice (sections 4.1, 4.2); every receiver reads them already | the R vectors |
| relay | forwarding without rewriting (section 5.4) and the clash rule (section 2) | none yet |
| serial | the u16 prefix, or COBS and CRC-16 on a raw UART (section 1.1) | `test/stream.test.mjs`, `c/test.c` |

## 9. What was taken from existing specs

- **RTP** (RFC 3550): the head's shape (version, flags, type, a stream id per stream, sequence, timestamp of the first
  sample), the extension with a length in 32 bit words, and the receiver report's fields. Not taken: big endian, the
  separate RTCP protocol and port, one session per medium.
- **RFC 2198**: redundancy as earlier data repeated in a later packet, never more than the primary.
- **NTP** (RFC 5905): the four timestamp offset and round trip.
- **OSC 1.0**: not on the wire. The kit's OSC bridge (`src/osc.mjs`) hands played out values to any OSC host:
  - by default a value only when it changed, at most 200 Hz per address
  - with `--osc-steady <Hz>`, every channel's current value every period
  - events at once

## 10. Change classes and history

Every change to this draft has a class:

- **doc** changes no byte and no reader's verdict.
- **receiver** changes what receivers do with frames they already accept. No byte changes, but it is observable, so it
  is in the traces.
- **v1.x** is an addition an old reader skips or ignores (section 2.3).
- **sender** is a new MUST on senders that changes no reader.
- **v2** changes the meaning of bytes v1 already defines. No change so far is v2.

How each rule was decided, with its reasons, is in `notebook/spec-history.md`. It was moved there verbatim on
2026-12-07 so that this document holds rules. It has:

- the thirteen questions decided on 2026-12-06 (formerly section 10)
- the six rules stated for the C core (11)
- the v1.x additions of MIDI frames and safety limits (12)
- what the protocol review of 2026-12-06 made explicit (13)
- the v1 freeze decisions with their traces (13.1)

The clarifications of 2026-12-07, all doc, are listed in `reviews/consolidated-review-response-2026-12-07.md`.

## Appendix A. A minimal sender and receiver (not normative)

What the smallest useful pair does, from the sections above alone.

**Sender** (the core sender of section 8.2). Pick a stream id at random, 1 to 65535. For each batch of k samples of n
channels write one SAMPLES frame:

1. byte 0: `0x12` (version 1 and I) when k is above 1, `0x10` when k is 1
2. type 1
3. the stream id
4. seq: the number of the batch's first sample, from 0, counting every sample
5. clock: that sample's time in microseconds from a monotonic clock, as an f64
6. n, format 1 (`f32`), map id 0, k, r 0 and two reserved zero bytes
7. with I, k `i32` offsets from the first sample, the first 0
8. the values, sample by sample

No MAP, no JSON, no PING. Send each frame as one UDP datagram under about 1,200 bytes (section 1.2).

Two samples of one channel, 0.5 at 1 s and 1.0 ten milliseconds later, on stream 7 from seq 0, 40 bytes:

```text
12 01 07 00 00 00 00 00   version 1 and I, type 1 SAMPLES, stream 7, seq 0
00 00 00 00 80 84 2e 41   clock 1,000,000 us, f64
01 01 00 00 02 00 00 00   n 1, format f32, map id 0, k 2, r 0, reserved
00 00 00 00 10 27 00 00   offsets 0 and 10,000 us
00 00 00 3f 00 00 80 3f   values 0.5 and 1.0, f32
```

**Receiver**, the parts every receiver has:

1. Check the head (section 2): 16 to 65,535 bytes, version 1, flag bit 3 clear, a finite clock. With X, skip the
   extension. A version 1 frame of a type it does not read is skipped, not rejected (section 2.2).
2. Check the body (section 4.1): the exact length, the offsets, finite values. A fault rejects that frame and never
   the connection.
3. Key the stream by source and stream id. Sample i is at `clock + offset[i]` with I, at `clock` when k is 1, and at
   `clock + i x 1e6 / rate` with a MAP's rate otherwise.
4. Sample i is number `seq + i`. Extend it (section 6.2) and keep only the first copy of each.
5. Without CLOCK, take the offset as the smallest `arrival - clock` seen on the stream (section 6).
6. Play each sample at `clock + offset + D` on the receiver's clock, holding the last value between samples, over
   loss and over underrun (section 6).

A conforming core receiver adds what section 8.2 lists. `docs/minimal-receive.mjs` is steps 1 to 6 in code, and
`docs/minimal-send.mjs` a sender built on the library.
