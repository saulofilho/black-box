// Claude Code hooks for live mode. They only nudge the local worker: the
// command posts the hook's JSON to 127.0.0.1 in the background and returns
// at once, so a slow or stopped BLACK BOX never delays the session.

export function hookCommand(port = 9043) {
  // Read the hook's JSON first: a background job's stdin is /dev/null in a
  // non-interactive shell. Then ( … & ) detaches curl, -m 2 caps it, and
  // errors are dropped on purpose.
  return `p=$(cat); (printf '%s' "$p" | curl -s -m 2 -X POST -H 'x-black-box: 1' -H 'content-type: application/json' --data-binary @- http://127.0.0.1:${port}/api/live/signal >/dev/null 2>&1 &) ; true`;
}

/** The "hooks" block to merge into ~/.claude/settings.json. */
export function hooksSettings(port = 9043) {
  const entry = [{ hooks: [{ type: 'command', command: hookCommand(port), timeout: 5 }] }];
  return { hooks: { Stop: entry, SubagentStop: entry } };
}

/** The only fields of a hook payload the worker reads. */
export function parseSignal(body = {}) {
  const event = ['Stop', 'SubagentStop'].includes(body.hook_event_name) ? body.hook_event_name : 'other';
  const session = typeof body.session_id === 'string' && /^[0-9a-f-]{8,36}$/i.test(body.session_id) ? body.session_id : null;
  return { event, session };
}
