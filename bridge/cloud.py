"""Cloud upload: copies the recorded history and the live node status to Supabase for the hosted website.

SQLite stays the source of truth. Rows are marked uploaded only after Supabase accepted them, so an outage just
queues them up (retried with backoff) and the next start back-fills whatever is left. The uploads are upserts on
the keys in supabase/schema.sql, so sending a row twice changes nothing. All network work happens on the
uploader's own thread: the bridge only hands it rows and wakes it, which never blocks.
"""
import os
from pathlib import Path
import threading
import time
from urllib.parse import urlsplit

import httpx

HERE = Path(__file__).resolve().parent
ENV_FILE = HERE / ".env"
BATCH = 500  # rows per request
HEARTBEAT_EVERY = 5.0  # at most one heartbeat write per machine every 5 s
RETRY_FIRST, RETRY_MAX = 1.0, 60.0  # backoff while Supabase can't be reached, doubling
TIMEOUT = 10.0
FLUSH_TIMEOUT = 3.0  # the last write on a clean shutdown


def read_env(path=ENV_FILE):
    """KEY=VALUE lines from bridge/.env (comments and blanks skipped, quotes stripped)."""
    values = {}
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except OSError:
        return values
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip("'\"")
    return values


def credentials(env=None, path=ENV_FILE):
    """(url, service key) from the environment, else bridge/.env; None when either is missing."""
    env = os.environ if env is None else env
    file = read_env(path)
    url = env.get("SUPABASE_URL") or file.get("SUPABASE_URL")
    key = env.get("SUPABASE_SERVICE_KEY") or file.get("SUPABASE_SERVICE_KEY")
    return (url.rstrip("/"), key) if url and key else None


class CloudError(Exception):
    pass


class Cloud:
    def __init__(self, url, key, store, mono=time.monotonic, log=print, client=None,
                 heartbeat_every=HEARTBEAT_EVERY, retry_first=RETRY_FIRST, retry_max=RETRY_MAX, batch=BATCH):
        self.url, self.store, self.mono, self.log = url, store, mono, log
        self.heartbeat_every, self.retry_first, self.retry_max, self.batch = heartbeat_every, retry_first, retry_max, batch
        headers = {"apikey": key, "Content-Type": "application/json"}
        if key.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {key}"  # the legacy JWT service_role key; new sb_secret_ keys go in apikey only
        self.client = client or httpx.Client(timeout=TIMEOUT)
        self.client.headers.update(headers)
        self.lock = threading.Lock()
        self.nodes = {}  # machine id -> latest nodes row not yet written
        self.urgent = set()  # machine ids whose row must go now (state change, offline, coordinator)
        self.written = {}  # machine id -> monotonic time of its last nodes write
        self.coordinator_connected = False
        self.retry_at, self.delay = 0.0, 0.0
        self.error, self.last_logged = None, None
        self.last_upload = None
        self.wakeup, self.stopping = threading.Event(), threading.Event()
        self.thread = None

    enabled = True

    @property
    def host(self):
        return urlsplit(self.url).hostname or self.url

    # ---------------- CALLED BY THE BRIDGE (never blocks) ----------------

    def wake(self):
        self.wakeup.set()

    def node(self, row, urgent=False):
        """The latest nodes row for one machine; heartbeat-only rows are written at most every 5 s."""
        with self.lock:
            self.nodes[row["machine_id"]] = {**row, "coordinator_connected": self.coordinator_connected}
            if urgent:
                self.urgent.add(row["machine_id"])
        self.wake()

    def coordinator(self, connected, rows):
        with self.lock:
            self.coordinator_connected = connected
        for row in rows:
            self.node(row, urgent=True)

    def status(self):
        queued = self.store.pending_count()
        state = "retrying" if self.error else "queued" if queued else "uploading"
        return {"state": state, "queued": queued, "host": self.host, "lastError": self.error, "lastUploadAt": self.last_upload}

    def describe(self):
        s = self.status()
        return {"retrying": f"retrying ({s['queued']} queued)", "queued": f"queued {s['queued']}"}.get(s["state"], "uploading")

    # ---------------- WORKER THREAD ----------------

    def start(self):
        self.thread = threading.Thread(target=self.run, name="cloud-upload", daemon=True)
        self.thread.start()

    def run(self):
        while not self.stopping.is_set():
            self.wakeup.wait(1.0)  # also the tick that lets throttled heartbeats out
            self.wakeup.clear()
            if not self.stopping.is_set() and self.mono() >= self.retry_at:
                self.sync()

    def stop(self, rows=()):
        """Clean shutdown: marks the coordinator gone on every node and makes one last short attempt."""
        self.stopping.set()
        self.wakeup.set()
        if self.thread:
            self.thread.join(TIMEOUT + 1)
        self.coordinator(False, rows)
        self.client.timeout = httpx.Timeout(FLUSH_TIMEOUT)
        self.sync(final=True)
        self.client.close()

    def sync(self, final=False):
        """One pass: pending events, then intervals, then due nodes rows. False when Supabase failed."""
        try:
            while self.upload_events() or self.upload_intervals():
                pass
            self.upload_nodes(final)
        except (httpx.HTTPError, CloudError) as error:
            self.failed(str(error) or type(error).__name__)
            return False
        if self.error:
            self.log(f"Cloud: upload to {self.host} working again")
        self.error, self.last_logged, self.delay = None, None, 0.0
        return True

    def failed(self, reason):
        self.error = reason
        self.delay = min(self.retry_max, self.delay * 2 if self.delay else self.retry_first)
        self.retry_at = self.mono() + self.delay
        if reason != self.last_logged:
            self.last_logged = reason
            self.log(f"Cloud: upload failed ({reason}), {self.store.pending_count()} rows kept locally, retrying")

    # ---------------- UPLOADS ----------------

    def post(self, table, rows, conflict, resolution):
        response = self.client.post(f"{self.url}/rest/v1/{table}", params={"on_conflict": conflict}, json=rows,
                                    headers={"Prefer": f"resolution={resolution},return=minimal"})
        if response.status_code >= 300:
            raise CloudError(f"{table}: HTTP {response.status_code} {response.text[:200]}")
        self.last_upload = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    def upload_events(self):
        rows = self.store.pending_events(self.batch)
        if not rows:
            return False
        # a packet already in Supabase (an earlier attempt whose reply got lost, or a rejoin repeat) is skipped
        self.post("state_events", [{"machine_id": r["machine_id"], "state": r["state"], "ts": r["at"],
                                    "dynamic_mg": r["dynamic_mg"], "boot_id": r["boot_id"], "revision": r["revision"],
                                    "xbee": r["xbee"], "reason": r["reason"]} for r in rows],
                  "machine_id,boot_id,revision", "ignore-duplicates")
        self.store.mark_events_uploaded([r["id"] for r in rows])
        return len(rows) == self.batch

    def upload_intervals(self):
        rows = self.store.pending_intervals(self.batch)
        if not rows:
            return False
        # one row per key in a request (an update can't touch the same row twice), the latest wins
        latest = {(r["machine_id"], r["kind"], r["start"]): r for r in rows}
        self.post("offline_intervals", [{"machine_id": r["machine_id"], "kind": r["kind"], "start": r["start"],
                                         "end": r["end"]} for r in latest.values()],
                  "machine_id,kind,start", "merge-duplicates")
        self.store.mark_intervals_uploaded([(r["id"], r["end"]) for r in rows])
        return len(rows) == self.batch

    def upload_nodes(self, final=False):
        now = self.mono()
        with self.lock:
            due = {m: row for m, row in self.nodes.items()
                   if final or m in self.urgent or now - self.written.get(m, -1e9) >= self.heartbeat_every}
        if not due:
            return
        self.post("nodes", list(due.values()), "machine_id", "merge-duplicates")
        with self.lock:
            for m, row in due.items():
                self.written[m] = now
                self.urgent.discard(m)
                if self.nodes.get(m) is row:  # a newer row that arrived meanwhile still goes
                    del self.nodes[m]


class NoCloud:
    """Local only: what the bridge uses without credentials or with --no-cloud."""
    enabled = False

    def __init__(self, reason):
        self.reason = reason

    def wake(self):
        pass

    def node(self, row, urgent=False):
        pass

    def coordinator(self, connected, rows):
        pass

    def start(self):
        pass

    def stop(self, rows=()):
        pass

    def status(self):
        return {"state": "off", "queued": None, "host": None, "lastError": None, "lastUploadAt": None, "reason": self.reason}

    def describe(self):
        return "off"


def make_cloud(store, disabled=False, env=None, path=ENV_FILE, log=print, **kwargs):
    if disabled:
        return NoCloud("--no-cloud")
    found = credentials(env, path)
    if not found:
        return NoCloud("no SUPABASE_URL / SUPABASE_SERVICE_KEY")
    return Cloud(*found, store, log=log, **kwargs)
