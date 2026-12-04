#!/usr/bin/env bash
# Start this job's isolated local Supabase stack (CI), after scripts/ci/supabase-isolate.sh.
#
# supabase-isolate.sh picks a port block that is free when it looks, but on the shared AWS VM another job can take a
# port in the seconds before `supabase start` binds it (4 Dec 2026: "listen tcp4 0.0.0.0:56422: bind: address already
# in use"). When the start fails that way, stop the half-started stack, restore the original config, re-run the
# isolation from the next slot (N+10) and try again. Any other failure fails the job at once.
set -uo pipefail

config="${SUPABASE_CONFIG:-supabase/config.toml}"
attempts="${SUPABASE_START_ATTEMPTS:-3}"
supabase_cmd="${SUPABASE_START_CMD:-supabase}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
excluded="studio,imgproxy,vector,logflare,edge-runtime,supavisor,realtime,postgres-meta"

current_slot() {
  grep -Eo '^project_id[[:space:]]*=[[:space:]]*"autofix-ci-[0-9]+"' "$config" | grep -Eo '[0-9]+"$' | tr -d '"'
}

for attempt in $(seq 1 "$attempts"); do
  log="$(mktemp)"
  if $supabase_cmd start -x "$excluded" 2>&1 | tee "$log"; then
    rm -f "$log"
    exit 0
  fi
  if ! grep -q "address already in use" "$log"; then
    rm -f "$log"
    echo "supabase-start: supabase start failed (not a port clash); giving up." >&2
    exit 1
  fi
  rm -f "$log"
  if (( attempt == attempts )); then
    echo "supabase-start: a port was still taken after ${attempts} attempts." >&2
    exit 1
  fi
  slot="$(current_slot)"
  if [[ -z "$slot" || ! -f "$config.pristine" ]]; then
    echo "supabase-start: port clash, but $config was not isolated by supabase-isolate.sh; giving up." >&2
    exit 1
  fi
  next=$((10#$slot + 10))
  echo "supabase-start: a port of slot $slot was taken before Supabase could bind it; moving to slot $next (attempt $((attempt + 1))/${attempts})."
  $supabase_cmd stop --no-backup || true
  cp "$config.pristine" "$config"
  SUPABASE_ISOLATE_FIRST_SLOT="$next" bash "$here/supabase-isolate.sh" || exit 1
done
