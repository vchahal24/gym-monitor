# Gym Monitor

ZigBee Wireless Sensor Network for Live Gym Equipment Availability

ESP32, MPU-6050, XBee, Python, Supabase, React

## Overview

Gym Monitor tells you which machines in a gym are free before you walk over. Each machine gets a small battery-powered node with an accelerometer. The node decides locally whether the machine is AVAILABLE, ACTIVE, or RESTING between sets, and sends only state changes and a 5 s heartbeat over ZigBee to a coordinator on a PC. A Python bridge records the packets and uploads them to Supabase, and a website on Vercel shows live availability, history, and a workout planner.

The prototype has 2 real nodes (a cable crossover and an elliptical in the gym trial). The other 30 machines on the website are simulated.

## Highlights

* Per-machine state, not just overall gym occupancy
* RESTING state so a user catching their breath doesn't show the machine as free
* State decided on the node at 50 Hz, only changes and heartbeats go over the radio
* XBee API mode with acknowledgements and retries
* Bridge drops stale packets, detects reboots, and marks silent nodes OFFLINE after 16 s
* Local SQLite recording, with cloud upload that queues and back-fills after outages
* Website with floor map, heatmaps, workout planner, and an admin view

## Results

Numbers from the bench recordings, firmware tests, and simulation:

| | v1 firmware | v2 firmware |
|---|---|---|
| ACTIVE periods shorter than 1 s | 45 of 80 | 0 of 28 |
| False ACTIVE on idle nodes | 2 in 2.7 h | 0 in 1.8 h |
| Shown free during a 60 s rest (replay) | 57 s | 0 s |
| State changes sent in a 170 s workout | 83 | 4 |
| Time to ACTIVE after first rep | 0.1 s | 1.3 s |

* 43 of 43 rest timers ended within 0.04 s of their setting
* 309 of 309 state messages delivered with no revision gaps
* Raw 50 Hz streaming would need about 18x more frames than state updates
* Estimated channel use for 32 machines: 2.7% typical, 6.0% worst case

v2 is slower to react (1.3 s vs 0.1 s) but stopped the flickering, which mattered more.

![v1 vs v2 on the bench](docs/images/bench-v1-v2.png)

## Architecture

1. **Sensor node**: ESP32 DevKit, MPU-6050 (50 Hz), XBee S2C router, 3 x AA cells, 3D printed enclosure.
2. **Coordinator**: USB XBee on a PC.
3. **Bridge**: Python program that validates packets, writes to SQLite, and uploads to Supabase.
4. **Website**: React + TypeScript on Vercel, reading from Supabase.

![System architecture](docs/images/architecture.png)

### Node state machine

The node removes gravity with a slow filter (so mounting angle doesn't matter) and counts a sample as movement when dynamic acceleration is at least 0.15 g.

| From | To | Rule |
|---|---|---|
| AVAILABLE | ACTIVE | 0.6 s of movement within a 1.5 s window |
| ACTIVE | RESTING | 5 s without movement |
| RESTING | ACTIVE | any confirmed movement |
| RESTING | AVAILABLE | 300 s after the last movement |

ACTIVE never goes straight to AVAILABLE. If you see that, the node rebooted.

![State machine](docs/images/state-machine.png)

### Packet

```
GT1,24dcc3458a78,5f0c19a2,14,ACTIVE,312
```

Format tag, ESP32 MAC, random boot ID, revision counter, state, dynamic acceleration in mg.

## File Structure

```
├── hardware/       # Node firmware (PlatformIO) and coordinator.py
├── esp32-node/     # Original Arduino sketch
├── bridge/         # Coordinator to SQLite and Supabase, plus Supabase schema
├── web/            # Website (Vite + React)
└── README.md
```

Firmware builds in `hardware/platformio.ini`:

* `esp32dev`: gym build, 300 s timeout
* `esp32dev-bench`: 20 s timeout for demos
* `esp32dev-log`: streams samples for calibration

## Running It

You need [uv](https://docs.astral.sh/uv/) and Node.js. Run `npm install` in `web/` once.

1. Plug in the coordinator and power both nodes.
2. Close `coordinator.py` if it's open (only one program can use the port).
3. Start the bridge and leave it running:
   * Linux: `./bridge/start-bridge.sh`
   * Windows: `bridge\Start Bridge.cmd`
4. In another terminal: `cd web && npm run dev:hybrid`
5. Open http://localhost:5173. The header should say **Live sensors**.

The bridge profile must match the firmware (`--profile gym`, `bench`, or `legacy`). With no hardware, add `--fake`.

Website modes: `npm run dev` (all simulated), `dev:hybrid` (real nodes from the local bridge), `dev:cloud` (real nodes from Supabase).

Hosting setup (Supabase and Vercel) is in [bridge/README.md](bridge/README.md).

![Gym floor](docs/images/gym-floor.png)

## Limitations

* Most testing was on a desk with both nodes moved together, and the gym trial was short
* Gentle reps below 0.15 g are not detected, and a sudden 90 degree tilt reads as about 2 s of motion
* Node 1 restarted 26 times, probably a loose power connection on the breadboard
* Estimated 62 to 100 mA draw, so roughly 1 to 2 days on 3 AA cells (not measured)
* 30 of 32 machines on the site are simulated, so the heatmaps and planner show features, not real gym usage
