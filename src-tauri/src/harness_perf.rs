//! The harness service's own counters (MCR-330): how often it updates and
//! writes its store, builds the session list, reads screens, takes hooks,
//! runs `ps` and hears from the runner. In memory only and numbers only: no
//! text, title, path or command line goes in, nothing here is written to the
//! store, a log or a report, and nothing is sent anywhere. The control op
//! `stats` reads them (`Perf::stats`). They only count: no caller acts on them.

use crate::runner::{lock, now_ms};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One call site of `Harness::update`: its calls, and how many of them
/// changed what is written to the state file.
#[derive(Clone, Copy, Default)]
struct Site {
    calls: u64,
    changed: u64,
}

#[derive(Default)]
pub struct Perf {
    /// When the service started, in ms since 1970
    started: AtomicU64,
    /// `Harness::update` calls
    updates: AtomicU64,
    /// Updates whose serialised store differed from the one before
    changed: AtomicU64,
    /// State files written (the temporary file was written whole)
    writes: AtomicU64,
    bytes_written: AtomicU64,
    /// Time to serialise the store, and to write and rename the file
    serialise_micros: AtomicU64,
    write_micros: AtomicU64,
    /// How long `update` held the store's lock, in all and at most
    hold_micros: AtomicU64,
    longest_hold_micros: AtomicU64,
    /// Per source line of a call to `update` in harness.rs (`#[track_caller]`)
    sites: Mutex<BTreeMap<u32, Site>>,
    /// The store as last serialised (by `saved` in harness.rs, so without the
    /// text of unsaved prompts), to tell a change from none. Kept here only
    /// to count: the write itself is not skipped (that is MCR-335)
    last_saved: Mutex<Option<Vec<u8>>>,
    /// `Harness::sessions` builds and their time
    session_builds: AtomicU64,
    session_micros: AtomicU64,
    /// Screens read from the runner (its scrollback) and the bytes copied
    screen_reads: AtomicU64,
    screen_bytes: AtomicU64,
    /// Hooks received from hosted sessions
    hooks: AtomicU64,
    /// Runs of `ps` (the process table)
    ps_runs: AtomicU64,
    /// Events read from the runner's watch stream
    runner_events: AtomicU64,
}

fn micros(d: Duration) -> u64 {
    u64::try_from(d.as_micros()).unwrap_or(u64::MAX)
}

fn add(counter: &AtomicU64, n: u64) {
    counter.fetch_add(n, Ordering::Relaxed);
}

/// Adds the time from its start to its drop to a counter.
pub struct Timer<'a> {
    total: &'a AtomicU64,
    start: Instant,
}

impl Drop for Timer<'_> {
    fn drop(&mut self) {
        add(self.total, micros(self.start.elapsed()));
    }
}

impl Perf {
    pub fn new() -> Self {
        Self { started: AtomicU64::new(now_ms()), ..Self::default() }
    }

    /// Compares a serialised store with the one before and keeps it in its
    /// place: whether it changed. The first one after the start counts as a
    /// change, as there is none to compare with.
    pub fn saved(&self, bytes: Vec<u8>, took: Duration) -> bool {
        add(&self.serialise_micros, micros(took));
        let mut last = lock(&self.last_saved);
        let changed = last.as_deref() != Some(bytes.as_slice());
        *last = Some(bytes);
        changed
    }

    pub fn written(&self, bytes: usize, took: Duration) {
        add(&self.writes, 1);
        add(&self.bytes_written, bytes as u64);
        add(&self.write_micros, micros(took));
    }

    /// One `update` at a source line: whether it changed the store (None:
    /// not known, the store was not serialised) and how long it held the lock.
    pub fn update(&self, line: u32, changed: Option<bool>, held: Duration) {
        let changed = changed == Some(true);
        add(&self.updates, 1);
        add(&self.changed, u64::from(changed));
        let held = micros(held);
        add(&self.hold_micros, held);
        self.longest_hold_micros.fetch_max(held, Ordering::Relaxed);
        let mut sites = lock(&self.sites);
        let site = sites.entry(line).or_default();
        site.calls += 1;
        site.changed += u64::from(changed);
    }

    pub fn session_build(&self) -> Timer<'_> {
        add(&self.session_builds, 1);
        Timer { total: &self.session_micros, start: Instant::now() }
    }

    pub fn screen_read(&self, bytes: usize) {
        add(&self.screen_reads, 1);
        add(&self.screen_bytes, bytes as u64);
    }

    pub fn hook(&self) {
        add(&self.hooks, 1);
    }

    pub fn ps_run(&self) {
        add(&self.ps_runs, 1);
    }

    pub fn runner_event(&self) {
        add(&self.runner_events, 1);
    }

    /// The `stats` answer: numbers and source line numbers only.
    pub fn stats(&self) -> Value {
        let get = |c: &AtomicU64| c.load(Ordering::Relaxed);
        let sites: Vec<Value> = lock(&self.sites).iter().map(|(line, s)| json!({"line": line, "calls": s.calls, "changed": s.changed})).collect();
        json!({
            "started": get(&self.started),
            "now": now_ms(),
            "store": {
                "updates": get(&self.updates),
                "changed": get(&self.changed),
                "writes": get(&self.writes),
                "bytesWritten": get(&self.bytes_written),
                "lastBytes": lock(&self.last_saved).as_ref().map_or(0, |b| b.len()),
                "serialiseMicros": get(&self.serialise_micros),
                "writeMicros": get(&self.write_micros),
                "holdMicros": get(&self.hold_micros),
                "longestHoldMicros": get(&self.longest_hold_micros),
                "sites": sites,
            },
            "sessions": {"builds": get(&self.session_builds), "micros": get(&self.session_micros)},
            "screens": {"reads": get(&self.screen_reads), "bytes": get(&self.screen_bytes)},
            "hooks": get(&self.hooks),
            "ps": get(&self.ps_runs),
            "runnerEvents": get(&self.runner_events),
        })
    }
}

/// Every leaf of an answer is a number: no text can be in it.
#[cfg(test)]
pub fn numbers_only(v: &Value) -> bool {
    match v {
        Value::Number(_) => true,
        Value::Object(o) => o.values().all(numbers_only),
        Value::Array(a) => a.iter().all(numbers_only),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_told_from_none_by_the_bytes() {
        let perf = Perf::new();
        assert!(perf.saved(b"{\"a\":1}".to_vec(), Duration::ZERO), "the first has nothing to compare with");
        assert!(!perf.saved(b"{\"a\":1}".to_vec(), Duration::ZERO));
        assert!(perf.saved(b"{\"a\":2}".to_vec(), Duration::ZERO));
        perf.update(7, Some(false), Duration::from_micros(5));
        perf.update(7, Some(true), Duration::from_micros(9));
        perf.update(9, None, Duration::from_micros(1));
        let stats = perf.stats();
        assert!(numbers_only(&stats));
        assert_eq!(stats["store"]["updates"], 3);
        assert_eq!(stats["store"]["changed"], 1);
        assert_eq!(stats["store"]["holdMicros"], 15);
        assert_eq!(stats["store"]["longestHoldMicros"], 9);
        assert_eq!(stats["store"]["lastBytes"], 7);
        assert_eq!(stats["store"]["sites"], json!([{"line": 7, "calls": 2, "changed": 1}, {"line": 9, "calls": 1, "changed": 0}]));
    }

    #[test]
    fn a_timer_adds_its_time_when_dropped() {
        let perf = Perf::new();
        {
            let _t = perf.session_build();
            std::thread::sleep(Duration::from_millis(2));
        }
        let stats = perf.stats();
        assert_eq!(stats["sessions"]["builds"], 1);
        assert!(stats["sessions"]["micros"].as_u64().unwrap() >= 2000);
    }
}
