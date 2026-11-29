//! macOS banners under the app's own name, and the banner hold (MCR-180).
//!
//! Posting (the harness service, `post`): a banner about a session names it
//! in its request identifier, `session/<id>/<random>`, and groups by it. No
//! prompt or command text is in the identifier.
//!
//! The hold (the app, `Hold`): a click on a banner that macOS hands to the
//! app issues a token (`clicked`), stamped with a monotonic clock. While it
//! stands, the two commands the page sends without the operator doing
//! anything ask it before anything leaves (`gate`): `harness_ack` is refused,
//! and `terminal_input` refuses the reports that speak for the operator's
//! presence (focus and mouse reports). Keys pass: a key after the click comes
//! with a key-down that ended the hold first, so a key that meets the hold was
//! typed before the click. A newer click replaces the token and keeps the
//! hold. Only the operator's own input ends it, as an `NSEvent` local monitor
//! sees it (`operator_input`): a key-down or a scroll ends it for
//! acknowledgements, and keys still reach no session until a click
//! (`Unclicked`), so a key that ended the hold, and the Enter after it, cannot
//! answer a menu in a terminal nobody clicked into. A click ends it whole.
//! Without the monitor the app issues no token at all (`Hold::armed`): a hold
//! nothing could end must never stand.
//!
//! The token is the app process's memory only: it is never written to a
//! store, and neither the runner's nor the service's protocol carries it.

use serde::Serialize;
use std::sync::Mutex;

/// The refusal of an automatic acknowledgement or a presence report while a
/// banner's hold stands. The page takes it quietly where it sent on its own,
/// and shows it where the operator asked (`isHeldRefusal` in bannerHold.ts).
pub const HELD: &str = "Held: a banner brought Agent MCR forward. Nothing is sent on your behalf until you click, type or scroll in the app.";
/// The refusal of a key typed after the hold ended without a click.
pub const CLICK_FIRST: &str = "Click into the terminal to type there: a banner brought Agent MCR forward, and keys reach a session only after a click.";
/// The page's event: a `Snapshot` of the hold whenever it changes.
pub const EVENT: &str = "harness-banner";

/// Request identifiers of banners about a session: `session/<id>/<random>`.
const SESSION_PREFIX: &str = "session/";

/// The request identifier of a banner, naming its session if it has one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn identifier(session: Option<&str>, random: &str) -> String {
    match session.filter(|s| !s.is_empty() && !s.contains('/')) {
        Some(s) => format!("{SESSION_PREFIX}{s}/{random}"),
        None => random.to_string(),
    }
}

/// The session a banner's request identifier names.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn session_of(identifier: &str) -> Option<&str> {
    let rest = identifier.strip_prefix(SESSION_PREFIX)?;
    let (session, _) = rest.split_once('/')?;
    (!session.is_empty()).then_some(session)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A monotonic time in nanoseconds (macOS: `CLOCK_UPTIME_RAW`, since boot;
/// the clock a later service route can share). No wall clock: one set back
/// would misorder the clicks.
pub fn stamp() -> u64 {
    #[cfg(target_os = "macos")]
    {
        let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        if unsafe { libc::clock_gettime(libc::CLOCK_UPTIME_RAW, &mut t) } == 0 {
            return t.tv_sec as u64 * 1_000_000_000 + t.tv_nsec as u64;
        }
    }
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_nanos() as u64 + 1
}

/// What xterm sends by itself, nobody having typed it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Report {
    /// Focus reports (`CSI I`, `CSI O`) and mouse reports (`CSI <`, `CSI M`):
    /// they say the operator is there and looking
    Presence,
    /// Answers to the agent's questions: cursor position `CSI … R`, device
    /// attributes `CSI … c`, mode and status reports `CSI … y` and `CSI … n`,
    /// window reports `CSI … t`, colours `OSC`, `DCS`
    Answer,
}

/// Whether one chunk of terminal input is a report xterm made, and which.
pub fn report_kind(data: &str) -> Option<Report> {
    if data == "\x1b[I" || data == "\x1b[O" || data.starts_with("\x1b[<") || data.starts_with("\x1b[M") {
        Some(Report::Presence)
    } else if ["\x1b]", "\x1bP"].iter().any(|start| data.starts_with(start)) || (data.starts_with("\x1b[") && data.len() > 3 && data.ends_with(['R', 'c', 'y', 'n', 't'])) {
        Some(Report::Answer)
    } else {
        None
    }
}

/// The operator's own input, as the app's `NSEvent` monitor sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Key,
    Click,
    Scroll,
}

/// The input an `NSEvent` type is, by its raw value (`NSEventType`); none
/// for anything else (moves, drags, a modifier alone, app-defined events).
pub fn input_of(event_type: usize) -> Option<Input> {
    match event_type {
        10 => Some(Input::Key),
        // left, right and other mouse down
        1 | 3 | 25 => Some(Input::Click),
        22 => Some(Input::Scroll),
        _ => None,
    }
}

/// An exit the gate is asked about.
#[derive(Clone, Copy, Debug)]
pub enum Exit<'a> {
    /// `harness_ack`
    Ack,
    /// `terminal_input`, with its bytes
    Write(&'a str),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    /// No hold
    Open,
    /// A banner click stands, and the operator has not acted since
    Held,
    /// The operator typed or scrolled since, and has not clicked: keys reach no session yet
    Unclicked,
}

/// The hold as the page is told it: `held` while acknowledgements and focus
/// are held, with the session the click is about. `at` grows with every change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Snapshot {
    pub at: u64,
    pub held: bool,
    pub session: Option<String>,
}

/// The app's banner hold. One per process (`HOLD`); tests make their own.
#[derive(Debug)]
pub struct Hold {
    /// The input monitor is installed: without it nothing could end a hold
    armed: bool,
    state: State,
    session: Option<String>,
    at: u64,
}

impl Hold {
    pub const fn new() -> Self {
        Hold { armed: false, state: State::Open, session: None, at: 0 }
    }

    /// The operator's input can be seen: clicks may issue a token from now on.
    pub fn arm(&mut self) {
        self.armed = true;
    }

    /// A click on a banner at `at`, about `session` or none: the token, or
    /// nothing when no monitor could end it or a newer click came first.
    pub fn click(&mut self, session: Option<String>, at: u64) -> Option<Snapshot> {
        if !self.armed || at <= self.at {
            return None;
        }
        self.state = State::Held;
        self.session = session;
        self.at = at;
        Some(self.snapshot())
    }

    /// The operator's own input at `at`: the page's word when the hold on
    /// acknowledgements and focus ended with it.
    pub fn input(&mut self, input: Input, at: u64) -> Option<Snapshot> {
        let held = self.state == State::Held;
        self.state = match (self.state, input) {
            (State::Open, _) => return None,
            (_, Input::Click) => State::Open,
            (_, Input::Key | Input::Scroll) => State::Unclicked,
        };
        if !held {
            return None;
        }
        self.session = None;
        self.at = at.max(self.at + 1);
        Some(self.snapshot())
    }

    pub fn snapshot(&self) -> Snapshot {
        let held = self.state == State::Held;
        Snapshot { at: self.at, held, session: if held { self.session.clone() } else { None } }
    }

    /// Whether `exit` may leave now; the refusal's words when not.
    pub fn check(&self, exit: Exit) -> Result<(), &'static str> {
        match (self.state, exit) {
            (State::Open, _) => Ok(()),
            (State::Held, Exit::Ack) => Err(HELD),
            (State::Unclicked, Exit::Ack) => Ok(()),
            (state, Exit::Write(data)) => match (state, report_kind(data)) {
                (_, Some(Report::Presence)) => Err(HELD),
                // A key that meets the hold was typed before the click; the terminal's answers go as ever
                (State::Held, _) | (_, Some(Report::Answer)) => Ok(()),
                _ => Err(CLICK_FIRST),
            },
        }
    }
}

impl Default for Hold {
    fn default() -> Self {
        Self::new()
    }
}

/// The app's hold. The service never issues or reads one.
static HOLD: Mutex<Hold> = Mutex::new(Hold::new());

/// The one check before an exit leaves the app: `harness_ack` and `terminal_input` ask it first.
pub fn gate(exit: Exit) -> Result<(), String> {
    lock(&HOLD).check(exit).map_err(str::to_owned)
}

/// The hold as it is now, for the page (`harness_banner`, and every list read).
pub fn current() -> Snapshot {
    lock(&HOLD).snapshot()
}

/// A banner click the app's delegate heard: the token, if one is issued.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn clicked(session: Option<String>, at: u64) -> Option<Snapshot> {
    lock(&HOLD).click(session, at)
}

/// The operator's own input: the page's word when the hold ended with it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn operator_input(input: Input) -> Option<Snapshot> {
    lock(&HOLD).input(input, stamp())
}

/// After a token was issued: the page hears of it first, and only then does
/// the window come forward, for a click about a session. So whatever the
/// window's coming forward makes the page send meets the token.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn present(snapshot: &Snapshot, tell: impl FnOnce(&Snapshot), bring_forward: impl FnOnce()) {
    tell(snapshot);
    if snapshot.session.is_some() {
        bring_forward();
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_app_kit::{NSEvent, NSEventMask};
    use objc2_foundation::{NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::ptr::NonNull;

    /// The notification centre raises an exception in a process outside an app bundle
    pub fn bundled() -> bool {
        std::env::current_exe().ok().is_some_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
    }

    pub struct Ivars {
        clicked: Box<dyn Fn(Option<String>, u64) + Send + Sync>,
    }

    define_class!(
        // The centre calls it on a queue of its own, not on the main thread
        #[unsafe(super(NSObject))]
        #[name = "AgentMcrBannerDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                // A click on the banner itself; a dismissal or another action opens nothing
                let default = unsafe { UNNotificationDefaultActionIdentifier };
                if response.actionIdentifier().isEqualToString(default) {
                    let at = super::stamp();
                    let id = response.notification().request().identifier().to_string();
                    (self.ivars().clicked)(super::session_of(&id).map(str::to_owned), at);
                }
                done.call(());
            }

            // A delegate without this hides a banner while the app is in front
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification, show: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                show.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
            }
        }
    );

    /// Hear clicks on this bundle's banners that macOS hands to this process.
    /// Call it early: a click that launches the app is handed over at launch.
    pub fn listen(clicked: Box<dyn Fn(Option<String>, u64) + Send + Sync>) {
        if !bundled() {
            return;
        }
        let this = Delegate::alloc().set_ivars(Ivars { clicked });
        let delegate: Retained<Delegate> = unsafe { msg_send![super(this), init] };
        UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The centre holds its delegate weakly: this one lives as long as the process
        std::mem::forget(delegate);
    }

    /// See the operator's keys, clicks and scrolls in every window of the
    /// app, before AppKit hands them on. Main thread only. Whether the monitor
    /// is in place.
    pub fn watch(input: Box<dyn Fn(super::Input)>) -> bool {
        let mask = NSEventMask::KeyDown | NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::OtherMouseDown | NSEventMask::ScrollWheel;
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            if let Some(kind) = super::input_of(unsafe { event.as_ref() }.r#type().0) {
                input(kind);
            }
            // Every event goes on as it came
            event.as_ptr()
        });
        match unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) } {
            Some(monitor) => {
                // Kept for the life of the process
                std::mem::forget(monitor);
                true
            }
            None => false,
        }
    }

    #[allow(unused_unsafe)]
    pub fn post(title: &str, text: &str, session: Option<&str>) {
        if !bundled() {
            return;
        }
        unsafe {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(title));
            content.setBody(&NSString::from_str(text));
            content.setSound(Some(&UNNotificationSound::defaultSound()));
            // One session's banners stay together in Notification Centre
            if let Some(session) = session {
                content.setThreadIdentifier(&NSString::from_str(session));
            }
            let id = super::identifier(session, &crate::runner::random_id());
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &content, None);
            let adder = center.clone();
            // macOS asks the person once; later calls return the stored answer
            let decided = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
                if granted.as_bool() {
                    adder.addNotificationRequest_withCompletionHandler(&request, None);
                } else {
                    eprintln!("harness: notifications are not allowed for Agent MCR");
                }
            });
            center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &decided);
        }
    }
}

/// Post a banner; `session` is the one a click on it opens.
pub fn post(title: &str, text: &str, session: Option<&str>) {
    #[cfg(target_os = "macos")]
    mac::post(title, &text.chars().take(200).collect::<String>(), session);
    #[cfg(not(target_os = "macos"))]
    let _ = (title, text, session);
}

/// In the app, on the main thread at setup: watch the operator's input,
/// then hear clicks. The hold is armed only when the monitor is in place;
/// otherwise a click issues no token and opens nothing, as before MCR-180,
/// and one line says why.
#[cfg(target_os = "macos")]
pub fn listen_in_app(input: impl Fn(Input) + 'static, clicked: impl Fn(Option<String>, u64) + Send + Sync + 'static) {
    if !mac::bundled() {
        return;
    }
    if mac::watch(Box::new(input)) {
        lock(&HOLD).arm();
    } else {
        eprintln!("banner hold: the input monitor could not be installed; a banner click opens no session");
    }
    mac::listen(Box::new(clicked));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_banner_about_a_session_names_it_in_its_identifier() {
        let id = identifier(Some("29cc09974512"), "r1");
        assert_eq!(id, "session/29cc09974512/r1");
        assert_eq!(session_of(&id), Some("29cc09974512"));
        // One about no session, or about a name that would not parse back, opens nothing
        assert_eq!(identifier(None, "r2"), "r2");
        assert_eq!(identifier(Some(""), "r3"), "r3");
        assert_eq!(identifier(Some("a/b"), "r4"), "r4");
        assert_eq!(session_of("r2"), None);
        assert_eq!(session_of("session//r5"), None);
        assert_eq!(session_of("session/x"), None);
    }

    fn armed() -> Hold {
        let mut hold = Hold::new();
        hold.arm();
        hold
    }

    /// The shared table (banner_cases.json): the page's fake gate runs the same cases
    #[test]
    fn the_hold_follows_the_shared_cases() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("banner_cases.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let mut hold = Hold::new();
            if case["armed"] != false {
                hold.arm();
            }
            let mut clock = 0;
            for (i, step) in case["steps"].as_array().unwrap().iter().enumerate() {
                clock += 10;
                let at = step["at"].as_u64().unwrap_or(clock);
                let place = format!("{name}, step {i}: {step}");
                if let Some(click) = step.get("click") {
                    let issued = hold.click(click.as_str().map(str::to_owned), at);
                    assert_eq!(issued.is_some(), step["issued"] != false, "{place}");
                } else if let Some(input) = step["input"].as_str() {
                    let input = match input { "key" => Input::Key, "click" => Input::Click, "scroll" => Input::Scroll, other => panic!("{other}") };
                    hold.input(input, at);
                } else {
                    let exit = if step["ack"] == true { Exit::Ack } else { Exit::Write(step["write"].as_str().unwrap()) };
                    let expect = step["expect"].as_str().unwrap();
                    let got = match hold.check(exit) { Ok(()) => "allow", Err(HELD) => "held", Err(CLICK_FIRST) => "click", Err(other) => panic!("{other}") };
                    assert_eq!(got, expect, "{place}");
                }
                if let Some(held) = step["held"].as_bool() {
                    assert_eq!(hold.snapshot().held, held, "{place}");
                }
                if let Some(session) = step.get("session") {
                    assert_eq!(hold.snapshot().session.as_deref(), session.as_str(), "{place}");
                }
            }
        }
    }

    #[test]
    fn a_click_issues_nothing_without_the_monitor_so_no_hold_stands_that_nothing_can_end() {
        let mut hold = Hold::new();
        assert_eq!(hold.click(Some("r2".into()), 5), None);
        assert_eq!(hold.snapshot(), Snapshot { at: 0, held: false, session: None });
        assert_eq!(hold.check(Exit::Ack), Ok(()));
        assert_eq!(hold.check(Exit::Write("\x1b[I")), Ok(()));
    }

    #[test]
    fn the_page_is_told_each_change_of_the_hold_with_a_growing_stamp() {
        let mut hold = armed();
        let first = hold.click(Some("r2".into()), 100).unwrap();
        assert_eq!(first, Snapshot { at: 100, held: true, session: Some("r2".into()) });
        // An older click than the token, or one at the same time, issues nothing
        assert_eq!(hold.click(Some("r3".into()), 100), None);
        // A newer one about no session replaces the target and keeps the hold
        let second = hold.click(None, 150).unwrap();
        assert_eq!(second, Snapshot { at: 150, held: true, session: None });
        // The end of the hold has a later stamp, even from a clock that read earlier
        let ended = hold.input(Input::Key, 120).unwrap();
        assert_eq!(ended, Snapshot { at: 151, held: false, session: None });
        // A key after that says nothing new to the page, nor does the click that opens the keys
        assert_eq!(hold.input(Input::Key, 200), None);
        assert_eq!(hold.input(Input::Click, 210), None);
        assert_eq!(hold.input(Input::Click, 220), None);
        assert_eq!(hold.snapshot().at, 151);
    }

    #[test]
    fn a_window_comes_forward_only_after_the_page_has_the_token() {
        let mut hold = armed();
        let order = std::cell::RefCell::new(Vec::new());
        let snapshot = hold.click(Some("r2".into()), 10).unwrap();
        present(&snapshot, |s| order.borrow_mut().push(format!("tell {}", s.at)), || order.borrow_mut().push("forward".into()));
        assert_eq!(*order.borrow(), ["tell 10", "forward"]);
        // A click about no session tells the page and leaves the window where it is
        order.borrow_mut().clear();
        let snapshot = hold.click(None, 20).unwrap();
        present(&snapshot, |s| order.borrow_mut().push(format!("tell {}", s.at)), || order.borrow_mut().push("forward".into()));
        assert_eq!(*order.borrow(), ["tell 20"]);
    }

    #[test]
    fn the_operators_input_is_a_key_a_click_or_a_scroll_and_nothing_else() {
        assert_eq!(input_of(10), Some(Input::Key));
        for click in [1, 3, 25] {
            assert_eq!(input_of(click), Some(Input::Click));
        }
        assert_eq!(input_of(22), Some(Input::Scroll));
        // Up, moves, drags, a modifier alone (Cmd-Tab), app and system events
        for other in [2, 4, 5, 6, 7, 11, 12, 13, 14, 15, 26, 27] {
            assert_eq!(input_of(other), None, "{other}");
        }
    }

    #[test]
    fn reports_are_told_from_keys() {
        for presence in ["\x1b[I", "\x1b[O", "\x1b[<0;10;5M", "\x1b[<64;1;1m", "\x1b[M !!"] {
            assert_eq!(report_kind(presence), Some(Report::Presence), "{presence:?}");
        }
        for answer in ["\x1b[12;40R", "\x1b[?62;22c", "\x1b[>0;276;0c", "\x1b[?2004;1$y", "\x1b[0n", "\x1b[8;24;80t", "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\", "\x1bP1$r0m\x1b\\"] {
            assert_eq!(report_kind(answer), Some(Report::Answer), "{answer:?}");
        }
        for key in ["2", "\r", "a", "\x1b[A", "\x1bOA", "\x1b[Z", "\x1b[15~", "\x1b", "\x7f", "\x03", "\x1b[200~text\x1b[201~"] {
            assert_eq!(report_kind(key), None, "{key:?}");
        }
    }

    #[test]
    fn the_refusals_say_whether_the_page_may_take_them_quietly() {
        // bannerHold.ts takes a refusal that starts with "Held:" quietly where the page sent on its own
        assert!(HELD.starts_with("Held:"));
        assert!(!CLICK_FIRST.starts_with("Held:"));
    }
}
