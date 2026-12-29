# Content Studio

A web front end for the LinkedIn multi-agent pipeline (`../python-cli/linkedin_generator.py`), with the
pipeline ported to TypeScript. You queue a topic, a worker runs research → write → validate →
judge → memory, and the browser watches each step arrive live.

```
browser ──► Next.js (apps/web, :3000) ──► Fastify API (apps/api, :4000) ──► Postgres  (runs + memory)
   ▲                                          │  enqueue                  ▲
   └──────── Server-Sent Events ◄─────────────┤                           │
                                              ▼                           │
                                     Redis / BullMQ ──► Worker (apps/worker): LangGraph pipeline
                                                                ├─ Gemini (OpenAI-compatible API)
                                                                └─ Tavily search
```

| Package             | What it holds                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`   | Catalog (tones, post types, steps), DTOs, error codes, request schemas, env helpers                                                                                                            |
| `packages/db`       | Prisma schema, migrations, repository, CLI history importer                                                                                                                                    |
| `packages/pipeline` | The LangGraph port: prompt loading, LLM client, Tavily, memory formatting, graph                                                                                                               |
| `apps/api`          | REST + SSE: `/v1/catalog`, `/v1/generations` (plus `/versions`, `/shares`, `/suggestions`), `/v1/generations/:id/events`, `/v1/insights`, `/v1/prompts`, public `/v1/shared/:token`, `/health` |
| `apps/worker`       | BullMQ worker that runs the pipeline and records every step                                                                                                                                    |
| `apps/web`          | Next.js 16 App Router UI: sign-in (Auth.js), Generate, History, Insights, Prompts (next-intl, English)                                                                                         |

Prompts are read from `../prompts/<version>/` — the same files the Python CLI uses — plus
`pipeline.yaml`, which holds the research queries and memory wording the Python code hard-codes.

## Run it locally

Requirements: Node.js 22.12+ and Docker Desktop.

```bash
cd content-studio
cp .env.example .env              # then set GEMINI_API_KEY, TAVILY_API_KEY, AUTH_SECRET and an OAuth app (below)
npm install                       # also generates the Prisma client
npm run infra:up                  # Postgres + Redis in Docker
npm run db:deploy                 # create the tables
npm run db:import-history -- --email you@example.com   # optional: import ../memory/posts_history.json
npm run dev                       # api :4000, worker, web :3000
```

Open http://localhost:3000 and sign in.

If a port is taken (for example another Postgres on 5432), change `POSTGRES_PORT` and the port in
`DATABASE_URL` in `.env`. Every port, limit, model and timeout is configured there.

### Run everything in Docker

Only Docker is needed (no local Node.js). The same `.env` is used; compose rewrites the hosts for its
own network, so you don't edit anything.

```bash
cd content-studio
cp .env.example .env                          # then set the API keys, AUTH_SECRET and an OAuth app (see Sign-in)
docker compose up --build                     # postgres, redis, migrate, api, worker, web
```

Open http://localhost:3000 (API on http://localhost:4000). A one-shot `migrate` service runs
`prisma migrate deploy` before the api and worker start. `../prompts` is mounted read-only, so prompt
edits apply on restart without a rebuild. `npm run infra:up` starts only Postgres and Redis. Stop `npm run dev` first: both use ports 3000
and 4000. Stop with `docker compose down` (add `-v` to delete the database).

## Sign-in

Every page and every API route except `/health` and share links (`/s/<token>`, `/v1/shared/*`) needs a signed-in user, and each user sees only their
own runs, insights and writing memory. Sign-in uses [Auth.js](https://authjs.dev) with GitHub and/or
Google; a provider is offered when both its variables are set, and at least one is required.

1. Set `AUTH_SECRET` in `.env` (at least 32 characters): `npx auth secret` or `openssl rand -base64 32`.
   The web app and the API both read it.
2. Create an OAuth app and put its client id and secret in `.env`:
   - **GitHub:** Settings → Developer settings → OAuth Apps → New OAuth App. Homepage URL
     `http://localhost:3000`, callback URL `http://localhost:3000/api/auth/callback/github`. Set
     `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`.
   - **Google:** Google Cloud console → APIs & Services → Credentials → OAuth client ID (Web
     application), redirect URI `http://localhost:3000/api/auth/callback/google`. Set `AUTH_GOOGLE_ID`
     and `AUTH_GOOGLE_SECRET`.
3. Optional: `AUTH_ALLOWED_EMAILS=you@example.com,friend@example.com` lets only those emails sign in
   (useful for a public demo, since every run spends your Gemini and Tavily credits).
4. Restart `npm run dev` (or `docker compose up`), sign in, then claim the runs that existed before
   sign-in was added: the migration gave them to a placeholder user, `legacy@localhost`.

   ```bash
   npm run db:assign-owner -- --email you@example.com    # the email you sign in with
   ```

For another host, set `AUTH_URL` to the web app's public URL and register the matching callback URLs.

How it fits together:

- **Web:** Auth.js keeps the session in an encrypted cookie (JWT strategy, no session tables). `proxy.ts`
  runs Auth.js before next-intl and redirects signed-out visitors to `/sign-in?callbackUrl=…`.
- **API:** the web app mints a short-lived HS256 JWT (`sub` = lower-cased email, signed with
  `AUTH_SECRET`, 10 minutes by default: `API_TOKEN_TTL_SECONDS`) and sends it as
  `Authorization: Bearer`. Server components mint it per request; the browser gets one from
  `/api/session-token` and caches it until shortly before it expires. The API verifies it on every
  `/v1` route (the catalog too, since only the signed-in UI reads it), creates the `users` row the
  first time it sees an email, and answers `401 UNAUTHENTICATED` otherwise. Another user's run is a
  `404`, not a `403`, and the create rate limit is per user.
- **Live updates:** `EventSource` can't send headers, so `/v1/generations/:id/events`, and only that
  route, also accepts the token as `?access_token=`. It is short-lived, and the API redacts it from
  its request logs. If the API refuses a reconnect (for example, the token expired), the browser
  fetches a new token and reconnects once.
- **Worker:** trusts the queue; it reads the run's owner from Postgres, so memory only draws on that
  user's past posts.

## Post versions and share links

On a successful run's details page (History → a run):

- **Versions.** Version 1 is the run's own post (the worker creates it when the run succeeds; a
  migration backfilled it for older runs). **Edit** saves your text as a new version; **Improve with
  feedback** queues an `improve-version` job: the writer revises the version with
  `prompts/<version>/revision_task.md`, then the validator and judge score it (no search, no memory
  writes). The `generations` row keeps the original run, so history, insights and memory are unchanged.
- **Open in LinkedIn** opens LinkedIn's composer with the text filled in (disabled over LinkedIn's
  3,000-character limit); you review and post it yourself. Nothing calls a LinkedIn API.
- **Share for feedback** creates a link, `/s/<token>`, that anyone can open without signing in. It
  shows the topic, tone, post type and latest version, and takes suggestions (name optional; 5 a
  minute per IP). Only a SHA-256 of the token is stored, so the URL is shown once; creating a new link
  revokes the old one. Suggestions appear on the run's page, where **Use as feedback** prefills Improve.

| Route                                                  | Auth   | Does                                       |
| ------------------------------------------------------ | ------ | ------------------------------------------ |
| `GET /v1/generations/:id/versions`                     | owner  | Versions, newest first                     |
| `POST /v1/generations/:id/versions`                    | owner  | `{content, basedOnVersionId?}`: an edit    |
| `POST /v1/generations/:id/versions/:versionId/improve` | owner  | `{feedback}`: queues an improvement (202)  |
| `POST /v1/generations/:id/shares`                      | owner  | New link; returns the token once           |
| `GET /v1/generations/:id/shares`                       | owner  | Links (without tokens)                     |
| `DELETE /v1/generations/:id/shares/:shareId`           | owner  | Revokes a link                             |
| `GET /v1/generations/:id/suggestions`                  | owner  | Suggestions, newest first                  |
| `PATCH /v1/generations/:id/suggestions/:suggestionId`  | owner  | `{resolved}`                               |
| `GET /v1/shared/:token`                                | public | The latest version, topic, tone, post type |
| `POST /v1/shared/:token/suggestions`                   | public | `{authorName?, body}`                      |

## Everyday commands

| Command                                      | Does                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                | All three apps with reload                                                                                                                                                                                                                                                                                                  |
| `npm run check`                              | Format check, lint, typecheck, tests                                                                                                                                                                                                                                                                                        |
| `npm test`                                   | Unit tests (Node's built-in runner)                                                                                                                                                                                                                                                                                         |
| `npm run db:assign-owner -- --email <you>`   | Move every run owned by the placeholder `legacy@localhost` (runs from before sign-in) to that user                                                                                                                                                                                                                          |
| `npm run db:migrate -- --name <change>`      | New migration after editing `schema.prisma`                                                                                                                                                                                                                                                                                 |
| `npm run db:studio`                          | Browse the database                                                                                                                                                                                                                                                                                                         |
| `npm run eval -- --version v2 --email <you>` | Queue the 10 fixed topics in `apps/worker/scripts/eval-topics.json` with that prompt version, owned by that user (tagged `EVAL`; needs the worker running; costs real Gemini/Tavily calls). Insights compares judge scores per version. `--dry-run` lists them without queuing (no email needed), `--wait` prints a summary |
| `npm run build && npm run start`             | Production build and start                                                                                                                                                                                                                                                                                                  |
| `npm run infra:down`                         | Stop Postgres and Redis (data is kept in Docker volumes)                                                                                                                                                                                                                                                                    |

## Differences from the Python CLI

- Scores are stored as numbers (`"9/10"` becomes `9`), so sorting and charts work.
- Research errors and every other fallback are recorded as warnings and shown in the UI.
- The three Tavily searches run in parallel, and a failed search no longer discards the others.
- Memory ignores past posts that share no words with the topic (`MEMORY_MIN_OVERLAP=1`; set `0` for the old behaviour).
- The judge can use its own model and endpoint (`JUDGE_MODEL`, `JUDGE_BASE_URL`, `JUDGE_API_KEY`).
- Word count is measured, not taken from the model.
- There are users: each person signs in and gets their own history, insights and memory.
