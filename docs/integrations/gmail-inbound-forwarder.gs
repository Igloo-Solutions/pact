/**
 * PACT inbound email forwarder for a Google Workspace (Gmail) mailbox.
 *
 * Runs inside the mailbox, as the mailbox's own user, on a one-minute timer. Each new message is
 * handed to PACT exactly as Gmail holds it (raw RFC 822, so headers such as X-Gm-Original-To
 * survive), signed with a shared secret. PACT never receives a mailbox password, token or any
 * way to read the mailbox: the only thing that leaves Google is the message itself.
 *
 * Every message's state is kept on the message itself, as labels, which Gmail changes atomically
 * one message at a time and which have no size limit:
 *   pact-delivered  PACT has stored the message (it may still be ignored or unrouted there;
 *                   the PACT Email intake page shows what became of it).
 *   pact-rejected   The forwarder has stopped trying this message; it stays in the mailbox for a
 *                   person. Set only when PACT's own answer marked `permanent` says it will never
 *                   accept the message as sent (too large, unreadable), when the message read from
 *                   Gmail is larger than PACT can ever accept (MAX_MESSAGE_BYTES), or when the message
 *                   keeps stopping Apps Script while other mail reaches PACT (see MAX_STOPS). A person may set
 *                   it by hand to stop a message being tried; removing it makes the message new mail
 *                   again.
 *   pact-retrying   The message is being tried again, however long that takes. Its count in Gmail
 *                   is the sign that PACT, its address or the secret needs attention, or that one
 *                   message needs a person.
 *   pact-retry-1m, pact-retry-5m, pact-retry-15m, pact-retry-60m
 *                   Hidden labels saying how often a retrying message is tried. A message moves to
 *                   the next one each time it is tried, and stays on the hourly one until it is
 *                   delivered or rejected; then both retry labels are removed.
 * Script properties hold where each listing resumes, a counter per retry label, the breaker, the
 * runtime count, the message being sent and how often a few messages stopped Apps Script. The script
 * never deletes, archives, moves or marks mail as read, and never replies; the only mail it sends is
 * the daily alert (alertDaily) to an administrator. Network failures, timeouts, 5xx, 401, 403, 429 and proxy pages never stop a message
 * from being tried, and a failure that concerns one message never holds up the others. PACT discards
 * repeats by Message-ID, so a message sent twice is stored once.
 *
 * Install steps and the full contract are in docs/INBOUND-EMAIL.md.
 *
 * Script properties (Project Settings > Script properties), never constants in this file:
 *   PACT_INTAKE_URL     https://<your-pact-host>/api/inbound-email
 *   PACT_INTAKE_SECRET  the same value as PACT_INBOUND_EMAIL_SECRET on the PACT instance
 *   PACT_ALERT_EMAIL    optional: who gets the daily alert; the mailbox itself when unset
 * Set by install():
 *   PACT_START_AFTER    Unix seconds; mail received before this moment is never forwarded.
 * Kept by the script:
 *   PACT_SCAN_NEW, PACT_SCAN_<retry label>    where an unfinished listing resumes
 *   PACT_BREAKER                              the circuit breaker, when open
 *   PACT_RUNTIME                              runtime per hour over the last 25 hours, and the
 *                                             start of a run that has not finished
 *   PACT_CYCLE_<retry label>                  how many times that label's listing has wrapped
 *   PACT_INFLIGHT                             the message being read or sent, so a run Apps Script
 *                                             stopped can be named in the next run's log, the stops
 *                                             of up to STOP_MEMORY messages, and how many messages
 *                                             PACT has accepted since (see MAX_STOPS)
 *   PACT_ALERT_SENT                           when the daily alert was last sent
 */
const DELIVERED_LABEL = 'pact-delivered';
const REJECTED_LABEL = 'pact-rejected';
const RETRYING_LABEL = 'pact-retrying';
/** How often a retrying message is tried, in passes over its label (one a minute while a label
 *  holds no more than RETRY_PAGES pages of mail). The last step repeats indefinitely. */
const RETRY_STEPS = [{ label: 'pact-retry-1m', every: 1 }, { label: 'pact-retry-5m', every: 5 }, { label: 'pact-retry-15m', every: 15 }, { label: 'pact-retry-60m', every: 60 }];
/** Mail the mailbox sent, drafts, chats, spam and trash are never forwarded. */
const EXCLUDE = '-in:sent -in:drafts -in:chats -in:spam -in:trash';
/** Messages posted per run. New mail goes first, but while retries are due it keeps RETRY_SHARE
 *  places and half of the run's time for them, so neither queue can hold the other up, in count
 *  or in time. Due retries are taken in random order. */
const MAX_PER_RUN = 20;
const RETRY_SHARE = 5;
/** New mail is listed newest first, PAGE_SIZE at a time, up to NEW_PAGES pages; each retry label
 *  up to RETRY_PAGES pages. A listing that does not reach the end resumes there on a later run, so a
 *  label holding more than RETRY_PAGES * PAGE_SIZE messages takes several runs for one pass. */
const PAGE_SIZE = 100;
const NEW_PAGES = 10;
const RETRY_PAGES = 10;
/** Apps Script stops a run after six minutes. Each request gets a timeout of at most
 *  MAX_REQUEST_SECONDS (PACT answers in seconds), ending it with RESERVE_MS to spare for labelling and
 *  logging, and none starts with less than MIN_REQUEST_SECONDS. */
const RUN_LIMIT_MS = 6 * 60 * 1000;
const RESERVE_MS = 45 * 1000;
const MAX_REQUEST_SECONDS = 30;
const MIN_REQUEST_SECONDS = 20;
/** PACT says it will never accept these bytes, with `error.permanent` in its answer. */
const PERMANENT = [400, 413, 415, 422];
/** PACT as a whole is switched off, busy or over its budget: stop this run, try again next minute. */
const UNAVAILABLE = [429, 503];
/** Answers that may concern PACT as a whole rather than one message: no answer (a network failure
 *  or timeout), 401 and 403. After MAX_FAILURES_PER_RUN of them in a row, new mail stops for this
 *  run, and the due retries still have their turn. Any other failure only moves its message to the
 *  next retry label. 429 and 503 end the whole run. A message Gmail cannot read, or one too large
 *  to send, never reached PACT and counts as none of these. */
const SYSTEMIC = [0, 401, 403];
const MAX_FAILURES_PER_RUN = 3;
/** The circuit breaker. A run opens it when every try that reached for PACT found it unreachable (no
 *  answer or a timeout, 401, 403, 429, 503, or a 5xx that is not PACT's own answer) and that points at
 *  PACT rather than at one message: PACT answered 429 or 503, or BREAKER_MESSAGES different messages
 *  failed. A single message failing alone only moves that message on, so it cannot hold up new mail.
 *  While open, runs do nothing until the cooldown passes, then try one message, chosen at random from
 *  a random queue but none of the last BREAKER_SKIP messages that failed while another waits, so two
 *  or more failing messages cannot take every probe in turn; any other answer closes the breaker, and
 *  another unreachable one lengthens the cooldown, up to an hour. */
const BREAKER_MINUTES = [5, 10, 30, 60];
const BREAKER_MESSAGES = 2;
const BREAKER_SKIP = 5;
/** The largest message forwarded: PACT never accepts more, and UrlFetchApp posts no more. A message
 *  whose raw bytes, read from Gmail, are more is labelled pact-rejected without being posted. One
 *  whose size Gmail estimates at more is not read at all (reading it could stop the run), but Gmail
 *  says the size is only an estimate, so it is not set aside either: it stays pact-retrying, and each
 *  try says so in the log, for a person to set it aside by hand.
 *  Apart from that, PACT's permanent answer and MAX_STOPS below, nothing sets a message aside, however
 *  long it keeps failing: not PACT's answers that are not permanent (500 when it could not store the
 *  message, 408), not Gmail failing to read it, and not an outage of any length. None of these proves
 *  that the message itself can never be accepted, so it stays labelled pact-retrying, tried on the
 *  hourly label, for a person to look at. */
const MAX_MESSAGE_BYTES = 50 * 1024 * 1024;
/** Apps Script allows a script a limited trigger runtime (six hours) in 24 hours, counted from its own
 *  first use rather than from midnight. The script keeps its runtime, every run whatever its outcome,
 *  in hourly totals; an hour's total is kept until the whole hour is more than 24 hours old. Past
 *  DAILY_RUNTIME_MS in that window it only tries one message an hour, so forwarding can never be
 *  switched off by quota. The budget leaves room for a whole day of hourly tries that each use the
 *  full six minutes. RUNTIME_CEILING_MS is a hard limit no run passes, probes included: a run starts
 *  only if a full six-minute run would still fit under it, and otherwise waits, without calling
 *  Gmail, until the oldest hour leaves the window. The hour's wait and the breaker's are booked, and
 *  the run charged six minutes, before Gmail or PACT is called, so a run that fails, even in Gmail,
 *  or is stopped by Apps Script still waits them out. */
const DAILY_RUNTIME_MS = 2.5 * 60 * 60 * 1000;
const RUNTIME_CEILING_MS = 5 * 60 * 60 * 1000;
/** A message that makes Apps Script stop the run (out of memory or out of time, on a very large message,
 *  say) never gets an answer, so without this it would be tried hourly forever, each stopped run charged six
 *  minutes of the day's runtime. Such a stop is indistinguishable, from inside the script, from one that
 *  Gmail, PACT or Apps Script itself caused while the message happened to be in flight. What separates them
 *  is the rest of the mail: when other messages reach PACT between two stops of the same message, Gmail and
 *  PACT were working, so the stop is about that message. That is the only evidence counted.
 *  PACT_INFLIGHT names the message being read or posted (its id, the run's start and the phase) and keeps
 *  `ok`, a count of other messages PACT has accepted (200 or 202 with PACT's own body, so not a proxy page),
 *  while any count below is kept. The first run after a stop finds the mark and judges the stop:
 *   - It is ignored if the run that left it had finished (PACT_RUNTIME still holds the start of a run only
 *     until that run's own end clears it), which is a mark a lost save left behind, not a stop.
 *   - The message's first stop on record is only a baseline, with `ok` as it was when the message was
 *     marked.
 *   - A later stop counts if `ok` has grown since the message's last stop, that is, if some other message
 *     reached PACT in between, earlier in the stopped run included. Otherwise it is logged and not counted,
 *     and the count stays as it was.
 *  MAX_STOPS counted stops (so MAX_STOPS + 1 stops in all) label the message pact-rejected. Any try of it
 *  that finishes, whatever its outcome, clears its record, and records are kept for the STOP_MEMORY messages
 *  stopped most recently. `ok` only ever grows when PACT accepts a message, and a lost or interrupted save
 *  can only leave it lower, never higher, so a fault cannot fake the evidence; it can only withhold it.
 *  What it cannot tell apart: a message that keeps being in flight when Apps Script or the property store
 *  fails while other mail flows (it needs MAX_STOPS + 1 such failures on that one message, each with
 *  mail delivered in between), and a message stopped by a fault that hits only some tries (a PACT that
 *  hangs on some requests past the request timeout, say). A message that is alone in the mailbox, or that
 *  stops runs while no other mail reaches PACT, is never set aside this way; the daily alert reports it. */
const MAX_STOPS = 3;
const STOP_MEMORY = 5;
/** The daily alert: alertDaily runs once a day from its own trigger and, while pact-retrying or
 *  pact-rejected holds any message, emails PACT_ALERT_EMAIL (or the mailbox itself) their counts. It
 *  never runs inside forwardNewMail, takes no lock and writes only PACT_ALERT_SENT, so it cannot hold up
 *  or fail forwarding. ALERT_GAP_MS keeps it to one email a day if the trigger fires twice. */
const ALERT_HOUR = 7;
const ALERT_GAP_MS = 20 * 60 * 60 * 1000;

/** Run once by hand after setting the script properties. Safe to run again. */
function install() {
  const properties = PropertiesService.getScriptProperties();
  const url = properties.getProperty('PACT_INTAKE_URL');
  const secret = properties.getProperty('PACT_INTAKE_SECRET');
  if (!url || !/^https:\/\//.test(url)) throw new Error('Set the script property PACT_INTAKE_URL to the https intake address first.');
  if (!secret || secret.length < 32) throw new Error('Set the script property PACT_INTAKE_SECRET (at least 32 characters) first.');
  // Only mail that arrives from now on is forwarded, so installing never floods PACT with history.
  if (!properties.getProperty('PACT_START_AFTER')) properties.setProperty('PACT_START_AFTER', String(Math.floor(Date.now() / 1000)));
  labels_();
  uninstall();
  ScriptApp.newTrigger('forwardNewMail').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('alertDaily').timeBased().everyDays(1).atHour(ALERT_HOUR).create();
  console.log('Installed. Forwarding mail received after ' + new Date(Number(properties.getProperty('PACT_START_AFTER')) * 1000).toISOString());
}

/** Stop forwarding and the daily alert. Labels and properties stay, so install() resumes without resending. */
function uninstall() {
  ScriptApp.getProjectTriggers().filter(function (trigger) { return ['forwardNewMail', 'alertDaily'].indexOf(trigger.getHandlerFunction()) !== -1; })
    .forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
}

/** Once a day, from its own trigger: when any message is labelled pact-retrying or pact-rejected, email
 *  their counts to PACT_ALERT_EMAIL, or to the mailbox itself. The email names no message, sender or
 *  subject. A failure here is logged and thrown, so Apps Script reports the failed run to the script's
 *  owner, and is tried again at the next day's run; forwarding never depends on it. */
function alertDaily() {
  const properties = PropertiesService.getScriptProperties();
  const last = Number(properties.getProperty('PACT_ALERT_SENT') || 0);
  if (Date.now() - last < ALERT_GAP_MS) return;
  try {
    const retrying = count_(RETRYING_LABEL);
    const rejected = count_(REJECTED_LABEL);
    if (!retrying.count && !rejected.count) return;
    const mailbox = Gmail.Users.getProfile('me').emailAddress;
    const to = (properties.getProperty('PACT_ALERT_EMAIL') || '').trim() || mailbox;
    const shown = function (counted) { return (counted.more ? 'more than ' : '') + counted.count; };
    MailApp.sendEmail(to, 'PACT inbound email: ' + shown(retrying) + ' waiting, ' + shown(rejected) + ' set aside', [
      'The PACT inbound email forwarder in the mailbox ' + mailbox + ' needs a person to look at it.',
      '',
      shown(retrying) + ' message(s) labelled ' + RETRYING_LABEL + ': not yet delivered to PACT, and tried again. A count that grows means PACT, its address or the secret needs attention, or one message keeps failing.',
      shown(rejected) + ' message(s) labelled ' + REJECTED_LABEL + ': set aside and never tried again. Handle each from the mailbox.',
      '',
      'In Gmail, search label:' + RETRYING_LABEL + ' or label:' + REJECTED_LABEL + '. The script project\'s Executions log (script.google.com) says why each message was set aside or is being tried again.',
      'This alert is sent once a day while either label holds mail. See "When the forwarder gives up" in docs/INBOUND-EMAIL.md.',
    ].join('\n'));
    properties.setProperty('PACT_ALERT_SENT', String(Date.now()));
  } catch (error) {
    console.warn('The daily alert could not be sent: ' + reason_(error));
    throw error;
  }
}

/** How many messages carry `label`, outside trash and spam, counting up to 500. */
function count_(label) {
  const page = Gmail.Users.Messages.list('me', { q: 'label:' + label + ' -in:trash -in:spam', maxResults: 500 });
  return { count: (page.messages || []).length, more: !!page.nextPageToken };
}

function forwardNewMail() {
  const started = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // The previous run is still going.
  const properties = PropertiesService.getScriptProperties();
  const hour = Math.floor(started / 3600000);
  let charge = null;
  let state = null;
  let probe = false;
  try {
    // A failure to read the saved state ends the run here, before anything is written or Gmail is
    // called, so a passing fault in the property store cannot erase the runtime count or the waits.
    // Hourly runtime in seconds, `hours[0]` being the hour numbered `hour`; the last 25 are kept, so
    // an hour is forgotten only once all of it is more than 24 hours old.
    const runtime = json_(properties, 'PACT_RUNTIME', { hour: hour, hours: [], next: 0 });
    const breaker = json_(properties, 'PACT_BREAKER', { level: -1, until: 0 });
    const flight = flight_(properties);
    // The start of a run that never reached its end (see MAX_STOPS); this run's own replaces it.
    const unfinished = runtime.open;
    delete runtime.open;
    if (!Array.isArray(runtime.hours) || typeof runtime.hour !== 'number' || runtime.hour > hour) { runtime.hour = hour; runtime.hours = []; runtime.next = 0; }
    const drop = Math.max(0, hour - 24 - runtime.hour);
    runtime.hours = runtime.hours.slice(drop);
    runtime.hour += drop;
    const spent = runtime.hours.reduce(function (total, seconds) { return total + seconds; }, 0) * 1000;
    const slot = hour - runtime.hour;
    while (runtime.hours.length <= slot) runtime.hours.push(0);
    const before = runtime.hours[slot];
    // Charges this run `ms` of runtime in its hour, and saves the count. `running` records that the run
    // has started and not yet finished; the charge at its end clears that.
    charge = function (ms, running) {
      runtime.hours[slot] = Math.round((before + ms / 1000) * 10) / 10;
      if (running) runtime.open = started; else delete runtime.open;
      properties.setProperty('PACT_RUNTIME', JSON.stringify(runtime));
    };
    // A message still marked in flight was being read or sent when Apps Script stopped the previous run.
    // This is the first run since, so it decides whether that stop counts against the message (MAX_STOPS),
    // even if it does nothing else, and names the message in the log either way.
    const stops = flight.stops;
    if (flight.id) judgeStop_(properties, flight, stops, unfinished);
    const overBudget = spent >= DAILY_RUNTIME_MS;
    // Cooling down, or over the day's runtime and not yet due a probe: nothing to do this minute.
    if ((breaker.level >= 0 && started < breaker.until) || (overBudget && started < runtime.next)) return;
    if (spent + RUN_LIMIT_MS > RUNTIME_CEILING_MS) {
      // A full run would pass the ceiling: wait, without calling Gmail, until the oldest hour leaves.
      let oldest = 0;
      while (oldest < slot && !(runtime.hours[oldest] > 0)) oldest++;
      runtime.next = (runtime.hour + oldest + 25) * 3600000;
      console.warn('Apps Script runtime in the last 24 hours is near its limit; the next try is at ' + new Date(runtime.next).toISOString() + '.');
      return;
    }
    probe = breaker.level >= 0 || overBudget;
    // Every wait is saved before anything that can take time or fail (Gmail, PACT), so a run that
    // throws or is stopped still holds the next one back: the next hourly try is booked, the
    // breaker's next probe is booked at its current interval, and the run is charged the whole
    // six minutes Apps Script allows until it ends and its actual runtime replaces that.
    if (overBudget) runtime.next = started + 60 * 60000;
    charge(RUN_LIMIT_MS, true);
    const level = Math.min(Math.max(Math.floor(Number(breaker.level)) || 0, 0), BREAKER_MINUTES.length - 1);
    // The messages the last probes failed on; an earlier version kept only one, as `id`.
    const skip = (Array.isArray(breaker.skip) ? breaker.skip : breaker.id ? [breaker.id] : []).filter(function (id) { return typeof id === 'string'; }).slice(-BREAKER_SKIP);
    if (breaker.level >= 0) properties.setProperty('PACT_BREAKER', JSON.stringify({ level: level, until: started + BREAKER_MINUTES[level] * 60000, skip: skip.length ? skip : undefined }));
    const url = properties.getProperty('PACT_INTAKE_URL');
    const secret = properties.getProperty('PACT_INTAKE_SECRET');
    const startAfter = properties.getProperty('PACT_START_AFTER');
    if (!url || !secret || !startAfter) throw new Error('Run install() after setting PACT_INTAKE_URL and PACT_INTAKE_SECRET.');
    const ids = labels_();
    // A message with MAX_STOPS counted stops is set aside before anything is listed, so this run does not try
    // it again. A failure to label it only leaves it to be tried again.
    const counted = stops.length;
    for (let index = stops.length - 1; index >= 0; index--) {
      if (stops[index].n < MAX_STOPS) continue;
      const id = stops[index].id;
      stops.splice(index, 1);
      try { setAside_(ids, id, 'kept stopping Apps Script while it was being tried: ' + MAX_STOPS + ' stops after other mail had reached PACT since the one before'); } catch (error) { console.warn('Message ' + id + ' could not be set aside: ' + reason_(error)); }
    }
    if (stops.length !== counted) saveFlight_(properties, null, stops, flight.ok);
    const base = 'after:' + startAfter + ' -label:' + DELIVERED_LABEL + ' -label:' + REJECTED_LABEL + ' ' + EXCLUDE;

    // New mail: no retry label. A message that lost its retry label by hand counts as new again.
    const fresh = list_(properties, 'PACT_SCAN_NEW', base + RETRY_STEPS.map(function (step) { return ' -label:' + step.label; }).join(''), NEW_PAGES);
    // Retries that are due this pass over their label: each message once every `every` passes.
    const due = [];
    const waiting = [];
    let retrying = 0;
    let retryingMore = false;
    RETRY_STEPS.forEach(function (step, index) {
      const listing = list_(properties, 'PACT_SCAN_' + step.label, base + ' label:' + step.label, RETRY_PAGES);
      const cycleKey = 'PACT_CYCLE_' + step.label;
      const cycle = Number(properties.getProperty(cycleKey) || 0);
      listing.ids.forEach(function (id) { if ((cycle + spread_(id)) % step.every === 0) due.push({ id: id, step: index }); });
      if (listing.ids.length) waiting.push(listing.ids.map(function (id) { return { id: id, step: index }; }));
      retrying += listing.ids.length;
      retryingMore = retryingMore || !listing.complete;
      // A retry listing always moves on, so every message on the label is reached; a full pass
      // over the label advances its counter.
      if (listing.next) properties.setProperty('PACT_SCAN_' + step.label, listing.next);
      else { properties.deleteProperty('PACT_SCAN_' + step.label); properties.setProperty(cycleKey, String(cycle + 1)); }
    });

    // Due retries in a fresh random order each run: every one has the same chance at the run's places
    // and time, so no arrangement of failing messages can keep another from its turn.
    for (let position = due.length - 1; position > 0; position--) {
      const other = Math.floor(Math.random() * (position + 1));
      const held = due[position];
      due[position] = due[other];
      due[other] = held;
    }
    const retries = { items: due, index: 0 };
    const news = { items: fresh.ids.map(function (id) { return { id: id, step: -1 }; }), index: 0 };
    const runEnd = started + RUN_LIMIT_MS - RESERVE_MS;
    // `stop` ends new mail's turn after failures in a row; `halt` ends the run (PACT unavailable).
    // Retries are never cut short by failures, only by places, time or `halt`: they already wait
    // between tries, and a retry that works must not depend on where it falls among those that fail.
    // `failed` lists the last messages whose try did not reach PACT or found it unreachable. `stops` and `ok`
    // (messages PACT has accepted) are kept in the in-flight mark (see MAX_STOPS).
    state = { started: started, end: runEnd, sent: 0, failedInARow: 0, stop: false, halt: false, stopOnFailures: true, answered: 0, unreachable: 0, failed: [], stops: stops, ok: flight.ok, properties: properties };
    if (probe) {
      // One message from a random non-empty queue (new mail, or one retry label), at random within it, and
      // none of the messages the last probes failed on while any other waits.
      if (fresh.ids.length) waiting.push(fresh.ids.map(function (id) { return { id: id, step: -1 }; }));
      const others = waiting.map(function (queue) { return queue.filter(function (item) { return skip.indexOf(item.id) === -1; }); }).filter(function (queue) { return queue.length; });
      const queues = others.length ? others : waiting;
      if (queues.length) {
        const queue = queues[Math.floor(Math.random() * queues.length)];
        const item = queue[Math.floor(Math.random() * queue.length)];
        attempt_(url, secret, ids, item.id, item.step, state);
      }
      if (state.answered) properties.deleteProperty('PACT_BREAKER');
      else if (state.unreachable) {
        const longer = Math.min(level + 1, BREAKER_MINUTES.length - 1);
        properties.setProperty('PACT_BREAKER', JSON.stringify({ level: longer, until: Date.now() + BREAKER_MINUTES[longer] * 60000, skip: recent_(skip, state.failed) }));
        console.warn('PACT could not be reached; the next try is in ' + BREAKER_MINUTES[longer] + ' minutes.');
      } else if (breaker.level >= 0) {
        // Nothing reached for PACT (nothing was waiting, or the message could not be read or was set aside),
        // so nothing was learnt about it: the breaker stays as it was, and the next message is tried next
        // minute, another one if any other waits.
        const kept = recent_(skip, state.failed);
        properties.setProperty('PACT_BREAKER', JSON.stringify({ level: breaker.level, until: breaker.until, skip: kept.length ? kept : undefined }));
      }
      if (retrying) console.warn((retryingMore ? 'More than ' : '') + retrying + ' message(s) labelled ' + RETRYING_LABEL + ' are waiting to be tried again.');
      return;
    }
    const take = function (queue, limit, end, stopOnFailures) {
      const until = Math.min(MAX_PER_RUN, state.sent + limit);
      state.end = end;
      state.stop = false;
      state.failedInARow = 0;
      state.stopOnFailures = stopOnFailures;
      while (queue.index < queue.items.length && state.sent < until && !state.stop && !state.halt) {
        const item = queue.items[queue.index];
        if (!attempt_(url, secret, ids, item.id, item.step, state)) break;
        queue.index++;
      }
      state.end = runEnd;
    };
    // Oldest first within each queue, so tasks appear in the order the mail arrived. With retries
    // due, new mail's requests must finish within the first half of the run.
    if (retries.items.length) take(news, MAX_PER_RUN - Math.min(RETRY_SHARE, retries.items.length), started + (runEnd - started) / 2, true);
    else take(news, MAX_PER_RUN, runEnd, true);
    take(retries, MAX_PER_RUN, runEnd, false);
    // New mail's listing moves on only past a window this run got through; otherwise it is seen again.
    const place = news.index >= news.items.length ? fresh.next : fresh.resume;
    if (place) properties.setProperty('PACT_SCAN_NEW', place); else properties.deleteProperty('PACT_SCAN_NEW');
    if (retrying) console.warn((retryingMore ? 'More than ' : '') + retrying + ' message(s) labelled ' + RETRYING_LABEL + ' are waiting to be tried again.');
  } finally {
    // Opened here, so a run that throws after its tries found PACT unreachable still opens it.
    if (state && !probe && state.unreachable && !state.answered && (state.halt || state.unreachable >= BREAKER_MESSAGES)) {
      properties.setProperty('PACT_BREAKER', JSON.stringify({ level: 0, until: Date.now() + BREAKER_MINUTES[0] * 60000, skip: recent_([], state.failed) }));
      console.warn('PACT could not be reached on any try; the next try is in ' + BREAKER_MINUTES[0] + ' minutes.');
    }
    if (charge) charge(Date.now() - started);
    lock.releaseLock();
  }
}

/** A JSON script property, or `fallback` when it is missing or not valid JSON. A failure to read
 *  the property store is not caught: it ends the run rather than passing for empty state. */
function json_(properties, key, fallback) {
  const text = properties.getProperty(key);
  if (!text) return fallback;
  try { return JSON.parse(text) || fallback; } catch (error) { return fallback; }
}

/** Try one message; false when there was no time left to. Before the request the message is moved to its next retry label, so a run
 *  that ends during the request leaves it waiting there rather than first in line again. */
function attempt_(url, secret, ids, id, step, state) {
  const remaining = Math.floor((state.end - Date.now()) / 1000);
  if (remaining < MIN_REQUEST_SECONDS) return false;
  const next = Math.min(step + 1, RETRY_STEPS.length - 1);
  const stepLabels = RETRY_STEPS.map(function (entry) { return ids[entry.label]; });
  const others = stepLabels.filter(function (label, position) { return position !== next; });
  Gmail.Users.Messages.modify({ addLabelIds: [ids[RETRYING_LABEL], stepLabels[next]], removeLabelIds: others }, 'me', id);
  state.sent++;
  // Named while it is read and sent, so that if Apps Script stops the run meanwhile, the next run can say which
  // message it was trying and judge the stop (MAX_STOPS). forward_ catches its own failures, so otherwise the
  // try always finishes here, which clears the mark and the message's count of stops.
  const answer = forward_(url, secret, id, Math.min(MAX_REQUEST_SECONDS, remaining), function (phase) { mark_(state, id, phase); });
  // PACT accepted it with its own answer: evidence, for any other message's stops, that Gmail and PACT work.
  if (answer.stored) state.ok++;
  unmark_(state, id);
  const settled = [ids[RETRYING_LABEL]].concat(stepLabels);
  // Whether this try reached PACT: any answer except no answer, 401, 403, 429, 503, or a 5xx that is not PACT's own.
  const unreachable = !answer.local && (SYSTEMIC.indexOf(answer.status) !== -1 || UNAVAILABLE.indexOf(answer.status) !== -1 || (answer.status >= 500 && !answer.fromPact));
  if (answer.local === 'too_large') {
    state.failed.push(id);
    setAside_(ids, id, 'is larger than ' + MAX_MESSAGE_BYTES / 1048576 + ' MiB, more than PACT accepts, and was not sent');
    return true;
  }
  if (answer.local === 'estimated_too_large') {
    // Gmail's estimate is not proof, so the message is kept, untried, for a person to look at.
    state.failed.push(id);
    console.warn('Message ' + id + ' is larger than ' + MAX_MESSAGE_BYTES / 1048576 + ' MiB by Gmail\'s estimate, more than PACT accepts, so it was not read or sent. It stays labelled ' + RETRYING_LABEL + '; if it really is that large, label it ' + REJECTED_LABEL + ' by hand.');
    return true;
  }
  if (answer.local) {
    // Gmail could not read or sign it, perhaps only for now (a passing Gmail fault or quota): it says nothing
    // about PACT, and nothing that proves the message can never be sent, so it is only tried again later.
    state.failed.push(id);
    console.warn('Message ' + id + ' could not be read; labelled ' + RETRYING_LABEL + ' and tried again about every ' + RETRY_STEPS[next].every + ' minute(s).');
    return true;
  }
  if (unreachable) {
    state.unreachable++;
    state.failed.push(id);
  } else state.answered++;
  if (answer.status === 200 || answer.status === 202) {
    state.failedInARow = 0;
    Gmail.Users.Messages.modify({ addLabelIds: [ids[DELIVERED_LABEL]], removeLabelIds: settled }, 'me', id);
  } else if (answer.permanent) {
    Gmail.Users.Messages.modify({ addLabelIds: [ids[REJECTED_LABEL]], removeLabelIds: settled }, 'me', id);
    console.warn('PACT refused message ' + id + ' with ' + answer.status + ' as permanent; labelled ' + REJECTED_LABEL + '.');
  } else if (UNAVAILABLE.indexOf(answer.status) !== -1) {
    // PACT is unavailable as a whole: the try does not count, and the message goes back where it was.
    if (step < 0) Gmail.Users.Messages.modify({ removeLabelIds: settled }, 'me', id);
    else Gmail.Users.Messages.modify({ addLabelIds: [stepLabels[step]], removeLabelIds: stepLabels.filter(function (label, position) { return position !== step; }) }, 'me', id);
    console.warn('PACT answered ' + answer.status + '; the remaining messages wait for the next run.');
    state.halt = true;
  } else {
    if (SYSTEMIC.indexOf(answer.status) === -1) state.failedInARow = 0;
    console.warn('PACT answered ' + answer.status + ' for message ' + id + '; labelled ' + RETRYING_LABEL + ' and tried again about every ' + RETRY_STEPS[next].every + ' minute(s).');
    if (SYSTEMIC.indexOf(answer.status) !== -1 && ++state.failedInARow >= MAX_FAILURES_PER_RUN && state.stopOnFailures) {
      console.warn(state.failedInARow + ' failures in a row without an answer, or with 401 or 403; check PACT_INTAKE_URL, PACT_INTAKE_SECRET and the PACT instance.');
      state.stop = true;
    }
  }
  return true;
}

/** Sets a message aside: labelled pact-rejected, its retry labels removed, and never tried again unless a
 *  person removes the label. */
function setAside_(ids, id, why) {
  Gmail.Users.Messages.modify({ addLabelIds: [ids[REJECTED_LABEL]], removeLabelIds: [ids[RETRYING_LABEL]].concat(RETRY_STEPS.map(function (step) { return ids[step.label]; })) }, 'me', id);
  console.warn('Message ' + id + ' ' + why + '; labelled ' + REJECTED_LABEL + '.');
}

/** Names message `id` in PACT_INFLIGHT as being read ('read') or posted ('send'), with this run's start. */
function mark_(state, id, phase) {
  saveFlight_(state.properties, { id: id, run: state.started, phase: phase }, state.stops, state.ok);
}

/** The try of message `id` finished, whatever its outcome: clears the mark and the message's record of stops. */
function unmark_(state, id) {
  for (let index = state.stops.length - 1; index >= 0; index--) if (state.stops[index].id === id) state.stops.splice(index, 1);
  saveFlight_(state.properties, null, state.stops, state.ok);
}

/** Saves PACT_INFLIGHT: the mark (or none), the records of stops and `ok`. `ok` matters only against those
 *  records, so with none and no mark the property is removed and `ok` starts again from 0. A property store that
 *  fails here neither stops the run nor holds up the message: a lost save leaves `ok` lower, never higher. */
function saveFlight_(properties, mark, stops, ok) {
  const value = mark || {};
  if (stops.length) value.stops = stops;
  if (mark || stops.length) value.ok = ok;
  try {
    if (mark || stops.length) properties.setProperty('PACT_INFLIGHT', JSON.stringify(value)); else properties.deleteProperty('PACT_INFLIGHT');
  } catch (error) { console.warn('The message in flight could not be ' + (mark ? 'named' : 'cleared') + ': ' + reason_(error)); }
}

/** PACT_INFLIGHT as saved: the mark, if any, the records of stops (at most STOP_MEMORY) and `ok`. An earlier
 *  version saved only a message id. A failure to read the property store is not caught: it ends the run before
 *  anything is written. */
function flight_(properties) {
  const text = properties.getProperty('PACT_INFLIGHT');
  let value = null;
  try { value = text ? JSON.parse(text) : null; } catch (error) { value = null; }
  if (text && (!value || typeof value !== 'object' || Array.isArray(value))) return { id: text, stops: [], ok: 0 };
  value = value || {};
  const stops = (Array.isArray(value.stops) ? value.stops : []).filter(function (entry) {
    return entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.n === 'number' && typeof entry.ok === 'number';
  }).slice(-STOP_MEMORY);
  const ok = typeof value.ok === 'number' && value.ok >= 0 ? Math.floor(value.ok) : 0;
  return { id: typeof value.id === 'string' ? value.id : null, run: value.run, phase: value.phase, stops: stops, ok: ok };
}

/** The first run after Apps Script stopped one found `flight` marked: judges the stop against that message (see
 *  MAX_STOPS), names it in the log either way, and clears the mark. `unfinished` is the start of the run that
 *  PACT_RUNTIME says never finished. */
function judgeStop_(properties, flight, stops, unfinished) {
  const where = flight.phase === 'send' ? 'posted to PACT' : 'read from Gmail or signed';
  let index = stops.length - 1;
  while (index >= 0 && stops[index].id !== flight.id) index--;
  const entry = index >= 0 ? stops[index] : null;
  let note;
  let counted = false;
  if (typeof flight.run !== 'number') note = 'The stop does not count against the message: the script that was running did not record enough to tell.';
  else if (unfinished !== flight.run) note = 'The stop does not count against the message: that run had finished, so the mark was only left behind by a failed save.';
  else if (entry && entry.run === flight.run) note = 'That stop has already been judged.';
  else {
    counted = !!entry && flight.ok > entry.ok;
    if (!entry) note = 'It was being ' + where + '. This is its first stop on record; a later stop counts against it only if other mail reaches PACT in between.';
    else if (counted) note = 'It was being ' + where + ', and other mail has reached PACT since its last stop, so this stop counts against it: ' + (entry.n + 1) + ' of ' + MAX_STOPS + ' before it is labelled ' + REJECTED_LABEL + '.';
    else note = 'It was being ' + where + '. No other mail has reached PACT since its last stop, so Gmail or PACT may be failing for all mail, and this stop does not count against it.';
    // The stop becomes the message's last on record, with `ok` as it stood when the message was marked.
    if (index >= 0) stops.splice(index, 1);
    stops.push({ id: flight.id, n: entry ? entry.n + (counted ? 1 : 0) : 0, run: flight.run, ok: flight.ok });
    while (stops.length > STOP_MEMORY) stops.shift();
  }
  console.warn('Apps Script stopped an earlier run while it was trying message ' + flight.id + '. ' + note + (counted ? '' : ' It stays labelled ' + RETRYING_LABEL + ' and is tried again; if this keeps happening with the same message, label it ' + REJECTED_LABEL + ' by hand to stop trying it.'));
  saveFlight_(properties, null, stops, flight.ok);
}

/** The last BREAKER_SKIP different ids of `earlier` followed by `later`. */
function recent_(earlier, later) {
  const all = earlier.concat(later);
  return all.filter(function (id, index) { return all.lastIndexOf(id) === index; }).slice(-BREAKER_SKIP);
}

/** A stable number per message id, so retries on one label are spread evenly over its passes. */
function spread_(id) {
  let value = 0;
  for (let index = 0; index < id.length; index++) value = (value * 31 + id.charCodeAt(index)) % 1000003;
  return value;
}

/** Up to `maxPages` pages for a query, oldest first, starting where an unfinished listing under
 *  `key` stopped, or from the newest. `next` is where a following run continues (null at the end);
 *  `complete` is true when this listing went from the newest to the end. */
function list_(properties, key, query, maxPages) {
  const ids = [];
  let resume = properties.getProperty(key);
  let pageToken = resume;
  let pages = 0;
  for (;;) {
    const options = { q: query, maxResults: PAGE_SIZE };
    if (pageToken) options.pageToken = pageToken;
    let page;
    try {
      page = Gmail.Users.Messages.list('me', options);
    } catch (error) {
      if (!pageToken || pageToken !== resume || pages) throw error;
      // A saved place Gmail no longer accepts: start again from the newest.
      resume = null;
      pageToken = null;
      continue;
    }
    (page.messages || []).forEach(function (message) { ids.push(message.id); });
    pageToken = page.nextPageToken || null;
    pages++;
    if (!pageToken || pages >= maxPages) break;
  }
  // Gmail lists newest first.
  return { ids: ids.reverse(), resume: resume, next: pageToken, complete: !resume && !pageToken };
}

/** Read, check and post one message, calling `onPhase` as reading ('read') and then posting ('send') begins. `local` says why it was not posted: 'estimated_too_large' (over
 *  MAX_MESSAGE_BYTES by the size Gmail estimates, so not read), 'too_large' (over MAX_MESSAGE_BYTES as read), or
 *  'unreadable' (Gmail could not read it, or it could not be signed). A failure to reach PACT, or a timeout, is status 0. Only PACT's own answer,
 *  with `error.permanent`, makes a refusal permanent. */
function forward_(url, secret, id, timeoutSeconds, onPhase) {
  const answer = { status: 0, permanent: false, fromPact: false, stored: false, local: '' };
  let request;
  try {
    const message = Gmail.Users.Messages.get('me', id, { format: 'minimal' });
    if (Number(message.sizeEstimate) > MAX_MESSAGE_BYTES) {
      answer.local = 'estimated_too_large';
      return answer;
    }
    onPhase('read');
    const raw = rawBytes_(id);
    if (raw.length > MAX_MESSAGE_BYTES) {
      answer.local = 'too_large';
      return answer;
    }
    request = signed_(secret, raw, timeoutSeconds);
  } catch (error) {
    console.warn('Message ' + id + ' could not be read: ' + reason_(error));
    answer.local = 'unreadable';
    return answer;
  }
  onPhase('send');
  let response;
  try {
    response = UrlFetchApp.fetch(url, request);
  } catch (error) {
    console.warn('Message ' + id + ' could not be sent: ' + reason_(error));
    return answer;
  }
  answer.status = response.getResponseCode();
  // PACT's own refusals are JSON with an `error` object; a proxy or ingress page is not.
  let error = null;
  if (answer.status >= 400) {
    try { error = JSON.parse(response.getContentText()).error || null; } catch (failure) { error = null; }
  }
  answer.permanent = PERMANENT.indexOf(answer.status) !== -1 && !!error && error.permanent === true;
  answer.fromPact = !!error;
  // Accepted with PACT's own answer, `data` naming the stored message: not a proxy or another server's page.
  if (answer.status === 200 || answer.status === 202) {
    try { const body = JSON.parse(response.getContentText()); answer.stored = !!(body && body.data && typeof body.data.id === 'string'); } catch (failure) { answer.stored = false; }
  }
  return answer;
}

/** The message exactly as received. The advanced Gmail service returns bytes or base64url text. */
function rawBytes_(id) {
  const raw = Gmail.Users.Messages.get('me', id, { format: 'raw' }).raw;
  return typeof raw === 'string' ? Utilities.base64DecodeWebSafe(raw) : raw;
}

/** The request that posts one message. The signature covers the timestamp, a full stop and the exact body. */
function signed_(secret, raw, timeoutSeconds) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signed = Utilities.newBlob(timestamp + '.').getBytes().concat(raw);
  const signature = Utilities.computeHmacSha256Signature(signed, Utilities.newBlob(secret).getBytes())
    .map(function (byte) { return ('0' + (byte & 0xff).toString(16)).slice(-2); }).join('');
  return {
    method: 'post',
    contentType: 'message/rfc822',
    payload: raw,
    headers: { 'X-PACT-Timestamp': timestamp, 'X-PACT-Signature': 'sha256=' + signature, 'X-PACT-Transport': 'gmail-apps-script' },
    muteHttpExceptions: true,
    followRedirects: false,
    timeoutSeconds: timeoutSeconds,
  };
}

/** An error's message, for the execution log. */
function reason_(error) {
  return error && error.message ? error.message : String(error);
}

/** Label ids by name, creating any that are missing. The retry step labels are hidden from the
 *  label list and from message views; pact-retrying is what a person sees. */
function labels_() {
  const existing = Gmail.Users.Labels.list('me').labels || [];
  const ids = {};
  [DELIVERED_LABEL, REJECTED_LABEL, RETRYING_LABEL].concat(RETRY_STEPS.map(function (step) { return step.label; })).forEach(function (name) {
    const found = existing.filter(function (label) { return label.name === name; })[0];
    const hidden = name.indexOf('pact-retry-') === 0;
    ids[name] = found ? found.id : Gmail.Users.Labels.create({ name: name, labelListVisibility: hidden ? 'labelHide' : 'labelShow', messageListVisibility: hidden ? 'hide' : 'show' }, 'me').id;
  });
  return ids;
}
