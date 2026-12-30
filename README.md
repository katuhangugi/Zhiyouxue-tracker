# ZhiYouXue Tracker

ZhiYouXue Tracker is a learning activity platform built around an Electron
desktop client, a local Express API, and a browser-based administration site.
It captures learning events from the ZhiYouXue learning and Q&A systems,
normalizes them for analysis, and stores them in PostgreSQL.

## Features

- Single-window Electron client with learning and Q&A browser tabs.
- Side-panel question answering, screenshot capture, and fullscreen notices.
- Event collection for assessments, tasks, videos, products, wrong-book sync,
  logins, and student interactions.
- Express API with PostgreSQL persistence and automatic schema migrations.
- Admin dashboard for progress, event details, configuration, and notifications.
- Electron Builder targets for an installer and a portable Windows client.

## Architecture

```text
Electron client ???
                  ???> Express tracker API ??> PostgreSQL
Admin website ?????              ?
                                 ???> optional forwarding service
```

The client API listens on port `3000` by default. The admin website listens on
port `3001` by default.

## Requirements

- Node.js 16 or newer
- npm
- PostgreSQL 16 or newer, or Docker Desktop with Docker Compose
- Windows is required to run the Electron desktop client and create Windows
  installers

## Quick start

Install the dependencies:

```powershell
npm install
```

Start PostgreSQL with Docker Compose:

```powershell
docker compose up -d db
```

Set the database connection for the current PowerShell session. Use the
username, password, and database configured for your PostgreSQL instance:

```powershell
$env:DATABASE_URL = "postgresql://tracker_user:<password>@127.0.0.1:5432/zhiyouxue"
$env:PGSSL = "false"
```

Start the tracker API in one terminal:

```powershell
npm run server
```

Start the Electron client in another terminal:

```powershell
npm start
```

To start the administration site, run:

```powershell
npm run admin:web
```

Then open [http://127.0.0.1:3001/](http://127.0.0.1:3001/).

The API applies `server/schema.sql` and required migrations automatically when
it starts. See [POSTGRES.md](POSTGRES.md) for database-user setup and hosted
PostgreSQL options.

## Docker deployment

The Compose file starts both PostgreSQL and the tracker API:

```powershell
docker compose up -d --build
docker compose logs -f server
```

Before using Compose outside a local development machine, replace the example
database password in `docker-compose.yml` with a secret managed by your
deployment environment.

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm start` | Start the Electron client |
| `npm run server` | Start the tracker API on port 3000 |
| `npm run admin:web` | Start the admin site on port 3001 |
| `npm test` | Run the Node test suite |
| `npm run build:client` | Build the Windows client |
| `npm run build:installer` | Build the NSIS installer |
| `npm run build:portable` | Build the portable Windows executable |

Build output is written to `dist/client/`. More packaging details are in
[BUILD.md](BUILD.md).

## Configuration

The server accepts `DATABASE_URL` or the standard PostgreSQL variables
(`PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD`). Optional
connection settings include `PGSSL`, `PGPOOL_MAX`, and
`PG_CONNECTION_TIMEOUT_MS`.

The client and server use `server/default-config.json` as the initial tracking
policy. Runtime configuration is stored in the ZhiYouXue application-data
directory. `ZYX_CONFIG_PATH`, `ZYX_CLIENT_PORT`, `ZYX_ADMIN_PORT`, and `PORT`
can be used to override the default paths and ports.

Do not commit `.env` files, production credentials, database dumps, or build
artifacts. The repository `.gitignore` excludes these local files.

## Project layout

```text
main.js                 Electron client entry point
preload.js              Electron renderer bridge
src/                    Client tracking and panel modules
server/server.js        Express API server
server/db.js            PostgreSQL connection and migrations
server/schema.sql       Database schema
server/public/          Admin website assets
tests/                  Node test suite
BUILD.md                Windows packaging guide
POSTGRES.md             PostgreSQL setup guide
```

## License

This project is released under the MIT License. See [LICENSE](LICENSE).
