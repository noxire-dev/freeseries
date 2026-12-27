//! The panel over the tray icon: which output, which mic, how loud, without opening the app. The main window owns
//! the state and sends it here (`flyout_show`); what is clicked goes back as the tray menu's ids do. Made on the first
//! click and hidden, webview included, whenever it loses the focus.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "flyout";
const WIDTH: f64 = 320.0;
const MARGIN: f64 = 12.0;
/// A click on the tray icon takes the focus away first, which hides the panel. That press means "close", not "open again".
const SAME_CLICK: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct Flyout(Mutex<Panel>);

#[derive(Default)]
struct Panel {
    /// What the main window last said there is to show. Null: nothing is set up yet.
    state: serde_json::Value,
    /// Where the icon was clicked, physical pixels.
    icon: (f64, f64),
    wanted: bool,
    /// The page's height once it has measured itself. Until then the window stays hidden.
    height: Option<f64>,
    hidden_at: Option<Instant>,
    /// The panel was open when the icon was pressed, so letting go must not open it.
    closing: bool,
}

/// Where a panel of `size` goes for an icon at `icon`: centred on it, on the side of the screen away from the
/// taskbar's edge, whole inside the work area. All in physical pixels.
fn place(icon: (f64, f64), size: (f64, f64), area: (f64, f64, f64, f64), margin: f64) -> (f64, f64) {
    let (left, top, width, height) = area;
    let within = |at: f64, from: f64, room: f64, own: f64| at.min(from + room - own - margin).max(from + margin);
    let y = if icon.1 < top + height / 2.0 { icon.1 } else { icon.1 - size.1 };
    (within(icon.0 - size.0 / 2.0, left, width, size.0), within(y, top, height, size.1))
}

/// The mouse button went down on the icon. By now the panel may have lost the focus to that press and be gone.
pub fn press(app: &AppHandle) {
    let flyout = app.state::<Flyout>();
    let mut panel = flyout.0.lock().unwrap();
    panel.closing = panel.wanted || panel.hidden_at.is_some_and(|at| at.elapsed() < SAME_CLICK);
}

/// The button was let go. Opens the panel, or closes it. False: there is nothing to show yet, so the app itself should open.
pub fn toggle(app: &AppHandle, icon: PhysicalPosition<f64>) -> bool {
    let flyout = app.state::<Flyout>();
    let mut panel = flyout.0.lock().unwrap();
    if panel.state.is_null() {
        return false;
    }
    if panel.wanted {
        drop(panel);
        hide(app);
        return true;
    }
    if std::mem::take(&mut panel.closing) {
        return true;
    }
    (panel.wanted, panel.icon) = (true, (icon.x, icon.y));
    drop(panel);
    if app.get_webview_window(LABEL).is_some() {
        reveal(app);
    } else {
        // Not here: this is the main thread, and a webview made on it waits for itself.
        let app = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = build(&app) {
                log::warn!("the tray panel didn't open: {e}");
                app.state::<Flyout>().0.lock().unwrap().wanted = false;
            }
        });
    }
    true
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    // WebView2 refuses a second window whose browser arguments differ from the first one's.
    let args = app.config().app.windows.first().and_then(|w| w.additional_browser_args.clone()).unwrap_or_default();
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?flyout".into()))
        .title("FreeSeries")
        .inner_size(WIDTH, 400.0)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x17, 0x18, 0x1b, 0xff))
        .additional_browser_args(&args)
        .build()?;
    Ok(())
}

/// Puts the panel at its icon and shows it, once it is wanted and knows its height.
fn reveal(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let (icon, height) = {
        let panel = app.state::<Flyout>();
        let panel = panel.0.lock().unwrap();
        match (panel.wanted, panel.height) {
            (true, Some(height)) => (panel.icon, height),
            _ => return,
        }
    };
    let Some(monitor) = app.monitor_from_point(icon.0, icon.1).ok().flatten().or(window.primary_monitor().ok().flatten()) else { return };
    let (scale, area) = (monitor.scale_factor(), monitor.work_area());
    let height = height.min(area.size.height as f64 / scale - 2.0 * MARGIN); // the page scrolls when it can't have all it wants
    let size = (WIDTH * scale, height * scale);
    let at = place(icon, size, (area.position.x as f64, area.position.y as f64, area.size.width as f64, area.size.height as f64), MARGIN * scale);
    let _ = window.set_position(PhysicalPosition::new(at.0.round() as i32, at.1.round() as i32));
    let _ = window.set_size(PhysicalSize::new(size.0.round() as u32, size.1.round() as u32));
    if !window.is_visible().unwrap_or(false) {
        let webview: &tauri::Webview<_> = window.as_ref();
        let _ = webview.show();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn hide(app: &AppHandle) {
    {
        let flyout = app.state::<Flyout>();
        let mut panel = flyout.0.lock().unwrap();
        if !panel.wanted {
            return;
        }
        (panel.wanted, panel.hidden_at) = (false, Some(Instant::now()));
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
        let webview: &tauri::Webview<_> = window.as_ref();
        let _ = webview.hide(); // or it keeps painting (see `hide_main`)
    }
}

/// From the main window: what the panel shows from now on.
#[tauri::command]
pub fn flyout_show(app: AppHandle, state: serde_json::Value) {
    app.state::<Flyout>().0.lock().unwrap().state = state.clone();
    let _ = app.emit_to(LABEL, "flyout", state);
}

/// For the panel when it opens the first time.
#[tauri::command]
pub fn flyout_state(app: AppHandle) -> serde_json::Value {
    app.state::<Flyout>().0.lock().unwrap().state.clone()
}

/// The panel's content is this high, in CSS pixels.
#[tauri::command(async)]
pub fn flyout_fit(app: AppHandle, height: f64) {
    app.state::<Flyout>().0.lock().unwrap().height = Some(LogicalSize::new(WIDTH, height.clamp(80.0, 2000.0)).height);
    reveal(&app);
}

#[tauri::command(async)]
pub fn flyout_hide(app: AppHandle) {
    hide(&app);
}

/// Something in the panel was clicked: the main window knows what it means.
#[tauri::command]
pub fn flyout_pick(app: AppHandle, id: String) {
    let _ = app.emit("tray", id);
}

#[cfg(test)]
mod tests {
    use super::place;

    #[test]
    fn the_panel_stays_whole_on_the_screen_of_its_icon() {
        let (size, area) = ((320.0, 400.0), (0.0, 0.0, 1920.0, 1032.0)); // the taskbar's 48 px at the bottom
        assert_eq!(place((1500.0, 1056.0), size, area, 12.0), (1340.0, 620.0), "over the icon, clear of the taskbar");
        assert_eq!(place((1910.0, 1056.0), size, area, 12.0).0, 1588.0, "not off the right edge");
        assert_eq!(place((1500.0, 24.0), size, (0.0, 48.0, 1920.0, 1032.0), 12.0).1, 60.0, "a taskbar at the top");
        assert_eq!(place((-900.0, 1056.0), size, (-1920.0, 0.0, 1920.0, 1032.0), 12.0), (-1060.0, 620.0), "a second screen to the left");
        assert_eq!(place((1500.0, 700.0), (320.0, 900.0), (0.0, 0.0, 1920.0, 600.0), 12.0).1, 12.0, "too high for the screen: the top shows");
    }
}
