"""Passive serial listener for the Orba 2 CDC port (opens the port, sends nothing).

Usage: python tools/serial_listen.py [seconds] [--port COM3] [--baud 115200] [--no-dtr]
Never use 1200 baud: on many CDC devices opening at 1200 baud reboots into the bootloader.
"""
import sys
import time

import serial
import serial.tools.list_ports as lp


def find_port():
    for p in lp.comports():
        if p.vid == 0x34B0 and p.pid == 0x0202:
            return p.device
    return None


def hexdump(data, t):
    for i in range(0, len(data), 16):
        chunk = data[i:i + 16]
        hx = " ".join(f"{b:02x}" for b in chunk)
        asc = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        print(f"{t:8.3f}  {hx:<47}  {asc}", flush=True)


def main():
    args = sys.argv[1:]
    seconds = float(args[0]) if args and not args[0].startswith("--") else 10.0
    port = args[args.index("--port") + 1] if "--port" in args else find_port()
    baud = int(args[args.index("--baud") + 1]) if "--baud" in args else 115200
    if baud == 1200:
        print("Refusing 1200 baud (bootloader touch risk)")
        return 2
    if not port:
        print("Orba 2 serial port not found")
        return 1
    s = serial.Serial()
    s.port, s.baudrate, s.timeout = port, baud, 0.1
    if "--no-dtr" in args:
        s.dtr = False
        s.rts = False
    s.open()
    print(f"Opened {port} @ {baud} (dtr={s.dtr}, rts={s.rts}); listening {seconds:.0f}s, sending nothing", flush=True)
    t0 = time.perf_counter()
    total = 0
    while time.perf_counter() - t0 < seconds:
        data = s.read(4096)
        if data:
            total += len(data)
            hexdump(data, time.perf_counter() - t0)
    s.close()
    print(f"Done. {total} bytes received.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
