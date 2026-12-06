# LTC2668-16 CV board: 16 outputs, driven by a Raspberry Pi over SPI, powered from a Eurorack bus (+-12 V, +5 V).
# Pins from the LTC2668 datasheet (Rev A, "Pin Functions"). Run: sd/bin/python ltc2668/draw.py
import schemdraw
import schemdraw.elements as elm

schemdraw.config(fontsize=11, lw=1.2)

left = [  # power, reference and logic (pin name, number)
    ('V+', '10,31'), ('V−', '11,32,41'), ('AVP', '36'), ('OVP', '22'),
    ('REF', '33'), ('REFCOMP', '34'), ('MSP0', '39'), ('MSP1', '40'), ('MSP2', '1'),
    ('SCK', '17'), ('SDI', '19'), ('CS/LD', '16'), ('SDO', '18'),
    ('LDAC', '15'), ('CLR', '21'), ('TGP', '20'), ('OVRTMP', '38'), ('MUX', '12'),
    ('REFLO', '13,35'), ('GND', '14,37'),
]
outs = [(f'VOUT{i}', str(n)) for i, n in zip(range(16), [2, 3, 4, 5, 6, 7, 8, 9, 23, 24, 25, 26, 27, 28, 29, 30])]

with schemdraw.Drawing(show=False) as d:
    d.config(unit=2.0)
    pins = [elm.IcPin(name=n, pin=p, side='left', slot=f'{len(left) - i}/{len(left)}') for i, (n, p) in enumerate(left)]
    pins += [elm.IcPin(name=n, pin=p, side='right', slot=f'{len(outs) - i}/{len(outs)}') for i, (n, p) in enumerate(outs)]
    ic = elm.Ic(pins=pins, size=(5, 34), pinspacing=1.6, edgepadW=0.6, edgepadH=0.6, label='LTC2668-16\n(QFN-40)', lblsize=13)
    d += ic

    def supply(pin, label, caps=True):
        # a rail into a pin, with its 1 uF + 100 nF to ground
        global d
        d += elm.Line().at(ic[pin]).left(1.5)
        p = d.here
        d += elm.Line().left(3.5).label(label, 'left', fontsize=11)
        if caps:
            d += elm.Capacitor().at((p[0] - 0.8, p[1])).down(0.8).label('100n', 'right', fontsize=8)
            d += elm.Ground(lead=False)
            d += elm.Capacitor().at((p[0] - 2.2, p[1])).down(0.8).label('1µ', 'right', fontsize=8)
            d += elm.Ground(lead=False)

    supply('V+', '+12V')
    supply('V−', '−12V')
    supply('AVP', '+5V')
    d += elm.Line().at(ic['OVP']).left(1.5)
    d += elm.Line().left(3.5).label('Pi 3V3 (pin 1)', 'left')
    d += elm.Capacitor().at((ic['OVP'][0] - 0.8, ic['OVP'][1])).down(0.8).label('100n', 'right', fontsize=8)
    d += elm.Ground(lead=False)

    for pin in ('REF', 'REFCOMP'):
        d += elm.Line().at(ic[pin]).left(0.8)
        d += elm.Capacitor().down(0.8).label('100n', 'left', fontsize=8)
        d += elm.Ground(lead=False)

    for pin in ('MSP0', 'MSP1', 'MSP2'):
        d += elm.Line().at(ic[pin]).left(1.5).label('AVP', 'left', fontsize=10)

    for pin, to in (('SCK', 'Pi SCLK (23)'), ('SDI', 'Pi MOSI (19)'), ('CS/LD', 'Pi CE0 (24)')):
        d += elm.Line().at(ic[pin]).left(5).label(to, 'left')
    d += elm.Line().at(ic['SDO']).left(5).label('Pi MISO (21)', 'left')
    d += elm.Resistor().at((ic['SDO'][0] - 3.5, ic['SDO'][1])).down(1.2).label('10k', 'left', fontsize=8)
    d += elm.Ground(lead=False)
    d += elm.Dot().at((ic['SDO'][0] - 3.5, ic['SDO'][1]))

    d += elm.Line().at(ic['LDAC']).left(1.2).label('OVP', 'left', fontsize=10)
    d += elm.Line().at(ic['CLR']).left(1.5).label('OVP', 'left', fontsize=10)
    d += elm.Line().at(ic['TGP']).left(1.5)
    d += elm.Ground(lead=False)
    d += elm.Resistor().at(ic['OVRTMP']).left(2).label('10k', fontsize=8)
    d += elm.Line().left(3).label('OVP', 'left', fontsize=10)
    d += elm.Line().at(ic['MUX']).left(1.5)
    d += elm.Dot(open=True).label('test point', 'left', fontsize=9)
    for pin in ('REFLO', 'GND'):
        d += elm.Line().at(ic[pin]).left(1.5)
        d += elm.Ground(lead=False)

    for i in range(16):
        d += elm.Resistor().at(ic[f'VOUT{i}']).right(2.5).label('1k', fontsize=8)
        d += elm.Line().right(0.6)
        d += elm.Dot(open=True).label(f'CV {i + 1}', 'right', fontsize=10)

    d += elm.Label().at((ic['GND'][0] + 1, ic['GND'][1] - 3)).label(
        'MSP0..2 at AVP: SoftSpan, every output starts at 0 V, its range set over SPI (0x6n).\n'
        'Rails: Eurorack ±12 V gives ±10 V outputs (1.4 V headroom). One ground: Pi, case, chip.\n'
        'Caps at the pins; V+ and V− have two pins each, a 100n on each. Exposed pad (41) is V−, soldered.',
        'right', fontsize=9, halign='left')

d.save('ltc2668/ltc2668-cv.svg')
d.save('ltc2668/ltc2668-cv.png', dpi=160)
