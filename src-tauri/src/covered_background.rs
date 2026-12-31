//! Skips painting the window background that the page hides.
//!
//! WebKitGTK redraws the whole view for every frame, and GTK first fills the
//! window's software surface with the theme background. The page then covers
//! all of it. On a large or HiDPI window that fill is about half of what a
//! frame costs this process. WebKitGTK versions that redraw only the damaged
//! area make this unnecessary.
use gtk::{glib::Propagation, prelude::*};
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};
use webkit2gtk::{WebView, WebViewExt};

/// How long the page gets to fill the window after it loads, is shown or is
/// resized. Until then GTK paints the background, which shows wherever the
/// page doesn't.
const SETTLE: Duration = Duration::from_secs(1);

pub(crate) fn skip(page: &WebView) {
    let Some(window) = page
        .toplevel()
        .and_then(|widget| widget.downcast::<gtk::Window>().ok())
    else {
        return;
    };
    let changed = Rc::new(Cell::new(Instant::now()));
    page.connect_map({
        let changed = changed.clone();
        move |_| changed.set(Instant::now())
    });
    let page = page.clone();
    let size = Cell::new((0, 0, 0));
    window.connect_draw(move |window, context| {
        let now = (
            page.allocated_width(),
            page.allocated_height(),
            page.scale_factor(),
        );
        if size.replace(now) != now || page.is_loading() {
            changed.set(Instant::now());
        }
        if changed.get().elapsed() < SETTLE {
            return Propagation::Proceed;
        }
        // What GTK's own handler does after painting the background.
        window.forall(|child| window.propagate_draw(child, context));
        Propagation::Stop
    });
}
