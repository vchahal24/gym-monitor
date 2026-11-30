# GymTracker bridge

The bridge connects the USB XBee coordinator to the website. It does everything
`hardware/coordinator.py` does: it prints the same live terminal log and
supports the same `--port`, `--setup` and `--check-links` flags. It also
records every real sensor event to SQLite and serves the data to the website
over HTTP and WebSocket ("Bridge API v1" in `web/docs/DATA_CONTRACT.md`).

It imports `PACKET`, `PAN`, `OFFLINE_AFTER`, `choose_port`, `port_present`,
`enable_api` and `configure` from `hardware/coordinator.py`, and reads the
motion timing from `hardware/include/motion.h` at startup. Nothing in
`hardware/` is copied or changed.

**Only one program can open the coordinator port.** Close `coordinator.py`
(or `Start GymTracker.cmd`) before you start the bridge. The bridge's terminal
shows the same information.

| File | Contents |
|---|---|
| `machines.toml` | **The one mapping** from ESP32 MAC to website machine (`24dcc3458a78` → LE01, `ac1518ebf918` → LP01), plus the CORS origins |
| `server.py` | Entry point (PEP 723 script): CLI, HTTP/WebSocket API |
| `tracker.py` | Node state: coordinator's stale-packet rules, WAITING / state / OFFLINE, heartbeats |
| `sources.py` | XBee reader thread (reconnects when the adapter is unplugged) and the `--fake` nodes |
| `store.py` | SQLite storage (`data/gym.db` by default, not committed) |
| `cloud.py` | Optional upload of the recorded history and node status to Supabase for the hosted website |
| `supabase/schema.sql` | The Supabase tables, access rules and Realtime setup |
| `motion_config.py` | Reads the motion constants and both build profiles from `motion.h`, and checks that the nodes behave like the selected profile |

## Running it

You need [uv](https://docs.astral.sh/uv/). The first run downloads Python 3.11 and the dependencies.

**Linux**
```sh
./bridge/start-bridge.sh              # real coordinator, autodetected
./bridge/start-bridge.sh --fake       # no hardware: two simulated nodes
./bridge/start-bridge.sh --port /dev/ttyUSB0 --check-links
```

**Windows**: double-click **Start Bridge.cmd**, or run:
```powershell
cd bridge
uv run --python 3.11 server.py
uv run --python 3.11 server.py --fake
uv run --python 3.11 server.py --port COM7 --check-links
```

| Flag | Meaning |
|---|---|
| `--port` | Coordinator port (`COM7`, `/dev/ttyUSB0`). Autodetects the project's FTDI adapter when omitted |
| `--setup` | Makes the attached radio the GYM1 coordinator (same as `coordinator.py --setup`) |
| `--check-links` | Asks each radio for its firmware version when it joins or reconnects |
| `--http-port` | API port, default `8000` |
| `--host` | Bind address, default `127.0.0.1`. Use `0.0.0.0` to reach it from other devices on the LAN |
| `--db` | SQLite file, default `bridge/data/gym.db` |
| `--cors` | Extra allowed website origins (comma separated, repeatable). The `GYM_BRIDGE_CORS` env var works too |
| `--profile` | Firmware the nodes were flashed with: `gym` (default, PlatformIO env `esp32dev`), `bench` (`esp32dev-bench`) or `legacy` (the firmware from before the 5 s resting delay, until both nodes are reflashed). Sets the timing the website counts down with |
| `--fake` | Generates `GT1` packets for both MACs and sends them through the same parser, following the same motion rules as the firmware. The 150 s script includes a knock, sets of reps with pauses, heartbeats, a reboot of Machine 2 (followed by a stale packet from the old boot, which gets dropped), a sensor error, and 20 s of silence from Machine 1, which goes OFFLINE after 16 s and comes back. Use `--profile bench` to see machines go AVAILABLE within the script |
| `--no-cloud` | Don't upload to Supabase, even when `bridge/.env` has the keys |
| `--fake-firmware` | With `--fake`: the profile the fake nodes run, when it should differ from `--profile`. `--profile gym --fake-firmware legacy` shows the mismatch warning |

Open http://localhost:8000/api/health to check that it's up.

### Finding the port

- **Linux:** `ls /dev/ttyUSB*` (or `dmesg | tail` after plugging it in). The
  serial ports belong to the `uucp` group on Arch and CachyOS (`dialout` on
  Debian and Ubuntu). Add yourself once, then log out and back in:
  `sudo usermod -aG uucp $USER`. Check with `id -nG`.
- **Windows:** Device Manager → Ports (COM & LPT) → "USB Serial Port (COMx)".
  Pass it as `--port COM7` if autodetection finds more than one adapter.

If the adapter is unplugged, the bridge keeps serving the website, reports
"Coordinator unplugged" and reconnects when the adapter comes back. If you
start the bridge before plugging in the adapter, it waits.

## Timing

The two real machines use the firmware's timing, read from `motion.h` at
startup and served at `/api/config` with the selected `--profile`. The gym and
bench profiles differ only in `restTimeoutMs` (5 min or 20 s). If a value
can't be read, the bridge logs it and uses the gym defaults (0.15 g, ACTIVE
after 0.6 s of movement in 1.5 s, RESTING after 5 s, AVAILABLE after 300 s),
and `/api/config` reports `"source": "default"`. The simulated machines use
`web/src/config/state-machine.ts`. Both are described in
`web/docs/DATA_CONTRACT.md` §0.

The bridge can't ask a node which firmware it runs, so `--profile` must match
what was flashed. To catch a mismatch it measures each node: under the
firmware rules ACTIVE always lasts at least the resting delay, and RESTING
that ends in AVAILABLE lasts the timeout minus the resting delay (295 s gym,
15 s bench, 2.6 s legacy). When a node doesn't fit, the bridge prints
`WARNING firmware timing: ...` with the profile it does fit, and lists it in
`firmwareWarnings` on `/api/config` (also pushed as a `config` WebSocket
message). The website then shows the warning on that machine.

To change the timing: edit the constants in `hardware/include/motion.h`, run
the motion tests, reflash both nodes and restart the bridge. The website picks
the new values up from `/api/config`, so no web change is needed.

## Cloud upload (Supabase)

The hosted website (Vercel) never connects to this PC. When `bridge/.env` has
the Supabase keys, the bridge copies what it records to Supabase, and the site
reads it from there. The site works the same whether or not the PC is on. Setup
steps are under "Hosting" in the root `README.md`.

```sh
cp bridge/.env.example bridge/.env   # then fill in SUPABASE_URL and SUPABASE_SERVICE_KEY
```

Environment variables of the same names take precedence over the file. The
service key can write to the database, so it stays in `bridge/.env`, which is
gitignored. Never put it in the website.

- **What goes up:** every recorded event (`state_events`) and every online /
  offline / sensor error interval (`offline_intervals`). The local
  `data/gym.db` stays the source of truth. Each row has an `uploaded` flag, so
  rows recorded while the internet or Supabase is down queue up and are
  retried with backoff (1 s doubling to 60 s). On startup the bridge
  back-fills anything not yet sent, including history recorded before the
  upload existed. Uploads are upserts on unique keys, so a retry never creates
  duplicates.
- **Live status:** each machine's `nodes` row (last heartbeat, state, motion
  config, firmware warning, `coordinator_connected`) is updated straight away
  on a state change and at most every 5 s for heartbeats. Unplugging the
  coordinator or closing the bridge with Ctrl+C sets `coordinator_connected`
  to false. If the PC just dies, the heartbeat stops getting newer, and the
  site greys the machines out after 20 s.
- **Clocks:** the site compares the heartbeat time, stamped by this PC's
  clock, with the viewer's clock. Keep automatic time sync on (the default on
  Windows and most Linux desktops). A PC clock more than about 15 s off makes
  live machines look offline, or keeps dead ones looking live for longer.
- The upload runs on its own thread and never slows the coordinator.
- Without keys, or with `--no-cloud`, the bridge is local only, exactly as
  before. The startup line and `/api/health` (`cloud`) show the state:
  `uploading`, `queued` (rows still to send), `retrying` (Supabase
  unreachable, with the last error) or `off`.

The tables are created by `supabase/schema.sql`. The website's anon key can
only read them (Row Level Security), and only the service key can write.
