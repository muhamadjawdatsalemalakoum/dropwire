//! Files and pictures pasted into the window.
//!
//! The page only sees text on the clipboard. Files copied in Explorer or
//! Finder carry their paths, which only the system clipboard gives out, and
//! those paths are what a send needs. Read when someone pastes, never before.

use std::borrow::Cow;
use std::path::PathBuf;

/// What was pasted, if it is something that can be sent as a file.
pub enum Pasted {
    Files(Vec<PathBuf>),
    /// A picture without a file, such as a screenshot, as a PNG.
    Png(Vec<u8>),
}

/// Read the clipboard. `None` when it holds neither files nor a picture, or
/// cannot be read: there is nothing to do about either.
pub fn read() -> Option<Pasted> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    if let Ok(files) = clipboard.get().file_list() {
        // A file that was cut and moved since is no longer there to send.
        let files: Vec<PathBuf> = files.into_iter().filter(|p| p.exists()).collect();
        if !files.is_empty() {
            return Some(Pasted::Files(files));
        }
    }
    let image = clipboard.get_image().ok()?;
    png(image.width, image.height, image.bytes).map(Pasted::Png)
}

fn png(width: usize, height: usize, rgba: Cow<'_, [u8]>) -> Option<Vec<u8>> {
    let pixels = image::RgbaImage::from_raw(
        width.try_into().ok()?,
        height.try_into().ok()?,
        rgba.into_owned(),
    )?;
    let mut out = std::io::Cursor::new(Vec::new());
    pixels.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_survives_the_trip_through_png() {
        let rgba: Vec<u8> = (0..4 * 3 * 2).map(|n| n * 10).collect();
        let bytes = png(3, 2, Cow::Borrowed(&rgba)).expect("encodes");
        let back = image::load_from_memory(&bytes).expect("a PNG").to_rgba8();
        assert_eq!((back.width(), back.height()), (3, 2));
        assert_eq!(back.into_raw(), rgba);
        assert!(png(3, 3, Cow::Borrowed(&rgba)).is_none(), "too few bytes");
    }
}
