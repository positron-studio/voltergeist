# A breadboard picture of the LTC2668-16 CV board: the chip on a QFN-40 to DIP-40 adapter (600 mil, DIP pin n = QFN
# pin n), straddling the channel in columns d and h, rows 5 to 24. Writes breadboard.svg (and .png with cairosvg).
# Run: sd/bin/python ltc2668/breadboard.py
import os

P = 22                      # hole pitch, px
X0, Y0 = 300, 70            # the board's top left
ROWS = 28
cols = {c: X0 + 60 + i * P for i, c in enumerate('abcde')}
cols.update({c: X0 + 60 + (i + 8) * P for i, c in enumerate('fghij')})
RL = {'gnd': X0 + 10, 'p12': X0 + 10 + P}                     # left rails: GND outer, +12 V inner
RR = {'m12': cols['j'] + 2 * P, 'gnd': cols['j'] + 3 * P}      # right rails: -12 V inner, GND outer
W, H = RR['gnd'] + 330, Y0 + (ROWS + 4) * P
ry = lambda r: Y0 + 20 + r * P
COL = {'p12': '#d62828', 'm12': '#7b2cbf', 'gnd': '#1d4ed8', '3v3': '#f59e0b', 'p5': '#ea580c', 'spi': '#16a34a', 'out': '#0f766e', 'other': '#525252'}

s = []
add = s.append
add(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="Helvetica, Arial, sans-serif">')
add(f'<rect width="{W}" height="{H}" fill="#ffffff"/>')
add(f'<rect x="{X0 - 10}" y="{Y0}" width="{RR["gnd"] - X0 + 30}" height="{(ROWS + 2) * P}" rx="10" fill="#f4f1ea" stroke="#c9c2b2"/>')
add(f'<rect x="{cols["e"] + 12}" y="{Y0 + 6}" width="{cols["f"] - cols["e"] - 24}" height="{(ROWS + 2) * P - 12}" fill="#e2dccd"/>')
for name, x in [('GND', RL['gnd']), ('+12V', RL['p12']), ('−12V', RR['m12']), ('GND', RR['gnd'])]:
    k = 'gnd' if name == 'GND' else ('p12' if name == '+12V' else 'm12')
    add(f'<line x1="{x}" y1="{Y0 + 14}" x2="{x}" y2="{ry(ROWS) + 8}" stroke="{COL[k]}" stroke-width="2" opacity=".5"/>')
    dx = -8 if x in (RL['gnd'], RR['m12']) else 8
    add(f'<text x="{x + dx}" y="{Y0 - 6}" font-size="11" text-anchor="{"end" if dx < 0 else "start"}" fill="{COL[k]}" font-weight="bold">{name}</text>')
for r in range(1, ROWS + 1):
    add(f'<text x="{cols["a"] - 16}" y="{ry(r) + 4}" font-size="9" fill="#8a8170" text-anchor="end">{r}</text>')
    for x in list(cols.values()) + list(RL.values()) + list(RR.values()):
        add(f'<rect x="{x - 3}" y="{ry(r) - 3}" width="6" height="6" fill="#3f3a33" rx="1"/>')
for c, x in cols.items():
    add(f'<text x="{x}" y="{ry(0) + 4}" font-size="10" fill="#8a8170" text-anchor="middle">{c}</text>')

def wire(x1, y1, x2, y2, k, w=3):
    add(f'<path d="M{x1},{y1} C{(x1 + x2) / 2},{y1} {(x1 + x2) / 2},{y2} {x2},{y2}" fill="none" stroke="{COL[k]}" stroke-width="{w}" stroke-linecap="round"/>')
def cap(x1, x2, y, label):
    m = (x1 + x2) / 2
    add(f'<line x1="{x1}" y1="{y}" x2="{x2}" y2="{y}" stroke="#777" stroke-width="1.5"/>')
    add(f'<rect x="{m - 7}" y="{y - 7}" width="14" height="14" rx="3" fill="#fbbf24" stroke="#92400e"/>')
    add(f'<text x="{m}" y="{y - 10}" font-size="8" text-anchor="middle" fill="#92400e">{label}</text>')
def res(x1, x2, y, label):
    m = (x1 + x2) / 2
    add(f'<line x1="{x1}" y1="{y}" x2="{x2}" y2="{y}" stroke="#777" stroke-width="1.5"/>')
    add(f'<rect x="{m - 12}" y="{y - 5}" width="24" height="10" rx="4" fill="#d6c7a1" stroke="#7c6a3c"/>')
    add(f'<text x="{m}" y="{y - 8}" font-size="8" text-anchor="middle" fill="#7c6a3c">{label}</text>')
def tag(x, y, text, k, right):
    xe = x + (70 if right else -70)
    wire(x, y, xe, y, k)
    add(f'<text x="{xe + (6 if right else -6)}" y="{y + 4}" font-size="11" fill="{COL[k]}" text-anchor="{"start" if right else "end"}" font-weight="bold">{text}</text>')

# the adapter and the chip on it
top, bot = ry(5) - 12, ry(24) + 12
add(f'<rect x="{cols["d"] - 12}" y="{top}" width="{cols["h"] - cols["d"] + 24}" height="{bot - top}" rx="4" fill="#1e3a2f" stroke="#0b2018"/>')
cx, cy = (cols['d'] + cols['h']) / 2, (top + bot) / 2
add(f'<rect x="{cx - 26}" y="{cy - 26}" width="52" height="52" fill="#222" stroke="#000"/>')
add(f'<circle cx="{cx - 19}" cy="{cy - 19}" r="3" fill="#888"/>')
add(f'<text x="{cx}" y="{cy + 3}" font-size="8" fill="#ddd" text-anchor="middle">LTC2668</text>')
add(f'<text x="{cx}" y="{bot + 16}" font-size="10" fill="#1e3a2f" text-anchor="middle">QFN-40 → DIP-40 adapter</text>')

LP = {1: 'MSP2', 2: 'VOUT0', 3: 'VOUT1', 4: 'VOUT2', 5: 'VOUT3', 6: 'VOUT4', 7: 'VOUT5', 8: 'VOUT6', 9: 'VOUT7', 10: 'V+',
      11: 'V−', 12: 'MUX', 13: 'REFLO', 14: 'GND', 15: 'LDAC', 16: 'CS/LD', 17: 'SCK', 18: 'SDO', 19: 'SDI', 20: 'TGP',
      21: 'CLR', 22: 'OVP', 23: 'VOUT8', 24: 'VOUT9', 25: 'VOUT10', 26: 'VOUT11', 27: 'VOUT12', 28: 'VOUT13', 29: 'VOUT14',
      30: 'VOUT15', 31: 'V+', 32: 'V−', 33: 'REF', 34: 'REFCOMP', 35: 'REFLO', 36: 'AVP', 37: 'GND', 38: 'OVRTMP', 39: 'MSP0', 40: 'MSP1'}
row_of = lambda n: 4 + n if n <= 20 else 4 + (41 - n)     # DIP pins 1..20 down the left, 21..40 up the right
for n, name in LP.items():
    left = n <= 20
    x, y = (cols['d'], ry(row_of(n)))
    if not left: x = cols['h']
    add(f'<circle cx="{x}" cy="{y}" r="5" fill="#d4af37" stroke="#7a5c00"/>')
    add(f'<text x="{x + (10 if left else -10)}" y="{y + 3}" font-size="8" fill="#e8f5e9" text-anchor="{"start" if left else "end"}">{n} {name}</text>')

# what each pin's row connects to. Left rows: free holes a, b, c, e; right rows: f, g, i, j
L = lambda n: ry(row_of(n))
def to_left_rail(n, rail, hole='a'): wire(cols[hole], L(n), RL[rail], L(n), rail)
def to_right_rail(n, rail, hole='j'): wire(cols[hole], L(n), RR[rail], L(n), rail)
for i, n in enumerate(range(2, 10)):          # VOUT0..7: 1k from hole a out past the rails
    res(cols['a'], RL['gnd'] - 40, L(n), '1k')
    add(f'<text x="{RL["gnd"] - 46}" y="{L(n) + 4}" font-size="11" text-anchor="end" fill="{COL["out"]}" font-weight="bold">CV {i + 1}</text>')
for i, n in enumerate(range(23, 31)):         # VOUT8..15: 1k from hole j out past the rails
    res(cols['j'], RR['gnd'] + 40, L(n), '1k')
    add(f'<text x="{RR["gnd"] + 46}" y="{L(n) + 4}" font-size="11" fill="{COL["out"]}" font-weight="bold">CV {i + 9}</text>')
tag(cols['a'], L(1), '+5V', 'p5', False)
to_left_rail(10, 'p12'); cap(cols['b'], RL['gnd'], L(10) + 6, '1µ')
tag(cols['a'], L(11), '−12V', 'm12', False); cap(cols['b'], RL['gnd'], L(11) + 6, '1µ')
tag(cols['a'], L(12), 'MUX test', 'other', False)
to_left_rail(13, 'gnd'); to_left_rail(14, 'gnd')
tag(cols['a'], L(15), '3V3', '3v3', False)
tag(cols['a'], L(16), 'Pi 24 CE0', 'spi', False)
tag(cols['a'], L(17), 'Pi 23 SCLK', 'spi', False)
tag(cols['a'], L(18), 'Pi 21 MISO', 'spi', False); res(cols['b'], RL['gnd'], L(18) + 8, '10k')
tag(cols['a'], L(19), 'Pi 19 MOSI', 'spi', False)
to_left_rail(20, 'gnd')
tag(cols['j'], L(21), '3V3', '3v3', True)
tag(cols['j'], L(22), '3V3 (Pi 1)', '3v3', True); cap(cols['i'], RR['gnd'], L(22) + 8, '100n')
tag(cols['j'], L(31), '+12V', 'p12', True); cap(cols['i'], RR['gnd'], L(31) + 7, '100n')
to_right_rail(32, 'm12'); cap(cols['i'], RR['gnd'], L(32) + 7, '100n')
cap(cols['j'], RR['gnd'], L(33), '100n'); cap(cols['j'], RR['gnd'], L(34), '100n')
to_right_rail(35, 'gnd'); to_right_rail(37, 'gnd')
tag(cols['j'], L(36), '+5V', 'p5', True); cap(cols['i'], RR['gnd'], L(36) + 7, '1µ'); cap(cols['g'], RR['gnd'], L(36) - 9, '100n')
res(cols['j'], RR['gnd'] + 40, L(38), '10k'); add(f'<text x="{RR["gnd"] + 46}" y="{L(38) + 4}" font-size="11" fill="{COL["3v3"]}" font-weight="bold">3V3</text>')
tag(cols['j'], L(39), '+5V', 'p5', True); tag(cols['j'], L(40), '+5V', 'p5', True)
# the exposed pad: a wire from the adapter's centre hole underneath to -12 V
wire(cx, cy + 26, RR['m12'], ry(26), 'm12', 2.5)
add(f'<text x="{RR["m12"] - 6}" y="{ry(26) + 16}" font-size="10" fill="{COL["m12"]}" text-anchor="end">pad 41 (under the chip) → −12V</text>')

notes = ['The 100n on pins 10 and 11 sit in hole c of the same rows (not drawn, too tight): c to the GND rail.',
         'How to read it: each numbered row\'s holes a–e (or f–j) are joined, so a part in the same row as a pin touches it.',
         'Coloured tags are jumper wires to that supply or Pi pin; all "3V3" join at Pi pin 1, all "+5V" at the 5 V supply.',
         'Supplies: ±12 V and GND on the rails, +5 V from the supply, 3V3 from the Pi. One ground for all: Pi GND to a GND rail.',
         'Caps right at the pins. 1k on each output to the jack. Power everything on at once, not lead by lead.']
for i, t in enumerate(notes):
    add(f'<text x="20" y="{ry(ROWS) + 40 + i * 15}" font-size="11" fill="#333">{t}</text>')
add(f'<text x="20" y="28" font-size="16" font-weight="bold" fill="#111">LTC2668-16 on a breadboard (16 × CV, Raspberry Pi SPI)</text>')
add('</svg>')
out = os.path.join(os.path.dirname(__file__), 'breadboard.svg')
open(out, 'w').write('\n'.join(s))
print('wrote', out)
