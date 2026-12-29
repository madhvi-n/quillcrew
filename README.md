# QuillCrew

[![CI](https://github.com/madhvi-n/quillcrew/actions/workflows/ci.yml/badge.svg)](https://github.com/madhvi-n/quillcrew/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A multi-agent pipeline that writes LinkedIn posts. You give it a topic, a tone and a post type; a
research agent searches the web (Tavily), a writer drafts the post, a validator checks it against the
research, an independent LLM judge scores it on a 5-point rubric, and the run is saved to memory so
future posts don't repeat it. It started as a Python CLI and was rebuilt as a full-stack TypeScript
web app ([`content-studio/`](content-studio/)) where you watch each agent step arrive live in the
browser, then refine, share and post the result.

**Live demo:** [quillcrew.vercel.app](https://quillcrew.vercel.app) (sign in with GitHub; the API runs on a free tier
and can take up to a minute to wake)

![A live run: research has finished with 9 sources and the writer is drafting the post](docs/images/generate-live-run.png)

## Features

- **Live runs.** Pick a topic, tone, post type and prompt version, then watch research, writing,
  validation, judging and memory finish one by one.
- **Research with sources.** Three Tavily searches run in parallel; the research agent pulls out key
  facts, trending angles and hooks for the writer.
- **Validator and independent judge.** The validator checks the post against the research; the judge
  scores hook, authenticity, clarity, engagement and tone match.
- **Versions.** Every post keeps a history: v1 is the generated post, and **Edit** saves your changes as
  a new version.
- **Improve with feedback.** Tell the writer what to change ("shorter, less hype"). The new version is
  validated and judged again, without a new web search.
- **Share for feedback.** A revocable link that anyone can open without signing in, to read the post and
  leave a suggestion. **Use as feedback** turns a suggestion into an Improve request.
- **Open in LinkedIn.** Opens LinkedIn's composer with the chosen version filled in, ready to review and
  post. Posting directly from QuillCrew is planned.
- **Run again.** Starts a failed run again with the same inputs, as a new run.
- **History and Insights.** Search and filter every run; see the success rate, average scores by tone
  and post type, and judge scores per prompt version.
- **Your data stays yours.** Sign in with GitHub or Google; each user sees only their own runs,
  versions, share links and writing memory.

## Architecture

```
browser ──► Next.js (apps/web, :3000) ──► Fastify API (apps/api, :4000) ──► Postgres  (runs + memory)
   ▲                                          │  enqueue                  ▲
   └──────── Server-Sent Events ◄─────────────┤                           │
                                              ▼                           │
                                     Redis / BullMQ ──► Worker (apps/worker): LangGraph pipeline
                                                                ├─ Gemini (OpenAI-compatible API)
                                                                └─ Tavily search
```

Pipeline: **research → write → validate → judge → memory**. If the writer fails, the run stops after
the write step; every other failure falls back and is recorded as a warning on that step.

| Path | What it is |
| --- | --- |
| [`content-studio/`](content-studio/) | The main app: npm-workspaces monorepo with Next.js 16, Fastify (REST + SSE), BullMQ, Postgres/Prisma and a LangGraph.js port of the pipeline. See its [README](content-studio/README.md). |
| [`python-cli/`](python-cli/) | The original prototype: a single-file LangGraph (Python) pipeline you run in a terminal. |
| [`prompts/`](prompts/) | Versioned prompts (`v1`, `v2`) shared by both implementations: agent roles, task templates, the judge rubric and research queries. |
| [`memory/`](memory/) | `posts_history.json` is the CLI's memory of past posts (gitignored; created on first run). `sample_history.json` is a tracked example in the same format. The web app can import either. |

## Screenshots

**Run details:** every step's result, the scores and the finished post.

![Run details for a finished post: all five steps done, validator score 8, judge score 8.4](docs/images/run-details.png)

**History:** every run with its status and scores, with search and filters.

![History page listing runs with status, validator and judge scores](docs/images/history.png)

**Insights:** success rate, average scores by tone and post type, and judge scores per prompt version.

![Insights page with totals, averages and a per-prompt-version table](docs/images/insights.png)

## Quickstart: web app

You need Docker, a [Gemini API key](https://aistudio.google.com/apikey), a
[Tavily API key](https://tavily.com), and a GitHub or Google OAuth app for sign-in (callback URL
`http://localhost:3000/api/auth/callback/github` or `…/callback/google`; steps in the
[web app README](content-studio/README.md#sign-in)).

```bash
cd content-studio
cp .env.example .env          # set GEMINI_API_KEY, TAVILY_API_KEY, AUTH_SECRET and AUTH_GITHUB_* or AUTH_GOOGLE_*
docker compose up --build     # postgres, redis, migrations, api, worker, web
```

Open http://localhost:3000 and sign in. To develop with hot reload instead (Node.js 22.12+):

```bash
cd content-studio
npm install
npm run infra:up              # Postgres + Redis only
npm run db:deploy             # create the tables
npm run db:import-history -- --email you@example.com   # optional: import ../memory/posts_history.json
                              # (fresh clone: cp ../memory/sample_history.json ../memory/posts_history.json first)
npm run dev                   # api :4000, worker, web :3000
```

## Quickstart: Python CLI

```bash
python3 -m venv venv && source venv/bin/activate
pip install -r python-cli/requirements.txt
cp python-cli/.env.example python-cli/.env    # set GEMINI_API_KEY and TAVILY_API_KEY
python python-cli/linkedin_generator.py       # asks for a topic, tone and post type
```

The CLI reads `prompts/` and `memory/` from the repo root and appends each finished post to
`memory/posts_history.json` (gitignored, created on first run; copy `memory/sample_history.json` to it to start with example posts). Tests: `pip install -r python-cli/requirements-dev.txt`, then
`cd python-cli && pytest`.

## Comparing prompt versions

Each run records the prompt version it used. To compare versions on the same fixed set of 10 topics:

```bash
cd content-studio
npm run eval -- --version v1 --dry-run                      # list the topics without queuing anything
npm run eval -- --version v1 --email you@example.com        # runs belong to the user you sign in as
npm run eval -- --version v2 --email you@example.com
```

The Insights page then shows judge scores per version, per criterion, and the change against the
baseline. Both versions use the same judge prompt so their scores are comparable. Each eval run makes
real Gemini and Tavily calls.

## Design decisions

- **Testable pipeline.** The LLM clients, search and memory are injected, so the graph is tested with
  fakes ([`graph.test.ts`](content-studio/packages/pipeline/src/__tests__/graph.test.ts)); the API
  routes are tested the same way with `app.inject()`.
- **Idempotent enqueue.** The BullMQ `jobId` is the generation's row id, so a retried request can't
  queue the same run twice.
- **No lost progress events.** The SSE stream subscribes to Redis before reading the saved steps from
  Postgres, and the worker saves each step before announcing it, so a client that connects mid-run
  sees every step.
- **Failures are visible, not silent.** Research errors and every other fallback are stored as
  per-step warnings and shown in the UI.
- **Searches fail independently.** The three Tavily searches run in parallel; one failing doesn't
  discard the others.
- **An independent judge.** The judge can use its own model, endpoint and key (`JUDGE_MODEL`,
  `JUDGE_BASE_URL`, `JUDGE_API_KEY`) in both implementations.
- **Prompts are config.** Prompts live in versioned files outside the code, so a new version is a new
  folder, and it appears in the UI and the eval script automatically.
- **Sign-in and per-user isolation.** Auth.js (GitHub/Google) in the web app; the API accepts only a
  short-lived JWT the web app mints for the signed-in user, and scopes every query to that user, so
  each person sees only their own runs, insights and memory (another user's run is a 404). An optional
  email allowlist keeps a public demo from spending your credits.
- **Hardening.** Per-user rate limiting, helmet and CORS on the API; API keys stay in the worker.

Differences between the CLI and the web app (numeric scores, measured word count, memory relevance
filtering) are listed in the [web app README](content-studio/README.md#differences-from-the-python-cli).

## Checks

CI runs on every push and pull request: `npm run check` in `content-studio/` (format, lint,
typecheck, tests) and `ruff` plus `pytest` in `python-cli/`.

## Deploy

To release, merge a pull request that bumps `content-studio/package.json` `version`:

```bash
npm version 0.2.0 --no-git-tag-version --prefix content-studio   # then open a PR and merge it
```

When the bump lands on `main`, [`release.yml`](.github/workflows/release.yml) tags the merge commit
`vX.Y.Z` and deploys it, backend first, then frontend. Running **Release** by hand from the Actions
tab deploys the current version again. Pushing a `vX.Y.Z` tag yourself still works too.

| Workflow | What it does |
| --- | --- |
| [`release.yml`](.github/workflows/release.yml) | On a version bump on `main`: creates the `vX.Y.Z` tag if it is new, then calls the two deploy workflows in order. |
| [`deploy-backend.yml`](.github/workflows/deploy-backend.yml) | Runs CI, builds one backend image (API + worker + prompts, [`backend.Dockerfile`](content-studio/deploy/backend.Dockerfile)), pushes `ghcr.io/madhvi-n/quillcrew-backend:<tag>`, deploys that image to **Render** and waits until it is live. |
| [`deploy-frontend.yml`](.github/workflows/deploy-frontend.yml) | Runs after the backend is live; builds `content-studio/apps/web` with the Vercel CLI and deploys it to **Vercel** production, labelled with the tag. |

The API and worker share one container because Render's free tier has no background workers;
migrations run when it starts. [`render.yaml`](render.yaml) is a Render Blueprint that creates the
service, a Postgres database and a Key Value (Redis) instance.

**One-time setup**

1. **Render:** add a registry credential named `ghcr` (GitHub username + a token with `read:packages`),
   push the first tag so the image exists, then create the service, Postgres and Key Value
   ([`render.yaml`](render.yaml) describes them; create them from it as a Blueprint or by hand). Set the
   secrets (`GEMINI_API_KEY`, `TAVILY_API_KEY`, `AUTH_SECRET`, `CORS_ORIGINS` = the Vercel URL).
2. **Vercel:** create a project with root directory `content-studio/apps/web` and turn off Git
   deployments (the workflow deploys). Set `AUTH_SECRET` (same value as Render), `AUTH_URL` (the Vercel
   URL), `AUTH_GITHUB_ID`/`AUTH_GITHUB_SECRET` from a GitHub OAuth app whose callback is
   `<vercel url>/api/auth/callback/github`, `PUBLIC_API_URL` and `API_INTERNAL_URL` (both the Render
   URL), plus the web settings from `content-studio/.env.example`.
3. **GitHub → Settings → Secrets and variables → Actions:**
   - secrets `RENDER_API_KEY` (with Deploys permission), `VERCEL_TOKEN`, `VERCEL_ORG_ID`,
     `VERCEL_PROJECT_ID`
   - variables `RENDER_SERVICE_ID`, `BACKEND_URL`, `FRONTEND_URL`

Free-tier notes: the Render service sleeps after 15 minutes idle, and the first request after that
takes about a minute. An external pinger ([cron-job.org](https://cron-job.org)) calls `/health` every
10 minutes to prevent that. [`keep-awake.yml`](.github/workflows/keep-awake.yml) does the same from
GitHub Actions as a backup, but GitHub runs schedules on a best-effort basis. If the API is asleep
anyway, the web app shows a "waking up" banner and loads the page once it answers.
Render deletes free Postgres databases after 30 days unless upgraded.

## License

[MIT](LICENSE)
