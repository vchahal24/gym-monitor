# Gym Monitor

ENGG*4200 Group 1. Wireless gym equipment monitoring: ESP32 + MPU-6050 + XBee
nodes on the machines, a USB XBee coordinator on a PC, and a website.

| Folder | Contents |
|---|---|
| `hardware/` | Node firmware and `coordinator.py` (the group's working code, run on its own as before) |
| `bridge/` | Connects the coordinator to the website: same live terminal as `coordinator.py`, plus SQLite recording and an HTTP/WebSocket API ([bridge/README.md](bridge/README.md)) |
| `web/` | The website (Vite + React). `npm run dev` = everything simulated, `npm run dev:hybrid` = real LE01/LP01 from the bridge + the rest simulated, `npm run dev:cloud` = real LE01/LP01 from Supabase (see Hosting) |

## Running with real hardware

You need [uv](https://docs.astral.sh/uv/) and Node.js. Install the website's
dependencies once with `npm install` in `web/`.

1. **Plug in the USB XBee coordinator** and **power both sensor nodes**
   (Machine 1 = LE01 Leg Extension, Machine 2 = LP01 Seated Leg Press).
2. **Close `coordinator.py` / Start GymTracker.cmd** if it's running. Only one
   program can open the coordinator port.
3. **Start the bridge** in its own terminal and leave it running:
   - Windows: double-click `bridge\Start Bridge.cmd`, or
     `cd bridge` then `uv run --python 3.11 server.py` (add `--port COM7` if
     autodetection finds more than one adapter)
   - Linux: `./bridge/start-bridge.sh` (add `--port /dev/ttyUSB0` if needed;
     your user must be in the `uucp` group, see `bridge/README.md`)

   It prints the same live log as `coordinator.py`: WAITING, then each
   machine's state as packets arrive.
4. **Start the website** in a second terminal:
   ```
   cd web
   npm run dev:hybrid
   ```
5. **Open http://localhost:5173.** The header should say **Live sensors**.
   LE01 and LP01 carry the LIVE badge and follow the sensors. The other
   machines are simulated.

**Firmware profile:** start the bridge with the profile the nodes were
flashed with: `--profile gym` (the default, 5 min timeout), `--profile bench`
(20 s) or `--profile legacy` (the firmware from before the 5 s resting delay).
The header shows it ("Live sensors · bench profile"). If a node's timing
doesn't fit, the bridge prints `WARNING firmware timing` and the website shows
"check firmware" and a warning on that machine's page.

**Bench check** (bench profile): move a sensor continuously for about 1 s.
Both the bridge terminal and the website should show that machine go ACTIVE.
Keep it still: RESTING after 5 s, AVAILABLE 20 s after the last movement, with
the countdown starting at 15 s. Moving it again while RESTING returns it to
ACTIVE. A single tap or knock should not make it ACTIVE.

If something's off, the header tells you which part:

| Header | Meaning |
|---|---|
| Live sensors | everything connected |
| Bridge offline | the website can't reach the bridge, so check that its terminal is still running. The site retries by itself |
| Coordinator unplugged | the bridge is running but the USB coordinator isn't connected. It reconnects when the adapter is plugged back in |

On a machine tile, "Waiting for sensor" means that node hasn't sent anything
since the bridge started (check its power). "Sensor error" means the node is
online but can't read its accelerometer.

**No hardware?** Start the bridge with `--fake` (`./bridge/start-bridge.sh
--fake --profile bench`, or `uv run --python 3.11 server.py --fake --profile
bench` on Windows). It simulates both nodes with the firmware's rules,
including sets of reps, a knock, a reboot, a sensor error and 20 s of silence
that sends LE01 OFFLINE and back. Add `--fake-firmware legacy` to see the
firmware warning.

Real events are recorded to `bridge/data/gym.db`. The real machines' heatmaps
and stats are built only from that data and say "collecting data" until there
are 24 h of it (`MIN_RECORDED_HOURS` in `web/src/config/real-sensors.ts`).

## Hosting

The website runs on Vercel and works whether or not the bridge PC is on. The
bridge uploads what it records to a free Supabase project, and the website
reads it from there. There's no tunnel and nothing connects to the PC.

- **Bridge running, coordinator plugged in:** LE01 and LP01 are live.
- **PC off or coordinator unplugged:** LE01 and LP01 are greyed out ("Sensor
  offline, showing recorded history"), but their heatmaps, stats, sessions and
  timeline still show what was recorded. The other machines keep simulating.

1. **Create the Supabase project.** Sign in at https://supabase.com, choose
   *New project* (the free plan is enough), and wait until it's ready. Open
   *SQL Editor* → *New query*, paste all of `bridge/supabase/schema.sql`, and
   click *Run*. It creates `state_events`, `offline_intervals` and `nodes` with
   read-only access for the website and Realtime turned on. Running it again
   is safe.
2. **Copy the URL and the keys.** In *Project Settings* → *API Keys* (or
   *API*), copy:
   - the **Project URL** (`https://<id>.supabase.co`)
   - the **anon / publishable** key: public, it goes to the website
   - the **service_role / secret** key: it can write, so it only goes in
     `bridge/.env` on the bridge PC. Never put it in the website or in git.
3. **Fill in `bridge/.env`** on the PC with the coordinator:
   ```sh
   cp bridge/.env.example bridge/.env
   ```
   then set `SUPABASE_URL=` to the Project URL and `SUPABASE_SERVICE_KEY=` to
   the service key. The file is gitignored.
4. **Import the repo on Vercel.** *Add New* → *Project* → import this
   repository, set **Root Directory** to `web` (the Vite preset fills in
   `npm run build` and `dist`), and add these environment variables:
   - `VITE_DATA_SOURCE` = `cloud`
   - `VITE_SUPABASE_URL` = the Project URL
   - `VITE_SUPABASE_ANON_KEY` = the anon / publishable key

   Then deploy. `web/vercel.json` sends every path to the app, so refreshing
   `/machine/LE01` works. After changing an env var, redeploy (*Deployments* →
   *Redeploy*), because Vite builds the values into the site.
5. **Start the bridge whenever the hardware is connected**, as in "Running with
   real hardware" above. Its startup line says `Cloud upload: uploading to
   <id>.supabase.co`, and the first run uploads everything already in
   `bridge/data/gym.db`. Rows recorded while the internet is down wait in
   `gym.db` and go up later. `http://localhost:8000/api/health` shows `cloud`
   (`uploading`, `queued`, `retrying` or `off`). `--no-cloud` keeps a run
   local only. The local website (`npm run dev:hybrid`) works as before.

To try cloud mode locally, put the URL and anon key in `web/.env.cloud`
(gitignored, same names as in step 4) and run `npm run dev:cloud`.

**Free tier pause:** Supabase pauses a free project after about a week with no
activity. Regular bridge runs and visitors loading the site make requests to
the project, which normally keeps it awake, so a pause usually means nothing
used it for a week. While it's paused, the website shows the real machines as
"Sensors offline" with no history (the simulated gym still works), and the
bridge keeps everything in `gym.db` and shows `retrying`. To restore it, open
the project in the Supabase dashboard and click *Restore project*, then wait a
few minutes. The data is kept while paused, and anything the bridge recorded
meanwhile goes up on its next run. Restore within about 90 days: after that,
Supabase only offers a download of the data, not a one-click restore.

**Clocks:** the website decides "live" from the heartbeat time the bridge PC
stamps, compared with the viewer's clock. Keep automatic time sync on for that
PC (the default on Windows and most Linux desktops). A clock more than about
15 s off can make live machines look offline.

| Header (hosted site) | Meaning |
|---|---|
| Live sensors | the bridge is running, the coordinator is plugged in and a node sent a heartbeat in the last 20 s |
| Sensors offline | no recent heartbeat (PC off, bridge closed or coordinator unplugged), or Supabase can't be reached. Hover for which |
