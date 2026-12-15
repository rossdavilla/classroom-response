#!/usr/bin/env bash
# Run the pgTAP tests in supabase/tests/ against the linked hosted project
# without Docker (`supabase test db` needs Docker to run pg_prove).
#
# Each test file is rewritten slightly and sent through `supabase db query`,
# which returns only the last statement's result (and truncates long errors).
# So:
#   * every assertion line (`select is(`, `select throws_ok(`, ...) becomes
#     `insert into _tap_out ... select is(` to collect its TAP output;
#   * the closing `select * from finish(); rollback;` is replaced by a block
#     that raises an error holding a pass/fail count and any failure details.
# The error guarantees the whole transaction is rolled back, so no test data
# is ever left in the project.
#
# Usage:  scripts/test-remote.sh            (asks before touching the project)
#         scripts/test-remote.sh --yes      (no prompt)
set -euo pipefail

cd "$(dirname "$0")/.."
yes_flag=""
[[ "${1:-}" == "--yes" ]] && yes_flag="--yes"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

status=0
for file in supabase/tests/*.sql; do
  echo "== $file"
  runner="$tmp/$(basename "$file")"
  python3 - "$file" "$runner" <<'PY'
import re, sys
src, dst = sys.argv[1], sys.argv[2]
lines = open(src).read().splitlines()
out = []
planned = None
assertion = re.compile(r'^select (is|isnt|ok|results_eq|lives_ok|throws_ok)\(')
for line in lines:
    if line.startswith('select * from finish();') or line.startswith('rollback;'):
        continue
    m = re.match(r'^select plan\((\d+)\);', line)
    if m:
        planned = int(m.group(1))
        out.append(line)
        out.append('create temp table _tap_out (n serial primary key, line text);')
        out.append('grant all on _tap_out to public;')
        out.append('grant usage on sequence _tap_out_n_seq to public;')
        continue
    if assertion.match(line):
        line = 'insert into _tap_out (line) ' + line
    out.append(line)
if planned is None:
    sys.exit(f'{src}: no "select plan(N);" line found')
out.append(f"""
reset role;
insert into _tap_out (line) select * from finish();
do $$
declare
  passed int;
  failed int;
  details text;
begin
  select count(*) filter (where line like 'ok %'),
         count(*) filter (where line like 'not ok %')
    into passed, failed from _tap_out;
  select string_agg(line, E'\\n' order by n) into details
    from _tap_out where line not like 'ok %';
  raise exception E'PGTAP_SUMMARY planned={planned} passed=% failed=%\\n%',
    passed, failed, coalesce(details, '');
end $$;
""")
open(dst, 'w').write('\n'.join(out) + '\n')
PY
  out="$(supabase db query --remote $yes_flag -f "$runner" 2>&1 || true)"
  summary="$(grep -Eo 'PGTAP_SUMMARY planned=[0-9]+ passed=[0-9]+ failed=[0-9]+' <<<"$out" || true)"
  if [[ -z "$summary" ]]; then
    echo "$out"
    status=1
    continue
  fi
  read -r planned passed failed < <(sed -E 's/.*planned=([0-9]+) passed=([0-9]+) failed=([0-9]+)/\1 \2 \3/' <<<"$summary")
  if [[ "$failed" == "0" && "$passed" == "$planned" ]]; then
    echo "PASSED: all $planned tests"
  else
    status=1
    echo "FAILED: $passed of $planned passed, $failed failed"
    # Show the failure details (may be cut short by the API's error length limit).
    python3 -c '
import re, sys
text = sys.stdin.read()
m = re.search(r"PGTAP_SUMMARY[^\\]*((?:\\\\n|\\n).*)", text, re.S)
body = m.group(1) if m else text
for _ in range(3):
    if "\\n" not in body:
        break
    body = body.encode().decode("unicode_escape")
print(body.strip())
' <<<"$out"
  fi
done
exit $status
