# Relic Rush 3D admin API

This is a separate Node.js service. Start.ng hosts the game as static files, so deploy this API to a backend host and connect it to PostgreSQL.

## Required environment

- `DATABASE_URL`: PostgreSQL connection string.
- `GAME_ORIGIN`: allowed frontend origin(s), comma-separated, e.g. `https://relic-rush-3d.start.ng`.
- `ADMIN_PASSWORD_HASH`: scrypt password hash. Generate one with:
  ```sh
  node -e "const c=require('node:crypto');const s=c.randomBytes(16);console.log('scrypt$'+s.toString('hex')+'$'+c.scryptSync(process.argv[1],s,64).toString('hex'))" 'YOUR_LONG_UNIQUE_PASSWORD'
  ```
  Set the resulting string as the environment variable. Do not put the plaintext password or hash in the frontend or Git.
- `ADMIN_SESSION_SECRET`: at least 32 random characters, used to sign eight-hour HttpOnly admin sessions.
- `STARTNG_OWNER_TOKEN`: the game owner's Start.ng sign-in token. This is required only on the backend because Start.ng requires the owner's sign-in for score deletion. Never put it in frontend JavaScript, a public config file, or the repository.
- `STARTNG_GAME_SLUG`: optional; defaults to `relic-rush-3d`.
- `PORT`: optional; defaults to `3000`.
- `PGSSLMODE=disable`: only for a local PostgreSQL database without TLS.

Install with `npm install`, apply `schema.sql` to PostgreSQL, configure the environment, then run `npm start`.

## Admin endpoints

All endpoints except `/health` and login require the signed HttpOnly admin cookie. Mutating requests also require an allowed Origin.

- `POST /api/admin/login`: JSON `{ "password": "..." }`; establishes an eight-hour admin session.
- `POST /api/admin/logout`: clears the admin session.
- `GET /api/admin/session`: checks the session.
- `GET /api/admin/leaderboard`: reads the current Start.ng top 50.
- `POST /api/admin/leaderboard/reset`: archives the visible board, then deletes scores through Start.ng's owner-only API, re-reading the board until empty.
- `GET /api/admin/leaderboard/archive`: lists recent archive metadata.

## Reset behavior and limits

The reset does not alter browser storage. It uses Start.ng's documented `DELETE /games/{game}/scores/{player_id}` endpoint, which requires the game owner's Start.ng sign-in. The server-side `STARTNG_OWNER_TOKEN` must therefore be an owner-authorized sign-in token, not a game session token. The public leaderboard endpoint returns at most 50 entries; the reset repeatedly reads and removes batches until no entries remain. It archives the first visible board before deleting anything and records completion or failure status.

The reset is destructive on Start.ng. The admin password protects this service, while the owner token independently authorizes deletion at Start.ng. Keep both secrets only in the backend host's secret manager. Login is rate-limited per API process and the cookie is Secure, HttpOnly, and SameSite=None; the API must be served over HTTPS.
