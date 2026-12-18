// Ewalel iCalendar availability bridge. No guest or payment data is imported/exported.
import crypto from "node:crypto";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";

const enabled = () => process.env.CHANNEL_SYNC_ENABLED === "true";
const STALE_MINUTES = 60;
const LIMIT = 2 * 1024 * 1024;
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const fail = (status, message) => Object.assign(new Error(message), {
  status
});
const validId = s => /^[a-zA-Z0-9_-]{1,20}$/.test(String(s || ""));
const validPlatform = s => ["airbnb", "booking_com"].includes(s);
const kenyaToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Nairobi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

export function validateCalendarUrl(raw, platform) {
  if (!validPlatform(platform) || typeof raw !== "string" || raw.length > 2048) throw fail(400, "Invalid calendar address.");
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    throw fail(400, "Paste the provider's HTTPS calendar export URL.");
  }
  const host = u.hostname.toLowerCase();
  const domains = platform === "airbnb"
    ? ["airbnb.com", "airbnb.com.au"]
    : ["booking.com"];
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash ||
    !domains.some(domain => host === domain || host.endsWith("." + domain))) {
    throw fail(400, "Use an HTTPS calendar export URL from the selected provider.");
  }
  return u;
}

// DNS pinning: only public IPv4 addresses, no redirects, no proxy or private network targets.
// An unsupported provider URL fails safely instead of being fetched blindly.
const denied = new net.BlockList();
for (const [ip, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 3]
  ]) denied.addSubnet(ip, prefix, "ipv4");

function fetchCalendar(url) {
  return new Promise((resolve, reject) => {
    let size = 0,
      chunks = [];
    const request = https.get(url, {
      family: 4,
      autoSelectFamily: false,
      lookup(host, opts, cb) {
        dns.lookup(host, {
          family: 4,
          all: true
        }, (err, addresses) => {
          if (err || !addresses || !addresses.length || addresses.some(a => denied.check(a.address, "ipv4"))) return cb(new Error("Unsafe or unavailable calendar host"));
          if (opts.all) return cb(null, addresses);
          cb(null, addresses[0].address, 4);
        });
      },
      headers: {
        "Accept": "text/calendar, text/plain;q=0.8",
        "Accept-Encoding": "identity",
        "User-Agent": "EwalelCalendar/1.0"
      }
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        request.destroy(new Error("Provider did not return a calendar (HTTP " + response.statusCode + ")"));
        return;
      }
      response.on("data", chunk => {
        size += chunk.length;
        if (size > LIMIT) {
          request.destroy(new Error("Calendar too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    const timer = setTimeout(() => request.destroy(new Error("Calendar request timed out")), 15000);
    request.on("error", reject);
    request.on("close", () => clearTimeout(timer));
  });
}

function dateOnly(raw) {
  if (!/^\d{8}$/.test(raw || "")) throw new Error("Only all-day calendar dates are supported");
  const d = raw.slice(0, 4) + "-" + raw.slice(4, 6) + "-" + raw.slice(6, 8);
  const t = new Date(d + "T12:00:00Z");
  if (!Number.isFinite(t.valueOf()) || t.toISOString().slice(0, 10) !== d) throw new Error("Invalid calendar date");
  return d;
}

// Conservative parser for lodging feeds. Reject unsupported recurrence, timed events,
// conflicting/duplicate properties and malformed calendars; previous successful blocks are retained.
export function parseCalendar(input) {
  if (typeof input !== "string" || Buffer.byteLength(input) > LIMIT) throw new Error("Invalid calendar size");
  const lines = input.replace(/^\uFEFF/, "").replace(/\r\n[ \t]|\n[ \t]/g, "").split(/\r?\n/).filter(x => x.trim() !== "");
  if ((lines[0] || "").toUpperCase() !== "BEGIN:VCALENDAR" || (lines.at(-1) || "").toUpperCase() !== "END:VCALENDAR") throw new Error("Invalid calendar envelope");
  const stack = [],
    out = new Map();
  let event = null,
    version = false;
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 1) throw new Error("Malformed calendar line");
    const head = line.slice(0, colon),
      name = head.split(";")[0].toUpperCase(),
      value = line.slice(colon + 1);
    if (name === "BEGIN") {
      const component = value.toUpperCase();
      if (component === "VCALENDAR" && stack.length) throw new Error("Nested calendar");
      if (component === "VEVENT") {
        if (event || stack.length !== 1 || stack[0] !== "VCALENDAR") throw new Error("Invalid event");
        event = new Map();
      }
      stack.push(component);
      continue;
    }
    if (name === "END") {
      const component = value.toUpperCase();
      if (stack.pop() !== component) throw new Error("Unbalanced calendar");
      if (component === "VEVENT") {
        const status = (event.get("STATUS") || "").toUpperCase();
        if (event.has("RRULE") || event.has("RDATE") || event.has("EXDATE") || event.has("RECURRENCE-ID")) throw new Error("Recurring calendar events are not supported");
        if (status !== "CANCELLED") {
          const uid = event.get("UID");
          if (!uid || uid.length > 4096) throw new Error("Missing calendar event identifier");
          const start = dateOnly(event.get("DTSTART")),
            end = dateOnly(event.get("DTEND"));
          if (start >= end) throw new Error("Invalid calendar date range");
          const key = hash(uid);
          if (out.has(key)) throw new Error("Duplicate calendar event identifier");
          out.set(key, {
            key,
            start,
            end
          });
          if (out.size > 5000) throw new Error("Too many calendar events");
        }
        event = null;
      }
      continue;
    }
    if (!stack.length) throw new Error("Invalid calendar content");
    if (stack.length === 1 && name === "VERSION" && value === "2.0") version = true;
    if (event && stack.at(-1) === "VEVENT" && ["UID", "DTSTART", "DTEND", "STATUS", "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID"].includes(name)) {
      if (event.has(name)) throw new Error("Duplicate event property");
      if (["DTSTART", "DTEND"].includes(name) && head.includes(";") && !/^DT(?:START|END);VALUE=DATE$/i.test(head)) throw new Error("Unsupported calendar date format");
      event.set(name, value);
    }
  }
  if (stack.length || !version) throw new Error("Incomplete iCalendar data");
  return [...out.values()];
}

export function renderCalendar(rows) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ewalel Cottages//Availability//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  for (const row of rows) {
    const start = dateOnly(String(row.start).replaceAll("-", "")),
      end = dateOnly(String(row.end).replaceAll("-", ""));
    if (start >= end) throw new Error("Invalid export date range");
    lines.push("BEGIN:VEVENT", "UID:" + hash(row.kind + ":" + row.id).slice(0, 40) + "@ewalelcottages.com", "DTSTAMP:" + stamp, "DTSTART;VALUE=DATE:" + start.replaceAll("-", ""), "DTEND;VALUE=DATE:" + end.replaceAll("-", ""), "SUMMARY:Unavailable", "TRANSP:OPAQUE", "END:VEVENT");
  }
  return lines.concat("END:VCALENDAR", "").join("\r\n");
}

export function createChannelManager({
  app,
  pool,
  auth,
  asyncRoute
}) {
  const query = async (sql, params = []) => (await pool.execute(sql, params))[0];
  const route = (fn, requiresEnabled = true) => asyncRoute(async (req, res) => {
    if (requiresEnabled && !enabled()) return res.status(503).json({
      error: "Channel Manager is not enabled. Complete the installation first."
    });
    res.set("Cache-Control", "no-store");
    try {
      await fn(req, res);
    } catch (e) {
      if (e.status && e.status >= 400 && e.status < 600) return res.status(e.status).json({
        error: e.message
      });
      console.error("Channel Manager operation failed.", e.code || "unexpected error");
      return res.status(500).json({
        error: "Calendar operation failed. Check the database and retry."
      });
    }
  });
  const validCottage = async id => {
    if (!validId(id)) throw fail(400, "Invalid cottage.");
    if (!(await query("SELECT id FROM cottages WHERE id=? AND active=1", [id])).length) throw fail(404, "Active cottage not found.");
  };
  const platformFor = req => {
    if (!validPlatform(req.params.platform)) throw fail(400, "Unknown calendar platform.");
    return req.params.platform;
  };
  const withCottage = async (id, fn) => {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute("SELECT id FROM cottages WHERE id=? FOR UPDATE", [id]);
      if (!rows.length) throw fail(404, "Cottage not found.");
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  };
  async function sync(id) {
    const conn = await pool.getConnection();
    const lock = "ew-calendar-" + id;
    let acquired = false;
    try {
      const [locks] = await conn.execute("SELECT GET_LOCK(?,0) AS acquired", [lock]);
      if (!locks[0] || !locks[0].acquired) return {
        status: "busy"
      };
      acquired = true;
      const [rows] = await conn.execute("SELECT id,cottage_id,platform,calendar_url,revision FROM ew_channel_connections WHERE id=?", [id]);
      const source = rows[0];
      if (!source) return {
        status: "missing"
      };
      let events;
      try {
        events = parseCalendar(await fetchCalendar(validateCalendarUrl(source.calendar_url, source.platform)));
      } catch {
        await conn.execute("UPDATE ew_channel_connections SET sync_status='error',last_attempt=UTC_TIMESTAMP() WHERE id=? AND revision=?", [id, source.revision]);
        return {
          status: "error",
          error: "Calendar could not be read or uses an unsupported format. Previous blocks were retained."
        };
      }
      await conn.beginTransaction();
      const [cottages] = await conn.execute("SELECT id FROM cottages WHERE id=? FOR UPDATE", [source.cottage_id]);
      const [current] = await conn.execute("SELECT revision FROM ew_channel_connections WHERE id=? FOR UPDATE", [id]);
      if (!cottages.length || !current.length || Number(current[0].revision) !== Number(source.revision)) {
        await conn.rollback();
        return {
          status: "changed"
        };
      }
      await conn.execute("DELETE FROM ew_channel_events WHERE connection_id=?", [id]);
      for (let i = 0; i < events.length; i += 200) {
        const batch = events.slice(i, i + 200);
        await conn.execute("INSERT INTO ew_channel_events (connection_id,event_key,check_in,check_out) VALUES " + batch.map(() => "(?,?,?,?)").join(","), batch.flatMap(e => [id, e.key, e.start, e.end]));
      }
      await conn.execute("UPDATE ew_channel_connections SET sync_status='ok',last_success=UTC_TIMESTAMP(),last_attempt=UTC_TIMESTAMP() WHERE id=?", [id]);
      await conn.commit();
      return {
        status: "ok",
        events: events.length
      };
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      let reusable = true;
      if (acquired) try {
        await conn.execute("SELECT RELEASE_LOCK(?)", [lock]);
      } catch {
        reusable = false;
        conn.destroy();
      }
      if (reusable) conn.release();
    }
  }
  async function assertFresh(conn, id, locking = false) {
    const [stale] = await conn.execute("SELECT id FROM ew_channel_connections WHERE cottage_id=? AND (last_success IS NULL OR last_success < UTC_TIMESTAMP() - INTERVAL " + STALE_MINUTES + " MINUTE)" + (locking ? " FOR UPDATE" : ""), [id]);
    if (stale.length) throw fail(503, "Calendar availability is temporarily being verified. Please contact Ewalel or try again shortly.");
  }
  async function assertAvailable(conn, id, start, end) {
    await assertFresh(conn, id, true);
    const [rows] = await conn.execute("SELECT e.connection_id FROM ew_channel_events e JOIN ew_channel_connections c ON c.id=e.connection_id WHERE c.cottage_id=? AND e.check_in<? AND e.check_out>? LIMIT 1 FOR UPDATE", [id, end, start]);
    if (rows.length) throw fail(409, "Cottage is unavailable for these dates due to an external calendar reservation or block.");
  }
  async function publicBlocks(id) {
    // Display retained blocks even when a feed is stale; booking writes fail closed.
    const rows = await query("SELECT DISTINCT DATE_FORMAT(e.check_in,'%Y-%m-%d') AS start,DATE_FORMAT(e.check_out,'%Y-%m-%d') AS end FROM ew_channel_events e JOIN ew_channel_connections c ON c.id=e.connection_id WHERE c.cottage_id=? AND e.check_out>=? ORDER BY start", [id, kenyaToday()]);
    return rows.map((r, i) => ({
      id: "external-" + i,
      start: r.start,
      end: r.end
    }));
  }
  app.get("/api/channels", auth, route(async (req, res) => {
    const connections = await query(`SELECT c.id,c.cottage_id,c.platform,c.sync_status,
      DATE_FORMAT(c.last_success,'%Y-%m-%dT%H:%i:%sZ') AS last_success,
      DATE_FORMAT(c.last_attempt,'%Y-%m-%dT%H:%i:%sZ') AS last_attempt,
      (c.last_success IS NULL OR c.last_success < UTC_TIMESTAMP() - INTERVAL 60 MINUTE) AS stale,
      (SELECT COUNT(*) FROM ew_channel_events e WHERE e.connection_id=c.id AND e.check_out>=?) AS event_count
      FROM ew_channel_connections c JOIN cottages u ON u.id=c.cottage_id WHERE u.active=1`, [kenyaToday()]);
    const exports = await query("SELECT cottage_id,platform FROM ew_calendar_exports");
    const blocks = await query(`SELECT c.cottage_id,c.platform,DATE_FORMAT(e.check_in,'%Y-%m-%d') AS start,DATE_FORMAT(e.check_out,'%Y-%m-%d') AS end,
      EXISTS(SELECT 1 FROM bookings b WHERE b.unit_id=c.cottage_id AND b.status<>'cancelled' AND b.check_in<e.check_out AND b.check_out>e.check_in) AS conflict
      FROM ew_channel_events e JOIN ew_channel_connections c ON c.id=e.connection_id JOIN cottages u ON u.id=c.cottage_id
      WHERE u.active=1 AND e.check_out>=? ORDER BY e.check_in LIMIT 1000`, [kenyaToday()]);
    res.json({
      connections,
      exports,
      blocks
    });
  }));
  app.put("/api/channels/:cottage/:platform", auth, route(async (req, res) => {
    const id = req.params.cottage,
      p = platformFor(req);
    await validCottage(id);
    const url = validateCalendarUrl(req.body && req.body.calendar_url, p).href;
    const connection = await withCottage(id, async conn => {
      // Preserve old blocks, but pause bookings until new feed successfully reads.
      await conn.execute(`INSERT INTO ew_channel_connections (cottage_id,platform,calendar_url) VALUES (?,?,?)
        ON DUPLICATE KEY UPDATE calendar_url=VALUES(calendar_url),revision=revision+1,last_success=NULL,sync_status='pending'`, [id, p, url]);
      const [rows] = await conn.execute("SELECT id FROM ew_channel_connections WHERE cottage_id=? AND platform=?", [id, p]);
      return rows[0].id;
    });
    res.json(await sync(connection));
  }));
  app.delete("/api/channels/:cottage/:platform", auth, route(async (req, res) => {
    const id = req.params.cottage,
      p = platformFor(req);
    await validCottage(id);
    if (!req.body || req.body.confirm !== true) throw fail(400, "Confirm disconnection first.");
    await withCottage(id, async conn => {
      await conn.execute("DELETE FROM ew_channel_connections WHERE cottage_id=? AND platform=?", [id, p]);
    });
    res.json({
      ok: true
    });
  }));
  app.post("/api/channels/:cottage/:platform/sync", auth, route(async (req, res) => {
    const id = req.params.cottage,
      p = platformFor(req);
    await validCottage(id);
    const rows = await query("SELECT id FROM ew_channel_connections WHERE cottage_id=? AND platform=?", [id, p]);
    if (!rows.length) throw fail(404, "Connect a calendar first.");
    res.json(await sync(rows[0].id));
  }));
  app.post("/api/channels/:cottage/:platform/export", auth, route(async (req, res) => {
    const id = req.params.cottage,
      p = platformFor(req);
    await validCottage(id);
    const base = String(process.env.CHANNEL_PUBLIC_BASE_URL || "").replace(/\/$/, "");
    let parsed;
    try {
      parsed = new URL(base)
    } catch {
      throw fail(503, "Set CHANNEL_PUBLIC_BASE_URL to the public HTTPS backend origin.");
    }
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) throw fail(400, "CHANNEL_PUBLIC_BASE_URL must be a public HTTPS origin.");
    const token = await withCottage(id, async conn => {
      if (req.body && req.body.rotate === true) await conn.execute("DELETE FROM ew_calendar_exports WHERE cottage_id=? AND platform=?", [id, p]);
      await conn.execute("INSERT INTO ew_calendar_exports(cottage_id,platform,token) VALUES(?,?,?) ON DUPLICATE KEY UPDATE token=token", [id, p, crypto.randomBytes(32).toString("hex")]);
      const [rows] = await conn.execute("SELECT token FROM ew_calendar_exports WHERE cottage_id=? AND platform=?", [id, p]);
      return rows[0].token;
    });
    res.json({
      url: base + "/api/channels/export/" + token + ".ics"
    });
  }));
  app.get("/api/channels/export/:token.ics", route(async (req, res) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.token)) throw fail(404, "Calendar not found.");
    const rows = await query("SELECT x.cottage_id FROM ew_calendar_exports x JOIN cottages c ON c.id=x.cottage_id WHERE x.token=? AND c.active=1", [req.params.token]);
    if (!rows.length) throw fail(404, "Calendar not found.");
    const id = rows[0].cottage_id;
    // Direct bookings & maintenance only: do not blindly re-export imported dates
    // and create circular blocks in platform calendars.
    const bookings = await query(`SELECT 'booking' AS kind,id,DATE_FORMAT(check_in,'%Y-%m-%d') AS start,DATE_FORMAT(check_out,'%Y-%m-%d') AS end FROM bookings WHERE unit_id=? AND status<>'cancelled' AND check_out>=?`, [id, kenyaToday()]);
    const maintenance = await query(`SELECT 'maintenance' AS kind,id,DATE_FORMAT(scheduled_date,'%Y-%m-%d') AS start,DATE_FORMAT(DATE_ADD(scheduled_date,INTERVAL 1 DAY),'%Y-%m-%d') AS end FROM maintenance WHERE cottage_id=? AND status IN ('scheduled','in_progress') AND scheduled_date>=?`, [id, kenyaToday()]);
    const blocks = [...bookings, ...maintenance];
    res.type("text/calendar").send(renderCalendar(blocks));
  }, false));
  let running = false;
  async function sweep() {
    if (running || !enabled()) return;
    running = true;
    try {
      const rows = await query("SELECT x.id FROM ew_channel_connections x JOIN cottages c ON c.id=x.cottage_id WHERE c.active=1 ORDER BY x.id");
      for (const row of rows) try {
        await sync(row.id);
      } catch {
        console.error("Channel sync failed for connection", row.id);
      }
    } catch {
      console.error("Channel sync worker could not access database.");
    } finally {
      running = false;
    }
  }
  return {
    async verifySchema() {
      for (const table of ["ew_channel_connections", "ew_channel_events", "ew_calendar_exports"]) await query("SELECT 1 FROM " + table + " LIMIT 1");
    },
    start() {
      if (enabled()) {
        void sweep();
        const timer = setInterval(sweep, 15 * 60 * 1000);
        if (typeof timer.unref === "function") timer.unref();
      }
    },
    assertAvailable,
    publicBlocks
  };
}
