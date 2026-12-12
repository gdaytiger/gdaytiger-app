#!/bin/bash
set -e

# Clean up any stale git locks
rm -f .git/index.lock .git/HEAD.lock .git/MERGE_HEAD.lock .git/config.lock .git/packed-refs.lock

CURRENT=$(git branch --show-current)

echo "→ Pushing $CURRENT..."
git push

echo "→ Merging into main..."
git checkout main
git merge "$CURRENT" --no-edit
git push

echo "→ Back to $CURRENT..."
git checkout "$CURRENT"

# ── Apps Script (clasp) ───────────────────────────────────────────────────────
# Pushes apps-script/ to the bound Google Apps Script project so .gs changes go
# live alongside the Vercel deploy. One-time setup (see README "Deploying"):
#   npm i -g @google/clasp && clasp login           # token saved to ~/.clasprc.json
#   then create apps-script/.clasp.json with your scriptId.
# `clasp login` is global, so this works from ANY terminal/window on this Mac.
# clasp only compares the files that exist locally, so a push whose only change is a
# DELETED file reports "already up to date" and the old file stays live (found Dec 2026).
# When that happens, compare against the live project; if it still has a file we've
# deleted, nudge one local file for a moment so clasp pushes — a push replaces every
# file, which removes the stale ones — then put the file back and push again.
# Run from inside the project folder; sets OUT like a plain `clasp push -f`.
clasp_push_() {
  OUT=$(clasp push -f 2>&1) || true     # don't let set -e swallow the error text
  if echo "$OUT" | grep -qE "invalid_grant|invalid_rapt"; then
    echo "✗ Google login for clasp has expired — run: npx clasp login   (then ./deploy.sh again)"
    echo "  Vercel has already deployed; only the Apps Script push is missing."
    exit 1
  fi
  echo "$OUT" | grep -qi "already up to date" || return 0
  local tmp sid extra first
  tmp=$(mktemp -d)
  sid=$(node -e 'console.log(require(process.argv[1]).scriptId)' "$PWD/.clasp.json")
  ( cd "$tmp" && clasp clone "$sid" >/dev/null 2>&1 ) || { rm -rf "$tmp"; return 0; }
  extra=$(comm -13 <(ls *.js *.gs *.html 2>/dev/null | sed 's/\.[^.]*$//' | sort -u) \
                   <(cd "$tmp" && ls *.js *.gs *.html 2>/dev/null | sed 's/\.[^.]*$//' | sort -u))
  rm -rf "$tmp"
  [ -z "$extra" ] && return 0
  echo "→ Live project still has deleted file(s): $(echo $extra) — removing"
  first=$(ls *.js | head -1)
  cp "$first" "$first.deploy-bak"
  printf '\n' >> "$first"
  clasp push -f >/dev/null 2>&1 || true
  mv "$first.deploy-bak" "$first"
  OUT=$(clasp push -f 2>&1)
  echo "$OUT" | grep -qi "already up to date" && OUT="Pushed (removed: $(echo $extra))"
  return 0
}

MAIN_DEPLOYMENT_ID="AKfycbzcDQi5Yz15Ma3GWb5F8MuOhewTkXa4prHjut98kTZmW8gUnsTR2OwZeCHqWXuKUJ3NOQ"
if command -v clasp >/dev/null 2>&1 && [ -f apps-script/.clasp.json ]; then
  echo "→ Pushing Apps Script (clasp)..."
  # The web app TigerOS calls (ADD_PRODUCT_WEBAPP_URL: invoices, add product, calendar…) is a
  # versioned deployment, so a push alone doesn't reach it — move it to the new version too.
  # Only when the push changed something (Apps Script caps a project at 200 versions).
  ( cd apps-script
    clasp_push_; echo "$OUT"
    if echo "$OUT" | grep -qi "already up to date"; then
      echo "✓ Apps Script unchanged — web app left as is."
    else
      clasp update-deployment "$MAIN_DEPLOYMENT_ID" -d "deploy.sh $(git rev-parse --short HEAD)"
      echo "✓ Apps Script pushed and web app redeployed. Re-run any changed triggers/installers if needed."
    fi )
else
  echo "⚠ clasp not configured — skipped Apps Script push (see README 'Deploying')."
fi

# ── GBP Apps Script (apps-script-gbp/ → "TIGER OS - Google") ─────────────────
# Separate project (business.manage scope). Push the files, then move the live
# web app deployment to the new version so TIGER OS sees the change (same URL).
GBP_DEPLOYMENT_ID="AKfycbzQl6vR6p7KpKFFEKVgbjgPrPCDC2bgId_1lj8apctCS0TrmksDZWL3fem_Yb_Ar9oZpQ"
if command -v clasp >/dev/null 2>&1 && [ -f apps-script-gbp/.clasp.json ]; then
  echo "→ Pushing GBP Apps Script (clasp)..."
  # Only publish a new version when the push changed something — Apps Script caps a project at 200 versions.
  ( cd apps-script-gbp
    clasp_push_; echo "$OUT"
    if echo "$OUT" | grep -qi "already up to date"; then
      echo "✓ GBP Apps Script unchanged — web app left as is."
    else
      clasp update-deployment "$GBP_DEPLOYMENT_ID" -d "deploy.sh $(git rev-parse --short HEAD)"
      echo "✓ GBP Apps Script pushed and web app redeployed."
    fi )
fi

echo "✓ Deployed. Vercel will be live in ~30 seconds."
