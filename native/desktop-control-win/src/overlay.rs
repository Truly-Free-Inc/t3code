//! A private pipe inherited from the desktop app. A review lives only as long as its connection.
use crate::input::Halt;
use crate::skydive::{contains, pill_bounds, Review};
use crate::{capture, state};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};

fn unavailable() -> Halt {
    Halt::Failed("The Windows Tandem overlay is unavailable.".into())
}

fn show(message: Value) -> Result<File, Halt> {
    let id = std::env::var("T3_TANDEM_OVERLAY").map_err(|_| unavailable())?;
    if !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(unavailable());
    }
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\t3-tandem-{id}"))
        .map_err(|_| unavailable())?;
    writeln!(pipe, "{message}").map_err(|_| unavailable())?;
    Ok(pipe)
}

pub fn angle(degrees: f64) -> Result<(), Halt> {
    show(json!({"kind":"angle","degrees":degrees})).map(drop)
}

pub fn parked((x, y): (i32, i32)) -> Option<File> {
    show(json!({"kind":"parked","x":x,"y":y})).ok()
}

static REVIEW: Mutex<Review> = Mutex::new(Review::Idle);

pub fn cancel_review() {
    let review = REVIEW.lock().unwrap_or_else(|e| e.into_inner());
    if !matches!(*review, Review::Idle) {
        state::set_stop("cancelled");
    }
}

/// Only physical presses inside the displayed pill or a plain Tab belong to the review.
pub fn accept(click: Option<(i32, i32)>) -> bool {
    let Ok(mut review) = REVIEW.try_lock() else {
        return false;
    };
    review.accept(click)
}

pub fn review((x, y): (f64, f64), step: &Value) -> Result<&'static str, Halt> {
    let (x, y) = (x.floor() as i32, y.floor() as i32);
    let display = capture::displays()
        .into_iter()
        .find(|d| contains((d.x, d.y, d.width, d.height), (x, y)))
        .ok_or_else(unavailable)?;
    let mut dpi = 96;
    let mut vertical = 96;
    unsafe { GetDpiForMonitor(display.id as _, MDT_EFFECTIVE_DPI, &mut dpi, &mut vertical) };
    let label: String = step["label"]
        .as_str()
        .unwrap_or("Continue")
        .chars()
        .take(100)
        .collect();
    let rect = pill_bounds(
        (x, y),
        (display.x, display.y, display.width, display.height),
        dpi as f64 / 96.,
        label.chars().count(),
    );
    let seconds = step["seconds"].as_f64().unwrap_or(1.);
    let mut pipe = show(json!({"kind":"review","rect":rect,"seconds":seconds,"label":label}))?;
    *REVIEW.lock().unwrap_or_else(|e| e.into_inner()) = Review::Opening;
    let opened = Instant::now();
    let mut started = None;
    let result = loop {
        if state::stop_reason().is_some() {
            break Err(Halt::Stopped);
        }
        // Electron writes one byte once the renderer has painted. A broken pipe must never approve.
        let mut ready = 0;
        if unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut ready,
                std::ptr::null_mut(),
            )
        } == 0
        {
            break Err(unavailable());
        }
        {
            let mut review = REVIEW.lock().unwrap_or_else(|e| e.into_inner());
            if let Review::Done(why) = *review {
                break Ok(why);
            }
            if let Some(start) = started {
                if Instant::now().duration_since(start).as_secs_f64() >= seconds {
                    break Ok("review interval elapsed");
                }
            } else if ready > 0 {
                let mut ack = [0];
                if pipe.read_exact(&mut ack).is_err() || ack != [b'1'] {
                    break Err(unavailable());
                }
                *review = Review::Waiting(rect);
                started = Some(Instant::now());
            } else if opened.elapsed() > Duration::from_secs(5) {
                break Err(unavailable());
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    *REVIEW.lock().unwrap_or_else(|e| e.into_inner()) = Review::Idle;
    result
}
