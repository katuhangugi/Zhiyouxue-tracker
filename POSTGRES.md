# PostgreSQL setup

The tracker now stores events in PostgreSQL. The server reads its connection
from `DATABASE_URL`, or from the standard `PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, and `PGPASSWORD` variables.

Example PowerShell setup:

```powershell
$env:DATABASE_URL = "postgresql://tracker_user:change-me@127.0.0.1:5432/zhiyouxue"
$env:PGSSL = "false"
& "C:\Program Files\nodejs\npm.cmd" run server
```

Create the database and user once as a PostgreSQL administrator:

```sql
CREATE USER tracker_user WITH PASSWORD 'change-me';
CREATE DATABASE zhiyouxue OWNER tracker_user;
```

On startup, `server/db.js` applies `server/schema.sql` automatically. The
schema uses `JSONB` for captured event payloads and creates indexes for the
dashboard queries. No SQLite file is read or written by the server.

The old `server/data.db` files are left untouched as a rollback copy; they are
not imported automatically. Export any historical records separately before
deleting those files.

For a hosted PostgreSQL service, set `DATABASE_URL` to its private connection
string and set `PGSSL=true` when the provider requires TLS.
