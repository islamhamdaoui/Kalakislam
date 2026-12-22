# Deploying Tahaddi

Two facts decide everything below:

1. **This is a Next.js app with a server.** It is not a static site. Every game action goes
   through `/api/...` route handlers that talk to Postgres with the database owner
   credentials. Those credentials must never reach a browser, so the server half has to run
   on something that can hold a secret.
2. **The database is already hosted** (Supabase, `aextzjsdgtcygkmdkahu`). Deploying the app
   does not touch it — the same project is used by your laptop and by the deployed site.

## GitHub Pages: not possible

GitHub Pages only serves static files (HTML/CSS/JS). No Node process, no secrets, no
`/api/*` routes, no way to reach Postgres safely. Tahaddi's server routes are the game
engine's only door — shipping them to a browser would mean shipping the Supabase secret key
and letting anyone rewrite scores.

If you ever wanted a static build, the whole game would have to be rebuilt as client code
talking to Supabase directly through RLS policies. That is a different architecture, not a
deploy setting. **Use Vercel instead — it is free for this and takes about ten minutes.**

## Vercel: what you do (one time)

You do not need me for this. You need a Vercel account and this repository on GitHub.

### 1. Push the project to GitHub

From the project folder, once, in a terminal:

```bash
git init
git add .
git commit -m "Tahaddi"
git branch -M main
git remote add origin https://github.com/<your-username>/tahaddi.git
git push -u origin main
```

`.gitignore` already keeps `.env.local`, `node_modules` and `.next` out of the repo. **Check
before pushing**: `git status` must not list `.env.local`. If it does, stop and remove it
from the index (`git rm --cached .env.local`).

### 2. Import the repo on Vercel

<https://vercel.com/new> → pick the repository → **Framework preset: Next.js** (detected).
Leave Build Command, Output Directory and Install Command at their defaults.

### 3. Add the environment variables

Project → **Settings → Environment Variables**. Add these (names must match exactly):

| Name | Value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | the **port 6543** pooler string | Supabase dashboard → Connect → Transaction pooler. Same as your `.env.local` value with `:5432/` changed to `:6543/`. Keep `?sslmode=require&uselibpqcompat=true`. |
| `DATABASE_POOL_MAX` | `3` | Serverless: many small processes. Do not set 8 here. |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://aextzjsdgtcygkmdkahu.supabase.co` | Browser-visible, safe. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` | Browser-visible, safe. |
| `SUPABASE_SERVICE_KEY` | `sb_secret_…` | Server-only. Needed for Realtime broadcast. |
| `CRON_SECRET` | any long random string | Protects `/api/cron/keepalive`. Generate with `openssl rand -hex 24`. |
| `APP_URL` | `https://<your-project>.vercel.app` | Used by the keepalive workflow. |

`ADMIN_LOCAL_PASSWORD` is optional — set it only if you want the `/admin` area in
production. If you have no admin user yet you can leave it out and the game is unaffected.

**Why 6543, not 5432?** Port 5432 is a *session* pooler: one database session per client,
held for the life of the connection. A serverless function creates and destroys connections
constantly and would exhaust the project's session limit. Port 6543 is the *transaction*
pooler: connections are shared between requests, which is exactly the serverless model.
The app is compatible with it (verified: plain queries, transactions and the SQL functions
all work through 6543).

### 4. Deploy

Press **Deploy**. The first build takes a few minutes. When it finishes, open the URL and
play a round.

### 5. Keep the free database awake (optional but recommended)

A Supabase Free project pauses after 7 days with no activity. The repository already has a
GitHub Actions workflow that calls `https://<your-app>/api/cron/keepalive` once a day; the
endpoint does nothing unless there has been no real traffic for 3 days, then performs one
tiny query.

To enable it: GitHub repo → **Settings → Secrets and variables → Actions → New repository
secret** → name `CRON_SECRET`, value = the same string you put in Vercel.

That's it. Nothing else is scheduled in the app.

## After changing the database

Migrations live in `supabase/migrations/` and are applied by a script, not by Vercel:

```bash
npm run db:migrate      # uses DATABASE_URL from .env.local
npm run db:status       # shows what is applied
```

## What the deployment does NOT need

- No Docker, no VPS, no custom server, no Nginx.
- No Supabase CLI login, no `supabase start`, no local Postgres in production.
- No build-time database access: `next build` never connects to the database, so a paused
  Supabase project cannot break a deploy.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Deploy succeeds, every action says «حدث خطأ غير متوقع» | `DATABASE_URL` wrong or missing | Check the value in Vercel, must include `:6543/` and the password URL-encoded (`%40` for `@`). |
| «تعذر الاتصال بالخدمة» repeatedly | Supabase project paused | Open the Supabase dashboard; it resumes in a minute. Then enable the keepalive step. |
| Realtime updates feel slow (2–3 s) | Realtime not configured | `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_KEY` must both be set on Vercel. The game falls back to polling and still works. |
| Build fails with a type error | Types are checked in the build | It was already checked locally with `npx tsc --noEmit`. |
