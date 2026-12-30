# Build Guide — ZhiYouXue Desktop Client and Admin Website

## Requirements
- Node.js ≥ 16
- `npm install` completed
- Electron 22 (supports Windows 7, 8.1, 10, 11)

## Build Commands

### Build the student client

```text
npm run build:all
```

The build creates one Windows application:

- `dist/client/` — **智优学学习答疑**, containing only the Q&A and learning systems. The client uses one desktop window with browser-style tabs: 答疑系统 and 学习系统.

The admin system is a website, not an Electron application. It is not included in the client installer or portable EXE.

### Student client NSIS installer

```
npm run build:installer
```
Produces a client installer in `dist/client/`.

Supports:
- ✅ Windows 7 SP1 (x86 and x64)
- ✅ Windows 10 (x86 and x64)
- ✅ Windows 11 (x64)

### Student client portable EXE (no install required)
```
npm run build:portable
```

The portable client package is also available under `dist/client-tab/` as `ZhiYouXue-Learning-Keypad-1.0.0.exe`. The unpacked fallback is `win-unpacked/智优学学习答疑.exe` together with its `resources/` folder. The Q&A and learning systems, including the consultation panel and links opened with `target="_blank"`, stay inside the same browser-style host window; they do not create ordinary child windows.

### Admin website

```text
npm run admin:web
```

Then open `http://127.0.0.1:3001/` in a browser. `/admin` redirects to the same admin website.

For development, run the client and admin website independently:

```text
npm start          # student client, learning + Q&A
npm run admin:web   # admin website
```

The client API uses port `3000`; the admin website uses port `3001`. Both
connect to the same PostgreSQL database and share the tracking policy at the
Windows application-data path `ZhiYouXue/config.json`. Set `ZYX_ADMIN_PORT` or
`PORT` to change the admin website port, and set `DATABASE_URL` for PostgreSQL.

## Output
The client build goes to `dist/client/`. The admin website is started by
`node admin-web.js` and can be hosted behind a normal web server or reverse
proxy; it has no EXE build output.

## Notes
- Electron 22 is the **last version** with official Windows 7 support.
- The NSIS installer creates Start Menu + Desktop shortcuts automatically.
- Users can choose install directory during setup.
- An uninstaller is included (Add/Remove Programs).
