#!/bin/sh
# Copy the /account front end into the Worker's static assets folder.
set -e
cd "$(dirname "$0")/.."
cp account.html cloudflare/public/account.html
cp css/account.css cloudflare/public/css/account.css
mkdir -p cloudflare/public/js/vendor
cp js/account.js js/account-charts.js js/account-pdf.js cloudflare/public/js/
cp js/vendor/jspdf.umd.min.js cloudflare/public/js/vendor/
cp assets/logo-mark.png assets/favicon-32x32.png cloudflare/public/assets/
