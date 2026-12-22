# Research Notes — Gameplay Reference & Platform Constraints

> Phase 1 deliverable. These notes record what was verified from public sources before any code was written,
> and separate **documented facts** from **product decisions** made for *Tahaddi*.

## 1. The gameplay reference

The reference product is an Arabic social trivia app by Sadu Studios (Google Play `gg.kalak.app`, App Store
`id6503722593`, website `kalak.gg`). Only its **rules** were studied; its name, artwork, copy, code and brand
are not used anywhere in this project.

### 1.1 What the official store listing documents

Sources: the Google Play listing, the App Store listing (both Arabic and English descriptions) and the
vendor's own website (`kalak.gg`).

| # | Documented mechanic |
|---|---|
| 1 | The player who creates the game picks the **categories** and the **game settings** (round duration, number of rounds). |
| 2 | Other players are invited through a **shareable link** to the game. |
| 3 | The creator chooses whether to play against one person or many; the listing advertises "an unlimited number of contestants" — i.e. **no universal player cap** in the reference. |
| 4 | Each round, **each player is shown a list and chooses the category** of the question to be challenged on. |
| 5 | Every player in the room submits an answer **that is close to the correct one** — players are not picking from options; they type. |
| 6 | When the timer ends, **a list of everyone's answers appears**, and the player must **choose the correct answer from among the incorrect answers** contributed by the other contestants. |
| 7 | **+2 points** for choosing the true answer. |
| 8 | **+1 point** for every other player who chooses *your* submitted answer. |
| 9 | **Replaying the same game does not repeat questions.** |

### 1.2 What the reference does *not* document (and which we therefore do not claim)

Verified absent from the public descriptions: the exact category-picking turn order (the listing only says
"a list appears for each player from which he chooses"), what happens when a player submits the literally
correct answer, tie-breaking rules, minimum/maximum player counts, answer length limits, what happens if a
player does not answer, and how votes are shaped when two players submit the same text.

Third-party listings add details that are **not** in the vendor's own copy and are therefore treated as
secondary evidence only: round-based "current chooser" turns, a tie-break round ("جولات الفصال"),
character avatars (added to reduce cheating by players leaving the app), a "continue previous game" button,
and in-app purchases for extra categories/questions. Review text also reports crashes, connection problems
and a **5-player limit on the free tier** — none of which we copy.

### 1.3 Mechanics adopted by *Tahaddi*

The rules that define the format are implemented exactly:

- Host picks categories + settings; players join by link, QR code or 6-character room code.
- A **challenger** picks the category for the round (rotating, in join order).
- Everybody types an answer; the timer is server-authoritative.
- When the round ends, submitted answers are **merged, shuffled, anonymised** and shown together with the
  real answer. Players vote for the answer they believe is true.
- **+2** for voting for the true answer; **+1** for every other player who votes for *your* answer.
- Replaying a room does not repeat questions (per-room question history).

### 1.4 Deliberate extensions (clearly *not* claimed to be in the reference)

The brief specifies constraints the reference does not have, so the following are explicit product
decisions, documented here so nobody mistakes them for reference behaviour:

| Area | Reference | *Tahaddi* decision |
|---|---|---|
| Player cap | "unlimited" | **2–15**, enforced server-side (`settings.max_players ≤ 15`, hard-coded ceiling of 15). |
| Tie-break rounds | reportedly "جولات الفصال" | **No tie-break round in v1**; equal scores share a rank (documented limitation). |
| Duplicate submissions | unknown | Identical/near-identical answers are **merged into one option** that lists every author. Prevents a fake duplicate from fragmenting the vote. |
| Voting on your own answer | unknown | Forbidden when another option exists (server-enforced). |
| No-answer players | unknown | They simply have no option and may still vote. |
| Chosen category unused | n/a | The category picked in stage 3 is the **category of the next round's question**. |
| Question language | mostly Arabic | Arabic questions, Arabic *and* Latin aliases accepted. |
| Concurrent rooms | n/a | Global recent-use avoidance, but a question is never blocked — a room never stalls. |

## 2. Platform facts (verified 2026-12)

### 2.1 Supabase Free plan — pausing (the important one)

- A Free project is paused after **7 days of low activity**. Activity = **user database requests** through
  the API, or opening the project in the dashboard. Supabase does not publish the exact threshold; its
  guidance is "a few requests a day is usually enough", and it explicitly says "may pause".
- A warning e-mail arrives about a week before the pause, and another once it happens.
- A paused project answers every API request with **HTTP 540**; the database, PostgREST, Auth, Realtime,
  Storage and Edge Functions all stop. It can be **restored in place for 1 year** from the dashboard
  ("Resume project"). The older 90-day number is out of date.
- Paid plans (Pro, from $25/month) are **never** auto-paused. That is the only documented way to guarantee
  uptime.
- Restored Free projects come up on the latest minor Postgres version; keys created after Nov 2025 are the
  new `sb_publishable_…` / `sb_secret_…` style, and legacy `anon`/`service_role` JWTs are being deprecated.

### 2.2 Does a scheduled *inside-the-database* job prevent pausing?

**No — and this is the direct answer to the brief's final question.**

1. Supabase documents prevention as *external* activity: dashboard visits, API calls from the application.
   An in-database job is not listed as user database activity and Supabase does not publish an exact
   threshold. Relying on `pg_cron` is an undocumented bet.
2. **It cannot recover a paused project.** `pg_cron` runs *inside* the Postgres instance being paused. Once
   the project is paused there is no Postgres process to run the next job, so the job's clock stops with the
   machine. An in-database keep-alive is structurally unable to wake a sleeping project.

What *does* work (and is what this project ships): a **scheduled job that lives outside Supabase** and makes
one tiny authenticated read **through the Data API**, so it reaches Postgres and produces a real user query —
daily, not once every seven days, because the check is a rolling 7-day window and one missed run would put
us back near the edge. Nothing in the project pretends this is a guarantee: it is a mitigation, the UI has a
dedicated "service sleeping" screen with a retry, and `docs/DEPLOYMENT.md` says plainly when to pay.

### 2.3 Realtime limits (Free)

| Limit | Free | Note |
|---|---|---|
| Concurrent connections | 200 | per project |
| Messages / second | 100 | exceeding it disconnects clients until throughput drops |
| Channel joins / second | 100 | a synchronized burst is the risk |
| Channels / connection | 100 | clean up subscriptions |
| Presence messages / second | 20 | **we do not use Presence at all** |
| Broadcast payload | 256 KB | we send ~100-byte "room updated" pings |
| Messages / month | 2 M included | ~1 ping per state transition |

Design consequence: **one public Broadcast channel per room**, a single `room_update` event, and a tiny JSON
payload. Every client then re-reads the authoritative room snapshot from the server. No Postgres Changes
(one auth check per subscriber per change), no Presence, no per-player channels.

### 2.4 Scheduled jobs on the free hosts

- **Vercel Hobby**: up to 100 cron jobs per project, but the **minimum interval is once per day** and firing
  precision is within the scheduled UTC hour. More frequent expressions fail the deployment. A daily
  `/api/cron/keepalive` route fits exactly.
- **GitHub Actions**: `schedule` cron has no daily minimum (so a `*/3` day cadence is possible), but scheduled
  workflows are disabled after 60 days without repository activity, and `schedule` on a fork is inactive.
  Shipped as an optional second layer with failure notifications.

## 3. Chosen stack (and why)

| Concern | Choice | Reason |
|---|---|---|
| Framework | Next.js 16 (App Router) + TypeScript | Server routes for trusted game logic; one deployable. |
| Database | Supabase Postgres, plain `pg` from the server | Full control over transactions/locks; the schema is portable to any Postgres host. |
| Auth for players | Opaque per-player session token, SHA-256 hash stored | No sign-up friction for a party game; a stolen DB dump contains no usable tokens. |
| Auth for admin | Supabase Auth (e-mail + password) + `admin_users` allow-list | Supabase owns password hashing; no admin password in code. RLS `is_admin()` for the Data API. |
| Realtime | Supabase Realtime **Broadcast**, sent from the server via `channel.httpSend()` | No server-side WebSocket held open (a subscribed server process is billed as a recipient of every message on the channel). |
| Timer | Server `ends_at` + host-triggered `advance` + server-side phase expiry check | A client timer can never decide an outcome. |
| Payments/Socket.IO/R2 | none | No concrete technical need; Broadcast + HTTP covers 15 players per room easily. |
