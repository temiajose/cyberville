# /account on Cloudflare
```
./cloudflare/sync-assets.sh
npx wrangler deploy
printf '%s' 'YOURPIN' | shasum -a 256      # paste the hex when asked:
npx wrangler secret put ACCOUNT_PIN_HASH
npx wrangler secret put ACCOUNT_SESSION_SECRET   # any long random string
```
Data is stored in a SQLite-backed Durable Object (no Redis needed); every write keeps the last 30 backups.
