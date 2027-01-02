//! Skips painting the window background that the page hides, on Wayland.
//!
//! WebKitGTK up to 2.54 redraws the whole view for every frame, and GTK first
//! fills the window's software surface with the theme background. The page then
//! covers all of it, but on a large or HiDPI window the fill is a good part of
//! what a frame costs this process. WebKitGTK versions that redraw only the
//! damaged area make this unnecessary.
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
    // X11 popovers draw on the window's own surface, in an order only GTK's
    // handler knows. On Wayland they have their own.
    if !page.display().backend().is_wayland() {
        return;
    }
    let Some(window) = page
        .toplevel()
        .and_then(|widget| widget.downcast::<gtk::Window>().ok())
    else {
        return;
    };
    // When the page last had to fill the window anew. None once its process is
    // gone, until it loads again.
    let filling = Rc::new(Cell::new(Some(Instant::now())));
    page.connect_map({
        let filling = filling.clone();
        move |_| filling.set(filling.get().map(|_| Instant::now()))
    });
    page.connect_web_process_terminated({
        let filling = filling.clone();
        move |_, _| filling.set(None)
    });
    let page = page.clone();
    let size = Cell::new((0, 0, 0));
    window.connect_draw(move |window, context| {
        let now = (
            page.allocated_width(),
            page.allocated_height(),
            page.scale_factor(),
        );
        let resized = size.replace(now) != now;
        if page.is_loading() || (resized && filling.get().is_some()) {
            filling.set(Some(Instant::now()));
        }
        if filling.get().is_none_or(|since| since.elapsed() < SETTLE) {
            return Propagation::Proceed;
        }
        window.forall(|child| window.propagate_draw(child, context));
        Propagation::Stop
    });
}
