# RideBox 🚴

A free, personal indoor-training app for **Chrome on macOS**. It connects to a **Wahoo KICKR Core** (or any FTMS smart trainer) and a **Bluetooth heart-rate strap**. You ride structured workouts in **ERG mode** on a generated 3D road, chasing **arches** that mark the end of each interval, or free-ride with the trainer simulating the hills.

There are no social features or game mechanics. RideBox runs on your own Cloudflare site with invite-only accounts: each rider signs in with Google or a username and password, has their own rides, workouts, calendar and settings (synced across every browser they use), and uploads finished rides to their own Strava with one click.

## Using it

1. Open the site in **Chrome** (Web Bluetooth is not available in Safari).
2. Click **Connect trainer** → pick your KICKR, then **Connect HRM** → pick your strap (or a Garmin watch with **Broadcast Heart Rate** turned on).
   macOS asks once whether Chrome can use Bluetooth (System Settings → Privacy & Security → Bluetooth).
3. On **Ride**, pick a workout (or Free ride) and a route, then **Start ride**. The workout clock starts when you pedal.
   Pick **Portal Run** as the route to turn every interval gate of an ERG workout into a portal: ride through it and you land at a random spot in a random world (never the one you're in). Portals only open while ERG holds your power, so the jump in gradient is never felt; the last gate (the finish) is an ordinary arch, and the saved ride is named after the workout.
4. After the ride, rename it if you like and click **Upload to Strava** (once connected, see below), or delete it. With Garmin connected (see *Garmin*), rides upload to Garmin Connect by themselves; without it, **Garmin Connect ↗** downloads the .fit and opens Garmin Connect's Import Data page so you can drop it in. You can also download the **.fit** and upload it to intervals.icu, TrainingPeaks, or TrainerRoad.

No trainer nearby? Click **Simulator** to try everything with a fake trainer and heart-rate strap.

### During a ride

| Key | Action |
| --- | --- |
| Space | Pause / resume (it also auto-pauses when you stop pedaling) |
| Esc | End ride (asks to confirm) |
| 1 / 2 / 3 | Camera: chase (default, Zwift-style) / close chase / first person |
| `+` / `−` or ↑ / ↓ | Workout intensity ±1% |
| → | Skip to the next interval |
| L | Extend the current interval by 1 minute |
| E | ERG on/off (off = SIM/slope mode, you hold the power) |
| K | Manual lap (free ride) |
| `[` / `]` | Simulator power −/+ 10 W |

The **mini map** (top right) turns with you so your direction is always up. The road from you to the next interval's start is drawn in your current interval's color, with a pulsing marker and countdown where the next one begins. Later intervals follow in their zone colors, and the bar underneath fills as the current interval progresses.

The arch ahead of you sits where you'll be when the current interval ends. Its position is recalculated continuously from your speed, so you ride through it exactly as the interval finishes. The arch's color is the power zone of the next interval. A faint second arch marks the end of the interval after that.

## Guest profiles (someone else riding your trainer)

Pick **+ Add a profile…** from the profile menu next to the RideBox logo, give it a name, and set that rider's FTP and weight in Settings. A guest profile is just for riding workouts: it shows **Ride**, **Workouts** (your library, browse and ride only), **History** (their rides only) and **Settings**.

- Guest rides are stored separately, so they never touch your fitness, progression levels, best efforts, calendar, plan, coach or the Claude connector, and they can't be uploaded to your Strava. They can be downloaded as .fit or sent to Garmin Connect.
- Workouts are scaled to the guest's FTP, and the trainer uses the guest's weight.
- The profile list syncs across browsers, but which profile is active is chosen per browser: switch back to **Main profile** from the same menu.
- Rename or delete a guest profile (with its rides) in its Settings.

## Strava upload

On your private Cloudflare site, Strava is held by the server: your Strava API app's secret is a Worker secret, the Worker keeps your Strava sign-in, and the browser never sees either. One-time setup:

1. Go to [strava.com/settings/api](https://www.strava.com/settings/api) and create an app (any name, category and website).
2. Set **Authorization Callback Domain** to `ridebox.cc` (your RideBox host).
3. In the Cloudflare dashboard → Workers & Pages → **ridebox** → Settings → Variables and Secrets, add the secrets `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` from that Strava page.
4. In RideBox **Settings → Strava**, click **Connect Strava** and allow uploads and reading your activities.

(Running RideBox without the Worker, e.g. `npm run dev`, falls back to pasting the Client ID and Secret into Settings; they then stay in that browser.)

Nothing uploads automatically. On a ride's summary (open it from History any time):

- **Rename** it by clicking the title. If the ride is already on Strava, the activity is renamed too.
- **Upload to Strava** sends it as a virtual (trainer) ride with one lap per interval. Tick **Hide from followers' feeds** to mute it.
- **Delete ride** removes it from RideBox.

Strava's API doesn't let apps upload an activity as *Only You*. To keep uploads private, set Strava's **Privacy Controls → Activities** to *Only You* (new uploads use that default). Re-uploading a ride that's already on Strava links the existing activity rather than creating a duplicate.


## Calendar, plans and the Claude coach

- **Calendar** (month and week views): drag workouts to move them (hold Alt/⌥ to copy), **+** on a day adds one from your library, and clicking a workout lets you ride it, make it easier or harder, move, skip, add a note or remove it. Rides (RideBox and Strava) link to that day's workout automatically; unridden past workouts show as missed. The right-hand column shows each week's planned vs. done TSS and hours.
- **Fitness**: fitness (CTL), fatigue (ATL) and form (TSB) from your RideBox rides and imported Strava activities, with a projection from your calendar, weekly TSS, your FTP with W/kg and an FTP history chart (log a new FTP or weight, dated, right there), and **progression levels**: how hard a workout you can handle in each zone (1–10). Every workout shows its zone, level and how it compares with yours (Easy / Productive / Challenging / Very hard). Workouts ridden in other apps count too: a Strava ride named after a workout in your library or calendar (e.g. "Zwift - TrainerRoad: Warlow -1" or "Warlow -1") is rated as that workout and judged by its normalized power against the plan. Other rides from the last 30 days with a power meter (outdoors, Zwift group rides) are rated from their power data: sustained climbs (3 minutes or more), VO2max efforts and real sprint efforts decide the zone and difficulty, while a few sprints in a long easy ride don't make it an anaerobic one. They can raise a level but never lower it.
- **Claude coach** (on your private Cloudflare site, using your `ANTHROPIC_API_KEY`):
  - **Build a plan** (Calendar): goal, event date, hours per week and minutes per day. The coach writes the first three weeks in detail, and offers to plan the following weeks as you go so they match how training is going.
  - **Adjust with coach**: after missed workouts or a hard ride, the coach proposes swaps, moves and additions with a reason for each. Nothing changes until you accept (all or some).
  - **What should I ride today?** (Ride tab): time available plus how you feel gives one to three options.
  - After each ride, **How did it feel?** on the summary feeds levels and adaptations.
  - Requests stream the coach's reasoning while it works. A daily cap (`COACH_DAILY_LIMIT` in `wrangler.jsonc`, default 40) guards against runaway cost; a new plan typically costs well under a dollar with Claude Opus, and a daily pick a few cents.

## Power curve and best efforts

- **On every ride** (click a ride or Strava activity on the calendar, or open a ride from History) a **power curve** shows the ride's best power for every duration against the best of the **past 6 weeks** up to that ride (switch to 3 months, 6 months, a year or all time). Hover or drag across it: the readout shows the watts, W/kg and when each best effort happened (the time into this ride, or the date and ride for the period), and the ride's power chart above marks the window.
- **Best efforts** (a tab on the desktop; *Progress → Best efforts* on a phone): your power curve for 6 weeks, 3 months, 6 months, a year, this year, all time or a custom date range, optionally compared with a second period, then your **all-time top 3** for Strava's power durations (5 s to 1 hr) and its cycling distances (5 mi to 180 km). Each set of records is a row of intervals (with your record under each); tap one to open its top 3, and tap a ride there to open it with the effort highlighted. Distance records count **outdoor rides only**.
- Best efforts are worked out the way Strava does, so they match its numbers: power is the best average on the elapsed clock with stopped time counting as 0 W, rounded down; distance is the fastest elapsed time between GPS samples that far apart. Strava's estimated power (no power meter) doesn't count, and a Strava copy of a RideBox ride counts once.
- RideBox first imports the last 180 days from Strava. **Load full Strava history** on the Best efforts page imports everything older and downloads each ride's data, paced to Strava's request limits (about 90 rides per 15 minutes while the page is open). Rides downloaded before this update are downloaded again in the background to pick up distance.

## Claude connector (chat with your training in Claude)

RideBox is also an MCP server, so you can add it to Claude (claude.ai on the web, desktop or phone, and Claude Code) as a **custom connector**. Then you can talk through your training in any Claude chat, and Claude can change things directly.

- **Read:** today's fitness, fatigue and form, FTP and its estimate, progression levels, weekly history, the active plan and its weekly targets, the calendar, rides with per-interval results, Strava activities, your workout library, and (with Garmin connected) day-by-day sleep, HRV, resting heart rate, Body Battery and training readiness (`get_recovery`, also summarized in `get_training_summary`).
- **Change:** schedule, move, replace, skip, remove, or make a workout easier or harder; add notes; save new workouts to the library; create or edit plans; update FTP, weight or max HR.
- Changes save straight away and reach your browsers on their next sync (when the tab gets focus, or within 5 minutes). New workouts go through the same checks as the in-app coach's. Every change is logged, so you can ask Claude to "list recent changes" or "undo that".
- It uses your Claude subscription, not `ANTHROPIC_API_KEY`, and the in-app coach keeps working as before.

Dates use your time zone: the app saves it the first time it opens after this update (`RIDER_TIMEZONE` in `wrangler.jsonc` is an optional fallback until then).

**One-time setup** (after deploying):

**Connecting** (each rider connects their own): claude.ai → **Settings** → **Connectors** → **Add custom connector**. Name it *RideBox*, and set the URL to `https://ridebox.cc/mcp`. Click **Connect**: sign in to RideBox if asked, see which app is asking, and click **Allow**. Turn it on in a chat from the tools menu.

The connector only sees the account that approved it, and removing that account cuts it off at once. Its sign-ins live in D1 (migration `0005_mcp.sql`). A connection lasts as long as you use it at least every 60 days. To disconnect, remove the connector in Claude.

## Garmin

Connect your Garmin account to send your rides to Garmin Connect automatically, and to bring your watch's **recovery data** into RideBox: sleep score and hours, overnight HRV against your own baseline, resting heart rate, Body Battery, stress and training readiness.

- **Fitness** (and *Progress* on a phone) shows a **Recovery** card with last night's numbers and a two-week table.
- The **Claude coach** reads the last 7 days before building a plan, adjusting the calendar or picking today's ride, and eases off when readiness is low, HRV is below your baseline for several days, or sleep was poor. It weighs this with your form and how you say you feel, so one bad night doesn't cancel a key session.
- The **Claude connector** gets a `get_recovery` tool, and `get_training_summary` includes the last 7 days.
- **Automatic uploads** (Settings → *After each ride*): each finished ride goes to Garmin Connect as soon as you end it, named after the workout, with the workout summary as its description. It's sent as a Garmin Edge ride, so Garmin's training load, training status and recovery time count it. Its summary shows *On Garmin Connect* with a link, or the error and a **Retry** button, and renaming a ride renames it on Garmin too. You can also turn on automatic Strava uploads there. If Garmin Connect also syncs to your Strava, using both can put the ride on Strava twice; Strava usually catches the duplicate, and if it doesn't, turn one off. Guest-profile rides are never uploaded.
- Outdoor rides still come in through Strava. Garmin Connect → Strava sync brings them over as before.

**Connecting** (Settings → Garmin; each rider connects their own). Garmin has no API for personal apps, and its sign-in page blocks logins from servers, so you sign in once on a computer and paste the token it saves. RideBox never sees your Garmin password. Do it once, on any computer: the connection is kept on the server, so every computer and phone you use RideBox on gets it.

On a **Mac**, in Terminal:

1. Install [uv](https://docs.astral.sh/uv/getting-started/installation/): `brew install uv`
2. Sign in with [garmin_mcp](https://github.com/Taxuspt/garmin_mcp)'s sign-in tool (it handles MFA):
   ```bash
   uvx --python 3.12 --from git+https://github.com/Taxuspt/garmin_mcp garmin-mcp-auth --token-path ~/.garminconnect-ridebox
   ```
3. Copy the token file, paste it into **Settings → Garmin** and click **Connect Garmin**:
   ```bash
   pbcopy < ~/.garminconnect-ridebox/garmin_tokens.json
   ```

On **Windows**, in PowerShell:

1. Install uv, then close and reopen PowerShell: `winget install --id=astral-sh.uv -e`
2. Sign in (if it says git isn't found: `winget install --id Git.Git -e`, reopen PowerShell, try again):
   ```powershell
   uvx --python 3.12 --from git+https://github.com/Taxuspt/garmin_mcp garmin-mcp-auth --token-path "$HOME\.garminconnect-ridebox"
   ```
3. Copy the token file, paste it into **Settings → Garmin** and click **Connect Garmin**:
   ```powershell
   Get-Content "$HOME\.garminconnect-ridebox\garmin_tokens.json" | Set-Clipboard
   ```

The Worker checks the token with Garmin, keeps it in D1 (migration `0008_garmin.sql`) and refreshes it the way Garmin's mobile app does, and the browser never gets it back. Keep that token folder for RideBox only: Garmin issues a new refresh token at each refresh, so if another tool also uses the same file, one of them stops working. If Garmin stops accepting the token, Settings shows the error. Run the command again with `--force-reauth` and paste the new file. Recovery days are cached in D1. Past days are fetched once; today and yesterday are refreshed at most every 30 minutes while you look at them. **Disconnect** deletes the token and the cached days.

This uses the same unofficial endpoints as Garmin Connect's app and [python-garminconnect](https://github.com/cyberjunky/python-garminconnect), so a change on Garmin's side can break it until RideBox is updated.

## Getting workouts in

- **TrainerRoad:** in **Settings**, drag the **TR → RideBox** bookmarklet to your bookmarks bar. Open any workout on trainerroad.com while logged in and click it. It copies the workout JSON to your clipboard; paste it into the box on the **Workouts** tab. (If the browser blocks clipboard access, it downloads `TR - <name>.json` instead; drop that file on the Workouts tab.) It uses the undocumented endpoint TrainerRoad's own page uses (the same one the open-source *trzwo* extension uses), so it could break if TrainerRoad changes its site.
- **Files:** `.zwo` (Zwift), `.erg` (watts), `.mrc` (% FTP), and RideBox `.json`.
- **Claude:** copy the prompt from **Settings → Workouts from Claude**, describe the session you want, and paste Claude's answer into the Workouts tab.
- **Builder:** build workouts from blocks, or type shorthand:

  ```
  # Over-unders
  10m 45-70%
  3x(2m @95%, 1m @108% "Over", 5m @50%)
  5m @150w
  5m free
  10m 60-40%
  ```

### RideBox JSON

```json
{
  "name": "Threshold 2x20",
  "steps": [
    { "type": "ramp", "duration": "10m", "from": 45, "to": 70 },
    { "type": "repeat", "count": 2, "steps": [
      { "type": "steady", "duration": "20m", "power": 97, "cadence": 90,
        "cues": [{ "at": "15m", "text": "5 min to go" }] },
      { "type": "steady", "duration": "5m", "power": 50 }
    ]},
    { "type": "ramp", "duration": "10m", "from": 60, "to": 40 }
  ]
}
```

- `power`, `from`, and `to` are a % of FTP. Use `watts`, `fromWatts`, and `toWatts` for absolute watts.
- Durations are given in seconds or as `"30s"`, `"5m"`, or `"1h10m"`.
- Step types are `steady`, `ramp`, `repeat`, and `free`.

## Chain tracker

The **Chains** tab (on a phone, the chain icon in the tab bar) tracks chain rotation, quick links and lubes per bike, counted from your Strava rides. It used to be a separate app (`aoffhaus/chain-tracker`) and now runs inside RideBox on your private Cloudflare site.

- **Bikes**: the installed chain on each bike, miles and hours since the swap and since the last lube, and **Swap chain** / **Log lube** buttons. Bikes without rotated chains only track miles since their last lube.
- **Chains**: each chain's lifetime miles and hours (including starting miles), install periods and quick-link uses.
- **History**: every swap and lube, editable.
- **Setup**: add or edit chains, record quick links, choose which bikes rotate chains, assign untagged virtual rides to a bike, sync with Strava, and download a backup.

A ride counts toward whichever chain was installed on its bike (matched by Strava's bike tag) when the ride started. The Worker pulls rides from Strava every 30 minutes (a Cron Trigger), and when you open the tab if the last sync is more than 15 minutes old. Each sync re-pulls the last 30 days, so edits and deletions on Strava are picked up.

It uses RideBox's own Strava connection. Reading your bikes needs Strava's "View data about your private profile" permission, so if you connected Strava before the chain tracker was added, click **Reconnect Strava** once (Settings, or Chains → Setup). Its data lives in RideBox's D1 database in tables prefixed `ct_` (migration `worker/migrations/0004_chain_tracker.sql`).

## Trainer details

- **FTMS** (`0x1826`): Indoor Bike Data provides power, cadence, and speed. The Control Point handles ERG (*Set Target Power*) and SIM (*Set Indoor Bike Simulation*).
- **Fallback for older KICKR firmware:** Cycling Power for data plus Wahoo's own control characteristic for ERG and grade.
- **SIM mode** sends the road grade scaled by **Trainer difficulty** (Settings, default 50%). The KICKR Core has a real cassette, so shift as normal.
- Only one app can control the KICKR at a time, so close Zwift, the Wahoo app, and TrainerRoad first.

## Development

```bash
npm install
npm run dev      # http://localhost:5173 (Web Bluetooth works on localhost)
npm test         # unit tests: parsers, engine, BLE packets, physics, arches, FIT export
npm run build
```

Every push to `main` runs the tests and deploys to Cloudflare via `.github/workflows/deploy.yml` (once the repo secrets below are set).

To run the full site locally (Worker, sync API, local database), put `DEV_NO_AUTH=1` in a `.dev.vars` file (git-ignored; it only works on localhost, where every request is the owner) and run `npm run worker:dev` → http://localhost:8787. To try real sign-in locally, leave `DEV_NO_AUTH` out and put `BETTER_AUTH_SECRET`, `OWNER_EMAIL` and (for Google) `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` in `.dev.vars`.

## Hosting on Cloudflare (accounts and sign-in)

RideBox is served by a Cloudflare Worker (`worker/`) at **https://ridebox.cc**, with a D1 database for accounts and sync (large rides are stored in chunks). Riders sign in with **RideBox accounts** (Better Auth, running inside the Worker on D1): Google, or a username/email and password. Accounts are **invite-only**. The owner (`OWNER_EMAIL`) creates their account by signing in with Google, which takes over the data from before accounts existed. They then invite riders from **Settings → Riders**. Every API call needs a session and only reads or writes that rider's rows. The app's files and sign-in screen are public; they hold no data. The Claude connector's OAuth and `/mcp` endpoints use their own OAuth tokens (see *Claude connector*).

One-time setup:

1. **Cloudflare account** with the `ridebox.cc` zone in it (the free plan is fine).
2. **Create the database** (from this repo, after `npm install`):
   ```bash
   npx wrangler login
   npx wrangler d1 create ridebox          # paste the printed database_id into wrangler.jsonc
   ```
3. **Google sign-in:** Google Cloud Console → APIs & Services.
   - **OAuth consent screen:** External, scopes `openid`, `email`, `profile`, then **Publish app**. These scopes need no Google review; in *Testing* mode, only test users you list can sign in.
   - **Credentials → Create credentials → OAuth client ID → Web application:**
     - Authorized JavaScript origin: `https://ridebox.cc`
     - Redirect URI: `https://ridebox.cc/api/auth/callback/google`
     - Optionally add the same two for `http://localhost:8787`, for local testing.
4. **Deploy once:** `npm run deploy`, then attach `ridebox.cc` under Workers & Pages → **ridebox** → Settings → Domains & Routes → **Add → Custom domain**. The `ridebox.<you>.workers.dev` address keeps serving the same app, for networks that block new domains. Add it to the Google OAuth client as a second origin and redirect URI so Google sign-in works there too. Connecting Strava works only on ridebox.cc, because Strava allows one callback domain; uploads work on both.
5. **Secrets** (never committed):
   ```bash
   npx wrangler secret put BETTER_AUTH_SECRET   # random, e.g. `openssl rand -base64 32`
   npx wrangler secret put OWNER_EMAIL          # your Google account's email
   npx wrangler secret put GOOGLE_CLIENT_ID     # from step 3
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put ANTHROPIC_API_KEY    # for the Claude coach
   npx wrangler secret put STRAVA_CLIENT_ID     # see "Strava upload"
   npx wrangler secret put STRAVA_CLIENT_SECRET
   ```
6. **Automatic deploys:** in GitHub → Settings → Secrets and variables → Actions, add `CLOUDFLARE_API_TOKEN` (the *Edit Cloudflare Workers* template plus *D1: Edit*) and `CLOUDFLARE_ACCOUNT_ID`.
7. **Move your data, then retire the old public copy.** Browsers keep data per site address, so rides saved on the GitHub Pages copy don't appear on the new domain by themselves:
   - Open the old GitHub Pages site → **Settings → Backup & moving → Download backup**.
   - Open your private RideBox site → **Settings → Load backup…** and pick that file. It syncs up right away.
   - GitHub → Settings → Pages → *Unpublish site*, then add the repo variable `PAGES_RETIRED` = `true` (Settings → Secrets and variables → Actions → Variables) so the workflow stops publishing it.
   - Change your Strava API app's callback domain to `ridebox.cc` and reconnect Strava in RideBox Settings.

After that, every browser you sign in from pulls the same data.

**Changing the domain later:** nothing in the code depends on the hostname except `CANONICAL_HOST` (`worker/app.ts`); attach the new custom domain in the dashboard. Add the new origin and callback to the Google OAuth client (it can list several), and point the Strava app's callback domain at it. Riders sign in again on the new address and re-add the Claude connector with the new `/mcp` URL. Accounts, passwords and data are unaffected.

**Riders and Strava:** each rider connects their own Strava (free accounts work). A new Strava API app allows only **one** connected athlete until Strava raises its capacity, which you request through Strava's developer program form. Ask before inviting riders who will connect Strava. The **✓ Synced** chip at the top right shows the sync state; click it to sync now.

Visuals: the world is drawn with **grade exaggeration** (Settings, default 1.8×) so climbs and descents read clearly on screen, like Zwift. It's visual only: trainer resistance, speed and the grade readout use the true gradient.

Built with Vite, React, TypeScript, Three.js, idb, and the Garmin FIT SDK.
