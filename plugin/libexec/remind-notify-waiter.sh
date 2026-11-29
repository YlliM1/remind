#!/usr/bin/env bash
# remind notification waiter. Runs in its own transient systemd user unit so it
# can outlive the oneshot tick that spawned it and wait for action clicks.
#
# usage: remind-notify-waiter.sh <outbase> <ids-csv> <node> <cli.js> -- <notify-cmd> [args...]
#
# Protocol with the tick process:
#   <outbase>.id    written (atomically) with the server's notification id on success
#   <outbase>.fail  written with an error message if the notification was not accepted
# Then waits for an action ("done" / "snooze") and runs the matching remind command.
set -u
outbase=$1 ids=$2 node=$3 cli=$4
shift 4
[[ ${1:-} == -- ]] && shift
notify_cmd=$1

errfile="$outbase.err"
ids_args=${ids//,/ }

# Confirmation text: the task titles from the CLI output (markup-escaped), not bare ids.
# usage: titles_from "<remind output>" "<sed pattern capturing the title>"
titles_from() {
  local t
  t=$(printf '%s\n' "$1" | sed -n "$2" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g')
  local n; n=$(printf '%s\n' "$t" | grep -c .)
  if (( n > 3 )); then t="$(printf '%s\n' "$t" | head -3)
+$((n - 3)) more"; fi
  printf '%s' "${t:-#${ids//,/ #}}"
}

exec 3< <("$@" 2>"$errfile"; echo "__exit $?")

IFS= read -r -u 3 first || first=""
if [[ $first =~ ^[0-9]+$ ]]; then
  printf '%s\n' "$first" >"$outbase.id.tmp" && mv -f "$outbase.id.tmp" "$outbase.id"
else
  {
    printf 'notifier did not return an id'
    [[ $first == __exit* ]] && printf ' (%s)' "${first#__}"
    [[ -s $errfile ]] && printf ': %s' "$(head -c 400 "$errfile" | tr '\n' ' ')"
    printf '\n'
  } >"$outbase.fail.tmp" && mv -f "$outbase.fail.tmp" "$outbase.fail"
  rm -f "$errfile"
  exit 1
fi
rm -f "$errfile"

while IFS= read -r -u 3 line; do
  case $line in
    __exit*) break ;;
    resume)
      # Opens the user's terminal with the assistant; the window itself is the feedback.
      # shellcheck disable=SC2086
      if ! err=$("$node" "$cli" resume $ids_args 2>&1 >/dev/null); then
        "$notify_cmd" -a remind -u normal -t 8000 -h int:transient:1 "Could not resume" \
          "$(printf '%s' "$err" | head -c 200 | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g')" >/dev/null 2>&1 || true
      fi
      break ;;
    done)
      # shellcheck disable=SC2086
      if out=$("$node" "$cli" done $ids_args 2>/dev/null); then
        "$notify_cmd" -a remind -u low -t 4000 -h int:transient:1 "Marked done" \
          "$(titles_from "$out" 's/^Done #[0-9]* "\(.*\)"$/\1/p')" >/dev/null 2>&1 || true
      fi
      break ;;
    snooze:*)
      preset=${line#snooze:}
      [[ $preset =~ ^([0-9]{1,4}[mhdw]|tomorrow)$ ]] || break
      # shellcheck disable=SC2086
      if out=$("$node" "$cli" snooze $ids_args --preset "$preset" 2>/dev/null); then
        until=$(printf '%s\n' "$out" | sed -n 's/.* until \(.*\) (.*/\1/p' | head -1)
        "$notify_cmd" -a remind -u low -t 4000 -h int:transient:1 "Snoozed until ${until:-later}" \
          "$(titles_from "$out" 's/^Snoozed #[0-9]* "\(.*\)" until .*/\1/p')" >/dev/null 2>&1 || true
      fi
      break ;;
    snooze)
      # Notifications sent by versions before snooze presets existed.
      # shellcheck disable=SC2086
      if "$node" "$cli" snooze $ids_args +1h >/dev/null 2>&1; then
        "$notify_cmd" -a remind -u low -t 4000 -h int:transient:1 "Snoozed for 1 hour" "#${ids//,/ #}" >/dev/null 2>&1 || true
      fi
      break ;;
  esac
done
exit 0
