/**
 * Chain tracker D1 access: records, settings, the ride cache and sync state.
 * Tables are prefixed ct_ to keep them apart from RideBox's own. Strava tokens
 * are RideBox's (strava_auth), not stored here.
 */

import type {
  AppData,
  BikeRow,
  ChainRow,
  InstallRow,
  LubeRow,
  QuickLinkRow,
  RideTuple,
  Settings,
  SyncStatus,
} from "../../src/chains/types";
import type { CachedRide, SyncStore } from "./sync";

/** Reading the athlete's bikes needs profile:read_all. */
export const hasBikesScope = (scope: string) => scope.split(",").includes("profile:read_all");

export const newId = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 10);

/** settings key -> the untagged activity type it assigns a default bike to. */
export const DEFAULT_GEAR_SETTINGS: Record<string, string> = { default_bike_virtual_ride: "VirtualRide" };

/** Rows as the browser sees them: without the owning user's id. */
const untag = <T extends Record<string, unknown>>(rows: T[]) => rows.map(({ user_id: _, ...r }) => r);

export class Db implements SyncStore {
  /** `uid`: the user whose records every query reads and writes */
  constructor(
    private db: D1Database,
    private uid: string,
  ) {}

  // meta (sync state)
  async getMeta(key: string): Promise<string | null> {
    const row = await this.db.prepare("SELECT value FROM ct_meta WHERE user_id = ? AND key = ?").bind(this.uid, key).first<{ value: string }>();
    return row ? row.value : null;
  }

  async setMeta(values: Record<string, string | null>): Promise<void> {
    const stmts = Object.entries(values).map(([k, v]) =>
      v === null
        ? this.db.prepare("DELETE FROM ct_meta WHERE user_id = ? AND key = ?").bind(this.uid, k)
        : this.db.prepare("INSERT OR REPLACE INTO ct_meta (user_id, key, value) VALUES (?, ?, ?)").bind(this.uid, k, v),
    );
    if (stmts.length) await this.db.batch(stmts);
  }

  // sync store
  async upsertBikes(bikes: { bike_id: string; name: string }[]): Promise<void> {
    if (!bikes.length) return;
    await this.db.batch(
      bikes.map((b) =>
        this.db
          .prepare(
            "INSERT INTO ct_bikes (user_id, bike_id, name) VALUES (?, ?, ?) ON CONFLICT(bike_id) DO UPDATE SET name = excluded.name WHERE ct_bikes.user_id = excluded.user_id",
          )
          .bind(this.uid, b.bike_id, b.name),
      ),
    );
  }

  async earliestInstall(): Promise<string | null> {
    const row = await this.db.prepare("SELECT MIN(installed_at) AS m FROM ct_installs WHERE user_id = ?").bind(this.uid).first<{ m: string | null }>();
    return row?.m ?? null;
  }

  async upsertRides(rides: CachedRide[], pullId: string): Promise<void> {
    if (!rides.length) return;
    await this.db.batch(
      rides.map((r) =>
        this.db
          .prepare(
            "INSERT OR REPLACE INTO ct_rides (user_id, activity_id, gear_id, start_date, distance_m, moving_time_s, name, type, trainer, pull_id) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(this.uid, r.activity_id, r.gear_id, r.start_date, r.distance_m, r.moving_time_s, r.name, r.type, r.trainer ? 1 : 0, pullId),
      ),
    );
  }

  async deleteStaleRides(windowStart: string, pullId: string): Promise<number> {
    const res = await this.db
      .prepare("DELETE FROM ct_rides WHERE user_id = ? AND start_date >= ? AND pull_id != ?")
      .bind(this.uid, windowStart, pullId)
      .run();
    return res.meta.changes ?? 0;
  }

  /** Empty the ride cache and sync state; keeps Strava tokens. */
  async clearRideCache(): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM ct_rides WHERE user_id = ?").bind(this.uid),
      this.db.prepare(
        "DELETE FROM ct_meta WHERE user_id = ? AND key IN ('last_sync', 'window_start', 'backoff_until', 'pull_id', 'pull_window', 'pull_page', 'pull_full_start', 'pull_count')",
      ).bind(this.uid),
    ]);
  }

  // reads
  async settings(): Promise<Settings> {
    const { results } = await this.db.prepare("SELECT key, value FROM ct_settings WHERE user_id = ?").bind(this.uid).all<{ key: string; value: string }>();
    const m = Object.fromEntries(results.map((r) => [r.key, r.value]));
    const current = m.default_bike_virtual_ride ?? "";
    let history: Settings["virtual_bike_history"] = [];
    try {
      const parsed = m.virtual_bike_history ? JSON.parse(m.virtual_bike_history) : [];
      if (Array.isArray(parsed)) history = parsed;
    } catch {
      /* ignore a corrupt value */
    }
    // Set before history existed: that bike was on the trainer all along.
    if (history.length === 0 && current) history = [{ from: "", bike_id: current }];
    return {
      chain_bikes: m.chain_bikes === undefined ? null : m.chain_bikes.split(",").filter(Boolean),
      default_bike_virtual_ride: current,
      virtual_bike_history: history,
    };
  }

  /** `strava`: RideBox's Strava sign-in, if configured and connected. */
  async syncStatus(strava: { scope: string } | null): Promise<SyncStatus> {
    const [meta, count] = await this.db.batch<{ key?: string; value?: string; n?: number }>([
      this.db.prepare("SELECT key, value FROM ct_meta WHERE user_id = ? AND key IN ('last_sync', 'backoff_until', 'pull_id')").bind(this.uid),
      this.db.prepare("SELECT COUNT(*) AS n FROM ct_rides WHERE user_id = ?").bind(this.uid),
    ]);
    const m = Object.fromEntries(meta.results.map((r) => [r.key!, r.value!]));
    return {
      connected: strava !== null,
      bikes_scope: hasBikesScope(strava?.scope ?? ""),
      last_sync: m.last_sync ?? null,
      backoff_until: m.backoff_until && new Date(m.backoff_until) > new Date() ? m.backoff_until : null,
      ride_count: count.results[0]?.n ?? 0,
      pulling: Boolean(m.pull_id),
    };
  }

  async all(strava: { scope: string } | null, user: string | null): Promise<AppData> {
    const [bikes, chains, installs, lubes, links, rides] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT bike_id, name FROM ct_bikes WHERE user_id = ? ORDER BY name COLLATE NOCASE").bind(this.uid),
      this.db.prepare("SELECT * FROM ct_chains WHERE user_id = ?").bind(this.uid),
      this.db.prepare("SELECT * FROM ct_installs WHERE user_id = ?").bind(this.uid),
      this.db.prepare("SELECT * FROM ct_lubes WHERE user_id = ?").bind(this.uid),
      this.db.prepare("SELECT * FROM ct_quicklinks WHERE user_id = ?").bind(this.uid),
      this.db
        .prepare("SELECT activity_id, gear_id, start_date, distance_m, moving_time_s, type, trainer FROM ct_rides WHERE user_id = ? ORDER BY start_date")
        .bind(this.uid),
    ]);
    return {
      bikes: bikes.results as unknown as BikeRow[],
      chains: untag(chains.results as Record<string, unknown>[]).map((r) => ({
        ...(r as unknown as ChainRow),
        retired: Boolean(r.retired),
      })),
      installs: untag(installs.results) as unknown as InstallRow[],
      lubes: untag(lubes.results) as unknown as LubeRow[],
      quicklinks: untag(links.results) as unknown as QuickLinkRow[],
      rides: (rides.results as Record<string, unknown>[]).map(
        (r) =>
          [
            r.activity_id,
            r.gear_id,
            r.start_date,
            r.distance_m,
            r.moving_time_s,
            r.type,
            r.trainer ? 1 : 0,
          ] as RideTuple,
      ),
      settings: await this.settings(),
      sync: await this.syncStatus(strava),
      user,
    };
  }

  /** Every durable record, for a backup download. Rides and tokens are left out. */
  async exportAll() {
    const [bikes, chains, installs, lubes, quicklinks, settings] = await this.db.batch([
      ...["bikes", "chains", "installs", "lubes", "quicklinks", "settings"].map((t) => this.db.prepare(`SELECT * FROM ct_${t} WHERE user_id = ?`).bind(this.uid)),
    ]);
    return {
      exported_at: new Date().toISOString(),
      bikes: untag(bikes.results as Record<string, unknown>[]),
      chains: untag(chains.results as Record<string, unknown>[]),
      installs: untag(installs.results as Record<string, unknown>[]),
      lubes: untag(lubes.results as Record<string, unknown>[]),
      quicklinks: untag(quicklinks.results as Record<string, unknown>[]),
      settings: untag(settings.results as Record<string, unknown>[]),
    };
  }

  async exists(table: "chains" | "installs" | "lubes" | "quicklinks", key: string, id: string): Promise<boolean> {
    return (await this.db.prepare(`SELECT 1 FROM ct_${table} WHERE user_id = ? AND ${key} = ?`).bind(this.uid, id).first()) !== null;
  }

  // writes
  async addChain(c: Omit<ChainRow, "chain_id" | "created_at">): Promise<string> {
    const id = newId();
    await this.db
      .prepare("INSERT INTO ct_chains (user_id, chain_id, name, notes, retired, created_at, start_miles) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(this.uid, id, c.name, c.notes, c.retired ? 1 : 0, new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), c.start_miles)
      .run();
    return id;
  }

  async chainNameTaken(name: string, exceptId = ""): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM ct_chains WHERE user_id = ? AND lower(name) = lower(?) AND chain_id != ?")
      .bind(this.uid, name, exceptId)
      .first();
    return row !== null;
  }

  async saveChain(c: Omit<ChainRow, "created_at">): Promise<void> {
    await this.db
      .prepare("UPDATE ct_chains SET name = ?, notes = ?, retired = ?, start_miles = ? WHERE user_id = ? AND chain_id = ?")
      .bind(c.name, c.notes, c.retired ? 1 : 0, c.start_miles, this.uid, c.chain_id)
      .run();
  }

  /** Log a swap. Creates the new quick link in the same transaction when asked. */
  async addInstall(i: Omit<InstallRow, "install_id" | "link_id">, link: { reuse: string } | { new_note: string }) {
    const installId = newId();
    const stmts: D1PreparedStatement[] = [];
    let linkId: string;
    if ("reuse" in link) {
      linkId = link.reuse;
    } else {
      linkId = newId();
      stmts.push(
        this.db
          .prepare("INSERT INTO ct_quicklinks (user_id, link_id, chain_id, added_at, start_uses, note) VALUES (?, ?, ?, ?, 0, ?)")
          .bind(this.uid, linkId, i.chain_id, i.installed_at, link.new_note),
      );
    }
    stmts.push(
      this.db
        .prepare("INSERT INTO ct_installs (user_id, install_id, bike_id, chain_id, installed_at, note, link_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(this.uid, installId, i.bike_id, i.chain_id, i.installed_at, i.note, linkId),
    );
    await this.db.batch(stmts);
    return installId;
  }

  async installClash(bikeId: string, at: string, exceptId = ""): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM ct_installs WHERE user_id = ? AND bike_id = ? AND installed_at = ? AND install_id != ?")
      .bind(this.uid, bikeId, at, exceptId)
      .first();
    return row !== null;
  }

  async saveInstall(i: InstallRow): Promise<void> {
    await this.db
      .prepare("UPDATE ct_installs SET bike_id = ?, chain_id = ?, installed_at = ?, note = ?, link_id = ? WHERE user_id = ? AND install_id = ?")
      .bind(i.bike_id, i.chain_id, i.installed_at, i.note, i.link_id, this.uid, i.install_id)
      .run();
  }

  async deleteInstall(id: string): Promise<void> {
    await this.db.prepare("DELETE FROM ct_installs WHERE user_id = ? AND install_id = ?").bind(this.uid, id).run();
  }

  async addLube(l: Omit<LubeRow, "lube_id">): Promise<string> {
    const id = newId();
    await this.db
      .prepare("INSERT INTO ct_lubes (user_id, lube_id, bike_id, chain_id, lubed_at, note) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(this.uid, id, l.bike_id, l.chain_id, l.lubed_at, l.note)
      .run();
    return id;
  }

  async saveLube(l: LubeRow): Promise<void> {
    await this.db
      .prepare("UPDATE ct_lubes SET bike_id = ?, chain_id = ?, lubed_at = ?, note = ? WHERE user_id = ? AND lube_id = ?")
      .bind(l.bike_id, l.chain_id, l.lubed_at, l.note, this.uid, l.lube_id)
      .run();
  }

  async deleteLube(id: string): Promise<void> {
    await this.db.prepare("DELETE FROM ct_lubes WHERE user_id = ? AND lube_id = ?").bind(this.uid, id).run();
  }

  async addQuickLink(q: Omit<QuickLinkRow, "link_id">): Promise<string> {
    const id = newId();
    await this.db
      .prepare("INSERT INTO ct_quicklinks (user_id, link_id, chain_id, added_at, start_uses, note) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(this.uid, id, q.chain_id, q.added_at, q.start_uses, q.note)
      .run();
    return id;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.prepare("INSERT OR REPLACE INTO ct_settings (user_id, key, value) VALUES (?, ?, ?)").bind(this.uid, key, value).run();
  }
}
