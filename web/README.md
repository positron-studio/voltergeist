# Browser pages

Three pages that run in the browser with nothing to install, each a real connection:

- `send.html`: a test signal or a MIDI input, into a relay room or `tools/bridge.mjs`.
- `receive.html`: plays frames out a fixed delay after their clock and sends them to a MIDI output.
- `serial.html`: frames over a USB cable to a Pico 2 W running `firmware/pico/` (Chrome or Edge on a desktop). Experimental,
  not on the website.

The website shows both pages side by side at https://voltergeist.positron.studio/try, in a relay room picked at
random, and one of them alone with `?half=send` or `?half=receive` for a device of its own. How to use them, their URL parameters and the recipes: [JS](../docs/js.md#browser-pages).

## Run them locally

```sh
$ node web/serve.mjs     # http://127.0.0.1:8091/web/send.html and receive.html
```

`serve.mjs` serves `web/` and `src/` and relays WebSocket rooms between pages on this machine, like positron's relay but
with no internet. With no `relay` parameter the pages meet there in the room `local`.

## Check them

`node web/check.mjs` drives both pages in headless Chrome and checks the bytes they produce, with no MIDI port. Chrome
runs muted, with a temporary profile it deletes. It makes three runs:

- `local`: both pages through `serve.mjs`.
- `bridge`: the send page through `tools/bridge.mjs` to a UDP socket.
- `relay`: both pages through the relay in a random room for a few seconds.

`--only local`, `--only bridge` or `--only relay` runs one of them. `--delay <ms>` sets the relay run's delay.

`node firmware/pico/check-page.mjs` does the same for `serial.html` with a fake serial port.

The pages import `../src/`, the same library as the tools. `src/midi.mjs` imports Node modules, so the pages use
`src/midi-encode.mjs` for MIDI.
