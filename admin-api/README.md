# Relic Rush 3D admin API

This is a separate Node.js service. Start.ng hosts the game as static files, so deploy this API to a backend host and connect it to PostgreSQL.

## Required environment

- `DATABASE_URL`: PostgreSQL connection string.
- `GAME_ORIGIN`: allowed frontend origin(s), comma-separated, e.g. `https://relic-rush-3d.start.ng`.
- `ADMIN_PASSWORD_HASH`: scrypt password hash. Generate one with:
  ```sh
  node -e "const c=require('node:crypto');const s=c.randomBytes(16);console.log('scrypt$'+s.toString('hex')+'$'+c.scryptSync(process.argv[1],s,64).toString('hex'))" 'YOUR_LONG_UNIQUE_PASSWORD'
  ```
  Set the resulting string as an environment variable. Never put the plaintext password or hash in frontend code or Git.
- `ADMIN_SESSION_SECRET`: at least 32 random characters, used to sign eight-hour HttpOnly admin sessions.
- `STARTNG_OWNER_TOKEN`: the game owner's Start.ng sign-in token. Start.ng requires the owner's sign-in for score deletion. This must be owner-authorized, not an ordinary game session token. Keep it only in the backend secret manager.
- `STARTNG_GAME_SLUG`: optional; defaults to `relic-rush-3d`.
- `PORT`: optional; defaults to `3000`.
- `PGSSLMODE=disable`: only for a local PostgreSQL database without TLS.

Install with `npm install`, apply `schema.sql` to PostgreSQL, configure the environment, then run `npm start`.

## Admin endpoints

- `POST /api/admin/login`: JSON `{ "password": "..." }`; establishes an eight-hour signed HttpOnly session.
- `POST /api/admin/logout`: clears the session.
- `GET /api/admin/session`: checks the session.
- `GET /api/admin/leaderboard`: reads the current Start.ng top 50.
- `POST /api/admin/leaderboard/reset`: archives each visible batch and deletes its scores through Start.ng's owner-only API, re-reading the board until empty.
- `GET /api/admin/leaderboard/archive`: lists archive metadata.

## Reset behavior and limits

The reset uses Start.ng's documented `DELETE /games/{game}/scores/{player_id}` endpoint, which requires the game owner's Start.ng sign-in. The server-side owner token is never sent to the browser. Start.ng's public leaderboard endpoint returns at most 50 entries; the reset repeatedly archives and removes batches until no entries remain. If Start.ng rejects a deletion or a request fails, the archive is retained and marked failed so the operation can be investigated.

The admin password protects this service, while the owner token independently authorizes deletion at Start.ng. Login attempts are rate-limited per API process. Cookies are Secure, HttpOnly, and SameSite=None, so serve the API over HTTPS. Mutating requests are restricted to configured browser origins.
