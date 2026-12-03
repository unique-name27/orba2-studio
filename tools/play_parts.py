"""Play a short, quiet phrase for each Orba 2 part on its own MIDI channel, one after another.

Listening test for firmware 1.1.17's single shared MIDI port: does each channel reach its own
part (Lead ch1, Chord ch16, Bass ch9, Drum ch10), or does everything play on the active part?
Sends only note on/off and all-notes-off (no SysEx, no settings). Usage: python play_parts.py
"""
import ctypes
import sys
import time
from ctypes import wintypes

sys.path.insert(0, __file__.rsplit("\\", 1)[0])
from midi_list import outputs, winmm  # noqa: E402

winmm.midiOutOpen.argtypes = [ctypes.POINTER(wintypes.HANDLE), wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD]
winmm.midiOutShortMsg.argtypes = [wintypes.HANDLE, wintypes.DWORD]
winmm.midiOutClose.argtypes = [wintypes.HANDLE]

# (part, channel 1-16, [(note, velocity, start s, length s)])
PHRASES = [
    ("Lead", 1, [(72, 70, 0.0, 0.25), (76, 70, 0.3, 0.25), (79, 70, 0.6, 0.5)]),
    ("Chord", 16, [(60, 60, 0.0, 1.0), (64, 60, 0.0, 1.0), (67, 60, 0.0, 1.0)]),
    ("Bass", 9, [(36, 80, 0.0, 0.35), (43, 80, 0.45, 0.35), (36, 80, 0.9, 0.35)]),
    ("Drum", 10, [(36, 90, 0.0, 0.1), (38, 90, 0.4, 0.1), (36, 90, 0.8, 0.1), (38, 90, 1.2, 0.1)]),
]


def short(h, status, d1=0, d2=0):
    winmm.midiOutShortMsg(h, status | (d1 << 8) | (d2 << 16))


def main():
    idx = next((i for i, n in outputs() if "Orba" in n), None)
    if idx is None:
        print("No Orba MIDI output found.")
        return 1
    h = wintypes.HANDLE()
    rc = winmm.midiOutOpen(ctypes.byref(h), idx, None, None, 0)
    if rc != 0:
        print(f"Could not open the Orba output (error {rc}); close Orba 2 Studio or Connect first.")
        return 1
    try:
        for step, (part, ch, notes) in enumerate(PHRASES, 1):
            c = ch - 1
            print(f"{step}. {part} phrase on channel {ch}", flush=True)
            events = []
            for note, vel, start, length in notes:
                events.append((start, 0x90 | c, note, vel))
                events.append((start + length, 0x80 | c, note, 0))
            events.sort(key=lambda e: e[0])
            t0 = time.perf_counter()
            for at, st, n, v in events:
                wait = at - (time.perf_counter() - t0)
                if wait > 0:
                    time.sleep(wait)
                short(h, st, n, v)
            time.sleep(1.2)
    finally:
        for ch in (1, 16, 9, 10):
            short(h, 0xB0 | (ch - 1), 123, 0)   # all notes off, every part channel
        winmm.midiOutClose(h)
    print("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
