"""Read-only state probe for the Orba 2 over USB-MIDI SysEx.

Sends only GET requests for registers documented in holofermes/orba-protocol SPEC.md
(never SETs, never scans). Prints the decoded replies.
"""
import ctypes
import sys
import threading
import time
from ctypes import wintypes

sys.path.insert(0, __file__.rsplit("\\", 1)[0])
from midi_list import inputs, outputs  # noqa: E402
from midi_monitor import MIDIHDR, MidiInProc, CALLBACK_FUNCTION, MIM_LONGDATA, winmm  # noqa: E402

winmm.midiOutLongMsg.argtypes = [wintypes.HANDLE, ctypes.POINTER(MIDIHDR), wintypes.UINT]
winmm.midiOutPrepareHeader.argtypes = [wintypes.HANDLE, ctypes.POINTER(MIDIHDR), wintypes.UINT]
winmm.midiOutUnprepareHeader.argtypes = [wintypes.HANDLE, ctypes.POINTER(MIDIHDR), wintypes.UINT]
MHDR_DONE = 1


def crc16(data):
    c = 0
    for b in data:
        c ^= b
        for _ in range(8):
            c = (c >> 1) ^ 0xA001 if c & 1 else c >> 1
    return c & 0xFFFF


def encode7(packet):
    bits = [(b >> i) & 1 for b in packet for i in range(8)]
    return [sum(bits[i + j] << j for j in range(7) if i + j < len(bits)) for i in range(0, len(bits), 7)]


def decode7(wire):
    bits = [(b >> i) & 1 for b in wire for i in range(7)]
    return [sum(bits[i + j] << j for j in range(8)) for i in range(0, len(bits) - 7, 8)]


def build(payload, msg_id):
    pkt = [0x82, 0x01, msg_id & 0xFF, (len(payload) >> 8) & 0xFF, len(payload) & 0xFF, *payload]
    c = crc16(pkt)
    pkt += [(c >> 8) & 0xFF, c & 0xFF]
    return bytes([0xF0, 0x00, *encode7(pkt), 0xF7])


def decode(msg):
    w = list(msg)
    if w and w[0] == 0xF0:
        w = w[1:]
    if w and w[-1] == 0xF7:
        w = w[:-1]
    if w and w[0] == 0x00:
        w = w[1:]
    p = decode7(w)
    if len(p) < 7:
        return None
    ln = (p[3] << 8) | p[4]
    body = p[: 5 + ln + 2]
    crc_ok = ((body[-2] << 8) | body[-1]) == crc16(body[:-2]) if len(body) >= 7 else False
    return {"id": p[2], "payload": p[5:5 + ln], "crc_ok": crc_ok}


# Spec self-check: SET active part = Lead with msgId 0x60
assert build([0x03, 0x01, 0x00, 0x03, 0x00], 0x60).hex(" ") == "f0 00 02 03 00 03 50 60 40 00 00 06 00 18 0c 1d f7", build([3, 1, 0, 3, 0], 0x60).hex(" ")

REGS = [
    ("active part", 0x01, 0x0003), ("usb port layout", 0x01, 0x0015),
    ("master volume", 0x03, 0x0001), ("speaker enable", 0x03, 0x000C), ("midi mode", 0x03, 0x000D),
    ("pitch-bend range", 0x03, 0x000E), ("battery %", 0x03, 0x000F), ("key", 0x03, 0x0012),
    ("scale", 0x03, 0x0013), ("haptics", 0x03, 0x001D), ("metronome", 0x03, 0x0020),
    ("song name", 0x03, 0x0015), ("lead name", 0x03, 0x0019), ("chord name", 0x03, 0x001A),
    ("bass name", 0x03, 0x001B), ("drum name", 0x03, 0x001C),
    ("drum file", 0x03, 0x0026), ("bass file", 0x03, 0x0027), ("chord file", 0x03, 0x0028),
    ("lead file", 0x03, 0x0029), ("song file", 0x03, 0x002A),
    ("transport state", 0x07, 0x0001), ("tempo", 0x07, 0x0007), ("loop present", 0x07, 0x0008),
    ("quant lead", 0x07, 0x0003), ("quant chord", 0x07, 0x0004), ("quant bass", 0x07, 0x0005), ("quant drum", 0x07, 0x0006),
]
for pi, pn in enumerate(["lead", "chord", "bass", "drum"]):
    for oi, on in enumerate(["vol", "pan", "rev", "dly"]):
        REGS.append((f"fx {pn} {on}", 0x02, 0x5000 | (pi * 8 + oi)))


def main():
    in_idx = next(i for i, n in inputs() if "Orba" in n)
    out_idx = next(i for i, n in outputs() if n == "Artiphon Orba 2 USB")
    replies = {}
    other = []
    lock = threading.Lock()

    @MidiInProc
    def cb(h, msg, inst, p1, p2):
        if msg == MIM_LONGDATA:
            hdr = ctypes.cast(p1, ctypes.POINTER(MIDIHDR)).contents
            n = hdr.dwBytesRecorded
            if n:
                data = ctypes.string_at(hdr.lpData, n)
                d = decode(data)
                with lock:
                    if d:
                        replies.setdefault(d["id"], []).append(d)
                    else:
                        other.append(data.hex(" "))
                winmm.midiInAddBuffer(h, ctypes.byref(hdr), ctypes.sizeof(MIDIHDR))

    hin = wintypes.HANDLE()
    assert winmm.midiInOpen(ctypes.byref(hin), in_idx, cb, 0, CALLBACK_FUNCTION) == 0
    bufs = []
    for _ in range(8):
        b = ctypes.create_string_buffer(4096)
        h = MIDIHDR(); h.lpData = ctypes.cast(b, ctypes.c_void_p); h.dwBufferLength = 4096
        winmm.midiInPrepareHeader(hin, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
        winmm.midiInAddBuffer(hin, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
        bufs.append((b, h))
    winmm.midiInStart(hin)
    hout = wintypes.HANDLE()
    assert winmm.midiOutOpen(ctypes.byref(hout), out_idx, 0, 0, 0) == 0

    for i, (name, dom, addr) in enumerate(REGS):
        msg_id = 0x10 + i
        data = build([0x02, dom, (addr >> 8) & 0xFF, addr & 0xFF], msg_id)
        buf = ctypes.create_string_buffer(data, len(data))
        h = MIDIHDR(); h.lpData = ctypes.cast(buf, ctypes.c_void_p); h.dwBufferLength = len(data); h.dwBytesRecorded = len(data)
        winmm.midiOutPrepareHeader(hout, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
        winmm.midiOutLongMsg(hout, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
        t0 = time.time()
        while not (h.dwFlags & MHDR_DONE) and time.time() - t0 < 1:
            time.sleep(0.002)
        winmm.midiOutUnprepareHeader(hout, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
        t0 = time.time()
        while time.time() - t0 < 0.6:
            with lock:
                if msg_id in replies:
                    break
            time.sleep(0.005)
        with lock:
            rs = replies.get(msg_id)
        if not rs:
            print(f"{name:18s} d{dom:02x}@{addr:04x}  (no reply)")
            continue
        r = rs[0]
        pl = r["payload"]
        val = pl[4:] if len(pl) >= 4 and pl[0] == 0x02 else pl
        txt = "".join(chr(b) if 32 <= b < 127 else "." for b in val).rstrip(".") if len(val) > 4 else ""
        print(f"{name:18s} d{dom:02x}@{addr:04x}  crc={'ok' if r['crc_ok'] else 'BAD'}  value={bytes(val).hex(' ')[:90]}  {txt!r}" if txt else
              f"{name:18s} d{dom:02x}@{addr:04x}  crc={'ok' if r['crc_ok'] else 'BAD'}  value={bytes(val).hex(' ')}  ({list(val)})")

    time.sleep(0.2)
    winmm.midiOutClose(hout)
    winmm.midiInStop(hin); winmm.midiInReset(hin)
    for b, h in bufs:
        winmm.midiInUnprepareHeader(hin, ctypes.byref(h), ctypes.sizeof(MIDIHDR))
    winmm.midiInClose(hin)
    if other:
        print("Undecoded SysEx:", other[:5])


if __name__ == "__main__":
    main()
