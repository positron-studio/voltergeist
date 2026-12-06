# voltergeist, draft v1

A binary wire format for control voltage (continuous sampled signals) and events (gates, triggers, notes) between
machines, over UDP datagrams or WebSocket binary messages. One frame is one datagram or one message. On a byte stream
(TCP, serial) each frame carries a length prefix (section 1.1).

Status: draft v1, 2026-12-06; the owner's answers to the open questions are in section 10, six rules the C core
asked to have stated are in section 11, two v1.x additions (MIDI frames, safety limits) in section 12, and what the
protocol review of 2026-12-06 made explicit in section 13. Nothing is frozen until the owner says so. There is no
negotiation: a reader accepts version 1 and rejects anything else (section 2.3).

The words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Conventions

- Every multi-byte number is **little endian**.
- `u8 u16 u32` are unsigned, `i16 i24 i32` are two's complement signed, `f32 f64` are IEEE 754.
- `i24` is three bytes, least significant first, sign in the top bit of the third byte.
- Clocks are `f64` **microseconds** on the sender's own clock. The epoch is the sender's business (the reference
  library uses Unix time); only differences and the offset between two clocks matter.
- Offsets in a frame are `i32` microseconds relative to the head's clock.
- A frame's length is known from the transport (the datagram or message length, or on a byte stream the prefix of
  section 1.1). A frame MUST be exactly the length its fields say; a byte more or a byte less is a reject, also on a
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

### 1.2 Frame size

A frame is at most **65535 bytes**, on every transport, so that every frame fits the byte stream's prefix. A writer
MUST NOT produce a longer one and a reader rejects one (the reference says `length`), whatever its type, unknown
types included. The fields allow more (a SAMPLES frame of 255 channels and 255 samples of `f32` would be 260,124
bytes); such a frame is split into several.

The frame limit is not a datagram limit. A UDP datagram carries at most **65,507 bytes** over IPv4 (65,535 less the 20
byte IP head and the 8 byte UDP head) and 65,527 over IPv6 without jumbograms. A frame of 65,508 to 65,535 bytes fits a
byte stream or a WebSocket message and cannot be sent as one IPv4 datagram at all; a UDP sender MUST NOT produce one.

Advice, not a rule: on UDP keep a frame under about **1,200 bytes**, so that it fits one datagram on any path without
IP fragmentation (a fragmented datagram is lost when any fragment is). Section 7 gives the sizes that fit.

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
source. A receiver or relay that sees two senders on one id tells the later one by means outside v1 (a relay's own
message, or a type added in v1.x), and that sender picks a new id and sends its MAP again.

Where sources do merge, n streams on random u16 ids clash with probability about 1 - exp(-n(n-1)/131070): 0.07 % for
10 streams, 0.75 % for 32, **7.3 % for 100**. v1 has no in-band way for a receiver behind a relay to detect a clash; two
senders on one id there interleave into one stream. Random means random at every start: a device whose generator is
seeded the same way at every boot picks the same id every time, and its restarts then meet section 6.3's limitation.

Flags (byte 0, low nibble):

| bit | value | name | meaning |
| --- | --- | --- | --- |
| 0 | 0x1 | X | an extension follows the head (section 2.1) |
| 1 | 0x2 | I | irregular timing: a SAMPLES frame carries one offset per sample |
| 2 | 0x4 | R | redundant: the first r samples, events or MIDI messages repeat the end of the previous frame |
| 3 | 0x8 | reserved | MUST be 0. A reader rejects a frame with it set |

`I` is allowed only on SAMPLES, `R` only on SAMPLES, EVENTS and MIDI (section 4.4). Either flag on another known type
is a reject.

On a type the reader does not know (section 2.2) the reader checks the head and nothing after it: the frame size
(section 1.2), the version, the reserved bit 3 (a reject), the clock (finite), and with X the extension's length (its
words must fit in the frame, else a reject). `I` and `R` are not checked and the body is not read.

So byte 0 reads `0x10` for a plain frame, `0x12` irregular, `0x14` redundant, `0x16` both, `0x11` with an extension.

### 2.1 Extension (only when X is set)

| offset | size | field |
| --- | --- | --- |
| 16 | u16 | extension type |
| 18 | u16 | length in 32 bit words, `w` |
| 20 | 4w bytes | extension data |

The body starts at `B = 20 + 4w`. A reader that does not know the extension type skips its data and reads the body as
usual (RTP's idea, RFC 3550 5.3.1). There is at most one extension block per frame; an extension type that needs
several items defines its own layout inside its data. Without X, `B = 16`.

| extension type | name | status |
| --- | --- | --- |
| 0 | | unassigned |
| 1 | auth | reserved: a key id and a MAC over the frame. The layout is not defined yet |
| 2 to 65535 | | unassigned |

**Authentication.** v1 has none and no encryption. Type 1 is reserved so that a key id and a MAC can be added in v1.x
without a version change; a reader that does not implement it skips it like any extension and reads the frame. Until
it is defined, senders and receivers run on trusted networks, or behind a relay that holds keys of its own outside the
frame (the v2in relay put an 8 byte key in front of each datagram).

**No extension is critical in v1.** Every unknown extension is skipped and the frame is read, so no extension can mean
"do not play this unless you understand me". A reader that does not implement type 1 plays a frame whatever its MAC
says, so type 1 protects nothing until receivers that require it refuse frames without a valid one. That rule, and a
way to mark an extension critical, are open (plans/plan-v1-freeze.md). v1 is for trusted networks; it is not fit to
expose a physical instrument to the internet.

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

The data types are the format. The transport messages (section 5) are a separate, optional layer: a relay, a file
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
  is at `clock + offset[i]`. With map id 0 there is no rate: the sample period is the clock difference of two frames of
  the stream divided by their seq difference, so a receiver holds a regular frame of k > 1 until a second frame gives
  it (k 1 and irregular frames need no period). A sender of map id 0 that wants its first frame timed sets I. The pair
  that gives the period is the first frame held and the first later one with a higher seq (within 2^31) and a later
  clock; if the first two arrive swapped, the swapped pair gives nothing and playing starts with a third frame. Sample
  clocks are computed in f64 exactly as written above, with no rounding to whole microseconds. f64 resolves a Unix
  epoch clock in microseconds to 0.25 us; that is the timestamp's resolution, not how closely two machines agree
  (section 6.5).
- **Redundancy (R).** The first r samples repeat the last r samples of the stream's previous frame, so `seq` and
  `clock` are those of the first repeated sample. r MUST NOT exceed the new samples (`2r <= k`): redundancy never
  costs more than the new data (RFC 2198's rule). A receiver keeps the first copy of each seq and drops the rest.
- **Values.** `f32` carries the value in the channel's unit and MUST be finite (NaN and infinity are rejects). `i16`
  and `i24` carry a normalised value: `x = raw / 32767` or `raw / 8388607`, clamped to -1; with `min` and `max` in the
  map the value is `min + (x + 1) / 2 x (max - min)`, otherwise (no min and max, or map id 0) it is x, in -1..1. A
  channel with only one of min and max is treated as having neither. max below min is allowed and inverts the scale,
  and max equal to min makes every value min; both follow from the formula.
- **n and format** repeat what the map says, so a frame can be parsed and skipped with no map. A frame whose map id, n
  or format does not match the receiver's current map for the stream is **held** until a matching map arrives
  (bounded; the reference keeps 64 frames per stream and drops the oldest, counting them stale). This is how a stale
  map is detected.
- **No map (map id 0).** The frame is played without a map and never held for one: `f32` values as they are, `i16`
  and `i24` scaled to -1..1. Channels are known by their index from 0, the stream by its id (the OSC bridge sends
  `/<stream id>/<channel index>`). A MAP that arrives later for the stream takes over from its first matching frame.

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
A writer gives the first event offset 0 (section 2); a reader accepts any first offset of 0 or more and times every
event by `clock + offset` alike.

There are four kinds and no more are planned for v1. Any other MIDI message travels in a MIDI frame (section 4.4),
not as an event kind. A value that steps at an exact time is not an event: it is a SAMPLES frame with I set and k 2,
the old value and the new value at the same clock (offsets 0 and 0, the clock the step's time). Samples are
interpolated linearly (section 6), so a single sample at the step's time would ramp toward the new value from the
previous sample, starting before the step; two samples at one clock make the step exact, because at and after that
clock the later of them plays (section 6.2). The note field is a u16 so a note number can index an MPE or microtonal
table.

**Redundancy.** A single event cannot carry a repeat under `2r <= m`, so a sender SHOULD send every EVENTS frame twice,
a few milliseconds apart, on a datagram transport; the copy carries the same seq and the receiver drops it. This is the
recommended practice (the reference sender does it with a 5 ms gap). R on EVENTS keeps the `2r <= m` rule and stays
available for frames of several events.

Events are sent when they happen, so a receiver cannot see a lost last event until the next one, or until the next MAP
of the stream (its seq is the next event number, section 4.3). Seeing the loss does not recover the event: section 6.4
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

A MAP that breaks a rule in this table is a reject. Keys not listed are allowed and ignored, so a studio can add its own.
`clamp` and `slew` were added in v1.x: a reader that predates them ignores them as unknown keys and limits nothing; a
reader that knows them rejects a MAP whose `clamp` or `slew` breaks its rule, because a safety limit that cannot be read
must not be dropped quietly.

- **A key given twice** in one object keeps its **last** value, at every level (the map and each channel), as
  `JSON.parse` does; RFC 8259 section 4 leaves it open. A scanner records each key it cares about as it passes and
  overwrites it, which needs no memory of the other keys. A writer SHOULD NOT write a key twice.
- **A byte order mark** has no special meaning. U+FEFF (`EF BB BF`) is not JSON whitespace, so a MAP whose JSON
  starts with one is a reject (`json`); RFC 8259 section 8.1 says a writer MUST NOT add one. Nothing has to strip it.
The map id changes whenever the JSON changes; re-sending the same map keeps its id.

**Lifecycle.** What a receiver does with MAP frames, as the reference does it (JavaScript and the C trace runner):

- The MAP that arrived last is the stream's current map. Neither its `seq` nor its `clock` is compared with the
  previous one's.
- A MAP whose map id or kind differs from the current one starts the stream's playout afresh: samples and events
  buffered under the old map and not yet played are dropped, and the output is empty until a sample of the new map
  plays. A MAP with the same id and kind replaces the JSON (names, ranges, limits) and keeps the buffer.
- Frames of a map id other than the current one are held (section 4.1) and played when a MAP with their id arrives.

Two limitations follow, and both are in the traces of section 8.1. A MAP delayed past a newer one (reordering on UDP)
becomes current again: the new map's frames are held until its next periodic re-send, up to a second of nothing. And a
deliberate map change drops up to D (section 6) of the old map's samples. A MAP with a reused id but changed JSON is
the sender's error, and the receiver cannot see it beyond `n` and `format`. Whether maps become immutable per id, or a
change requires a new stream id, is open (plans/plan-v1-freeze.md).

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

- **It starts with its status byte** (80 to FF). **Running status is not allowed**: a record whose first byte is a
  data byte (00 to 7F) is a reject (`status`), and so is an undefined status (F4, F5, F9, FD) or a lone F7.
- **Its length is the status's**: 3 for 8n, 9n, An, Bn, En and F2; 2 for Cn, Dn, F1 and F3; 1 for F6 and the real-time
  bytes F8, FA, FB, FC, FE, FF. Every byte after the status is a data byte. Anything else is a reject (`midi`), so two
  messages in one record are a reject.
- **SysEx** starts with F0, ends with F7, holds only data bytes between them and is at most **1024 bytes**, F0 and F7
  included. Anything else is a reject (`sysex`). A real-time byte goes in a record of its own, never inside a SysEx.

**SysEx is off by default in every receiver.** A receiver drops a valid SysEx message and counts it unless its owner
allowed SysEx (the reference: `receive --midi-sysex`). SysEx can overwrite an instrument's memory: patches, sessions,
firmware. The 1024 byte limit keeps a frame small and still carries a patch dump of most instruments; a larger dump is
not a live control and does not belong on this wire.

A receiver plays MIDI out as it plays events (section 6): each message at `clock + offset + D` on the shared clock,
late ones by the same rule, repeats (by seq) dropped. A MIDI output passes the bytes through unchanged; an output that
cannot carry MIDI (OSC, a DAC) ignores the stream. On UDP a sender SHOULD send each MIDI frame twice, as EVENTS.

**Why this layout.** The 12 byte event slot holds at most 3 MIDI bytes (channel and note), and an f32 value cannot carry
raw bytes because it must be finite. The alternative, a MIDI event kind for 3 byte messages plus a second frame type
for SysEx, gives a C implementer two paths and two sets of rules for one stream. One record shape (offset, length,
bytes) carries every MIDI message: a reader walks the records with one loop, checks each message with one function,
and skips a frame without knowing MIDI. The length is a u16 because a u8 cannot hold a 1024 byte SysEx. No padding,
because nothing in a frame is padded (section 1) and every field is read byte by byte. A MIDI frame needs no MAP: the
bytes describe themselves, and a stream's id names it.

## 5. Transport messages (optional)

These carry the clock and the receiver's feedback. They are not needed to read data frames. Each has a fixed length
(except HELLO); the X flag is allowed, I and R are rejects.

### 5.1 HELLO (type 16)

| offset | size | field |
| --- | --- | --- |
| B+0 | u8 | role: 1 sender, 2 receiver, 3 both; 0 is a reject; 4 to 255 are valid and mean a role this reader does not know |
| B+1 | 3 bytes | reserved, 0 |
| B+4 | rest | a name, UTF-8 (may be empty; invalid UTF-8 is a reject; a leading U+FEFF is part of the name, not stripped) |

A receiver behind NAT sends HELLO to a relay or a sender so that frames can come back to it; a sender sends it to keep
its address fresh at a relay. `stream`, `seq` and `clock` are the sender's choice (the reference sends 0, 0, now).

### 5.2 PING (type 17)

The head alone (16 bytes, or 16 plus an extension). `stream` names the asker's stream (or 0), `seq` is the ping's
number, `clock` is the asker's send time t0.

### 5.3 PONG (type 18)

| offset | size | field |
| --- | --- | --- |
| B+0 | f64 | t0, the ping's clock, copied |
| B+8 | f64 | t1, when the ping arrived, on the answerer's clock |

The head's `stream` and `seq` are the ping's; its `clock` is t2, when the answer left. t0 and t1 MUST be finite (a
reject, `value`). With t3 the arrival of the PONG on the asker's clock (NTP, RFC 5905):

    rtt    = (t3 - t0) - (t2 - t1)
    offset = ((t1 - t0) + (t2 - t3)) / 2      the answerer's clock minus the asker's

**Estimator.** Keep the last 120 results; take the third with the smallest rtt; the offset is the median of their
offsets. The single fastest ping is not used alone: with jitter in both directions it is often fast one way only, which
v2in measured as a -3.1 to +10.6 ms error on a jittered line where the truth was 0.05 ms.

### 5.4 CLOCK (type 19)

| offset | size | field |
| --- | --- | --- |
| B+0 | f64 | offset, microseconds: the peer's clock minus this sender's clock |
| B+8 | f64 | rtt, microseconds, of the fastest ping the estimate used |

A sender that pinged a receiver (or a relay) tells it the result, so the receiver can put the sender's clocks on its
own: `receiver time = sender clock + offset`. `stream` 0 means every stream from this source; another value applies to
that stream only. `seq` counts CLOCK messages; `clock` is the send time. Sent after the first estimate and then every
second in the reference. offset and rtt MUST be finite (a reject, `value`); nothing else about them is checked. The
CLOCK that arrived last applies at once, with no comparison of its `seq` with the previous one's and no expiry, so a
delayed CLOCK can briefly bring back an older offset. Section 6.5 says what a change of offset does to playout.

**Through a relay** the clock has two legs: the sender pings the relay and the relay pings the receiver (or each end
pings the relay), and the receiver adds the two offsets. A relay never rewrites a frame, clocks included, so a frame is
the same bytes at both ends and a MAC over it (section 2.1) can survive the relay.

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

`seq` counts reports; `clock` is the receiver's send time. The reference sends one per stream twice a second.

Counting, as the reference does it: a sample or event whose seq was already received (a repeat, a redundant copy, a
duplicate datagram) is not counted again, so duplicates never make `cumulative lost` negative in the reference (the
field stays signed for RTCP's reason). A sample that arrives after its play time is counted received and `late`; an
event dropped for lateness is counted received and `late`; one fired late is counted received and `late fired`.
`recovered` counts samples and events whose first copy to arrive was a repeat.

## 6. Playout

A receiver plays a stream out a **fixed delay** D after its clock, on the shared clock:

    play time (receiver clock) = sample clock + offset + D

- `offset` comes from CLOCK. Until one arrives, a receiver MAY use the smallest `arrival - clock` seen on the stream
  (good on one machine, wrong by the line's minimum delay elsewhere), and SHOULD say so.
- **Between consecutive samples** the value is interpolated linearly. Every sample is a point the line passes through,
  regular or irregular; there is no per channel hold mode in v1 (section 4.2 says how to send a step).
- **On loss** (a gap in seq at the playhead) the receiver either **holds** the last value or **interpolates** to the
  next sample when that sample is already in the buffer. The reference does either (`--mode hold|interpolate`; hold
  is the default because a held gate stays a gate).
- **Underrun** (nothing after the playhead yet): hold the last value, for as long as nothing comes (section 6.3).
- **Late**: a sample whose arrival is after its play time is counted late (REPORT) and is not played if the playhead
  has passed it.
- **Events** fire when the playhead reaches their clock. An event that arrives after its play time fires on the next
  read when it is at most 10 ms late, and is counted in REPORT's `late fired`; later than that it is dropped and
  counted `late`. A gate off or note off a few milliseconds late is better played than left stuck, and a trigger
  tens of milliseconds late is a wrong beat. The threshold is a receiver setting (the reference's `--event-late`,
  default 10 ms).
- **Choosing D.** It has to cover the line's jitter, the batch wait ((k - 1) / rate for the first sample of a batch),
  and with redundancy the wait for the next frame (a repeated sample arrives up to one frame period later). On v2in's
  emulated lines, 20 ms of playout over the line's own delay left 0.80 % of arrived frames late on the worst (35 ms,
  5 % loss), and 40 ms left 0.01 % or less on every line.

### 6.1 Safety limits

A channel MAY carry limits: `clamp` (a value outside `[lo, hi]` becomes `lo` or `hi`) and `slew` (the most the value may
change per second, in the channel's unit). A receiver applies them to every samples channel **before any output**
(a DAC, MIDI, OSC, anything), after the playout of section 6 and on the receiver's clock:

    y = the previous output moved toward x by at most slew x (now - then)    (no previous output, or no slew: y = x)
    y = min(hi, max(lo, y))                                                    (with clamp)

So a step becomes a ramp, the clamp is the hard bound, and a channel without limits passes unchanged. Limits apply to
samples channels only; an event's value is not limited (a clamp would turn a gate off into a gate on).

**The instrument's owner decides, not the remote player.** A receiver MAY be given limits of its own (the reference:
`receive --limit <channel>:<lo>..<hi>[@<slew>]`, the channel by index or name). For a channel it names, the receiver's
limit replaces the map's clamp and slew together; the map's limits apply only to channels the receiver did not name.
A receiver keeps each channel's last output when a MAP is re-sent or its limits change, so a new limit slews on from
where the channel is and never lets a step through.

**Limits are not a safety guarantee.** They are three different things, and only the last protects anything physical:

1. *Sender metadata*: `clamp` and `slew` in the MAP. A receiver that predates them ignores them, a sender can change
   them, and a receiver that has not yet received a MAP (map id 0, or frames released from the hold) has none.
2. *Receiver-local limits*: the receiver's own setting, which replaces the map's for the channels it names and which
   nothing on the wire can change or switch off. This is the layer an instrument's owner configures.
3. *Hardware protection*: resistors, clamping diodes, a limited supply on the output stage. A receiver cannot replace
   it: software can crash, stall with an output held (section 6.3), or be the wrong version.

Where the limits do not reach, as specified and as the reference does it: the **first** output of a channel is not
slewed (there is no previous output), only clamped, so a channel's first value can step from whatever the hardware
held before; events are not limited at all; and a held value under an underrun stays where it is, inside the clamp but
as long as the stream is silent. A clamp and a slew on one channel combine in the order above (slew, then clamp), so
the clamp always wins. Nothing here is a certification of any kind.

### 6.2 Order, repeats and sequence numbers

- **Extending seq.** A receiver turns each u32 seq into an unbounded number by taking the value nearest the highest
  extended seq seen so far, from the cycle below, the same cycle or the cycle above (RFC 3550 A.1's idea). The first
  seq of a stream is placed one cycle up (the reference adds 2^32), so a frame from just before a wrap that arrives
  after the first one still extends below it rather than 2^32 above. Samples are ordered by extended seq.
- **Repeats.** A receiver keeps the first copy of each extended seq and drops every later one (section 4.1), so an
  event fires at most once however many copies arrive. A seq more than a window behind the highest is dropped as
  old; the reference's window is 65,536 (`src/stats.mjs`) and its event playout remembers the last 4,096 event seqs
  (the C core's `vg_event_playout` 256 by default, `VG_EVENT_SEEN`). A conforming receiver MAY use a smaller window
  and SHOULD remember at least the seqs that can still arrive within D plus the event threshold.
- **Equal clocks, events.** Events due at one read fire in clock order, and events with equal clocks in seq order,
  whatever order they arrived in. One frame's events are numbered in their order in the frame.
- **Equal clocks, samples.** Two samples at one clock (irregular offsets may repeat) are a step: before that clock the
  line runs toward the first of them, at and after it the later one (by seq) plays.

### 6.3 Stream lifecycle

These are receiver behaviours, the same in every conforming receiver unless marked as the reference's choice.

- **Start.** A stream exists from its first frame. Data frames that arrive before their MAP are held (section 4.1)
  and played when it arrives, each by the late rules of section 6, so a receiver that joins late starts at the next MAP
  re-send (at most a second in the reference) and plays from the first sample that is not yet behind its playhead.
- **Late join and state.** A receiver that joins after a gate opened or a note started has not seen it and does not
  know it is on. It learns the state only from the next event on that channel. v1 sends no snapshot of state.
- **Silence.** When frames stop coming, a samples output holds its last value (underrun, section 6), and goes on holding
  it indefinitely: v1 has no timeout and no "stream ended" frame, and the JavaScript reference never forgets a stream.
  **This is a limitation with a physical consequence**: a voltage, an open gate or a sounding note stays where it was
  when the network or the sender died. A receiver that drives hardware SHOULD give each output a local fallback (a
  value and a timeout) set by the instrument's owner; what the fallback is, and whether v1 names one, is open
  (plans/plan-v1-freeze.md). The Pico firmware (`firmware/pico/vgrx.h`) stops writing its DAC after 0.5 s of silence,
  which leaves the DAC holding its last code, and reuses a stream slot after 5 s.
- **Restart.** A sender that restarts picks a new random stream id (section 2), and its old stream simply falls silent
  at the receiver. If it restarts on the **same** id (a fixed id, or a generator seeded the same at every boot) and
  numbers from 0 again, the receiver still holds the old stream's seqs: every new sample or event is dropped (as a
  repeat, or as older than the window) until the new seq passes the old stream's highest, and the output glides from
  the old stream's last value to the first new sample it accepts. An old stream that reached seq 100,000 silences a
  restarted 1 kHz sender for 100 seconds. **This is a limitation**; a rule that detects a restart (a seq or clock jump backwards, a MAP whose seq goes
  back) is open (plans/plan-v1-freeze.md).

### 6.4 State carried by events, and losing it

A trigger is momentary; a gate and a note are state: a gate on stays on until a gate off, a note on sounds until its
note off. Sending each EVENTS frame twice (section 4.2) makes losing an event rarer; it does not make it impossible,
and a gate off or note off arriving more than the late threshold after its play time is dropped (section 6). **When a
state-changing event is lost, v1 does not recover it: the gate stays open or the note sounds until the next event on
that channel or note, which may be never.** A receiver knows an event was lost only when a later event or MAP shows
the gap in seq, and v1 does not tell it what the lost event was.

What a receiver does today: nothing beyond counting the loss in REPORT. What a receiver MAY do now without any wire
change: on a seq gap in an events stream, or on silence (section 6.3), close the gates and end the notes it holds
open, if the instrument's owner chose that. Proposed, not part of v1, and listed in plans/plan-v1-freeze.md: a periodic
state snapshot per events stream, or an all off event, so that state converges after loss (RTP-MIDI's recovery journal,
RFC 6295, is the prior art).

### 6.5 Clocks

- **Monotonic.** A sender's clock MUST NOT go backwards within a stream, and SHOULD come from a monotonic source (not
  a wall clock that NTP or a user can step); its epoch is free (section 1). A receiver's clock, against which play
  times are computed, has the same requirement. A sender clock that jumps backwards makes its samples late; one that
  jumps forwards puts samples far in the future, with section 6.6's effect.
- **Offset only.** v1 models the two clocks as differing by an offset: `receiver time = sender clock + offset`. It does
  not model a rate difference. Two crystals 50 ppm apart drift 3 ms a minute, 30 ms in ten minutes, so the offset has
  to be estimated again and again (the reference sends CLOCK every second). A rate estimate is open
  (plans/plan-v1-freeze.md).
- **What a new offset does.** The reference applies a new offset at once. If it moves the playhead forward, every
  event in between fires at the next read, together; if it moves the playhead back, samples already played are not
  played again, events already fired do not fire again, and a samples read returns nothing (empty) until the read time
  is back at the last sample it played. Smoothing a correction is not specified in v1; the traces for both directions are pending in
  section 8.1.
- **Asymmetry.** PING and PONG measure the round trip and assume each way takes half. When the two directions differ,
  the offset is wrong by half the difference, and no filtering over many pings can see it. This is a limitation of
  any four timestamp exchange (NTP's too).
- **Resolution is not accuracy.** Clocks are written in microseconds with sub-microsecond resolution (section 4.1).
  How well a receiver knows the sender's clock depends on the line's jitter and asymmetry, how well it plays a sample
  at its play time depends on its own scheduling, and the latency end to end is the line's delay plus D. None of these
  is a microsecond.
- **Several receivers.** Each receiver plays a stream at its own D on its own estimate of the offset. v1 promises
  timing that is faithful at each receiver, not that two receivers play an event at the same moment. Receivers that are
  given the same D and whose offsets are good agree to within the sum of their offset errors; v1 has no shared
  presentation clock and does not try to.

### 6.6 Bounds

A receiver MUST bound everything it keeps per stream, because a sender (or a corrupted but valid frame) decides how
much arrives and when it plays. The reference's bounds: 64 held frames per stream (the oldest dropped and counted
stale), a playout of 16,384 samples and 4,096 events per stream in JavaScript (the C core: whatever buffer the caller
passes). When the sample playout is full the oldest sample is dropped, unless the newcomer would be the oldest; when
the event playout is full the newcomer is refused. Both are counted (`overflow`).

A sample stamped far in the future (a sender clock jump, a bad frame) has a limitation the traces show: samples play
in seq order, so it stays next in line and the output creeps toward it while later samples wait behind it, until the
buffer fills and pushes it out. With a small buffer that is short; with a large one it is long. A receiver MAY drop a
sample whose play time is further ahead than its buffer can hold; a horizon rule is open (plans/plan-v1-freeze.md).

## 7. Senders

- Pick each stream id at random when starting (section 2), and pick again on a clash.
- Number samples one by one per stream from any start; the reference starts at 0.
- Stamp each sample with its own clock. For a regular stream, the sample's nominal time (start + i / rate), so the
  rate in the map is exact; for an irregular one (a sensor read when it reads), set I.
- Send MAP first, again a few times in the first 100 ms on UDP, then periodically. A stream without a map uses map
  id 0 and sends none.
- On UDP send every EVENTS frame twice (section 4.2).
- Keep a frame under about 1200 bytes so it fits one datagram on any path without fragmentation (section 1.2; never
  over 65535, and over UDP never over 65,507). At 8 channels f32, k up to 36 fits.
- Stamp from a monotonic clock (section 6.5), and pick a stream id from a generator that differs between boots.

### 7.1 Transports

One frame format runs on every transport; the transports differ in what they do under load, and v1 adds nothing to
them.

- **UDP.** Loss, duplication and reordering are expected and handled by the receiver (sections 4.1, 6.2). A stream's
  rate is fixed by its source, so v1 has no congestion control: a sender does not slow down when the path is congested,
  and a REPORT only lets it trade more redundancy or bigger batches for latency. Keep frames small (section 1.2) and
  pace them as the source produces them rather than in bursts.
- **WebSocket and TCP.** Nothing is lost, but a lost packet holds back everything after it (head of line blocking), and
  a slow path builds a queue. Reliable is not realtime: samples that arrive after their play time are late (section
  6) and are not played, however reliably they came. A sender on a reliable transport SHOULD bound its send queue and
  drop the oldest samples rather than let latency grow.
- **Serial and other byte streams.** The u16 prefix (section 1.1) cannot be resynchronised: a corrupted length under 16
  stops the connection, and a corrupted length of 16 or more misframes everything after it: the reader goes on taking
  lengths from the wrong bytes, and its frames are rejected (or, by chance, decode as something else) until a length
  under 16 stops the connection. There is no checksum. Recovery is closing and reopening the connection. Whether
  a self-synchronising framing (COBS or SLIP) or a CRC replaces this is open (plans/plan-v1-freeze.md).

## 8. Conformance

A **reader** conforms when, for the files in `vectors/`:

1. every entry of `valid.json` decodes to exactly its `frame` (an extension's data written as `hex`),
2. every entry of `skip.json` is skipped as an unknown type, not rejected,
3. every entry of `reject.json` is rejected. The `error` field is the reason the reference reader gives; matching it is
   recommended, not required.

**The order of the checks is not normative.** A frame with several faults may be rejected for any of them, so two
conforming readers can give different reasons for one frame. For EVENTS the reference checks the flags, the count,
the repeats, the length, then each event's kind and value in order, then the offsets; a reader that checks the
offsets first conforms. The vectors carry one fault each where it matters.

A `valid.json` entry marked `decodeOnly` holds bytes no writer produces (a MAP key given twice): it is decoded, not
encoded.

A **writer** conforms when encoding each `valid.json` frame (except `decodeOnly` ones) gives its `hex`. For MAP the JSON is written compactly with
the keys in the vector's order; a writer that orders keys differently conforms when its MAP decodes to the same object.

The vectors are built by `vectors/make.mjs` from this document's tables with a byte writer of its own, so they are not
the reference encoder's output checked against itself.

### 8.1 Behavioural traces

Decoding is not behaviour. `vectors/traces.json` (built by `vectors/traces.mjs`) holds traces: a receiver setting (D,
hold or interpolate, the late threshold, the bounds of section 6.6) and steps on one virtual receiver clock, each a
frame arriving (its bytes, and what the receiver makes of it: `map`, `data`, `held`, `clock`, `ignored` or
`reject:<reason>`), a read of a samples stream (values and state: `ok`, `hold`, `gap` or `empty`), a due call on an
events stream (the events fired, in order), or a probe of a stream's buffers. The expected outputs were worked out from
this document, not recorded from an implementation. A receiver's values match within 1e-6.

Each trace has a status. **defined**: this document states the behaviour and means it. **limitation**: this document
states the behaviour and states it as a limitation (sections 4.3, 6.3, 6.6), open to change. **pending**: this
document does not decide; the trace runs, with nothing expected. A receiver conforms when it matches every defined
trace; matching the limitation traces says it behaves as the reference does today. `test/traces.test.mjs` runs them
through the JavaScript receiver and `c/trace.c` through a receiver built on the C core, which also compares its output
with the JavaScript one on the pending traces.

## 9. What was taken from existing specs

- **RTP** (RFC 3550): the head's shape (version, flags, type, a stream id per stream, sequence, timestamp of the first
  sample), the extension with a length in 32 bit words, and the receiver report's fields. Not taken: big endian, the
  separate RTCP protocol and port, one session per medium.
- **RFC 2198**: redundancy as earlier data repeated in a later packet, never more than the primary.
- **NTP** (RFC 5905): the four timestamp offset and round trip.
- **OSC 1.0**: not on the wire. The kit's OSC bridge (`src/osc.mjs`) hands played out values to any OSC host: by
  default a value only when it changed (at most 200 Hz per address), with `--osc-steady <Hz>` every channel's current
  value every period; events at once.

## 10. Decided (2026-12-06)

The thirteen questions this draft left open, as the owner answered them, each with its reason.

1. **Stream id stays u16**, picked at random by the sender at start and picked again on a clash (section 2). The head
   stays 16 bytes, and a clash only matters where sources merge, which a relay can see and report.
2. **n and format stay in every SAMPLES frame.** Two bytes buy a frame that parses with no map and a stale map caught
   even when a map id was reused.
3. **Map id 0 means no map, raw values** (section 4.1), no longer a reject; EVENTS too, the channel being an index. A
   quick sender or a sensor can stream without writing a map; a MAP still cannot use id 0.
4. **Integer scaling is by the map's min and max, and to -1..1 without them or without a map.** Symmetric and
   already implemented; an explicit scale and offset would be a second way to say the same thing.
5. **Exact length stays strict for datagrams and WebSocket messages; byte streams get a u16 length prefix** (section
   1.1). Padding hides bugs, and TCP or serial needs framing that the datagram does not.
6. **Event redundancy is sending each EVENTS frame twice**, now the recommended practice (section 4.2); r for events is
   unchanged. A copy costs one small frame and needs no new rule.
7. **No fifth event kind, note stays u16.** A value step at an exact time is an irregular SAMPLES frame of one sample.
8. **Late events fire if at most 10 ms late and are dropped if later**, both counted in REPORT (`late fired` in the
   reserved bytes, `late` for drops; section 6), the threshold a receiver setting. A slightly late gate off must
   still close the gate; a trigger far too late is a wrong beat.
9. **Clock through a relay is two legs, and the relay never rewrites frames** (section 5.4). Frames stay the same
   bytes end to end, which a MAC will need.
10. **Versions** (section 2.3): what an old reader can skip is v1.x, any change to the meaning of existing bytes is v2,
    and a reader rejects an unknown version.
11. **Seq wraps at 2^32**, extended by the receiver. 49.7 days at 1 kHz is longer than a session, and REPORT's highest
    seq mod 2^32 is RTCP's choice too.
12. **Extension type 1 is reserved for authentication** (a key id and a MAC, layout not defined; section 2.1). Until
    it is defined, run on trusted networks or behind a relay with keys; a reader that does not implement it skips it.
13. **Steady OSC is an option**: `receive --osc host:port --osc-steady <Hz>` sends every channel's current value every
    period; changes only stays the default. Some hosts want a steady stream, most want less traffic.

## 11. Stated for the C core (2026-12-06)

Writing `c/voltergeist.h` from this document found six places where only the JavaScript said what happens. Each is now
a rule; where the JavaScript was not clearly wrong, its behaviour became the rule.

1. **An unknown type's flags** (section 2): the head is checked (size, version, reserved bit 3, finite clock, the
   extension's length with X); `I`, `R` and the body are not. This is what the JavaScript did.
2. **A byte order mark** (sections 4.3 and 5.1) has no special meaning: a MAP starting with one is not JSON, a HELLO
   name keeps it. The JavaScript used to drop it (`TextDecoder`'s default) and now does not; this is the choice that
   needs no code in C.
3. **A JSON key given twice** keeps its last value (section 4.3), as `JSON.parse` and the C scanner already did;
   forbidding duplicates would make a C reader remember every key.
4. **rate** is a finite number above 0 (section 4.3), as both implementations already checked.
5. **A frame is at most 65535 bytes** (section 1.2), so every frame fits the byte stream prefix; new in both. UDP's
   1,200 bytes stays advice.
6. **The order of reject checks is not normative** (section 8); a frame with several faults may report any of them.

## 12. Added in v1.x (2026-12-06)

Both are additions an old v1 reader skips or ignores (section 2.3).

1. **MIDI frames** (type 4, section 4.4). voltergeist can carry any MIDI 1.0 message timed on the shared clock, so a
   remote player's controller or sequencer reaches an instrument with its timing intact. Every message carries its
   status byte, SysEx is off by default in every receiver and at most 1024 bytes, and real-time bytes are allowed.
2. **Safety limits** (`clamp` and `slew` in a MAP channel, section 6.1), enforced by the receiver before every output,
   with the receiver's own limits winning. Historic instruments need a bound on what a remote sender can do to a
   voltage. Patchwerk (MIT, 2012) set each patch's voltage ranges in a configuration file on the instrument's side, and
   the 20N02 (NIME 2019) named a security layer as future work (`research/prior-art-2026-12-06.md`).

## 13. Made explicit after the protocol review (2026-12-06)

An outside review (`reviews/spec-review-2026-12-06.md`; the answer, finding by finding, is
`reviews/spec-review-response-2026-12-06.md`) asked what happens under loss, reordering, clock changes, restart and
disconnection. Nothing here changes a byte on the wire. Where the reference already behaved one way, that is now
written down; where the behaviour can leave an instrument in a wrong state, it is written down as a limitation, with
the decision listed in `plans/plan-v1-freeze.md`.

1. **R on MIDI frames** (section 2): the flag table said R was allowed on SAMPLES and EVENTS only while section 4.4 used
   it on MIDI and both implementations accepted it. The flag text now says SAMPLES, EVENTS and MIDI.
2. **EVENTS clock** (sections 2, 4.2): the head said the clock is the first event's while the event table allowed a
   first offset above 0. The clock is what the offsets count from; writers put the first event's clock there.
3. **Steps** (section 4.2): one irregular sample does not step under linear interpolation; two samples at one clock do.
4. **SysEx** (section 4.4): "any MIDI 1.0 message" now says except SysEx over 1024 bytes.
5. **Frame size against UDP** (section 1.2), **min and max** (4.1), **HELLO roles 4 to 255** (5.1), **PONG and CLOCK
   values finite** (5.3, 5.4), **REPORT counting** (5.5).
6. **Map lifecycle** (section 4.3), with two limitations: a delayed old MAP rolls back, a map change drops buffered
   samples.
7. **Limits are not a safety guarantee** (section 6.1): sender metadata, receiver-local limits and hardware protection
   are separate, and the first output is not slewed.
8. **Order, repeats, seq extension** (6.2), **stream lifecycle** (6.3), **state lost with an event** (6.4), **clocks**
   (6.5), **bounds** (6.6), **transports** (7.1), **behavioural traces** (8.1).

Two reference fixes came with them, neither on the wire: the JavaScript receiver placed a stream's first seq in cycle
0, so a frame from before a wrap that arrived second sorted 2^32 after it and the stream stalled (trace
`sequence-wrap-reordered-first`); and its playouts were unbounded, now 16,384 samples and 4,096 events per stream,
with the C core's full-buffer rules.
