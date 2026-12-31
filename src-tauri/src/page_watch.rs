//! Ends the main page's web content process when the page stops answering.
//!
//! A page can stay alive yet stop running the scripts the app sends it, and
//! anything that waits on the page then hangs. A main-thread timer asks it for
//! a trivial result, one question at a time. After five minutes of checks
//! with no answer it kills the process, and `page_recovery` takes over.
//!
//! The page is left alone when silence has another explanation: it is loading,
//! a native dialog is open, or a Web Inspector could have paused it. It is
//! also left alone until it has answered once, and time the Mac or Buzz spent
//! not running does not count.

use crate::webkit_reaper::Process;
use std::time::Duration;

/// The time between checks.
const INTERVAL: Duration = Duration::from_secs(10);
/// Checks a page may go without answering: five minutes.
const SILENT_LIMIT: u32 = 30;
/// A longer wait between checks means the Mac slept or Buzz could not run.
const MAX_GAP: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Wait,
    Ask(u64),
    End(Process),
}

#[derive(Default)]
struct Watch {
    page: Option<Process>,
    /// The question still waiting for its result.
    asked: Option<u64>,
    questions: u64,
    heard: bool,
    silent: u32,
}

impl Watch {
    /// One check. `page` is the main page's process, `excused` says that the
    /// page may be silent for a good reason, and `gap` is the time since the
    /// previous check.
    fn check(&mut self, page: Option<Process>, excused: bool, gap: Duration) -> Step {
        // An unreadable sample says nothing, so only another process starts over.
        if page.is_some() && page != self.page {
            self.forget(page);
        }
        if page.is_none() || excused || gap > MAX_GAP {
            self.silent = 0;
            return Step::Wait;
        }
        if self.heard {
            self.silent += 1;
        }
        // The check that asked is counted too, hence `>`.
        if let Some(page) = page.filter(|_| self.silent > SILENT_LIMIT) {
            // A process that survives this is ended again after the same wait.
            self.silent = 0;
            return Step::End(page);
        }
        if self.asked.is_some() {
            return Step::Wait;
        }
        self.questions += 1;
        self.asked = Some(self.questions);
        Step::Ask(self.questions)
    }

    /// The result of `question`. A failed one is not an answer, but lets the
    /// next check ask again.
    fn answered(&mut self, question: u64, succeeded: bool) {
        if self.asked != Some(question) {
            return;
        }
        self.asked = None;
        if succeeded {
            self.heard = true;
            self.silent = 0;
        }
    }

    fn forget(&mut self, page: Option<Process>) {
        *self = Self {
            page,
            questions: self.questions,
            ..Self::default()
        };
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos::install;

#[cfg(target_os = "macos")]
mod macos {
    use std::{cell::RefCell, ptr::NonNull, rc::Rc, time::SystemTime};

    use block2::RcBlock;
    use objc2::{
        msg_send,
        rc::{Retained, Weak},
        runtime::{AnyObject, Bool},
        sel, MainThreadMarker,
    };
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{ns_string, NSError, NSObjectProtocol, NSTimer};
    use objc2_web_kit::WKWebView;
    use tauri::{AppHandle, Manager, Runtime};

    use super::{Step, Watch, INTERVAL, MAX_GAP};
    use crate::webkit_reaper::{
        macos::{log, process},
        Process,
    };

    /// The executables of WebKit's web content processes. Lockdown Mode and
    /// hardened pages use their own.
    const CONTENT_BINARIES: [&[u8]; 3] = [
        b"/com.apple.WebKit.WebContent",
        b"/com.apple.WebKit.WebContent.CaptivePortal",
        b"/com.apple.WebKit.WebContent.EnhancedSecurity",
    ];

    fn content(webview: &WKWebView) -> Option<Process> {
        // SAFETY: selector availability is checked at install. The pid is 0
        // while WebKit has no such launched process.
        let pid: libc::pid_t = unsafe { msg_send![webview, _webProcessIdentifier] };
        if pid <= 0 {
            return None;
        }
        CONTENT_BINARIES
            .iter()
            .find_map(|binary| process(pid, binary))
    }

    fn dialog_open(webview: &WKWebView) -> bool {
        let Some(marker) = MainThreadMarker::new() else {
            return true;
        };
        NSApplication::sharedApplication(marker)
            .modalWindow()
            .is_some()
            || webview
                .window()
                .is_some_and(|window| window.attachedSheet().is_some())
    }

    /// A breakpoint stops the page's scripts. Safari's Web Inspector does not
    /// report whether it is attached, so any inspectable page counts.
    fn may_be_debugged(webview: &WKWebView) -> bool {
        // SAFETY: the macOS 13.3 selector is checked before it is used.
        if webview.respondsToSelector(sel!(isInspectable)) && unsafe { webview.isInspectable() } {
            return true;
        }
        if !webview.respondsToSelector(sel!(_inspector)) {
            return false;
        }
        // SAFETY: `_inspector` returns an object or nil.
        let inspector: Option<Retained<AnyObject>> = unsafe { msg_send![webview, _inspector] };
        inspector.is_some_and(|inspector| {
            // SAFETY: `respondsToSelector:` takes a selector and returns a BOOL.
            let known: Bool =
                unsafe { msg_send![&*inspector, respondsToSelector: sel!(isConnected)] };
            // An inspector that cannot be asked counts as connected.
            // SAFETY: `_WKInspector` declares `isConnected` as a BOOL, checked above.
            !known.as_bool() || unsafe { msg_send![&*inspector, isConnected] }
        })
    }

    fn ask(webview: &WKWebView, watch: &Rc<RefCell<Watch>>, question: u64) {
        let watch = Rc::clone(watch);
        let answer = RcBlock::new(move |_: *mut AnyObject, error: *mut NSError| {
            watch.borrow_mut().answered(question, error.is_null());
        });
        // SAFETY: the timer runs on the main thread with a live WKWebView, and
        // WebKit calls the handler there.
        unsafe { webview.evaluateJavaScript_completionHandler(ns_string!("0"), Some(&answer)) };
    }

    fn end(webview: &WKWebView, page: Process) {
        // Recheck at the signal boundary that this is still the page's process.
        if content(webview) != Some(page) {
            log("Skipped ending the unanswering web page process because it had changed");
            return;
        }
        // SAFETY: `kill` takes no pointers.
        if unsafe { libc::kill(page.pid, libc::SIGKILL) } == 0 {
            log(&format!(
                "Killed WebKit web content process {} because the page stopped answering",
                page.pid
            ));
        } else {
            log(&format!(
                "Could not kill unanswering WebKit web content process {}: {}",
                page.pid,
                std::io::Error::last_os_error()
            ));
        }
    }

    pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) {
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let installed = window.with_webview(|webview| {
            // SAFETY: Wry's macOS webview is a WKWebView.
            let webview = unsafe { &*webview.inner().cast::<WKWebView>() };
            if !webview.respondsToSelector(sel!(_webProcessIdentifier)) {
                log("This WebKit does not report its processes; not watching the page");
                return;
            }
            let webview = Weak::from(webview);
            let watch = Rc::new(RefCell::new(Watch::default()));
            let last = RefCell::new(SystemTime::now());
            let check = RcBlock::new(move |timer: NonNull<NSTimer>| {
                let Some(webview) = webview.load() else {
                    // SAFETY: the run loop supplies its live timer.
                    unsafe { timer.as_ref() }.invalidate();
                    return;
                };
                // Wall time, which unlike `Instant` moves on while the Mac
                // sleeps. A clock set backwards counts as a gap too.
                let now = SystemTime::now();
                let gap = now
                    .duration_since(last.replace(now))
                    .unwrap_or(MAX_GAP + MAX_GAP);
                // SAFETY: the timer runs on the main thread with a live WKWebView.
                let excused = unsafe { webview.isLoading() }
                    || dialog_open(&webview)
                    || may_be_debugged(&webview);
                let page = content(&webview);
                let step = watch.borrow_mut().check(page, excused, gap);
                match step {
                    Step::Wait => {}
                    Step::Ask(question) => ask(&webview, &watch, question),
                    Step::End(page) => end(&webview, page),
                }
            });
            // SAFETY: the block only runs on this thread, the main thread,
            // whose run loop keeps the timer for the whole app.
            unsafe {
                NSTimer::scheduledTimerWithTimeInterval_repeats_block(
                    INTERVAL.as_secs_f64(),
                    true,
                    &check,
                )
            };
        });
        if let Err(error) = installed {
            log(&format!("Could not watch the web page: {error}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: Process = Process {
        pid: 41,
        started: (100, 0),
    };
    const NEXT: Process = Process {
        pid: 42,
        started: (200, 0),
    };
    const TICK: Duration = INTERVAL;

    fn check(watch: &mut Watch) -> Step {
        watch.check(Some(PAGE), false, TICK)
    }

    /// A watch whose page answered once and then left a question unanswered.
    fn silent_page() -> (Watch, u64) {
        let mut watch = Watch::default();
        let Step::Ask(first) = check(&mut watch) else {
            panic!("expected a question");
        };
        watch.answered(first, true);
        let Step::Ask(open) = check(&mut watch) else {
            panic!("expected a question");
        };
        (watch, open)
    }

    /// Checks until one short of the limit, expecting no second question.
    fn wait_almost_to_the_limit(watch: &mut Watch) {
        for _ in 0..SILENT_LIMIT - 1 {
            assert_eq!(check(watch), Step::Wait);
        }
    }

    #[test]
    fn ends_a_page_five_minutes_after_its_unanswered_question() {
        let (mut watch, _) = silent_page();
        for _ in 1..5 * 60 / TICK.as_secs() {
            assert_eq!(check(&mut watch), Step::Wait);
        }
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn a_process_that_survives_is_ended_again_without_a_second_question() {
        let (mut watch, _) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::End(PAGE));
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::Wait);
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn an_unreadable_process_restarts_the_wait_and_keeps_the_question() {
        let (mut watch, _) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(watch.check(None, false, TICK), Step::Wait);
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::Wait);
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn leaves_an_answering_page_alone() {
        let mut watch = Watch::default();
        for _ in 0..SILENT_LIMIT * 3 {
            let Step::Ask(question) = check(&mut watch) else {
                panic!("expected a question");
            };
            watch.answered(question, true);
        }
    }

    #[test]
    fn a_busy_page_that_answers_late_starts_over() {
        let (mut watch, open) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        watch.answered(open, true);
        assert!(matches!(check(&mut watch), Step::Ask(_)));
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn never_ends_a_page_that_has_not_answered() {
        let mut watch = Watch::default();
        assert!(matches!(check(&mut watch), Step::Ask(_)));
        for _ in 0..SILENT_LIMIT * 3 {
            assert_eq!(check(&mut watch), Step::Wait);
        }
    }

    #[test]
    fn a_loading_page_dialog_or_inspector_restarts_the_wait() {
        let (mut watch, _) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        for _ in 0..SILENT_LIMIT * 3 {
            assert_eq!(watch.check(Some(PAGE), true, TICK), Step::Wait);
        }
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::Wait);
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn a_gap_over_a_minute_restarts_the_wait() {
        let (mut watch, _) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        let asleep = Duration::from_secs(61);
        assert_eq!(watch.check(Some(PAGE), false, asleep), Step::Wait);
        wait_almost_to_the_limit(&mut watch);
        assert_eq!(check(&mut watch), Step::Wait);
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }

    #[test]
    fn a_new_process_starts_over_and_ignores_the_old_question() {
        let (mut watch, open) = silent_page();
        wait_almost_to_the_limit(&mut watch);
        let Step::Ask(question) = watch.check(Some(NEXT), false, TICK) else {
            panic!("expected a question for the new process");
        };
        assert_ne!(question, open);
        watch.answered(open, true);
        for _ in 0..SILENT_LIMIT * 3 {
            assert_eq!(watch.check(Some(NEXT), false, TICK), Step::Wait);
        }
    }

    #[test]
    fn a_page_without_a_process_is_left_alone() {
        let (mut watch, _) = silent_page();
        for _ in 0..SILENT_LIMIT * 3 {
            assert_eq!(watch.check(None, false, TICK), Step::Wait);
        }
    }

    #[test]
    fn a_failed_question_is_asked_again_but_does_not_count_as_an_answer() {
        let (mut watch, mut question) = silent_page();
        for _ in 0..SILENT_LIMIT - 1 {
            watch.answered(question, false);
            let Step::Ask(next) = check(&mut watch) else {
                panic!("expected a question");
            };
            question = next;
        }
        assert_eq!(check(&mut watch), Step::End(PAGE));
    }
}
