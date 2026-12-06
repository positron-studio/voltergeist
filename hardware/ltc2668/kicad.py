# Writes a KiCad schematic of the LTC2668-16 CV board (16 outputs, Raspberry Pi SPI, Eurorack power) with no KiCad
# installed: ltc2668-cv/ltc2668-cv.kicad_sch, .kicad_pro and a symbol library ltc2668.kicad_sym. Every pin carries a
# net label (connected by name, no wires to route). Pins from the LTC2668 datasheet Rev A "Pin Functions".
# Run: python3 ltc2668/kicad.py
import os, uuid

OUT = os.path.join(os.path.dirname(__file__), 'ltc2668-cv')
os.makedirs(OUT, exist_ok=True)
U = lambda: str(uuid.uuid4())
ROOT = U()
G = 2.54   # grid

def font(hide=False, justify=None):
    j = f' (justify {justify})' if justify else ''
    return f'(effects (font (size 1.27 1.27)){j}{" (hide yes)" if hide else ""})'

def prop(name, value, x, y, hide=False, justify=None):
    return f'(property "{name}" "{value}" (at {x:.2f} {y:.2f} 0) {font(hide, justify)})'

# ── symbols: (lib name, body, pins [(number, name, x, y, angle, length)]) ──────────────────────────────────────────────
def pin(num, name, x, y, ang, length=G):
    return f'(pin passive line (at {x:.2f} {y:.2f} {ang}) (length {length}) (name "{name}" {font()}) (number "{num}" {font()}))'

def libsym(name, ref, body, pins, pin_names=True):
    pn = '' if pin_names else ' (hide yes)'
    return (f'(symbol "{name}" (pin_names (offset 0.508){pn}) (exclude_from_sim no) (in_bom yes) (on_board yes) '
            f'{prop("Reference", ref, 0, 0)} {prop("Value", name.split(":")[-1], 0, 0)} {prop("Footprint", "", 0, 0, True)} {prop("Datasheet", "", 0, 0, True)} '
            f'(symbol "{name.split(":")[-1]}_0_1" {body}) (symbol "{name.split(":")[-1]}_1_1" {" ".join(pin(*p) for p in pins)}))')

rect = lambda x1, y1, x2, y2: f'(rectangle (start {x1} {y1}) (end {x2} {y2}) (stroke (width 0.254) (type default)) (fill (type background)))'

# LTC2668: left side power, reference and logic, right side the 16 outputs (one pin per physical pin)
LEFT = [(10, 'V+'), (31, 'V+'), (11, 'V-'), (32, 'V-'), (41, 'V-/EP'), (36, 'AVP'), (22, 'OVP'), (33, 'REF'), (34, 'REFCOMP'),
        (39, 'MSP0'), (40, 'MSP1'), (1, 'MSP2'), (17, 'SCK'), (19, 'SDI'), (18, 'SDO'), (16, 'CS/LD'), (15, '~{LDAC}'),
        (21, '~{CLR}'), (20, 'TGP'), (38, '~{OVRTMP}'), (12, 'MUX'), (13, 'REFLO'), (35, 'REFLO'), (14, 'GND'), (37, 'GND')]
RIGHT = [(n, f'VOUT{i}') for i, n in enumerate([2, 3, 4, 5, 6, 7, 8, 9, 23, 24, 25, 26, 27, 28, 29, 30])]
H = len(LEFT) * G
u_pins = [(n, nm, -17.78, round((len(LEFT) // 2 - i) * G, 2), 0, 5.08) for i, (n, nm) in enumerate(LEFT)]
u_pins += [(n, nm, 17.78, round((len(LEFT) // 2 - 4 - i) * G, 2), 180, 5.08) for i, (n, nm) in enumerate(RIGHT)]
top, bot = (len(LEFT) // 2 + 1) * G, -(len(LEFT) - len(LEFT) // 2) * G
LTC = libsym('ltc2668:LTC2668-16', 'U', rect(-12.7, top, 12.7, bot), u_pins)

R = libsym('ltc2668:R', 'R', rect(-1.016, 2.54, 1.016, -2.54), [(1, '~', 0, 3.81, 270, 1.27), (2, '~', 0, -3.81, 90, 1.27)], False)
C = libsym('ltc2668:C', 'C', '(polyline (pts (xy -2.032 0.762) (xy 2.032 0.762)) (stroke (width 0.508) (type default)) (fill (type none))) '
           '(polyline (pts (xy -2.032 -0.762) (xy 2.032 -0.762)) (stroke (width 0.508) (type default)) (fill (type none)))',
           [(1, '~', 0, 3.81, 270, 3.048), (2, '~', 0, -3.81, 90, 3.048)], False)

def conn(name, n, cols=1):
    rows = n // cols
    pins = []
    for k in range(n):
        r, c = (k // cols, k % cols) if cols == 2 else (k, 0)
        x = -7.62 if c == 0 else 10.16
        pins.append((k + 1, f'Pin_{k + 1}', x, round(-r * G, 2), 0 if c == 0 else 180, 5.08))
    w = 2.54 if cols == 2 else 1.27
    return libsym(f'ltc2668:{name}', 'J', rect(-2.54, 1.27, w, -rows * G + 1.27), pins, False), pins

J_PI, J_PI_PINS = conn('Conn_01x06', 6)
J_EU, J_EU_PINS = conn('Conn_02x08', 16, 2)
J_OUT, J_OUT_PINS = conn('Conn_01x17', 17)
J_TP, J_TP_PINS = conn('Conn_01x02', 2)
# Thonkiconn PJ398SM (3.5 mm mono): pads T, S, TN as in KiCad's footprint Jack_3.5mm_QingPu_WQP-PJ398SM_Vertical_CircularHoles
JACK_PINS = [('T', 'T', -5.08, 0, 0, 2.54), ('TN', 'TN', -5.08, -2.54, 0, 2.54), ('S', 'S', -5.08, -5.08, 0, 2.54)]
JACK = libsym('ltc2668:Thonkiconn', 'J', rect(-2.54, 1.27, 2.54, -6.35)
              + ' (circle (center 0 -2.54) (radius 1.27) (stroke (width 0.254) (type default)) (fill (type none)))', JACK_PINS)
LIB = {'ltc2668:LTC2668-16': u_pins, 'ltc2668:R': [(1, '', 0, 3.81, 270), (2, '', 0, -3.81, 90)],
       'ltc2668:C': [(1, '', 0, 3.81, 270), (2, '', 0, -3.81, 90)], 'ltc2668:Conn_01x06': J_PI_PINS,
       'ltc2668:Conn_02x08': J_EU_PINS, 'ltc2668:Conn_01x17': J_OUT_PINS, 'ltc2668:Conn_01x02': J_TP_PINS, 'ltc2668:Thonkiconn': JACK_PINS}

# ── placing: a symbol, and a net label on each of its pins ─────────────────────────────────────────────────────────────
items = []
def place(lib, ref, value, x, y, nets, footprint, nc=()):
    pins = LIB[lib]
    small = lib in ('ltc2668:R', 'ltc2668:C')
    J = 'left' if small else None
    top = max(p[3] for p in pins) + (5.08 if lib.endswith('LTC2668-16') else 3.81)
    items.append(f'(symbol (lib_id "{lib}") (at {x:.2f} {y:.2f} 0) (unit 1) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no) (uuid "{U()}") '
                 f'{prop("Reference", ref, *((x + 3.05, y - 1.27) if small else (x, y - top - 2.54)), justify=J)} {prop("Value", value, *((x + 3.05, y + 1.27) if small else (x, y - top)), justify=J)} {prop("Footprint", footprint, x, y, True)} {prop("Datasheet", "", x, y, True)} '
                 + ' '.join(f'(pin "{p[0]}" (uuid "{U()}"))' for p in pins)
                 + f' (instances (project "ltc2668-cv" (path "/{ROOT}" (reference "{ref}") (unit 1)))))')
    for p in pins:
        px, py = round(x + p[2], 2), round(y - p[3], 2)   # the pin's end: symbol y is up, the sheet's is down
        net = nets.get(p[0])
        if p[0] in nc or net is None:
            items.append(f'(no_connect (at {px:.2f} {py:.2f}) (uuid "{U()}"))')
            continue
        ang, just = {0: (180, 'right'), 180: (0, 'left'), 270: (90, 'left'), 90: (270, 'right')}[p[4]]
        items.append(f'(label "{net}" (at {px:.2f} {py:.2f} {ang}) (fields_autoplaced yes) {font(justify=just + " bottom")} (uuid "{U()}"))')

ULTC = {10: '+12V', 31: '+12V', 11: '-12V', 32: '-12V', 41: '-12V', 36: '+5V', 22: '3V3', 33: 'REF', 34: 'REFCOMP',
        39: '+5V', 40: '+5V', 1: '+5V', 17: 'SCK', 19: 'MOSI', 18: 'MISO', 16: 'CS', 15: '3V3', 21: '3V3', 20: 'GND',
        38: 'OVRTMP', 12: 'MUX', 13: 'GND', 35: 'GND', 14: 'GND', 37: 'GND'}
ULTC.update({n: f'VOUT{i}' for i, n in enumerate([2, 3, 4, 5, 6, 7, 8, 9, 23, 24, 25, 26, 27, 28, 29, 30])})
QFN = 'Package_DFN_QFN:QFN-40-1EP_6x6mm_P0.5mm_EP4.6x4.6mm'
R0805, C0805 = 'Resistor_SMD:R_0805_2012Metric', 'Capacitor_SMD:C_0805_2012Metric'
place('ltc2668:LTC2668-16', 'U1', 'LTC2668CUJ-16', 165.10, 101.60, ULTC, QFN)

# outputs: 1k in series, CV1..CV16
for i in range(16):
    place('ltc2668:R', f'R{i + 1}', '1k', 228.60 + (i % 8) * 12.70, 50.80 + (i // 8) * 22.86, {1: f'VOUT{i}', 2: f'CV{i + 1}'}, R0805)
place('ltc2668:R', 'R17', '10k', 228.60, 106.68, {1: 'MISO', 2: 'GND'}, R0805)
place('ltc2668:R', 'R18', '10k', 241.30, 106.68, {1: '3V3', 2: 'OVRTMP'}, R0805)

# decoupling: 1u + 100n on each rail, 100n on each further V+ and V- pin, OVP, REF, REFCOMP
caps = [('1u', '+12V'), ('100n', '+12V'), ('100n', '+12V'), ('1u', '-12V'), ('100n', '-12V'), ('100n', '-12V'),
        ('1u', '+5V'), ('100n', '+5V'), ('100n', '3V3'), ('100n', 'REF'), ('100n', 'REFCOMP')]
for i, (v, net) in enumerate(caps):
    place('ltc2668:C', f'C{i + 1}', v, 50.80 + (i % 6) * 15.24, 50.80 + (i // 6) * 22.86, {1: net, 2: 'GND'} if net != '-12V' else {1: 'GND', 2: '-12V'}, C0805)

# J1 to the Pi (physical pins 1, 23, 19, 21, 24, 6), J2 Eurorack 16 pin power, J3 the outputs, J4 the MUX test point
place('ltc2668:Conn_01x06', 'J1', 'to Pi', 50.80, 114.30, {1: '3V3', 2: 'SCK', 3: 'MOSI', 4: 'MISO', 5: 'CS', 6: 'GND'},
      'Connector_PinHeader_2.54mm:PinHeader_1x06_P2.54mm_Vertical')
eu = {1: '-12V', 2: '-12V', 9: '+12V', 10: '+12V', 11: '+5V', 12: '+5V'}
eu.update({k: 'GND' for k in range(3, 9)})
place('ltc2668:Conn_02x08', 'J2', 'Eurorack power', 50.80, 152.40, eu, 'Connector_IDC:IDC-Header_2x08_P2.54mm_Vertical', nc=(13, 14, 15, 16))
# the 16 outputs on Thonkiconn jacks (J5..J20), tip from the 1k, sleeve to ground, the switched tip left open
for k in range(16):
    place('ltc2668:Thonkiconn', f'J{k + 5}', f'CV {k + 1}', 274.32 + (k // 8) * 22.86, 101.60 + (k % 8) * 12.70,
          {'T': f'CV{k + 1}', 'S': 'GND'}, 'Connector_Audio:Jack_3.5mm_QingPu_WQP-PJ398SM_Vertical_CircularHoles', nc=('TN',))
place('ltc2668:Conn_01x02', 'J4', 'MUX test', 101.60, 152.40, {1: 'MUX', 2: 'GND'}, 'Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical')

note = ('LTC2668-16 CV board: 16 outputs, Raspberry Pi SPI, Eurorack power. MSP0..2 at AVP: SoftSpan, outputs start at 0 V, '
        'range per output over SPI. +-12 V rails give +-10 V outputs (1.4 V headroom). Caps at the pins. Exposed pad 41 is V-. '
        'J2 pins 11-12 (+5 V) need a bus with +5 V. Check the QFN footprint against the datasheet UJ package drawing.')
items.append(f'(text "{note}" (exclude_from_sim no) (at 50.80 30.48 0) {font(justify="left bottom")} (uuid "{U()}"))')

sch = (f'(kicad_sch (version 20231120) (generator "eeschema") (generator_version "8.0") (uuid "{ROOT}") (paper "A3") '
       f'(title_block (title "LTC2668-16 CV board") (comment 1 "16 x 16 bit CV, Raspberry Pi SPI, Eurorack power")) '
       f'(lib_symbols {LTC} {R} {C} {J_PI} {J_EU} {J_TP} {JACK}) '
       + '\n'.join(items)
       + f' (sheet_instances (path "/" (page "1"))))\n')
open(os.path.join(OUT, 'ltc2668-cv.kicad_sch'), 'w').write(sch)
open(os.path.join(OUT, 'ltc2668-cv.kicad_pro'), 'w').write('{"meta": {"filename": "ltc2668-cv.kicad_pro", "version": 1}}\n')
lib = '(kicad_symbol_lib (version 20231120) (generator "kicad_symbol_editor") (generator_version "8.0") ' + LTC.replace('ltc2668:LTC2668-16', 'LTC2668-16') + ')\n'
open(os.path.join(OUT, 'ltc2668.kicad_sym'), 'w').write(lib)
print('wrote', OUT)
