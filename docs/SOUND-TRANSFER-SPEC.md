# Orba 2 sound transfer: judged protocol spec and safe install plan

Date: 2026-11-29. This is the judge and synthesis pass over four inputs: Protocol A (from code), Protocol B (from strings and logs), the local-evidence report and the community report. Nothing touched the device, every source was read-only, and the judge's own outputs are in `...\scratchpad\xfer\judge\`.

## Legend

**Status** (from the task):
- **C2**: confirmed-by-two. A and B agree. Where the judge also re-checked the claim, the evidence column says so.
- **CE**: confirmed-by-evidence. The judge opened the code, log or file and it settles the point.
- **S**: single-source.
- **U**: unresolved.

**Conf** (confidence): confirmed / likely / guess.

**Evidence shorthand**:
- `14xxxxxxx`: a VA in `D:\Artiphon Connect\Artiphon Connect.exe`, read from `scratchpad\dis\full_text.asm`.
- `DBG Lnnn [t=…]`: a line in `%USERPROFILE%\OneDrive\Documents\Artiphon\Orba\OrbaDebugLog.txt`, with its debug-ms stamp.
- `EVT Lnnn`: a line in `...\Artiphon\Orba\EventLog.txt`.
- `PROPS Lnnn`: a line in `...\Artiphon\Orba\app.properties`.
- `J1` / `J2`: judge outputs `xfer\judge\j1.txt` and `xfer\judge\j2.txt`.

All live transfer evidence comes from firmware **1.0.8 over CDC serial** on 2026-04-10. The unit now runs **1.1.17**, and the app talks to it over **USB-MIDI**. Neither of those has been observed doing a file transfer.

---

## 0. Bottom line

1. **The protocol is ready to implement.**
   - It uses the group-9 file ops and the group-1 bulk registers.
   - Paths go in fixed 128-byte NUL-padded fields.
   - Files travel in 512-byte chunks of `[len LE32][fileOffset LE32][data]`.
   - The CRC is CRC-16/ARC.
   - A and B agree on every wire field a writer needs.
2. **Never write to a file name that already exists.** On 1.0.8, four such writes got `Close → 0x12 FileExists`. Afterwards the device kept listing the old CRCs for 3 of the 4 files (ruling D1).
3. **Verify by reading the file back, not by the listing CRC.**
   - The 16-bit value in a directory listing is the device CRC that Connect stores (D2).
   - But every file Connect wrote in April listed as `0x4040` (N4). So on 1.0.8 a listing cannot verify a new file.
   - A read-back (OpenForRead plus bulk pull) can. Connect used that read path on this unit at every connect (N1).
4. **The order is fixed, as Connect does it.**
   1. CreateDirectory the parent, then the child.
   2. Write the WAVs, then list the pool.
   3. Write the preset last, then list its folder.
   4. Never select a preset until its read-back matches byte for byte.
5. **What can be installed (after the §4 ladder passes):**
   - (a) A synth-only factory preset from the PC library with engine ≤ 1.8 that is not on the device. One unmodified `.artipreset`.
   - (b) A Bass melodic preset made from user WAVs with the INCEPTION template (9 octave WAVs plus one preset).
   - **Not yet:** drum kits, Chord/Lead user-sample presets, engine-2.x presets, and presets whose sample pools are not on the device.
   - *Since then (this bottom line is the 2026-11-29 judge summary):* the user's own drum kit loaded on 2026-12-13 (§3.5), and one Lead and one Chord user-sample sound loaded and played on 2026-12-15 (R15, R16b, §6.8).
6. **The one step that cannot be made fully safe is the first load (select) of a preset this firmware has never played.** A load crash can become a boot loop if the selection has already been saved. The ladder keeps that risk as small as possible but cannot remove it (flag F1).
7. **The app's preset commit register is only right for Bass.** The app commits every part with `03@0022`, which is Connect's *Bass* select-slot register. Connect uses 0x21, 0x22, 0x23, 0x24 for Drum, Bass, Chord, Lead (D5). For Bass the app's bytes are identical to Connect's, which is one more reason to start with Bass. *Since then:* on 1.1.17 the app's per-part assigns (03@0029 Lead, 03@0028 Chord) with the commit 03@0022 loaded stock and user Lead and Chord sounds, and the Orba named each one (R15, R16a, R16b, §6.8).

---

## 1. Judge rulings (where A and B differ, plus new findings)

| # | Topic | A says | B says | Ruling and evidence the judge opened | Status / conf |
|---|---|---|---|---|---|
| D1 | What the four `kFileClose → kErrorFileFileExists` errors were | Writes of the song's 4 presets | "Close after a READ" | **A is right.** Each error (DBG L261/278/295/312, [t=347498/348252/349165/350405]) comes just before the post-write listing of /Presets/Drum, Bass, Chord, Lead (L262/279/296/314), in Connect's per-part write order. The preset dir counter rose 8→12, i.e. +4 (L315-317). The only reads in that session were the factory-content-version reads at connect (L198/L209, see N1), and they logged no Close error. Likely cause: the preset folders had not been scanned yet (the scan was still queued, L152-163; it began only at EVT L103), so Connect thought the presets were absent and wrote them without a DeleteFile first. | CE. Writes: confirmed. "No prior delete": likely. |
| D2 | The u16 at the end of each listing entry | Ignored (guess) | Used as the device CRC | **B is right.** 1405A1214-1405A122A takes the last token of each listing line and converts it to an int (r14d). r14w is then passed to the MediaLocations add 140514BB0 at 1405A158D, 1405A161D and 1405A1691. app.properties device CRCs equal the PC CRC-16/ARC for byte-identical presets (Orba2Bass 64520, LeadPiano 48428, Orba2Drums 63211, 1981 Bass 5631; J2). A's 1405A1740 only tokenises lines and recurses into folders, so both observations hold. | CE, confirmed |
| D3 | Automatic retries | None found (serial) | MIDI: 4 s timeout, up to 5 retries | **Both are right; they describe different transports.** ArtiCommMidi arms Timeout with startTimer(0xFA0 = 4000 ms) at 14045B3FD. 14045B130 logs `auto retry timeout #` and calls the sender 14045B2A0 again. ArtiCommMidi init sets +0x444C = 5 at 14020B958, probably the retry limit. On serial no resend was found (A). | CE. MIDI resend: confirmed. Limit of 5: likely. Serial: S, likely. |
| D4 | Layout of each read/listing response | Concatenated after stripping a 4-byte size | Each response is `[len][off][data]`; len 0 is skipped | **B's extra detail is correct and fits A.** BulkTransferReceiveHelper 1404E6D60 works like this: a buffer shorter than the header logs "received an empty/too small buffer"; otherwise it reads len as LE32, skips the entry if len == 0, and writes the bytes after the header. The header size is a field of the transfer object (`[rdi+8]` at 1404E1B3B and 1404E243E), 8 per B. | CE. Logic: confirmed. Header = 8: likely. |
| D5 | Preset slot registers | Assign 0x26-0x29; select 0x21-0x24, per part | Assign 0x26-0x29; app commits 0x0022 | **A is right.** Assign 1404E0460: mode 0→0x26, 1→0x27, 2→0x28, 3→0x29 (song 0x2A at 1404E04D0). Select-slot 1404E03A0 and lambda 1404DB900: 0→0x21, 1→0x22, 2→0x23, 3→0x24 (song 0x25 at 1404E0440). The mode order is Drum, Bass, Chord, Lead: in group 3 every wire id = name-table index + 1 (out\param_names.txt; this holds for every register verified live), and Lead = 0x29 was verified live (RESEARCH.md L98). | CE, confirmed |
| D6 | VA of queueGetBulkTransferState | 1404EEE10 | 1404EEBC0 | Does not matter: both say it has no callers and is not part of the transfer flow. | U (irrelevant) |
| D7 | Error code 0x05 | Unnamed | Not listed | No effect on the design. | — |
| D8 | What Connect creates at connect | From the log only | From code: /SamplePools/User and /SamplePools/ArtiphonExt2 | **B is right.** 14059F557→14059F572 and 14059F596→14059F5E4 call createDeviceDirectory 14058B960. Both answered 0x12 on 1.0.8 (DBG L169-170). So **CreateDirectory on an existing folder returns 0x12 FileExists, not 0x11.** | CE, confirmed |
| D9 | Whitelist for DeleteFile | Not mentioned | Presets, songs and stems only | **B is right.** 140591130 allows only: '/Presets' with a name ending '.artipreset'; '/Songs' with '.artisong' or 'Metadata.skeleton'; '/Stems' with '.artistem'. Anything else logs "ERROR --- Intermixing paths for deletion!" (14059145A). Both strings must also pass 1405C9720. **Connect never deletes WAVs.** | CE, confirmed |
| D10 | Characters allowed in names | `0-9A-Za-z!@#$%^&()-_.` and `/` | Not mentioned | **A is right.** The string is at 140ADB810 and "/" at 140ADC1F0. The validator 1405C9720 is also called by the delete path (14059124E, 140591273). | CE, confirmed |
| D11 | First reply of a pull | 4-byte LE total length, then stripped | `[size LE32][0][0]` (from the simulator) | They agree on the 4 length bytes. **This unit on 1.1.17 (2026-11-29, ListDirectory /Presets/Bass): `12 09 00 00` + 8 zero bytes, i.e. `[size LE32][len 0 LE32][off 0 LE32]`**, a len-0 entry that Connect skips. The app accepts exactly these three forms and stops on any other. | C2 confirmed (4 bytes); S (2 zero bytes); live (8 zero bytes) |
| D12 | Directory write-counter registers | 0x2C preset, 0x2D song, 0x2E sample pool, 0x32 stem | 0x2C, 0x2E, 0x32; unsure about song | **A is right.** The GET builders are 1404E0918 (0x2C preset), 1404E0808 (0x2D song), 1404E06F8 (0x2E sample pool) and 1404E44E7 (0x32 stem), all group 3. | CE, confirmed |
| N1 | Read path already used on this unit | — | — | attemptSkipFileListDirectory 1405A0090 calls readFile 14058B480 at 1405A0281 with dir "/" (140A7B9F0). The file name ends in `_factory_content_version.txt` (suffix 140ADC378), with a prefix taken from a runtime table via 1405CAC10. The success branch logs "Skipping scan, using manifest for path:" (14059FEB4); the failure branch logs "Couldn't fetch the factory content file from the connected device" (14059FC70). DBG L198 and L209 show the success text. So OpenForRead + bulk pull + Close worked on this unit, and the Close gave no error. | CE, likely (the exact file name is not resolved statically) |
| N2 | Register for the loaded presets' CRCs | — | — | queueRequestPresetCrcs 1404C94F0 is a GET (builder 1401F7E40) of group 3, param 0x17, with no payload. The reply format is unknown. | CE for the request; U for the reply |
| N3 | Audio-engine version | — | 01@001E | 1404E4044 builds GET 01@001E (queueRequestAudioEngineVersion). Connect sends it at every connect, and 1.0.8 answered InvalidParameterId (DBG L140). | CE, confirmed |
| N4 | The value 0x4040 | — | — | CRC-16/ARC of the single byte 0xFF is 0x4040 (recomputed, J1); it is also ASCII "@@". Only the 10 files Connect wrote in April list 0x4040; none of the other 1,690 orba:// entries do (J1). | CE for the fact; guess for its meaning |
| N5 | Connect's scanner filters | — | — | 1405A1060 skips: names starting "._" (1405A10BB); names without a UUID ("has a null UUID, ignored during file scan.", 1405A1495); extensions other than .artisong/.artipreset/.wav/.artistem (1405A122D-127F); and DefaultSavedSong.artisong (1405A154E). | CE, confirmed |

---

## 2. Final protocol spec

### 2.1 Frame and transport

| Field | Value | Status | Conf | Evidence |
|---|---|---|---|---|
| Wire frame | `F0 00 encode7([82 01 seq lenHi lenLo payload… crcHi crcLo]) F7`. 8→7 LSB-first repack. CRC-16/ARC over `82…payload`, big-endian. | CE | confirmed | RESEARCH.md L25-28 (live on this unit) |
| Payload | `[cmd][dom][aH][aL][value…]`. cmd `02` = GET, `03` = SET. | C2 | confirmed | 1404F4010 (prepends cmd); SET builder 14020B720; GET builder 1401F7E40 |
| seq | 00..FE, then wraps to 00. FF is never used. | C2 | confirmed | 1404F40F7-1404F410D |
| SET reply | ACK `01 eH eL`, a BE 16-bit error code. This unit answers `01 00 00`. | C2 + live | confirmed | parseCommandAck 1404F054A; RESEARCH.md L91 |
| GET reply | `02 dom aH aL value…` | C2 | confirmed | parser 14046F370 |
| Flow control | One command in flight; the reply is matched by seq. Bulk follow-up steps go to the **front** of the queue, so Open → all blocks → Close stay together. | C2 | confirmed | 1404F4920 (r9d = 0 front, 1 back); "parseCommandAck - payload received with no active send event" |
| "Wired" gate | Allowed on Serial, or on a MIDI port whose name contains "USB". Otherwise the sample loop stops. | C2 | confirmed | 1404F6030; 140547A29-140547A45; UI text at 140506F30 |
| Connect's transport on this PC | CDC serial (COM4) | CE | confirmed | EVT L27 `CommType="Serial"`; DBG L135 |
| Transport for our app | USB-MIDI SysEx on "Artiphon Orba 2 USB". It passes Connect's wired test and already works for GET/SET on 1.1.17. File ops over MIDI have never been observed. | U | likely to work | RESEARCH.md L115-125 |
| Largest frame | The per-message limit counts bytes after the cmd byte: 5 + 1 + 504 + 2 = 512-byte raw frame, about **589-byte SysEx** (ceil(512·8/7) = 586, plus F0 00 F7). The simulator's largest TX slice, 0x24D = 589, fits this. | C2 (limit); S (589) | confirmed; likely | 1404EAD08-1404EAD1E |

### 2.2 Group 9 (kGroupFile) operations

Every 2-field op is `[dir:128][name:128]`.

| id | Op | cmd | Payload after `09 00 id` | Used by Connect | Status | Conf | Evidence |
|---|---|---|---|---|---|---|---|
| 00 | OpenForRead | SET | `[dir][name]` | yes (readFile 14058B480, 6 call sites) | C2 | confirmed | 1404E2200 / 1404E5210 |
| 01 | OpenForWrite | SET | `[dir][name]`. No size, no flags, no CRC. | yes (sendFileToDevice 14058B620) | C2 | confirmed | 1404E20A0 / 1404E5080 |
| 02 | Close | SET | none (`03 09 00 02`) | after every read and write | C2 | confirmed | 1404DA700, 1404E1A00 |
| 03 | DeleteFile | SET | `[dir][name]` | only before re-sending a changed preset; whitelist D9 | C2 (layout); CE (whitelist) | confirmed | 1404E32C0, 140591130 |
| 04 | RenameFile | SET | 4×128: srcDir, srcName, dstDir, dstName | **never** (setter 140583D90 has no callers) | C2 (layout); S (meaning) | likely | 1404E1200; simulator 1404657E0 |
| 05 | CopyFile | SET | 4×128 | **never** (1405843E0) | C2 (layout) | likely | 1404E33F0 |
| 06 | GetFileCRC | **GET** | `[dir][name]` → reply `02 09 00 06 crcHi crcLo` | **never** (1405842A0 has no callers; the reply is only logged) | C2 (format) | confirmed (format); U (device semantics) | 1404E1660; parser 1404710D3 |
| 07 | ListDirectory | — | Not a group-9 command. It is a bulk pull of type 0x0D (§2.8). | yes | C2 | confirmed | 1404E2E10; the simulator's group-9 default case |
| 08 | CreateDirectory | SET | `[path:128]`. Not recursive. | yes: at connect, then pool + subfolder for each send | C2 + CE | confirmed | 1404E1920 / 1404E57A0; 14059F572 / 14059F5E4 |
| 09 | DeleteDirectory | SET | `[path:128]` | **never** | C2 (layout) | — | 1404E1840 |
| 0A | RenameDirectory | SET | `[old:128][new:128]` | **never** | C2 (layout); S (order) | likely | 1404E13D0 |

**Field rules**

| Rule | Status | Conf | Evidence |
|---|---|---|---|
| Each field is a 128-byte slot: the UTF-8 bytes, then NUL fill. Slots are concatenated. There is **no length check**: a string of 128 bytes or more spills into the next slot. **Keep every field ≤ 127 bytes.** | C2 | confirmed | 1404E3120-1404E3287 |
| Slot 0 is the absolute folder (leading '/', no trailing '/'). Slot 1 is the bare file name. | C2 | confirmed | 14058B620 builds `dir|name`; it is split at '|' (140ADB808) by 140593500 / 140594240; 1404E20A0; simulator 1404669B0; paths at DBG L897/L914 |
| The device file name is the local file name, character for character. | C2 | confirmed | 14058B620 (substring after the last '\') |
| Characters: `0-9 A-Z a-z ! @ # $ % ^ & ( ) - _ .` plus '/' in paths. Connect silently skips the op otherwise. | CE | confirmed | D10 |
| Longest path ever seen on this unit: folder 60, name 63, full path **108** (the INCEPTION0 WAV, written by Connect and later loaded). | CE | confirmed | J1 (1,700 orba:// paths in PROPS) |

### 2.3 Replies, observed device behaviour, error codes

| Situation | Reply / outcome | Status | Conf | Evidence |
|---|---|---|---|---|
| SET accepted | `01 00 00` | C2 + live | confirmed | RESEARCH.md L91 |
| CreateDirectory on an existing folder | **0x12 FileExists** (not 0x11). Connect logs it and carries on. | CE | confirmed (1.0.8) | DBG L169-170, L896; D8 |
| OpenForWrite on an existing name | No error logged (ACK 00) | CE | likely | no open errors around DBG L261-312 |
| Close after writing an existing name | **0x12.** The device then listed the *old* CRC for 3 of 4 files: Drum 436 vs PC 62614, Chord 42202 vs 21421, Lead 19485 vs 24848. Bass matched, but the old copy was already identical. | CE (0x12) / U (what happened to the data) | confirmed / likely "old kept" | D1; PROPS L6448-6452, L6830-6834, L7082-7086 |
| Close after writing a new name | 00 (9 WAVs, 1 preset, 1 song) | CE | confirmed | DBG L896-922, L343-348 (no error lines) |
| Close after a read | 00 | CE | likely | DBG L198/L209 (N1) |
| Simulator model (the app's in-house copy of the firmware, **not** the device) | Missing file on read → 0x0F. Write without access → 0x18. Close with nothing open → 0x10. Failed commit → 0x19. OpenForWrite while a file is open discards that file. Writes go to `tmp_<name>` and are moved into place on Close. | S (A and B both read it from the simulator) | guess for the real firmware | 140466440, 140466280, 1404647C6, 1404666DF |
| What Connect does on any file-op error | Logs `[comms error: (queueFileSetOperation - kGroupFile/<op>) received ack with error (<err>) ]` and continues. No retry. | C2 | confirmed | DBG L169, L261 |

**Error codes** (switch 140599010, table RVA 0x5994F0; C2, confirmed):

| Range | Codes |
|---|---|
| 00-0B | 00 None, 01 InvalidGroupId, 02 InvalidParameterId, 03 ReadOnlyParameter, 04 WriteOnlyParameter, 05 (unnamed), 06 NotAClientCommand, 07 NotADeviceCommand, 08 InvalidCommand, 09 LengthMismatch, 0A CypressBootloadEnter, 0B TooManyRequestedBytes |
| 0C-0D (bulk) | 0C BulkTransferOverflow, 0D BulkTransferBusy |
| 0E-1B (file) | 0E FileCrcMismatch, 0F FileNotFound, 10 NoOpenFile, 11 DirectoryExists, 12 FileExists, 13 FileIsOpen, 14 UnableToDelete, 15 UnableToRename, 16 UnableToCreate, 17 DirectoryNotFound, 18 NoWriteAccess, 19 CloseError, 1A CommsBusy, 1B CommsTimeout |
| 1C | 1C FeatureLocked |

### 2.4 Bulk registers (group 1)

All rows are C2, confirmed, from GET parser 14046F4BF / 14046F4DA / 14046F4F5 / 14046F51C (jump table 0x471294) and name switch 140599570. Other group-1 registers sit next to these and must never be sent by mistake (see §2.13).

| Register | Wire | Use |
|---|---|---|
| RxBulkTransfer | SET `01 00 04 oH oL [tH tL] data…` | Writes bytes into the device RX buffer at offset `o`. The type word `t` is sent only when `o == 0`. GET returns a busy flag; Connect does not use it. |
| ProcessRxBulkTransfer | SET `01 00 05` | The device consumes the RX buffer according to its type. |
| CheckProcessRxStatus | GET `01 00 0A` → `… s` | s = 2 OK, 1 RX_OP_FAILED, anything else keep polling (1 s watchdog) |
| TxBulkTransfer | GET `01 00 10` → data | A reply with no data (payload length 3) ends the current TX buffer. |
| ProcessTxBulkTransfer | SET `01 00 11` | The device builds a TX response from the request in the RX buffer. |
| CheckProcessTxStatus | GET `01 00 12` → `… s` | Same values as 0x0A |

Transfer type words (bulkTypeName 1404F4610; C2, confirmed): **0x000C FILE_TRANSFER, 0x000D DIRECTORY_LS.** The rest (0-11: modifiers, synth patch, curves and others) are not used for files.

### 2.5 Sizes and limits

| Field | Value | Status | Conf | Evidence |
|---|---|---|---|---|
| bulkBufSize | 512, or 16384 if feature 2 is supported | C2 | confirmed | 1404EAC0B-1404EAC1A; DBG L137/L139 "Bulk transfer buffer size set to 512" |
| Feature 2 for Orba 2 (device type 2) | firmware ≥ 1.1.7. Table rows: (2,0) 1.0.5, (2,1) 1.0.10, (2,2) 1.1.7, (2,3) 1.1.3, (2,4) 1.1.10 | C2 | confirmed (table); likely (type 2 = Orba 2) | 1405A5850; 1405A60A0 |
| What Connect would choose on 1.1.17 | 16384 | C2 | likely (code path only, never observed) | — |
| Per-message limit | bulkBufSize − 8 when wired; 0xD4 (212) on BLE | C2 | confirmed | 1404EAD08-1404EAD1E; 1404F6030 |
| Chunk | `[len LE32][fileOffset LE32]` + at most bulkBufSize − 8 data bytes (504), so a chunk is ≤ 512 bytes | C2 | confirmed | 1404E7060; fill lambda 1404E0C10; helper 1404E71E0 |
| Read window | min(bulkBufSize − 10, remaining) = 502 | C2 | confirmed | 1404EDEC2 |
| Free-space query | none exists | C2 | likely (strong absence) | — |
| **App choice** | 512-byte semantics even on 1.1.17 (chunk ≤ 512, message ≤ 504 after the cmd byte). This is what was observed on this unit, and every chunk carries its own len and offset. If 497-byte messages fail over MIDI, fall back to 128-byte messages. | judge | — | §4 R9 |

### 2.6 Write (push): one file

Status C2, confirmed: 14058B620, queueFileWrite 1404E0CB0, sendNextBulkTransferBlock 1404ED060, ack handler 1404EEF70, ProcessRx 1404ED670, status poll 1404EE770.

1. SET `09 00 01 [dir:128][name:128]` and wait for ACK 00.
2. For each chunk i, covering file bytes `[504·i, 504·i + len)`:
   1. Build the chunk image: `len LE32`, `fileOffset LE32 (= 504·i)`, then the data.
   2. Push the image with RxBulkTransfer messages `03 01 00 04 oH oL [00 0C only when o = 0] bytes…`. Each message carries min(left, 504 − 7) bytes with the type word, or min(left, 504 − 5) without. That is 497, then 15, for a full chunk. **Wait for ACK `01 00 00` after every message.**
   3. SET `03 01 00 05` and wait for its ACK.
   4. Poll GET `02 01 00 0A`:
      - 2: next chunk.
      - 1: abort.
      - anything else: poll again, until 1 s has passed (then abort).
3. After the last chunk, SET `09 00 02` (Close).
   - Close is the only end-of-file signal. No total size, end marker or save command is sent; for files saveCmd = 0xFFFF (1404E0D69).
   - A 0-byte file is sent as a single header-only chunk.
4. The simulator ignores fileOffset and appends (0x140462E07; S). **Always send chunks strictly in order.**

**Byte example** (from A, checked against B's example_write.py). The first chunk of INCEPTION0_…wav (659,074 bytes) at bulkBufSize 512:

```
03 09 00 01  "/SamplePools/User/INCEPTION_ec8e4eff10374af990d30cdc01cbcb46"+NUL…(128)  "INCEPTION0_d348d15b927e45f69ad1c4843818f0b8.wav"+NUL…(128)   -> 01 00 00
03 01 00 04  00 00  00 0C  F8 01 00 00  00 00 00 00  <wav[0..488]>     (chunk bytes 0..496)  -> 01 00 00
03 01 00 04  01 F1  <wav[489..503]>                                    (chunk bytes 497..511) -> 01 00 00
03 01 00 05                                                                                   -> 01 00 00
02 01 00 0A                                                     -> 02 01 00 0A 02
… next chunk header F8 01 00 00 F8 01 00 00 … ; 1,308 chunks, the last with len 346 …
03 09 00 02                                                                                   -> 01 00 00
```

### 2.7 Read (pull): one file

Status: C2 confirmed for the sequence (queueFileRead 1404E1D20; 1404EDD60, 1404ED9C0, 1404EDEC2); CE for the response layout (D4). The path has been used on this unit (N1).

1. SET `09 00 00 [dir:128][name:128]` (OpenForRead).
2. Request chunk: push `03 01 00 04 00 00 00 0C` followed by 8 zero bytes (`len = 0, off = 0`), then ACK.
3. SET `03 01 00 11` (ProcessTx). Poll GET `02 01 00 12` until it answers 2 (1 = TX_OP_FAILED).
4. Repeat GET `02 01 00 10` and append the data after `01 00 10` until a reply has no data.
5. The first transaction gives **[total length LE32]**. Connect strips these 4 bytes. (The simulator adds 2 zero bytes after them; S. This unit on 1.1.17 adds 8: an empty `[len 0][off 0]` entry; live, D11.)
6. For off = 0, 502, 1004, …:
   - Push an 8-byte request `[len = min(502, remaining) LE32][off LE32]` (type 00 0C on the first message).
   - Repeat steps 3-4.
   - Each response is `[len LE32][off LE32][data]`. Entries with len 0 are skipped. The 8-byte header is stripped (header size likely 8; D4).
7. SET `09 00 02` (Close).

### 2.8 ListDirectory (bulk type 0x0D, no Open needed)

Status: C2 confirmed (queueFileListDirectory 1404E2E10, fill lambda 1404E2D30, parser 1404E23A0); CE for what Connect does with the value.

- **Request:** `03 01 00 04 00 00 00 0D` + 8 zero bytes + `[path:128]` (143 bytes after the cmd byte, one message). Then 01/11, poll 01/12, pull 01/10 and the windowed follow-ups, all exactly as in §2.7.
- **Entry format** (concatenated): `name (UTF-8) | 0x00 | attr u16 BE | crc u16 BE`.
  - attr bits: 0x01 DIR (else FILE), 0x02 READONLY, 0x04 HIDDEN, 0x08 SYSTEM, 0x10 ARCHIVE.
  - There is no size field.
- **What Connect does with it:**
  - Renders each entry as the text line `name DIR|FILE [flags] <crc>`.
  - Recurses into entries marked DIR (1405A1740). File names with spaces would break this tokenizer.
  - Stores the CRC token as the device CRC (D2) and applies the filters in N5.
- **Proven on this unit:** /Presets/Drum, Bass, Chord, Lead and /SamplePools/User/INCEPTION_… (DBG L262/279/296/314/897/914). Each took 0.4-0.9 s.
- The simulator's 132-byte entry format is out of date; the client parser is authoritative (S, likely).

### 2.9 CRC

| Field | Value | Status | Conf | Evidence |
|---|---|---|---|---|
| Algorithm | **CRC-16/ARC**: poly 0x8005 (reflected 0xA001), init 0, refin/refout true, xorout 0. check("123456789") = 0xBB3D. | C2 + local | confirmed | Crc16::update 1401D9840; calculateFile 1401D9A80; J1 recomputed 0xBB3D; local check matched 355/355 Connect-computed PC CRCs |
| Same CRC used for the SysEx frame | yes | CE | confirmed | live (RESEARCH.md); 1401F1E00 |
| GetFileCRC reply | BE u16 in value bytes 0..1 | C2 | confirmed (format) | 1404710D3 |
| Listing CRC for factory files | equals the CRC-16/ARC of the file when the device copy is byte-identical to the PC copy | CE | confirmed | J2: Orba2Drums 63211, Orba2Bass 64520, LeadPiano 48428, 1981 Bass 5631, Ambeeant 22595, Electro 61110 |
| Listing CRC for files Connect wrote on 1.0.8 | always **0x4040**: 9 WAVs and the INCEPTION preset. Real values would be 0x2179…0x8F08 for the WAVs and 47881 for the preset (J1). | CE | confirmed | PROPS L6050-6102, L7652-7656; N4 |
| Who makes `.crc` sidecars | The firmware (emmc_generateCrcFile, emmc.c line 768). It reported failures after preset and song writes (DBG L313, L343, L913) and once an hour later (L938). Connect never reads or writes `.crc` files (no ".crc" string in Connect). | C2 + CE | confirmed | logs as cited |
| Sidecar name and format; whether the listing CRC is read from it | — | U | — | Open-ORBA (Orba 3) uses 4 lowercase hex digits; not verified on Orba 2 |
| **App rule** | Never write `.crc` files. Verify every file by read-back and byte comparison. Treat 0x4040 in a listing as "unverified", not as "corrupt". | judge | — | — |

### 2.10 Timing, ordering, retries

| Field | Value | Status | Conf | Evidence |
|---|---|---|---|---|
| Throughput (1.0.8, serial, 512) | 1,315,874 B in 68.08 s ≈ 19 KB/s ≈ 26 ms per 512-byte chunk | C2 | confirmed | DBG L896 [t=2641473] → L897 [t=2709551] |
| A 7-10 KB preset | 0.38-0.6 s | CE | confirmed | intervals at DBG L261-312 |
| Bulk status watchdog | 1000 ms; polls run back-to-back | C2 | confirmed | 14020B5F0 / 14020B650 |
| MIDI transport | 4000 ms reply timeout, then auto-resend (likely up to 5) | CE | confirmed / likely | D3 |
| Serial transport | packetTimedOut → error; no resend | S | likely | 1404F0E70 / 1404F10C0 |
| Stall watchdog | "Comms has stalled, disconnecting" every 5,001 ms | CE | confirmed | DBG L958-960 |

**App rules for timeouts and retries:**
- Use a 4,000 ms timeout per command.
- Never auto-resend ProcessRx (01/05), ProcessTx (01/11), OpenForWrite, Close or DeleteFile.
- Resending an RxBulkTransfer block is the only resend that is idempotent, because it carries its own RX offset.
- On any other timeout, abort the file (§4 rollback rules).

### 2.11 State registers around a transfer

| Register | Wire | Status | Conf | Evidence |
|---|---|---|---|---|
| Directory write counters | GET 03@002C preset, 03@002D song, 03@002E sample pool, 03@0032 stem | CE | confirmed | D12; Connect reads them after every send (DBG L315-322, L917-922) |
| Counter changes seen on 1.0.8 | new preset +2; write to an existing name +1 each; new song +2; 9 new WAVs (plus one new subfolder) +9 | CE | confirmed (values); U (meaning) | DBG L150-151, L315-317, L346-348, L917-922 |
| CRCs of the loaded presets | GET 03@0017, no payload | CE (request) / U (reply) | — | N2 |
| Audio-engine version | GET 01@001E. 1.0.8 answered InvalidParameterId. | CE | confirmed | N3; DBG L140 |
| Assign preset to slot | SET 03@0026 Drum, 0027 Bass, 0028 Chord, 0029 Lead, 002A song; payload `[file name UTF-8, NUL-padded to 128][slot u8]` = 129 bytes. The app's `filenameBytes(name, 129)` produces exactly this with slot 0. | CE | confirmed | D5; queueAssignMediaToSlot 1404E09F0; orba-protocol.js L154-160, L275-281 |
| Select slot | SET 03@0021 Drum, 0022 Bass, 0023 Chord, 0024 Lead, 0025 song; payload `[slot u8]` | CE | confirmed | D5 |
| App difference | The app commits every part with 03@0022, which is Connect's Bass select. It worked for Lead in a live test. Whether the assign alone loads the preset is not known. | CE (difference) / U (effect) | — | orba-protocol.js L279; RESEARCH.md L98 |
| GET 03@0026-002A on this unit | each returns 1 byte, 00 (probably the slot) | CE | confirmed (value); guess (meaning) | device-baseline-2026-11-28.txt L17-21 |

### 2.12 Connect's "Send to Orba" (the reference flow)

Status C2, confirmed except where marked. Functions: 140547710 "Sending XYZ to ", 140546FC0, 140546B20. The order matches DBG L895-922 and EVT L650-660.

1. **Wired gate.**
2. **For each SampledSound** (fileName, pool, subdirectory) not already on the device (140513460):
   1. The first time a folder appears in this send: CreateDirectory `/SamplePools/<pool>` (0x12 is fine), then CreateDirectory `/SamplePools/<pool>/<subdirectory>`.
   2. Write the WAV: Open, bulk, Close.
3. **ListDirectory** of every sample folder written.
4. **Check (140546FC0):** every sample must now be present, or Connect stops and never sends the preset.
5. **Preset** goes to `/Presets/<Drum|Bass|Chord|Lead>/<same file name>`:
   - absent on the device: write it;
   - on the device with a matching CRC: skip it;
   - otherwise: DeleteFile, then write it.
   - Then ListDirectory of that preset folder.
6. **Select (140546B20):** assign 03@0026+mode, then select 03@0021+mode, then set the part mixer (DBG L915 "Setting Bass reverb 100 vol 200 delay 50").
7. **Re-read** the directory counters. No restart or rescan command is sent.
8. **Never sent:** `.crc` files, cover PNGs, manifests (likely).

### 2.13 Command whitelist for the app (judge requirement)

The encoder must refuse anything outside this table. Group 1 also holds EnterBootload (0x02), SaveCalData (0x07), RestoreDefaults (0x0F) and RestartOrba (0x13), so one wrong byte could put the unit into update mode, wipe its content or corrupt calibration.

| Allowed | Commands |
|---|---|
| Bulk | SET 01/0004, SET 01/0005, GET 01/000A, SET 01/0011, GET 01/0012, GET 01/0010 |
| File | SET 09/0000, 09/0001, 09/0002, 09/0003 (only for files this app wrote), 09/0008; GET 09/0006 (from ladder rung R6 on) |
| State | GET 03@0017, 03@002C/2D/2E/32, GET 01@001E; plus the app's existing verified set |
| Load (R11/R12, R15, R16b, flag F1; gate `loadSound`, `--allow-sound-load`) | The part's assign `[name:128][00]` (a `<name>_<32hex>.artipreset` name only), then SET 03@0022 `[00]`, the commit every part load sends. Bass: SET 03@0027 (AssignBassPreset), Connect's own Bass sequence. Lead: SET 03@0029 (AssignLeadPreset). Chord: SET 03@0028 (AssignChordPreset). For Lead and Chord the assign is the one the app's Sounds screen already sends (registers.js SELECT; before 2026-12-15 the journal had 9 Lead and 4 Chord assigns, all of factory sounds), and the commit 03@0022 is the app's, not Connect's (Connect commits a Lead or Chord with its own per-part select). Only through `FileSession.loadPartPreset(part, …)` (`loadBassPreset` is `loadPartPreset('bass', …)`, byte for byte the same traffic as before), which first lists the part's folder (`/Presets/Bass`, `/Presets/Lead` or `/Presets/Chord`, `PART_LOAD`) and reads the preset back byte-identical in the same call. Plain reads: the part's name through `getPartName` (GET 03@001B Bass, 03@0019 Lead, 03@001A Chord) and GET 03@000F (battery). The load session is read-only: it cannot write, mkdir or delete. **Never 03@0023 or 03@0024** (Connect's per-part selects; not on the list, never sent by this app). |
| Drum load (rungs D2/D3, flag F1; gate `loadSound`) | SET 03@0026 `[name:128][00]` (AssignDrumPreset, a `<name>_<32hex>.artipreset` name only) and the same SET 03@0022 `[00]` commit. Only through `FileSession.loadDrumPreset`, which first lists `/Presets/Drum`, reads the kit back byte-identical, lists every folder of its pad sounds and its factory drum sounds, and reads every pad sound back byte-identical, in the same call. **Never 03@0021** (the drum select; it is not on the list and not in registers.js). |

**Never:** 09/0004, 09/0005, 09/0009, 09/000A, and any other group-1 SET.

---

## 3. On-device layout and file sets

### 3.1 Layout

```
/
├─ Presets/{Drum,Bass,Chord,Lead}/<Stem>_<32hex>.artipreset      (+ firmware-made .crc sidecars)
├─ SamplePools/{ArtiphonBasic,ArtiphonExt1,ArtiphonExt2}/<pool>/<stem>_<32hex>.wav   (factory)
├─ SamplePools/User/<Name>_<32hex>/<Name><k>_<32hex>.wav           (user melodic, k = 0..8)
├─ SamplePools/User/UserDrums_<32hex>/<name>_<32hex>.wav           (user drum pad, one per folder)
├─ Songs/<Stem>_<32hex>.artisong
├─ Stems/<Stem>_<32hex>.artistem
├─ PersistentState.xml
└─ <instrument>_factory_content_version.txt
```

| Element | Status | Conf | Evidence |
|---|---|---|---|
| `/Presets/<part>` folders | CE | confirmed | DBG L152-163, L262 ff. |
| `/SamplePools/User/<pool>/…` | CE | confirmed | DBG L897; PROPS L6050-6102 |
| Factory pool folders | CE that they are in Connect's manifest (1,507 PROPS entries) | U whether they are on this unit today | /SamplePools was never actually listed (DBG L209) |
| `/SamplePools/ArtiphonExt2` | CE (Connect creates it at connect; it existed in April) | confirmed | D8 |
| `.crc` sidecars | S (RESEARCH.md L66) + firmware log | likely | — |
| `PersistentState.xml` | S (holofermes §7) | likely | — |
| Factory version file in the root | CE (code) | likely (exact name unknown) | N1 |
| Mode attribute → folder | PresetEntry `mode` "Drums"→Drum, "Bass"→Bass, "Chords"→Chord, "Lead"→Lead | CE, confirmed | all 242 factory presets checked; 1405CBEC0 maps mode to folder |

### 3.2 Naming rules (for anything the app creates)

| Rule | Status | Conf | Evidence |
|---|---|---|---|
| `<stem>_<32 lowercase hex>.<ext>`, the hex being a UUIDv4 without dashes. PresetEntry `uuid` = the hex in the preset file name. | CE (local 499/499; Connect drops files without a UUID, N5) | confirmed | local report; 1405A1495 |
| Stem: `[A-Za-z0-9]` only. Connect removes spaces ("SUBS 1" → SUBS1_…). Avoid `-` and `_` inside the stem; `_` is the UUID separator. | CE + judge | confirmed / judge | local report; D10 |
| Each field ≤ 127 bytes, and the **full path ≤ 108 characters** (the longest proven). For a melodic set the full path is 90 + 2·len(stem), so **stem ≤ 9 characters**. The display name in the XML can be longer and contain spaces. | CE (108 proven) / U (the firmware's real limit) | confirmed / guess | J1 |
| Never reuse an existing name. Generate fresh UUIDs, then check against a fresh listing. | CE | confirmed | D1 |
| Never use names starting `._`, `tmp_`, or `DefaultSavedSong`. One exception, for reading only: a plain read-only session may open exactly `/Songs/DefaultSavedSong.artisong` with OpenForRead (§6.7). | judge | — | N5; simulator tmp_ |

### 3.3 (a) A PC-library preset that is not on the device

- **File set:** exactly one file. Write the unmodified bytes of `C:\Users\Public\Documents\Artiphon\Common\Presets\<Part>\<File>.artipreset` to `/Presets/<Part>/<File>.artipreset`, with the same name. (C2, confirmed: 14058B620 loads the file whole and unmodified, 140584CC0.) No `.crc`, no cover PNG, no conversion.
- **Before writing:**
  1. A fresh ListDirectory of `/Presets/<Part>` shows the name is absent. If it is present, skip the preset: it is already installed or a different version, and it must not be overwritten (D1).
  2. For every `<SampledSound pool=P subdirectory=S fileName=F>`, `/SamplePools/P/S/F` is in a fresh listing. This is Connect's own rule (140546FC0).
  3. `<Compatibility audioEngineMajor.Minor>` is ≤ 1.8 for melodic presets and ≤ 1.12 for drums. These are the highest engines among stock presets; it stays this way until GET 01@001E shows what 1.1.17 supports. (Local: stock presets top out at 1.8 / 1.12; guess that 2.x needs newer firmware.)
  4. The XML parses and PresetEntry `mode` matches the folder.
- **Candidates:**
  - **Group A** (synth-only, 25 presets): first choice. Examples for the first install: Bass/AmbientAether_f7e8… (7,565 B, engine 1.0), Fairytale_b014… (1.0), Lifelike_b414… (1.0); the same engine as 1981 Bass, which this unit played in April.
  - **Group B** (samples in factory pools; 24 presets): only after a listing proves the pools are there.
  - **Never:** groups C and D (samples exist nowhere), engine-2.x presets (Bass/Slinky 2.2, Chord/Toybox 2.2, Lead/Slinky 2.2, Lead/SodaPop 2.1, Bass/Cyberpunk 2.0, Chord/ChordaChords 2.1, Chord/LonelySynth 2.1), and the 92 stock presets whose PC copies differ from the device copies.
  - **Chord** presets come last: the community reports chord-related resets, and chord handling changed in 2024.

### 3.4 (b) A new preset from user WAVs (melodic, Bass first)

**File set**, with P = new pool UUID, S0…S8 = new sample UUIDs, R = new preset UUID, Stem ≤ 9 characters:

```
mkdir /SamplePools/User                       (expect 0x12)
mkdir /SamplePools/User/<Stem>_<P>            (expect 00; 0x12 means "pick new UUIDs" and stop)
/SamplePools/User/<Stem>_<P>/<Stem>0_<S0>.wav … <Stem>8_<S8>.wav    (9 files for INCEPTION; 8 to 10 in general, see step 7)
/Presets/Bass/<Stem>_<R>.artipreset
```

This is exactly what Connect produced for INCEPTION (DBG L896-922; local report). Status CE, confirmed for Bass on 1.0.8: it loaded (EVT L657).

**WAV conversion** (status: local CE unless marked):

| Step | Rule | Status / note |
|---|---|---|
| 1 | Decode, downmix to mono. | — |
| 2 | **Resample properly to 48 kHz.** | Judge deviation: Connect did *not* resample 44.1 kHz input and only relabelled it. The device sees the same format either way. |
| 3 | Trim leading and trailing silence; cap at 20 s. | 20 s is the official limit (community A.2); Connect does not enforce it at send time. |
| 4 | Peak-normalise (Connect: ±32767); 16-bit PCM LE. | — |
| 5 | Write a **canonical 44-byte header**: RIFF/WAVE; fmt PCM, 1 ch, 48000 Hz, 96000 B/s, block 2, 16 bit; then data. No other chunks. | Stereo gave one user white noise; 44.1 kHz played a semitone flat (community B.1). |
| 6 | Measure f0 at 48 kHz. File k = sample 0 low-passed and decimated by 2^k (frames halve each step); `pitch_k = f0·2^k`. | — |
| 7 | T0 = Connect's `(int)(logf(f0)·17.31234f − 35.87632f)` in float32, which is **round**(69 + 12·log2(f0/440)), not floor. The number of samples is trunc((149 − T0)/12); for Bass only 8, 9 or 10 are allowed (f0 about 22.5 to 179.7 Hz, T0 18 to 53); Lead and Chord allow 5 to 10 (§3.6). `noteThresholds = T0, T0+12, …` has one value fewer than the samples. | INCEPTION: f0 89.7689 → T0 41, 9 samples, thresholds 41 … 125, CE. Corrected 2026-11-30 from Connect's own code path (`src/core/soundbuild.js` connectT0, sampleCount). |
| 8 | `loopStart = loopEnd = 0` (one-shot), `pool="User"`, `subdirectory="<Stem>_<P>"`, `name="<Stem><k>"`, `fileName` = the device file name. | — |

**Preset XML:**
- Start from `xfer\template_melodic_bass.xml`. It is INCEPTION verbatim with placeholders, and everything outside SoundPreset equals stock Orba2Bass, which this unit has loaded.
- Substitute only: NAME, PRESET_UUID, POOL_UUID, sample UUIDs, date, T0, the pitches, and the 9 SampledSound entries.
- Keep the format byte for byte: ASCII, no BOM, CRLF, a blank line after the XML declaration, 2-space JUCE indent, the 8 PresetEntry attributes in the same order, `readOnly="0" factory="0" tagList="#custom"`, and `Compatibility 1.4 samplePlayback=1`.
- **Gate:** a structural diff against INCEPTION must show changes only in those fields.

**Install order and gates:**
1. Preflight (§4 R0).
2. GET the counters.
3. Run the two mkdirs.
4. For each WAV: Open, bulk, Close (must be 00), then a read-back byte compare.
5. List the pool folder; all 9 files must be present.
6. Preset: Open, bulk, Close (00); list `/Presets/Bass`; read-back byte compare (**required**).
7. GET the counters again. On 1.0.8 the deltas were +9 / +2; use them as a check, not a gate.
8. Select only when the user asks (§4 R11).

**Time:** about 70 s to write a 1.3 MB set at 19 KB/s, roughly double with read-back.

### 3.5 Not installable yet (cannot be made safe with current knowledge)

| Item | Why |
|---|---|
| Drum kits from user WAVs | **In the app since 2026-12-08. First real load 2026-12-13 (My drum kit, firmware 1.1.17): MyKit1 with all 8 pads changed was sent, loaded, and every pad played; since then a load counts only when the Orba names the kit as its Drum sound (03@001C read after the hold).** Only Connect's own shape: the template is Connect's SUBS13 with its pad put back to SUBS1's factory snare (`src/core/vendor/drum-template.js`, made by `tools/make_drum_template.mjs`); it rebuilds SUBS1, SUBS2, SUBS13 and 2026-04-10-15-02 byte for byte. Each pad of the user's (1-8 of them) is one SampledSound in the pool User, folder `UserDrums_<32hex>`, file `<name>_<32hex>.wav` (pad name 1-10 letters or digits, so the path stays within 108). The other pads play the 12 or 13 Orba factory drum sounds in `/SamplePools/ArtiphonBasic/FactoryDrums`. No user kit was ever sent to an Orba before (the SUBS presets have no orba:// location), and no stock kit has 13 sample drums at engine 1.10: the ladder D1-D3 (§4) goes first, each load with its own question. |
| Chord/Lead user-sample presets | **Built in the app (2026-12-14). First real loads 2026-12-15 (firmware 1.1.17): SawBassA1 played as the Lead and SawChord1 as the Chord, 9 sound files each (§6.8).** No Connect-made example exists, and Connect's per-mode templates are gone from disk, so the app makes its own two templates from INCEPTION and the stock Lead and Chord presets on this Orba (§3.6). The first Lead load is rung R15 and the first Chord load R16b (§4); both passed on one Orba, with one source sound per part. In the app the first load of each part has its own screen, confirm and question (FIRST, then HEARD). |
| Engine-2.x presets | The device's engine version is unknown. |
| Presets whose pools are absent from the device | Connect's own presence check forbids them (140546FC0). |

### 3.6 Lead and Chord sound files

Built 2026-12-14. **First loaded on a real Orba 2 on 2026-12-15** (firmware 1.1.17): rungs R15 (Lead) and R16b (Chord) passed, and R16a on the name reads (§4, §6.8). That is one Orba and one source sound per part (the saw starter, 9 sound files); sounds with 5-7 sound files have not been loaded on any Orba yet (below).

**File set:** the same as §3.4, with the settings file in the part's own folder: `/Presets/Lead/<Stem>_<R>.artipreset` or `/Presets/Chord/<Stem>_<R>.artipreset`. The sound files go to `/SamplePools/User/<Stem>_<P>/` exactly as for Bass; the WAV conversion (§3.4 steps 1-8) is the same, except the number of files (below). A sound is made for one part; the app asks which part on its own screen (PART) before anything is built. Each sound's record keeps its part (`manifest.part`; a record without one is Bass).

**Templates** (made by `tools/make_part_template.mjs <lead|chord> <stock preset from a device backup>`, which refuses a source of any other size or CRC and pins its own output; vendor files `src/core/vendor/lead-template.js` and `src/core/vendor/chord-template.js`; readable copies with placeholders in `docs/template_melodic_lead.xml` and `docs/template_melodic_chord.xml`, documentation only):

| Part | Template | Made from | Changes from INCEPTION (`bass-template.js`) |
|---|---|---|---|
| Lead | 9,952 bytes, CRC-16/ARC 16706 | `LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset` (the stock "Orba 2 Lead"), 32,738 bytes, CRC 48428, from the device backup 2026-11-29T22-21-09-036Z | PresetEntry `mode="Lead"`; SeekerList, BezierCurvesEntry and TuningEntry copied from LeadPiano |
| Chord | 10,106 bytes, CRC-16/ARC 4067 | `StringSection_2c6abf623de54582aac34e5b7c032989.artipreset` (the stock "Orba 2 Chord", this Orba's boot default), 13,181 bytes, CRC 56238 (0xDBAE), from the same device backup (the PC copy differs: its pad 8 chord is `0, 4, 7, 12`) | PresetEntry `mode="Chords"` (as all 53 device Chord presets); ModifierChain (the stock Chord modifier with its fixed chord lists), SeekerList, BezierCurvesEntry and GestureCurveAssignmentsEntry copied from StringSection |

- Everything else is INCEPTION's, byte for byte: the SoundPreset with its SynthPatch (`synthMode="4" octave="1"`, **no SynthPatch `mode` attribute**, as Connect writes user sounds), Compatibility 1.4 with `samplePlayback="1"`, the SampleSet shape, the element order and the PresetEntry flags. Every Artiphon-made Lead and Chord preset of the newer format has SynthPatch `mode`; whether the firmware needs it on Lead or Chord was not known (RESEARCH.md). On 1.1.17 it is not needed: SawBassA1 (Lead) and SawChord1 (Chord), built without it, loaded and played (§6.8); other firmware is not known.
- **Gate:** the K1 check (`checkPresetAgainstTemplate(bytes, { part })`) compares a sound with its own part's template. A Bass sound fails the Lead gate at the root `mode`, and a Lead sound built on the Bass template fails at `mode` and SeekerList.
- The chord lists are the stock ones. The app never offers custom chords.

**Number of sound files per part** (`src/core/ownparts.js`, `counts`). Connect's rule is count = trunc((149 − T0)/12) for the root note T0 (§3.4 step 7); a part allows a sound only when its count is in the part's window:

| Part | Files | Notes (f0) |
|---|---|---|
| Bass | 8-10 (unchanged) | F#0 to F3 (about 22.5 to 179.7 Hz, T0 18-53) |
| Lead | 5-10 | F#0 to F6 (about 22.5 to 1437.8 Hz, T0 18-89) |
| Chord | 5-10 | F#0 to F6 (about 22.5 to 1437.8 Hz, T0 18-89) |

- Before the part is chosen, a note is refused only outside F#0 to F6. The PART screen then shows only the parts whose window holds the sound's count; a part that does not fit is absent, never greyed (a 440 Hz note, 6 files, shows Lead and Chord only).
- The layout is Connect's for any count c: `noteThresholds` T0, T0+12, … (c − 1 values), c velocity layers `[]`, sample k = sample 0 decimated by 2^k with pitch f0·2^k.
- **5, 6 and 7 files are a shape no Orba has loaded yet:** no factory preset uses a one-layer set of 5-7 samples, and no user preset with fewer than 8 has been loaded on any unit. So the first load of each count is new, for each part. The app keeps a per-count line for this ("No Lead sound with 6 sound files has been loaded on this Orba yet.").

**The first load of each part** (Lead, then Chord) is its own step in the app: the first sound sent for that part only sends; its load has its own screen and confirm (FIRST), and after the load one question (HEARD): "Do you hear {t} on the Lead?". It passes only when the Orba names the sound as the part's sound and the user answers "Yes, I hear it" on a real Orba. Before that load the app needs a way back for the part (a sound of that part the Orba has, or the stock one in the listing). Until R15 (Lead) and R16b (Chord) passed, the app's text said no sound of that part from this app had been loaded on any Orba. Since both passed (2026-12-15, `PART_TRIED` in addsound.js, set in its own commit) it says one loaded and played on one real Orba 2 (firmware 1.1.17), but not on the user's Orba yet. FIRST and HEARD stay: every Orba's first load of each part is still its own step.

---

## 4. Safe hardware test ladder

General rules for every rung:
- The user is present, the Orba is on USB, Bluetooth is off, Artiphon Connect is **closed**, and the battery is ≥ 50 %.
- Each rung is a separate run that writes a transcript (every frame out and in, plus times).
- **Universal stop:** any timeout, a NACK the rung does not expect, a disconnect, a "stalled" condition, or an unexpected reply length.
- **Universal recovery when comms stall:**
  1. Stop sending and wait 10 s.
  2. Re-run the R1 GETs.
  3. If there is still no answer, unplug and replug.
  4. If it is still silent, power-cycle (hold Power; Vol− + Power 15 s forces it off, RESEARCH.md L82).

The rungs only touch RAM buffers until R8.

| Rung | Goal | Exact ops | Pass | Stop | Rollback | Risk |
|---|---|---|---|---|---|---|
| **R0** offline | Build and prove the codec | Simulator plus golden tests against §2.6 (A's bytes, B's example_write.py); whitelist (§2.13); field ≤ 127 and path ≤ 108 guards; dry-run transcript of every later rung. | All golden frames identical | Any mismatch | — | none |
| **R1** proven GETs | Device healthy on 1.1.17 | The app's existing baseline read (46 registers) | All CRCs OK; matches the 2026-11-28 baseline | Any error | none | none (done before) |
| **R2** GETs Connect makes at connect | Counters, engine version, preset CRCs | GET 03@002C, 002D, 002E, 0032; GET 01@001E; GET 03@0017 | Values returned. If 03@0017 returns 0xF6EB (Orba2Drums), 0xFC08 (Orba2Bass), 0xBD2C (LeadPiano) and 0xDBAE (StringSection's April device CRC; the PC copy is 0xBDFC), the device CRC is confirmed as CRC-16/ARC of the file with no file op at all. | Timeout or disconnect. InvalidParameterId on 01@001E is an **acceptable** answer (1.0.8 gave it). | none | very low (Connect sends these, except that 03@0017's use is not proven) |
| **R3** first listing | Prove the bulk pull over MIDI | ListDirectory `/Presets/Bass`, the exact op Connect ran on this unit (DBG L279/914) | Parses; total length matches; every name is `_<32hex>`; Orba2Bass_1cc6… is present with CRC 64520 | TX status 1, a 1 s watchdog expiry, a parse error | none (RAM only) | low |
| **R4** survey listings | Learn what is on the device | ListDirectory `/Presets/Drum`, `/Presets/Chord`, `/Presets/Lead`, `/Songs`, `/Stems`, `/SamplePools`, `/SamplePools/User`. Then one level deeper, one folder per call. **Last**, `/`, which Connect never lists explicitly. | Record: pools present; whether INCEPTION_ec8e… and 1981_* exist (is this the April unit? N/Q3); any `tmp_*` leftovers; whether `.crc` files show up; 0x4040 values | As R3 | none | low |
| **R5** first file read | Prove the read path and response headers | OpenForRead `/Presets/Bass` + `1981_2e7c0249d3f44ff5b098ddb16506e3ec.artipreset` (7,184 B, CRC 5631 on the PC and in the April listing), pull, Close | Bytes == PC file; Close = 00 | Close ≠ 00 (stop and record), a length mismatch | If Close got no ACK, send Close once more (expect 00 or 0x10) | low (Connect reads files at every connect, N1) |
| **R6** diagnostic reads | Answer open questions read-only | (1) Read `/Presets/Drum/1981_2cb39746…`: CRC 436 → the April overwrite was refused and the old file kept; CRC 62614 → it was written but the sidecar is stale. (2) Read `/Presets/Bass/INCEPTION_f8d4…` (expect 47881) and `INCEPTION8_5a28…wav` (2,618 B, 0x8F08), if present. (3) GetFileCRC once on the 1981 Bass preset (expect 0x15FF). This is the first use of an op Connect never sends; one small file only. | Each answer recorded | GetFileCRC error → mark "unsupported" and go on without it | none | low (GetFileCRC: low-medium) |
| **R7** backup (gate) | Protect content before any write | Read every file under `/Presets`, `/Songs`, `/Stems` and the root files. Store with a SHA-256 manifest and the listing CRCs. Optional, resumable: all of `/SamplePools` (§5.2). | Manifest complete; spot re-reads identical | Any read error | none | low |
| **R8** smallest write | Prove OpenForWrite / RxBulk / ProcessRx / Close on 1.1.17 | (1) mkdir `/SamplePools/User`: expect 0x12, as Connect does at every connect. (2) mkdir `/SamplePools/User/O2STEST_<hex>`: expect 00. (3) Write `O2STEST0_<hex>.wav`, a valid 64-byte silent WAV (44-byte header + 10 samples), as **one** RxBulk message of 79 bytes after the cmd byte; ProcessRx; status 2; Close. Path length 104. (4) GET counters; list the test folder; read the file back. (5) DeleteFile it. **Unproven:** Connect never deletes WAVs. (6) List the folder. | Close 00; file listed; read-back identical; delete 00 and the file gone. Counter +1 is informative only. | Any non-00 at (2)-(3); read-back differs | Close (accept any reply), DeleteFile, list. If the delete fails, leave the 64-byte file: an unreferenced WAV is inert (community A.6). Leave the empty test folder; DeleteDirectory is unproven. | low-medium |
| **R9** size ramp | Prove full-size messages, multi-chunk files and offsets | Same as R8 with a 2,000-byte silent WAV (4 chunks, 497 + 15-byte messages), then 20 KB. Read back and delete each. If a 497-byte message is not ACKed, repeat with 128-byte messages (same chunks). | All identical | Two failures at 128-byte messages → stop the project at this rung | As R8 | low-medium |
| **R10** first real install | Known-good factory preset | Pick a group-A Bass preset absent per R3/R4 (e.g. AmbientAether_f7e8…). Open, bulk, Close (00), list `/Presets/Bass`, read back, GET counters. **Do not select.** | Byte-identical read-back | Close 0x12 (the name existed), or any error | Close if open, DeleteFile (a Connect-proven op for /Presets/*.artipreset), list to confirm it is gone; also delete any `tmp_<name>` that appears | medium |
| **R11** first load (**FLAG F1**) | Hear it | Only on the user's explicit go-ahead:<br>1. Record the current Bass name (03@001b) and file (Orba2Bass_1cc6…).<br>2. Assign 03@0027 [name][00], select 03@0022 [00]. This is Connect's own Bass sequence and byte-identical to the app's.<br>3. GET 03@001b; GET 03@0017.<br>4. The user plays.<br>5. **Re-select the previous Bass preset before any power-off**, unless the user decides to keep the new one. | Name reads back; 03@0017 shows the file's CRC; it sounds | No reply after the select, a reboot, a disconnect | Wait; if the unit reboots into the old preset, stop. If it reboots into the new one and crashes (boot loop), no recovery is known (community D.1). | **cannot be made fully safe** |
| **R12** user-sample presets | Prove sample playback, then a new sound | (i) If R6 showed INCEPTION byte-identical on the device, select it as in R11: a user-sample preset Connect made and this unit loaded on 1.0.8, with no file writes. (ii) Then a new Bass preset per §3.4: WAVs, each verified; list; preset; read back; R11. | As R10/R11 | As R10/R11 | Preset: as R10. Leftover WAVs stay; they are inert and recorded. | medium; the load step is F1 |
| **R13** first-time checks in the app (Add sound). **Removed 2026-12-03** (Part 1 of My sounds; the old records were carried over once by `mysounds-migrate.js`). Kept here as history. | Before the app sends or loads the user's own sounds on this Orba | Five steps in the Add sound screen, one press and one confirm each, in order. **R13a**: check INCEPTION on the Orba, read-only. It must pass again in every app session. **R13b**: send a test tone (TestTone1…9, then TestTon10…99), every file read back. It passes only when control of the Orba comes back. **R13c**: load INCEPTION with the app's own steps (when it is already the Bass, the stock Bass is used for a moment first), so the way back is ready. **R13d**: load the test tone; it passes only when the user presses "I heard it" while the Orba still plays it. **R13e**: put INCEPTION back. Saved in settings.inAppRungs (real runs only); a changed port layout (an Orba update) locks the user's sounds until Start again. | All five passed in order, the same port layout, and R13a passed in this app session | R13d: a load whose assign went out and did not pass, an unplug or app close while it waits for "I heard it", another Bass at the next start, or "It did not sound right" | R13d failed: **failed for good**, kept in settings.testToneFailed, which Start again never clears; R13e (put INCEPTION back) stays available. The app has no way out of this mark in this version: it never loads a sound it made on this Orba again. Connect-made and stock sounds still load from the Sounds screen. | R13b medium; R13d is F1 |
| **D1** drum sounds on the Orba (read-only) | Before any kit is sent: the factory drum sounds Connect's SUBS13 kit plays are on this Orba | Drum kit screen, step 1, **Check the Orba**: list `/SamplePools/ArtiphonBasic`, then `FactoryDrums` once, and the factory list; each of the 12 files SUBS13 names must be listed and in the factory list. The same check runs again inside every kit send, before the first write. | All listed and factory | Any file missing: refused, naming every missing file; nothing is sent | none (read-only) | none |
| **D2** Connect's kit as the Drum sound (**FLAG F1**) | Prove that a user kit of Connect's shape loads and plays | Step 2: send SUBS13 unchanged (its kit and its one user WAV, read only from the Artiphon user folder on the PC, sizes and CRCs checked), WAV first, kit last, every file read back. Step 3, its own question in plain words: `loadDrumPreset` (list, read back every file, assign 03@0026, commit 03@0022). Step 4: **Play pad 2** (note 50 on the Drum part), then **It played: keep SUBS13** (the durable mark `settings.drumKit.d2PassedAt`) or **Put <the Drum sound before> back** (a stock kit, through the Sounds screen's own select). | The kit plays; the user presses Keep | No reply after the assign, a reboot, a disconnect | Put the stock kit back. If the Orba reboots into the kit and keeps restarting, no recovery is known (as R11). | **cannot be made fully safe** |
| **D3** the user's own kit (**FLAG F1**) | The user's sounds on the pads | Only after D2 passed. Drum kit screen: tap a pad (on the Orba or the drawing), pick one of the user's sounds from the in-app list, **Use this sound** (silence cut, at most 4 s, full scale, 48 kHz 16-bit mono); 1-8 pads; **Make the kit** (MyKit1, MyKit2 ...). Send (new names only: nothing is replaced), then load with its own question (the first kit the app made has its own first-load words), Play, Keep or Put back. | As D2 | As D2 | As D2 | **cannot be made fully safe** |
| **R14** first remove in the app (My sounds, Remove; rule K7b) | Prove that removing one of the user's own sounds from the Orba leaves it working | The app runs on the real Orba only now, with the user at the Orba, and no test runs at the same time. Removing is simple since 2026-12-07 (the user's choice): no restart rule, no first-remove stop, no off-and-on statement, one question. The user already decided: no backup run; the Orba was switched off and on with DeepSubE1 as the Bass after 2026-12-02; TestTone1 is the sound to remove. **Ask first** in chat, before the delete. Then, in order:<br>**R14a**: on TestTone1's screen in My sounds press **Remove from my Orba…**, then **Remove** on "Remove TestTone1 from your Orba?". The app lists the Orba first if this app run has no listing, checks (songs, saved slots, the Bass, factory list, files byte-identical), then deletes TestTone1's files. Any failed check deletes nothing.<br>**R14b** (a test check, not asked by the app): play, unplug, switch the Orba off and on, plug in. The Orba must start normally and the Bass must still play DeepSubE1.<br>**R14c** (optional; ask first): send TestTone1 again.<br>Save every transcript. | Every DeleteFile answered 00 and the listing after it no longer shows the file; TestTone1 shows as On this PC only; after the off/on the Orba starts normally and the Bass plays DeepSubE1 | The universal stop; any K7b refusal; **if R14b fails** (the Orba does not start, or stops answering): stop and send nothing else, write down what is seen, and take no recovery step on the update drives (there is no known fix) | None for a delete: a DeleteFile is never resent. A sound file left on the Orba is inert and named; the sound can be sent again (R14c) | Low for the checks; the Orba starting after one of its sounds is gone is proven only by R14b |
| **R15** first Lead load (**FLAG F1**). **PASSED 2026-12-15**, R15g included (§6.8). | Prove that a Lead sound made by this app (§3.6) loads and plays as the Lead | Only with the user at the Orba and their OK in chat before each step that writes. **R15a**: list what is on the Orba. **R15b**: make the Lead sound from the agreed source (proposed: the starter SawBassA1, 55 Hz, 9 files: the count, source and SoundPreset that already played as Bass, so the only new thing is the part). **R15c**: send it (it only sends: the first sound of a part never goes on to load). **R15d**: FIRST, then its confirm: every file read back in the load session, assign 03@0029, commit 03@0022, then 03@0019 must name the sound. Save the transcript, with the 03@0019 reply length. **R15e**: play, two pads at once too; answer HEARD. **R15f**: Keep, or put the Lead back. **R15g** (optional; ask first): switch the Orba off and on with the Lead kept. | The Orba names the sound as its Lead; the user hears it and presses "Yes, I hear it"; after R15g the Orba starts normally | No reply after the assign, a reboot, a disconnect, the name not changing, "No" on HEARD: stop all Lead loads and read the transcript before anything else | Put the Lead back (the sound before it, or the stock Orba 2 Lead, through the Sounds screen's own select). If the Orba reboots into the new Lead and keeps restarting, no recovery is known (as R11). | **cannot be made fully safe** |
| **R16a** stock sample-Chord swap. **PASSED 2026-12-15 on the name reads** (§6.8; the two stock Chords were not listened to one by one). | Before any own Chord sound: prove 03@0028 + 03@0022 on a sample-playback Chord, the Chord name read and the way back | Factory presets only, ask first. On the Sounds screen load a sample-playback factory Chord (for example BigStrings or ClaviWonder); the app's select reads 03@001A and the log must show its name. Then load "Orba 2 Chord" (StringSection) back; the name must read "Orba 2 Chord". | Both names read back as loaded; both sound | The Chord name does not change: stop the Chord work (a different commit would be a new whitelist entry and a new design) | Load "Orba 2 Chord" back | low-medium (factory presets; the app's journal already has 4 Chord assigns, all synth-only, with no name recorded) |
| **R16b** first Chord load (**FLAG F1**). **PASSED 2026-12-15**, an off and on included (§6.8). | Prove that a Chord sound made by this app (§3.6) loads and plays as the Chord | Only after R15 and R16a passed, with the user at the Orba and their OK in chat. As R15, on Chord: assign 03@0028, commit 03@0022, then 03@001A must name the sound (record its reply length). Play single pads, several pads, and pads in a minor key (the minor chord list). | As R15, on Chord | As R15, on Chord | As R15, with the stock Orba 2 Chord | **cannot be made fully safe**; before R16b the Chord modifier had never been loaded with a User-pool sample set (now once, §6.8), and the community reports Chord-preset resets |

**Flagged steps (not safe with current knowledge):**

| Flag | Step | Handling |
|---|---|---|
| F1 | The first load of any preset this firmware has never played | Minimised by: factory or template-only content, byte-identical read-back, Bass first (then Lead, then Chord), re-select the old preset before power-off. Not eliminated. |
| F2 | Replacing an existing file | What Close 0x12 means is not known. **Not allowed.** |
| F3 | DeleteFile on WAVs, DeleteDirectory, RenameFile, CopyFile, RenameDirectory | Connect never uses them. Only R8/R9 try WAV delete, and only on inert test files. |
| F4 | 16 KB chunks or 16 KB SysEx | Never used. |
| F5 | Drum kits and Chord/Lead user-sample presets | See §3.5 and §3.6. Drum kits: only Connect's shape, through D1-D3. Lead and Chord: only the two templates of §3.6, each part's first load its own step in the app (FIRST, then HEARD), and on hardware R15 (Lead), then R16a and R16b (Chord): R15 and R16b passed 2026-12-15 with one 9-file sound each, and R16a on the name reads (§6.8). 5-7 sound files are a new shape for every part that allows them. |
| F6 | Engine-2.x presets; presets with missing pools | See §3.3/§3.5. |
| F7 | A mass-storage backup under Windows | See §5.2. |
| F8 | Free space | It cannot be queried, so the app caps its own installs (for example 200 MB in total). |

---

## 5. Risks and backup

### 5.1 Brick and damage scenarios

| # | Scenario | Evidence | How the plan avoids it |
|---|---|---|---|
| K1 | A malformed or incompatible preset is loaded → crash → reboot loads the same preset → **boot loop** with the data partition unreachable | Community D.1 (one hand-edited preset); 2 of about 4 custom-preset makers broke units (D.3); Orbasynth chord presets reset a unit (B.7) | Only byte-exact factory files, or template output whose diff is limited to placeholders. Engine gate. No converted or chord-set presets. Read-back before select. Never auto-select. Bass, then Lead, then Chord, each with its own first load (§3.6; R15, R16a, R16b), each gated against its own part's template. |
| K2 | A partial file is committed under its final name and later loaded | Simulator commit-on-Close; Close is the only EOF signal | WAVs first, preset last. On any error: Close, DeleteFile the preset, list. Read-back is required before select. Presets are never assigned to a slot before verification. |
| K3 | A preset references missing samples | Connect's own gate (140546FC0) | The same gate: every referenced file must be in a listing and verified. |
| K4 | Bad WAV format (stereo, 44.1 kHz, float, extra chunks) | Community B.1 (white noise, detune) | Canonical 44-byte mono 16-bit 48 kHz header, as Connect writes. |
| K5 | A path field of 128+ bytes overflows into the next field → the file lands at an unintended path | 1404E3120 has no length check | Hard limits: field ≤ 127, full path ≤ 108, allowed characters only. |
| K6 | A wrong register: EnterBootload, RestoreDefaults (wipes content), SaveCalData, RestartOrba | Group-1 table (param_names.txt); a domain-01 sweep rebooted a unit (RESEARCH.md L55) | The whitelist in §2.13 is enforced inside the encoder. |
| K7 | A factory or selected preset is overwritten or replaced | D1 (Close 0x12) | New names only. Delete only files this app wrote in the same session. |
| K7b | **Risk:** a file the app did not write in this session is deleted by mistake: a factory file, a file another sound or a song uses, or the Bass. | K1 (edited presets have broken units); DeleteFile on WAVs is proven only on the inert R8/R9 test files (§6.2, §6.3) | **Rule:** delete only through `deleteCheckedFile`, in a `removeOnly` session, and only when all of these hold:<br>- the path is a user Bass, Lead or Chord settings file (in its part's folder) or a sound file in a User pool;<br>- it is not in the factory list read in the same session;<br>- it was listed and read back byte-identical to the PC copy in the same session;<br>- a settings file has no `factory="1"` or `readOnly="1"`;<br>- the name of the sound's part (Bass, Lead or Chord) read just before the first delete is another sound;<br>- every song except the unreadable autosave song, and the saved state, were read and do not name it.<br>The restart rule (A2/A5) was dropped on 2026-12-07 at the user's choice (simple removing); the checks above all stay.<br>**How it is sent:** one DeleteFile per file, never resent. The settings file goes first. DeleteDirectory is never sent.<br>**What stays the same:** K7 (delete only what this session wrote) is unchanged.<br>Approved by the user on 2026-12-04. |
| K8 | A transfer is interrupted (cable, sleep, battery) → FAT corruption | Generic | Battery ≥ 50 %, keep the PC awake, one file at a time, cancel only between files. |
| K9 | Resent ProcessRx/Close after a timeout → a duplicated or appended chunk | D3 (MIDI resend); the simulator appends and ignores offsets | No auto-resend except RxBulk blocks; on timeout abort, delete and redo. |
| K10 | Two clients at once (Connect and our app) | Connect auto-connects and scans | The preflight requires Connect to be closed; the app holds the port exclusively. |
| K11 | `.crc` sidecar failures | DBG L313, L343, L913, L938. INCEPTION (sidecar failed) still loaded, and the unit later updated fine. | Never write `.crc` files; record listing values; R4/R6 show 1.1.17's behaviour. |
| K12 | Device drop an hour after the install | DBG L938-L958 [t=6475948]: a `.crc` warning, then "Unknown device detected", then stalls and EVT L674 Disconnect, after 63 min idle with the battery stuck at 19 % | Probably an auto power-down or low-battery shutdown (guess). The unit worked later. The rule: battery ≥ 50 % and re-select a stock preset before leaving the unit. |
| K13 | Storage full | No free-space query (C2) | The app caps its total installs and tracks its own bytes; a mass-storage read could show free space. |

### 5.2 Can the whole device be backed up read-only first?

Yes, two ways. The protocol route is preferred.

**1. Through the protocol** (recursive ListDirectory + OpenForRead/pull/Close for each file)
- These are the same ops Connect uses (N1) and touch nothing at the filesystem level.
- **Small, critical part:** /Presets, /Songs, /Stems and the root files. About 180 × 8 KB ≈ 1.5-3 MB, so a few minutes at about 19 KB/s. This is rung R7 and the gate for all writes.
- **The factory sample library:** /SamplePools, about 1,480 WAVs in 76 pools per Connect's manifest. Its size is unknown; at 50-150 KB average it is about 75-220 MB, i.e. **1-3+ hours**. Run it resumable, one folder per session, and measure throughput on the first folder.
- It is worth doing: the factory samples exist nowhere else. Artiphon's buckets answer 403, and the PC holds only FactoryDrums.

**2. Mass storage** (ASCII 'M' on the CDC port, COM4, 115200; holofermes §7, community C.5)
- Fast, and it reports free space.
- The Orba side is reported read-safe (S, likely). **The risk is on the Windows side**, which can write to the volume:
  - Storage Service and indexer files, `System Volume Information\WPSettings.dat` and `IndexerVolumeGuid`, were seen on the ORBA2UPDATE drive (RESEARCH.md L108).
  - Samsung Magician's raw reads hung the update loader.
  - Windows may offer a chkdsk "scan and fix".
- Only with, all approved by the user (each is a system setting change):
  1. Magician paused (`tools/pause_magician.ps1`).
  2. AutoPlay off.
  3. The "Removable Disks: Deny write access" policy set first, so Windows mounts the volume read-only.
  4. Copy without opening files in Explorer, eject, then 'M' again or a power cycle.
- Otherwise skip it (F7).

**Limits of a backup:**
- It protects content (deleted or replaced files, a messed-up library). It does not undo a brick: a boot-looping Orba 2's data partition could not be mounted (community D.1).
- Restoring would itself be a write: through the protocol, new names only, never over existing files.

---

## 6. Open questions only a live read-only probe can answer

| # | Question | Answered by |
|---|---|---|
| Q1 | Does 1.1.17 answer bulk pulls and ListDirectory over **USB-MIDI** (Connect only ever used serial)? What is its largest TX slice per GET 01/10 reply? | R3 |
| Q2 | Is the listing format on 1.1.17 still `name\0 + attr16 + crc16`? Are there "."/".." entries? What is the order? | R3/R4 |
| Q3 | **Is this the April unit?** The protocol serial was LA23502119 in April (DBG L138); USB reports LA22393300 (RESEARCH.md L115). | R4: does `/SamplePools/User/INCEPTION_ec8e…` and `/Songs/1981_c97e…` exist? |
| Q4 | Does 1.1.17 list real CRCs for user files, or still 0x4040? Are `.crc` sidecars visible in listings? Are there `tmp_*` leftovers from the April 1981 writes? | R4 |
| Q5 | Did the April write over an existing name keep the old file (CRC 436) or replace it (62614)? This settles what Close 0x12 means. | R6(1) |
| Q6 | Were Connect's April writes byte-exact (INCEPTION preset 47881, INCEPTION8 0x8F08)? | R6(2) |
| Q7 | What do GET 03@0017 (preset CRCs; layout, part order), 03@002C/2D/2E/32 (counters on 1.1.17) and 01@001E (engine version) return? | R2 |
| Q8 | Does GetFileCRC work, and does it equal CRC-16/ARC of the whole file? | R6(3) |
| Q9 | What is the exact name and content of the root factory-content-version file (it tells which factory pools should exist)? | R4 (`/` listing) + one read |
| Q10 | Which sample pools exist on this unit (decides the group-B presets)? | R4 recursion |
| Q11 | How big is the factory sample library, and how fast are reads over MIDI (backup time)? | R7 |

### 6.1 Live answers, 2026-11-29 (firmware 1.1.17, USB serial LA22393300, over USB-MIDI)

Rungs R2, R3/R4, R5 and R7 ran read-only, one per run, with 0 timeouts and 0 resends. Transcripts are in `%APPDATA%\orba2-studio\file-transcripts\`; the backup is in `%APPDATA%\orba2-studio\device-backup\2026-11-29T22-21-09-036Z\`.

| # | Answer |
|---|---|
| Q1 | **Yes.** Bulk pulls and ListDirectory work over USB-MIDI. Each TX buffer (up to 510 bytes) came back in **one** 01/10 reply, followed by the empty reply. The first reply of a pull is `[total LE32][len 0][off 0]` (12 bytes; D11). |
| Q2 | **Unchanged.** `name\0 + attr16 BE + crc16 BE`; no "." or ".." entries; the order is not alphabetical (the root lists tmp, PersistentState.xml, Stems, System Volume Information, Presets, SamplePools, Songs, then 3 factory files). Every preset and song name has the `_<32hex>` suffix; Orba2Bass_1cc6… lists CRC 64520 (R3 pass). |
| Q3 | **Unresolved, and moot for now:** the content is factory only. `/SamplePools/User` is empty, INCEPTION is gone from /Presets/Bass, and PersistentState.xml shows write counters at 0. The 1.1.17 update most likely reloaded factory content (`/.factorySamplesLoaded`). |
| Q4 | No user files to check. The 4 root files list **0x4040** while their real CRC-16/ARC values differ (PersistentState 35993, file list 10086, version 36259, the empty flag file 0), so 0x4040 means "no cached CRC", not a real value; factory presets list real CRCs (PersistentState `crcCachePerformed="1"`). No `.crc` sidecars and no `tmp_*` leftovers. |
| Q5, Q6 | **Can't be answered any more:** the April files are gone. |
| Q7 | 03@0017 returns 16 zero bytes. 03@002C/2D/2E/32 all return 0; they match PersistentState's `presetDirWrCtr`, `songDirWriteCtr` and `samplePoolDirWrCtr`, so they are **write** counters (read counters are separate: presetDirRdCtr 34, songDirRdCtr 16, samplePoolDirRdCtr 1384). 01@001E answers InvalidParameterId, as on 1.0.8. |
| Q9 | `/temari_factory_content_version.txt` = `9a06f24f6375a01aa59b63a9f8fcddb46c7a934e` (40 bytes). `/temari_factory_content_file_list.txt` lists 1,693 paths, 1,498 of them under SamplePools. |
| Q10 | ArtiphonBasic, ArtiphonExt1 and User (empty). |
| Q11 | Reads run at **~107 kB/s**: 41 Bass + 32 Drum + 53 Chord + 51 Lead presets, 15 songs and 4 root files (196 files, 2,482,042 B) in 23 s. Every listed CRC matched the bytes read; both spot re-reads matched. DefaultSavedSong.artisong was skipped by the name rule (N5). The sample pools were not read; their size is still unknown. |

Also seen in PersistentState.xml: `usbMode="0"`, `mpeMode="0"`, `midiFixChannel="0"`, and every per-part preset slot is empty.

### 6.2 Live result of R8, the first write, 2026-11-29 (firmware 1.1.17, USB-MIDI)

`files-write-tiny` (src/renderer/filewrite.js, run with `--allow-device-write` after the user's OK) **passed**: 62 frames out and 62 in, 0 timeouts, 0 resends, 104 ms. Transcript: `%APPDATA%\orba2-studio\file-transcripts\files-write-tiny-2026-11-29T23-38-51-240Z.json`.

| Step | Answer |
|---|---|
| CreateDirectory `/SamplePools/User` | `01 00 12` FileExists, as Connect gets at every connect (D8) |
| CreateDirectory `/SamplePools/User/O2STEST_c9a79f0ba0dfbf6998e20bebeb831f74` | `01 00 00` |
| OpenForWrite `…/O2STEST0_287e5f32a3bd3a60a3dca48359aff894.wav` (path 104) | `01 00 00` |
| One RxBulkTransfer of 79 bytes after the cmd byte (`00 00 00 0C` + `[64][0]` + 64-byte WAV) | ACK 00 |
| ProcessRx; status 0A | ACK 00; the first poll answered **2** |
| Close | `01 00 00` (5 ms) |
| Listing after Close | the file is listed, CRC **0x4040** (no cached CRC for a new file, as for files Connect wrote on 1.0.8; Q4) |
| Read-back | byte-identical (CRC-16/ARC 55612) |
| DeleteFile of the WAV (never used by Connect, F3) | `01 00 00`; the next listing is empty. **WAV delete works on 1.1.17.** |

Counters (03@002C preset, 002E sample pool; song and stem stayed 0): before 0/0; after both mkdirs and the write **1/1**; after the delete 1/**2**. The run read the counters only before the first mkdir and after the write, so it cannot tell which op raised the preset counter. The delete raised only the sample-pool counter.

Left on the Orba on purpose: the empty folder `/SamplePools/User/O2STEST_c9a79f0ba0dfbf6998e20bebeb831f74` (DeleteDirectory is not on the whitelist, F3). No preset refers to it.

Still open, for later rungs: `rollbackPartial()` does not yet have the sticky "no answer" check that `cleanupOwnFiles()` has, and a `closeAfterAbort()` that answers 00 settles ownership as "ours". R8 uses neither path; review both before R9/R10 call them.

### 6.3 Live result of R9, the size ramp, 2026-11-30 (firmware 1.1.17, USB-MIDI)

`files-write-ramp` **passed**: 483 frames out and 483 in, 0 timeouts, 0 resends, 439 ms. Battery 100 % (GET 03@000F, now on the whitelist as a read; the write rungs refuse below 50 %). Transcript: `%APPDATA%\orba2-studio\file-transcripts\files-write-ramp-2026-11-30T00-27-47-827Z.json`.

- A 2,000-byte and a 20,000-byte test WAV (a fixed ±16 pseudo-random pattern, about -66 dB, so a misplaced chunk cannot read back identical): 4 + 40 chunks of 512 bytes, each full chunk sent as a **504-byte** message (type word + 497 chunk bytes) and a 20-byte message (15 chunk bytes). Every ProcessRx status answered **2 on the first poll** (44 of 44). Both files listed (CRC 0x4040), read back byte-identical, and deleted (DeleteFile 00). **Full-size messages, multi-chunk files and offsets work; the 128-byte fallback is not needed.**
- Write speed: about 22 KB written and read back in 0.4 s, so roughly 100 kB/s each way.
- Counters 002C/002E before 1/2, after 2/6: the one new folder raised 002C by 1 and the two writes plus two deletes raised 002E by 4. So **002C counts folder creations** (R8's +1 came from its one new folder), not preset writes; 002E counts sample-pool file changes.
- Left on purpose: the empty folder `/SamplePools/User/O2STEST_6e2fcf2d8a1a06527e30302c1e70cafd`.

### 6.4 Live result: INCEPTION installed, 2026-11-30 (firmware 1.1.17, USB-MIDI)

`files-install-inception` (src/core/install.js; the user's own Bass sound that Connect made on 2026-04-10, read from `OneDrive\Documents\Artiphon\Common` and checked against the April sizes and CRCs before anything was sent) **passed**: 24,178 frames out and 24,178 in, 0 timeouts, 0 resends, 19.7 s for 1,325,814 bytes written and read back (about 67 kB/s each way). Battery 100 %. Transcript: `%APPDATA%\orba2-studio\file-transcripts\files-install-inception-2026-11-30T00-42-50-524Z.json` (6 MB).

- `/SamplePools/User/INCEPTION_ec8e4eff10374af990d30cdc01cbcb46` created (00); the 9 WAVs written smallest first (INCEPTION8 … INCEPTION0, the last at the proven 108-character path), each listed and read back byte-identical. All 2,634 ProcessRx status polls answered 2 on the first poll.
- Then `/Presets/Bass/INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset` (9,940 B), read back byte-identical.
- **Listing CRCs:** the 9 WAVs list 0x4040 (no cached CRC), but the **preset lists its real CRC-16/ARC, 47881**, right after Close. The firmware computes CRCs for new presets (it read the file) and did not mind it.
- **Counters:** 002C 2 → 4 (+2: the new pool folder and the preset), 002E 6 → 15 (+9 WAVs). These are exactly the +9 / +2 that Connect's install gave on 1.0.8 (§3.4 step 7).
- **Nothing was selected, assigned or loaded.** The current Bass sound is unchanged. Loading INCEPTION is the separate step R11/R12 (flag F1), only on the user's explicit go-ahead.

### 6.5 Live result: INCEPTION loaded as the Bass sound, 2026-11-30 (firmware 1.1.17, USB-MIDI; R11/R12, flag F1)

On the user's explicit go-ahead. `files-load-inception --allow-sound-load` (a read-only session with the `loadSound` gate: it cannot write, mkdir or delete) **passed**: 13,500 frames out and 13,500 in, 0 timeouts, 0 resends, 9.9 s. Battery 100 % before and after. Transcript: `%APPDATA%\orba2-studio\file-transcripts\files-load-inception-2026-11-30T02-10-38-281Z.json`.

1. Re-checked first, read-only: `/Presets/Bass` listed the preset (CRC 47881), its read-back was byte-identical to the PC copy, the pool folder listed all 9 WAVs, and each read back byte-identical (1.3 MB in about 9 s).
2. The Bass sound before: **"Epic"** (GET 03@001B), which is the factory file `ShakeTheWalls_fc7128ddfc1c4a199d512b4906139d85.artipreset` (8,255 B, CRC 59144). This app loaded it at 09:10 that day (journal.jsonl). It is not in the PC library; the complete R7 backup of 2026-11-29 holds it byte for byte.
3. `loadBassPreset`: list and read back once more, then assign SET 03@0027 `[INCEPTION_f8d4….artipreset NUL-padded to 128][00]` → `01 00 00`, select SET 03@0022 `[00]` → `01 00 00` (2 ms for both).
4. After 350 ms GET 03@001B answered **"INCEPTION"**. The Orba kept answering everything after the load (CRCs, battery).
5. **GET 03@0017 returned 16 zero bytes both before and after the load.** On 1.1.17 it does not report the loaded presets' CRCs in this state (Q7), so the name read-back is the only confirmation.

To put Epic back: `npx electron . --selftest=files-restore-bass --allow-sound-load` (reads the Orba's copy back against the backup copy first, then the same two commands). The rule from R11 step 5 stands: re-select the previous Bass before any power-off, unless the user keeps the new one. **The user kept INCEPTION** (2026-11-30), so no restore was run; `files-restore-bass` has passed on the simulator only.

Answerable only with a write (listed so nobody mistakes them for read-only):
- whether 1.1.17 accepts 512-byte chunks and 497-byte messages (R8/R9);
- what the counter deltas mean;
- whether WAV DeleteFile works (R8);
- whether assign alone loads a preset without 0x22;
- when PersistentState is saved;
- what the firmware does with a full disk.

---


### 6.6 Live result of R14, the first remove in the app, 2026-12-07 (firmware 1.1.17, USB-MIDI)

With the user at the Orba, pressing on their own, in the simple flow (fbfe69c). First the Bass was swapped from TestTone1 to DeepSubE1 (**Use DeepSubE1 as my Bass…**, kept; the app had hidden Remove on TestTone1 while it was the Bass, as it should). Then, on TestTone1's screen, **Remove from my Orba…** and **Remove**. **Passed.**

- **Pre-check** (read only, 11.4 s, 6,591 frames out and in, 0 timeouts, 0 resends): factory list (1,693 paths) and content version `9a06f24f…` read; Bass name read (another sound); every part folder listed; the other Bass settings files (INCEPTION, DeepSubE1) read; TestTone1's settings file and 9 sound files read back byte-identical to the PC copy. 10 files would be deleted, none differed.
- **Remove** (18.8 s, 10,860 frames out and in, 0 timeouts, 0 resends): every check again, then 10 DeleteFile, the settings file first, each answered `01 00 00`; the listing after shows none of them (`left` 0, `leftDifferent` 0). No DeleteDirectory: the now empty pool folder `/SamplePools/User/TestTone1_ef6b7e809d7641499e09e16550e98815` stays, as the K7b rule says.
- **Counters** 002C 8 → 9 and 002E 34 → 43: the settings file's delete raised 002C by 1 and the 9 sound-file deletes raised 002E by 9 (as R8 saw for one delete).
- **R14b:** the user played, unplugged, switched the Orba off and on and plugged it back in: it started normally and the Bass still plays DeepSubE1.
- TestTone1 now shows as On this PC only and no longer counts toward the 200 MB. R14c (sending it again) was not run.

Transcripts: `%APPDATA%orba2-studioile-transcriptsapp-removecheck-2026-12-07T23-22-03-384Z.json` and `app-remove-2026-12-07T23-22-22-665Z.json`.

### 6.7 Reading the Orba's saved song (the Songs screen; simulated Orba only so far)

The Songs screen's **Save my Orba's song** keeps a copy of `/Songs/DefaultSavedSong.artisong`, the file the Orba keeps for the song it plays now (Connect's scanner skips it, N5; the backup skips it by the same name rule). It only reads.

- **files.js:** `AUTOSAVE_SONG` names the file. `checkFile(dir, name, { autosaveRead: true })` lets exactly that folder and name (same case) past the reserved-name rule; every other caller passes no flag. The encoder sets the flag only for an OpenForRead in a session that is `readOnly`, not `removeOnly` and without the `loadSound` gate; `FileSession._read` sets it the same way. OpenForWrite, DeleteFile, GetFileCRC and CreateDirectory never get it (and a read-only session cannot encode the mutating ones at all). Tests: `test/files.test.mjs` (the four `songs:` tests).
- **soundtransfer.js `readSavedSong({ consent, onStep })`:** a fresh confirmation `{ kind: 'song', at }`, the device hold with `SONG_HOLD_REASON` ("Reading the Orba's song", kept out of `HOLD_REASONS`), the read-only look session, the content version read and only recorded, then the file read **twice**; the two reads must be byte for byte the same or it refuses (`kind: 'differs'`: the Orba may have been saving the song just then) and nothing is kept. No transfer marker (it is not in `RUN_KINDS`); the transcript is saved as `app-song-*.json`. A read that stops (a lost reply, a file left open) latches like a stopped listing. Nothing is written, deleted, assigned or selected.
- **Not tried on the real Orba yet.** The simulated Orba's autosave song is a stand-in with no loops. Expect on 1.1.17: about 2-10 kB, read twice at ~107 kB/s (§6.1 Q11), well under a second.
- The app never writes a song or a MIDI file onto the Orba. Playing a song or a MIDI file from the PC sends notes only (`device.sendToPart`), and changes sounds only through `device.selectPreset` (never the song-select register 03@002A).

### 6.8 Live result of R15, R16a and R16b, the first Lead and Chord sounds from this app, 2026-12-15 (firmware 1.1.17, USB-MIDI; flag F1)

With the user at the Orba, on the app's lead-chord build (FIRST, then HEARD, §3.6). The user gave one OK in chat for the whole R15 plan (send, load, HEARD, Keep, off and on: "Yes, I'm at it") and one for R16a and R16b together ("test all this stuff at once"); each write and load then ran without a further question in chat. **All three passed.**

- **R15 (Lead).** SawBassA1 (the saw starter, 55 Hz, 9 sound files; "Make it a Lead sound" on PART) was only sent (10.9 s, 7,538 frames out and in, 0 timeouts, 0 resends): 9 sound files to `/SamplePools/User/SawBassA1_b4dd17da9b7943fda2738b96bf8270f6/` (383,646 bytes) and the settings file `/Presets/Lead/SawBassA1_fca27c442d5442049fa10a8d37a31e39.artipreset` (9,953 bytes; 393,599 bytes in all), each read back byte-identical. The load (FIRST and its confirm; 7.1 s, 4,247 frames out and in, 0 timeouts) read all 10 files back, sent AssignLeadPreset 03@0029 and the commit 03@0022 once each, and read 03@0019: "All Out" before, "SawBassA1" after (a 67-byte reply both times). Asked (by HEARD) to play the Lead pads, two at once too, the user answered "Yes, I hear it" and kept it. **R15g:** the user unplugged the Orba, switched it off and on and plugged it back in. It started normally (on its Drum part, as after any start), the app connected again, and its new name read still named SawBassA1 as the Lead; asked whether the Lead still played the same sound, the user said yes.
- **R16a (stock Chord swap), on the name reads.** From the Sounds screen, Big Strings (`BigStrings_f15370c7b7a54ca9b3ecb3112e5b638d.artipreset`, a factory Chord that plays its own sound files) loaded, and the Orba's Chord name (03@001A) read Big Strings ("Loaded Big Strings into Chord."). Then "Orba 2 Chord" (`StringSection_2c6abf623de54582aac34e5b7c032989.artipreset`) loaded back and the name read "Orba 2 Chord". The user was not asked to listen to these two stock Chords one by one, so "both sound" was not checked on its own; R16b's sound was.
- **R16b (Chord).** SawChord1 (the same starter under a new name; "Make it a Chord sound" on PART) was only sent (12.3 s, 7,562 frames out and in, 0 timeouts, 0 resends): 9 sound files to `/SamplePools/User/SawChord1_52d6e809899842aeb3a481b10b439c9d/` (383,646 bytes) and `/Presets/Chord/SawChord1_08ef4ea6f94441e996998db2d2054997.artipreset` (10,107 bytes; 393,753 bytes in all), each read back byte-identical. The load (8.4 s, 4,257 frames out and in, 0 timeouts, battery 100 % before and after) read all 10 files back, sent AssignChordPreset 03@0028 and the commit 03@0022 once each (no Bass assign, nothing written), and read 03@001A: "Orba 2 Chord" before, "SawChord1" after (a 67-byte reply both times). With the key set to A Natural Minor (the minor chord list) and asked to play Chord pads one at a time and a few at once, the user answered "Yes, I hear it" and kept it. The key was then set back to A Major; the user played there too but was not asked about it separately. **Off and on:** the user unplugged the Orba, switched it off and on and plugged it back in. It started normally (on its Drum part), the app connected again, and its new name read still named SawChord1 as the Chord (with SawBassA1 as the Lead and INCEPTION as the Bass).
- **Not shown by this:** it is one Orba and one source sound per part (the saw starter, 9 sound files). Lead or Chord sounds with 5-7 sound files, other sources and higher notes have not been loaded on any Orba yet (F5, §3.6). The sound files' listing CRCs still read 0x4040 (16448) on 1.1.17, as N4 says, so the read-back stays the check.
- **The app's words** changed with this in their own commit (`PART_TRIED` in addsound.js): on an Orba that has not loaded a sound of that part from this app, the first load now says a sound of that part "has loaded and played on one real Orba 2 (firmware 1.1.17), but not on yours yet".
- Switching the Orba to its Lead and to its Chord part from the app during these runs showed the red line "Active part: the Orba kept …". The Orba did switch: a later status read shows the new part. This was the early read-back of 01@0003 (device.js `_setValue`), not part of these rungs; since 2026-12-15 the app reads the active part again, up to 15 reads 100 ms apart, before it reports a mismatch (`LAGGING_READBACK`); tried on the real Orba the same evening with no error (RESEARCH.md).

Transcripts in `%APPDATA%/orba2-studio/file-transcripts/` (names in UTC; the local date was 2026-12-15): R15 `app-install-2026-12-16T02-20-54-595Z.json` and `app-load-2026-12-16T02-22-14-464Z.json`; R16b `app-install-2026-12-16T05-10-56-089Z.json` and `app-load-2026-12-16T05-11-39-166Z.json`. The R16a loads are in the device journal (`journal.jsonl`, `preset.chord`).

## 7. Judge evidence files

All under `%USERPROFILE%\AppData\Local\Temp\claude\<id>\<session>\scratchpad\xfer\judge\`:

| File | Contents |
|---|---|
| `fn1.txt` | 1405A1060 (listing → CRC), 140591130 (delete whitelist), 1404DF710 (queueSelectMediaSlot) |
| `sel1.txt`, `sel3.txt` | Select and assign mode→register thunks (1404DB900, 1404E03A0, 1404E0460) |
| `sel2.txt` | Callers of 1404DF710 / 1404E09F0 |
| `to1.txt`-`to4.txt` | MIDI 4000 ms timeout, auto-retry, +0x444C = 5 |
| `rx1.txt`-`rx3.txt` | BulkTransferReceiveHelper 1404E6D60 and its callers |
| `rd*.txt` | readFile call sites; attemptSkipFileListDirectory; the factory-content-version file name parts |
| `mk1.txt` | CreateDirectory calls at connect |
| `ch*.txt` | Allowed-character string and validator |
| `pc1.txt`, `pc2.txt` | queueRequestPresetCrcs = GET 03@0017 |
| `ae1.txt`, `ae2.txt` | GET 01@001E and the counter registers 0x2C/2D/2E/32 |
| `j1.py` → `j1.txt` | CRC check value, CRC(0xFF) = 0x4040, path-length maxima, 0x4040 list, local CRCs of the INCEPTION and 1981 files |
| `j2.py` → `j2.txt` | PC vs April-device CRCs for the stock defaults; smallest CRC-matched stock presets per part: Bass AllOut_04f5… 6,869 B, Drum Orba_9c91… 6,662 B, Chord PassageChords_3f74… 7,545 B, Lead AllOut_5b49… 6,825 B |

**Inputs** (read-only): `dis\full_text.asm`, `D:\Artiphon Connect\Artiphon Connect.exe` (via `xfer\x.py`), `OrbaDebugLog.txt`, `EventLog.txt`, `app.properties`, `C:\Users\Public\Documents\Artiphon\Common\Presets\**`, `%USERPROFILE%\OneDrive\Documents\Artiphon\Common\{Presets,SamplePools}\**`, `<repo>\docs\RESEARCH.md`, `docs\device-baseline-2026-11-28.txt`, `src\core\vendor\orba-protocol.js`, `out\param_names.txt`, `xfer\lib_analysis.txt`, `xfer\template_melodic_bass.xml`.
