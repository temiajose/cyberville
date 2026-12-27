#!/bin/sh
# Copy the /account front end into the Worker's static assets folder.
set -e
cd "$(dirname "$0")/.."
cp account.html cloudflare/public/account.html
cp css/account.css cloudflare/public/css/account.css
cp js/account.js cloudflare/public/js/account.js
cp assets/logo-mark.png assets/favicon-32x32.png cloudflare/public/assets/
