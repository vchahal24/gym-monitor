# GymTracker

Two ESP32 machine nodes read their accelerometers at 50 Hz. Each sends its state to a USB-connected Digi XBee Zigbee coordinator. The PC terminal shows the machine name, state, time of arrival, and dynamic acceleration at the node when the packet was sent.

## Live display

Connect the coordinator's USB adapter and power the nodes. Double-click **Start GymTracker.cmd**, or run the following from this directory.

```powershell
uv run --python 3.11 coordinator.py
```

The monitor recognizes the project's FTDI adapter. Use `--port COM7` if you have multiple adapters, substituting the current port if Windows reassigns it. Use `--check-links` to request each reporting radio's firmware version over Zigbee. Only one terminal can open the coordinator port at a time.

The terminal prints state changes as they arrive. Each node also sends a five-second heartbeat so a newly opened terminal can display its current state. Identical heartbeats are silent. A node starts as **WAITING** until its first packet and shows **OFFLINE** after 16 seconds without a packet. **SENSOR_ERROR** means the ESP32 cannot read its accelerometer.

## Motion detection

The node samples at 50 Hz. A movement sample has at least `thresholdG` (0.15 g) of dynamic acceleration. A confirmed movement is four consecutive movement samples, which ignores single spikes.

| Transition | Condition |
| --- | --- |
| AVAILABLE → ACTIVE | Movement samples in the last 1.5 seconds (`activationWindowMs`) add up to at least 0.6 seconds (`activationMoveMs`). Gaps inside the window are fine, so a pause at the top of a rep doesn't break it, but a knock or someone brushing past doesn't count |
| RESTING → ACTIVE | Any confirmed movement |
| ACTIVE → RESTING | Five seconds (`restingDelayMs`) without confirmed movement. Pauses between reps stay ACTIVE |
| RESTING → AVAILABLE | `restTimeoutMs` since the last confirmed movement: five minutes in the gym profile, 20 seconds in the bench profile. Any movement restarts it |

The timeout starts at the last confirmed movement, so it includes the five seconds before RESTING. A slowly updated three-axis gravity estimate lets the two boards use different mounting orientations. All values are named constants at the top of `Motion` in `include/motion.h`.

Known limits, both covered by the tests:
- **Tilting.** A slow change of angle is absorbed by the gravity estimate. A sudden one, such as turning the sensor over, reads as movement for about two seconds and can make the machine ACTIVE.
- **Slow, smooth reps.** At constant speed the accelerometer feels nothing; only the speed-up and slow-down at each end of a rep show. Reps that never reach `thresholdG` at the ends are not detected. Check this on each machine during calibration.

### Build profiles

| PlatformIO env | Profile | Use |
| --- | --- | --- |
| `esp32dev` (default) | gym, five-minute timeout | The real gym |
| `esp32dev-bench` | bench, 20-second timeout (`-D GT_BENCH`) | Demos and bench checks |
| `esp32dev-log` | gym, plus one CSV line per sample on USB serial (`-D GT_MOTION_LOG`) | Calibration |

The radio packets are identical in all three. On boot each node prints its profile and timing on the USB serial monitor, e.g. `Motion profile bench: 0.15 g, ...`. The bridge can't see that line, so start it with the matching `--profile` (see `bridge/README.md`).

### Tests

The motion tests run on the PC without hardware or PlatformIO. From this directory, with any C++11 compiler (g++ on Linux, MinGW g++ on Windows):

```
g++ -std=c++11 -Wall -Wextra -Iinclude test/test_motion.cpp -o test_motion && ./test_motion
g++ -std=c++11 -Wall -Wextra -Iinclude -DGT_BENCH test/test_motion.cpp -o test_motion && ./test_motion
```

On Windows run `test_motion.exe` instead of `./test_motion`. The second line tests the bench timeout.

### Calibration

1. Flash the node on the machine with the log build: `pio run -e esp32dev-log -t upload --upload-port <ESP32 port>`.
2. Close any serial monitor, then record while someone uses the machine. Include at least 30 seconds of the machine standing still, a few knocks and people walking past, and two or three normal sets, including slow controlled reps:
   ```
   uv run tools/analyze_motion.py session.csv --port <ESP32 port>
   ```
   Press Ctrl+C to stop. The node keeps sending radio packets as usual while it logs.
3. The tool reports dynamic g at rest and in motion, the length of every movement burst and gap, and the longest pause inside a set. It suggests `thresholdG`, `activationWindowMs`, `activationMoveMs` and `restingDelayMs`, replays the recording through the current and suggested rules, and saves `session.png` with the thresholds drawn on. To analyse an existing recording again, leave out `--port`. Add `--profile bench` to replay with the 20-second timeout.
4. Check that the slow reps went ACTIVE in the replay. Copy the values you agree with into `include/motion.h`, run the tests, and flash the normal build again.

## Hardware and firmware

| Machine | ESP32 base MAC | Accelerometer I²C address | WHO_AM_I |
| --- | --- | --- | --- |
| 1 | 24:DC:C3:45:8A:78 | 0x68 | 0x68 |
| 2 (replacement ESP32) | AC:15:18:EB:F9:18 | 0x68 | 0x98 |

Both use GPIO21 for SDA, GPIO22 for SCL, GPIO16 for XBee DOUT, and GPIO17 for XBee DIN. Each breakout uses 3V3 and common ground. The firmware recognizes both observed sensor IDs. Machine labels in `coordinator.py` are keyed by ESP32 base MAC and survive USB port changes.

To build and upload the same firmware to either node, select the **ESP32** port for the upload. Use `-e esp32dev-bench` for the bench profile.

```powershell
uvx --python 3.11 --from platformio pio run -e esp32dev
uvx --python 3.11 --from platformio pio run -e esp32dev -t upload --upload-port COM4
```

On Linux the ESP32 shows up as a Silicon Labs CP210x or WCH CH340 adapter, and the coordinator as an FTDI adapter. `ls -l /dev/serial/by-id/` shows which `/dev/ttyUSB*` is which.

The node configures its local XBee as a router on extended PAN `0x47594D31` (GYM1). This bench network uses `EE=0` (unencrypted Zigbee). For a replacement coordinator, use the command below with the **USB XBee adapter** port. Setup saves the coordinator role, PAN, and encryption setting in the radio. The monitor uses 9600 baud and the node radios support API or transparent mode at the common UART speeds listed in `src/radio.cpp`.

```powershell
uv run --python 3.11 coordinator.py --port COM7 --setup --check-links
```

For a bench check, flash the bench profile. Move a sensor continuously for about one second: the terminal shows ACTIVE. Leave it still: it shows RESTING after five seconds and AVAILABLE 20 seconds after the last movement. Another movement during RESTING returns it to ACTIVE.
