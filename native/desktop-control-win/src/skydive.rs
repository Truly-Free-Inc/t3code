use serde_json::Value;
use std::sync::Mutex;

// Windows virtual keys in press order. Release in reverse, leaving held modifiers alone.
pub fn shortcut(name: &str) -> Option<&'static [u16]> {
    const WIN: u16 = 0x5b;
    const CTRL: u16 = 0x11;
    const SHIFT: u16 = 0x10;
    const ALT: u16 = 0x12;
    const TAB: u16 = 9;
    Some(match name {
        "spotlight" | "spotlight_window" => &[WIN, b'S' as u16],
        "mission_control" | "application_windows" => &[WIN, TAB],
        "show_desktop" => &[WIN, b'D' as u16],
        "space_left" => &[CTRL, WIN, 0x25],
        "space_right" => &[CTRL, WIN, 0x27],
        "screenshot"
        | "screenshot_to_clipboard"
        | "screenshot_region"
        | "screenshot_region_to_clipboard" => &[WIN, SHIFT, b'S' as u16],
        "character_viewer" => &[WIN, 0xbe],
        "focus_dock" => &[WIN, b'T' as u16],
        "focus_status_items" => &[WIN, b'B' as u16],
        "focus_menu_bar" => &[ALT],
        "focus_next_window" => &[ALT, TAB],
        "focus_next_control" => &[TAB],
        "zoom_in" => &[WIN, 0xbb],
        "zoom_out" => &[WIN, 0xbd],
        "toggle_voice_over" => &[CTRL, WIN, 0x0d],
        "next_input_source" => &[WIN, 0x20],
        "previous_input_source" => &[WIN, SHIFT, 0x20],
        "help" => &[0x70],
        _ => return None,
    })
}

pub fn cancels_review(line: &str) -> bool {
    let Ok(request) = serde_json::from_str::<Value>(line) else {
        return false;
    };
    request["op"]=="act" && request["steps"].as_array().is_some_and(|steps|
        matches!(steps.as_slice(), [step] if step["kind"]=="confirm" && step["cancel"]==true))
}

pub enum Review {
    Idle,
    Opening,
    Waiting(Rect),
    Done(&'static str),
}
impl Review {
    pub fn accept(&mut self, click: Option<(i32, i32)>) -> bool {
        let Review::Waiting(rect) = *self else {
            return false;
        };
        if click.is_some_and(|p| !contains(rect, p)) {
            return false;
        }
        *self = Review::Done(if click.is_some() {
            "user clicked to continue"
        } else {
            "user pressed Tab to continue"
        });
        true
    }
}

pub type Rect = (i32, i32, i32, i32);

pub fn pill_bounds(
    (x, y): (i32, i32),
    (left, top, w, h): Rect,
    scale: f64,
    letters: usize,
) -> Rect {
    let px = |v: f64| (v * scale).round() as i32;
    let width = px((96. + letters as f64 * 7.).clamp(120., 320.)).min(w);
    let height = px(32.).min(h);
    (
        (x + px(12.)).clamp(left, left + w - width),
        (y + px(13.)).clamp(top, top + h - height),
        width,
        height,
    )
}

pub fn contains((x, y, w, h): Rect, (a, b): (i32, i32)) -> bool {
    (x..x + w).contains(&a) && (y..y + h).contains(&b)
}

#[derive(Clone, Copy)]
pub enum Pace {
    Balanced,
    Deliberate,
    Fast,
}

impl Pace {
    pub fn parse(value: Option<&Value>) -> Option<Pace> {
        match value.and_then(Value::as_str) {
            Some("balanced") => Some(Pace::Balanced),
            Some("deliberate") => Some(Pace::Deliberate),
            Some("fast") => Some(Pace::Fast),
            _ => None,
        }
    }
}

pub static PACE: Mutex<Pace> = Mutex::new(Pace::Balanced);

pub fn move_duration(
    distance: f64,
    pace: Option<Pace>,
    speed: Option<f64>,
    ms: Option<f64>,
) -> f64 {
    if distance < 1.0 {
        return 0.0;
    }
    if let Some(ms) = ms {
        return (ms / 1000.0).max(0.0);
    }
    if let Some(speed) = speed {
        return if speed > 5200.0 {
            0.0
        } else {
            distance / speed.max(1.0)
        };
    }
    let per_second = match pace.unwrap_or(*PACE.lock().unwrap_or_else(|e| e.into_inner())) {
        Pace::Fast => return 0.0,
        Pace::Balanced => 5200.0,
        Pace::Deliberate => 2600.0,
    };
    (distance / 100.0).ln_1p() * 600.0 / 7f64.ln() / per_second
}

pub fn smoothstep(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_standalone_cancel_interrupts_the_running_review() {
        assert!(cancels_review(
            r#"{"op":"act","steps":[{"kind":"confirm","cancel":true}]}"#
        ));
        assert!(!cancels_review(
            r#"{"op":"act","steps":[{"kind":"confirm","label":"cancel"}]}"#
        ));
        assert!(!cancels_review(
            r#"{"op":"act","steps":[{"kind":"wait"},{"kind":"confirm","cancel":true}]}"#
        ));
    }

    #[test]
    fn only_visible_reviews_accept_one_press() {
        let mut review = Review::Opening;
        assert!(!review.accept(None));
        review = Review::Waiting((10, 20, 140, 32));
        assert!(!review.accept(Some((9, 21))));
        assert!(review.accept(Some((11, 21))));
        assert!(!review.accept(None));
        assert!(matches!(review, Review::Done("user clicked to continue")));
        review = Review::Waiting((10, 20, 140, 32));
        assert!(review.accept(None));
        assert!(matches!(
            review,
            Review::Done("user pressed Tab to continue")
        ));
        assert!(!Review::Idle.accept(None));
    }

    #[test]
    fn windows_chords_by_semantic_name() {
        assert_eq!(shortcut("spotlight"), Some(&[0x5b, 83][..]));
        assert_eq!(shortcut("space_left"), Some(&[17, 0x5b, 37][..]));
        assert_eq!(
            shortcut("screenshot_region_to_clipboard"),
            Some(&[0x5b, 16, 83][..])
        );
        assert_eq!(shortcut("focus_menu_bar"), Some(&[18][..]));
        assert_eq!(shortcut("toggle_dock_autohide"), None);
    }

    #[test]
    fn glide_presets_and_timed_interpolation() {
        assert!(matches!(
            Pace::parse(Some(&Value::from("deliberate"))),
            Some(Pace::Deliberate)
        ));
        let duration = |d, p| move_duration(d, Some(p), None, None);
        assert!((duration(600., Pace::Balanced) - 600. / 5200.).abs() < 1e-9);
        assert_eq!(duration(1400., Pace::Fast), 0.);
        assert_eq!(
            duration(1400., Pace::Deliberate),
            2. * duration(1400., Pace::Balanced)
        );
        assert!(duration(1200., Pace::Balanced) < 2. * duration(600., Pace::Balanced));
        assert_eq!(
            move_duration(600., Some(Pace::Fast), None, Some(250.)),
            0.25
        );
        assert_eq!(smoothstep(0.25), 0.15625);
    }

    #[test]
    fn pill_stays_on_scaled_negative_monitor() {
        let rect = pill_bounds((-3, 1079), (-1920, 0, 1920, 1080), 1.5, 8);
        assert_eq!(rect.3, 48);
        assert!(rect.0 + rect.2 <= 0 && rect.1 + rect.3 <= 1080);
        assert!(contains(rect, (-10, 1060)));
        assert!(!contains(rect, (0, 1060)));
    }
}
