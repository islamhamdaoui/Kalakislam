# Tahaddi — تحَدّي

An Arabic-first multiplayer party game: everyone writes a plausible lie, votes for the real
answer, and scores for spotting the truth or fooling the room.

Next.js (App Router) + TypeScript + Postgres (Supabase) via `pg`. No other services.

## Run it locally

```bash
cp .env.example .env.local     # fill in DATABASE_URL, SUPABASE_* and ADMIN_LOCAL_PASSWORD
npm install
npm run db:migrate             # apply supabase/migrations/*
npm run db:seed                # categories + questions (first time only)
npm run dev                    # http://localhost:3000
```

## Tests

```bash
npm run typecheck              # tsc --noEmit
npm test                       # unit + database + API tests (needs a test database)
```

## Deploy

See **[docs/DEPLOY.md](docs/DEPLOY.md)** for the Vercel walkthrough (env vars, the port-6543
pooler, the keepalive cron) and why GitHub Pages cannot host this app.

## Database changes

Migrations are plain SQL in `supabase/migrations/`, applied with `npm run db:migrate`.
`npm run db:status` shows what is applied. Never edit a migration that has been applied to
the live database — add a new one.
