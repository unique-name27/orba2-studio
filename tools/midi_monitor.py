"""Passive MIDI monitor for the Orba 2 (listens only, sends nothing).

Usage: python tools/midi_monitor.py [seconds] [--log file.jsonl]
Prints every short message and SysEx the Orba sends to the PC.
"""
import ctypes
import json
import sys
import time
from ctypes import wintypes

winmm = ctypes.WinDLL("winmm")

CALLBACK_FUNCTION = 0x00030000
MIM_OPEN, MIM_CLOSE, MIM_DATA, MIM_LONGDATA, MIM_ERROR, MIM_LONGERROR = 0x3C1, 0x3C2, 0x3C3, 0x3C4, 0x3C5, 0x3C6
MIM_MOREDATA = 0x3CC


class MIDIHDR(ctypes.Structure):
    pass


MIDIHDR._fields_ = [
    ("lpData", ctypes.c_void_p),
    ("dwBufferLength", wintypes.DWORD),
    ("dwBytesRecorded", wintypes.DWORD),
    ("dwUser", ctypes.c_size_t),
    ("dwFlags", wintypes.DWORD),
    ("lpNext", ctypes.POINTER(MIDIHDR)),
    ("reserved", ctypes.c_size_t),
    ("dwOffset", wintypes.DWORD),
    ("dwReserved", ctypes.c_size_t * 8),
]

MidiInProc = ctypes.WINFUNCTYPE(None, wintypes.HANDLE, wintypes.UINT, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_size_t)

# Explicit argtypes: without them 64-bit handles overflow ctypes' default int conversion.
for _fn in ("midiInAddBuffer", "midiInPrepareHeader", "midiInUnprepareHeader"):
    getattr(winmm, _fn).argtypes = [wintypes.HANDLE, ctypes.POINTER(MIDIHDR), wintypes.UINT]
for _fn in ("midiInStart", "midiInStop", "midiInReset", "midiInClose"):
    getattr(winmm, _fn).argtypes = [wintypes.HANDLE]

NAMES = {0x80: "NoteOff", 0x90: "NoteOn", 0xA0: "PolyAT", 0xB0: "CC", 0xC0: "Program", 0xD0: "ChanAT", 0xE0: "PitchBend"}
SYS = {0xF8: "Clock", 0xFA: "Start", 0xFB: "Continue", 0xFC: "Stop", 0xFE: "ActiveSense", 0xFF: "Reset", 0xF2: "SongPos", 0xF1: "MTC"}


def describe(b):
    st = b[0]
    if st >= 0xF0:
        return SYS.get(st, f"Sys {st:02X}")
    kind, ch = st & 0xF0, (st & 0x0F) + 1
    name = NAMES.get(kind, "?")
    if kind == 0xE0:
        return f"ch{ch:<2} {name} {((b[2] << 7) | b[1]) - 8192:+d}"
    if kind in (0xC0, 0xD0):
        return f"ch{ch:<2} {name} {b[1]}"
    return f"ch{ch:<2} {name} {b[1]} {b[2]}"


def main():
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else 30.0
    log_path = sys.argv[sys.argv.index("--log") + 1] if "--log" in sys.argv else None
    log = open(log_path, "a", encoding="utf-8") if log_path else None
    t0 = time.perf_counter()
    counts = {}
    buffers = []

    def emit(rec):
        if log:
            log.write(json.dumps(rec) + "\n")
            log.flush()

    @MidiInProc
    def cb(h, msg, inst, p1, p2):
        t = time.perf_counter() - t0
        if msg in (MIM_DATA, MIM_MOREDATA):
            b = [p1 & 0xFF, (p1 >> 8) & 0xFF, (p1 >> 16) & 0xFF]
            if b[0] in (0xF8, 0xFE):
                counts[b[0]] = counts.get(b[0], 0) + 1
                return
            d = describe(b)
            print(f"{t:8.3f}  {b[0]:02X} {b[1]:02X} {b[2]:02X}  {d}", flush=True)
            emit({"t": round(t, 4), "bytes": b, "desc": d})
        elif msg == MIM_LONGDATA:
            hdr = ctypes.cast(p1, ctypes.POINTER(MIDIHDR)).contents
            n = hdr.dwBytesRecorded
            if n:
                data = ctypes.string_at(hdr.lpData, n)
                print(f"{t:8.3f}  SYSEX {n} bytes: {data.hex(' ')}", flush=True)
                emit({"t": round(t, 4), "sysex": data.hex()})
                winmm.midiInAddBuffer(h, ctypes.byref(hdr), ctypes.sizeof(MIDIHDR))
        elif msg in (MIM_ERROR, MIM_LONGERROR):
            print(f"{t:8.3f}  ERROR msg={msg:#x} p1={p1:#x}", flush=True)

    # Find the Orba input
    from midi_list import inputs
    devs = inputs()
    idx = next((i for i, n in devs if "Orba" in n), None)
    if idx is None:
        print("No Orba MIDI input found", devs)
        return 1
    h = wintypes.HANDLE()
    r = winmm.midiInOpen(ctypes.byref(h), idx, cb, 0, CALLBACK_FUNCTION)
    if r:
        print("midiInOpen failed", r)
        return 1
    for _ in range(4):
        buf = ctypes.create_string_buffer(65536)
        hdr = MIDIHDR()
        hdr.lpData = ctypes.cast(buf, ctypes.c_void_p)
        hdr.dwBufferLength = len(buf)
        winmm.midiInPrepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(MIDIHDR))
        winmm.midiInAddBuffer(h, ctypes.byref(hdr), ctypes.sizeof(MIDIHDR))
        buffers.append((buf, hdr))
    winmm.midiInStart(h)
    print(f"Listening on [{idx}] {devs[idx][1]} for {seconds:.0f}s ...", flush=True)
    try:
        time.sleep(seconds)
    except KeyboardInterrupt:
        pass
    winmm.midiInStop(h)
    winmm.midiInReset(h)
    for buf, hdr in buffers:
        winmm.midiInUnprepareHeader(h, ctypes.byref(hdr), ctypes.sizeof(MIDIHDR))
    winmm.midiInClose(h)
    if counts:
        print("Suppressed:", {SYS.get(k, k): v for k, v in counts.items()})
    if log:
        log.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
