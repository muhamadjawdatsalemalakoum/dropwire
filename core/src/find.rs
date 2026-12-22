//! Finding a transfer code inside whatever was pasted.
//!
//! Codes travel through chats and mail, which wrap them over several lines,
//! quote them, and put text before and after them. The receiver should be able
//! to paste the whole message. A code says where it ends (it decodes to a
//! structure of known length), so text that runs into it can be cut off exactly
//! instead of guessed at.

use iroh_blobs::ticket::BlobTicket;

/// How every code starts.
const PREFIX: &str = "blob";
/// Longest run of code characters looked at. Real codes are a few hundred.
const MAX_CODE: usize = 8 * 1024;
/// How much of a long text full of "blob"s is worth trying to decode.
const MAX_TRIED: usize = 256 * 1024;
/// Shortest run that is taken for a damaged code rather than for a word that
/// happens to start with "blob". The identity and the hash alone need more.
const LOOKS_LIKE_A_CODE: usize = 24;

/// What a text holds (see [`find_code`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FoundCode {
    /// A complete code, cleaned up and ready to use.
    Code(String),
    /// The start of a code that does not decode, usually because the end of it
    /// was not copied.
    CutOff,
    /// Nothing that looks like a code.
    Nothing,
}

/// Find the first complete code in `text`: on its own, in the middle of a
/// message, quoted, or broken over several lines.
pub fn find_code(text: &str) -> FoundCode {
    // ASCII lowercasing keeps every byte offset.
    let text = text.to_ascii_lowercase();
    let mut damaged = false;
    let (mut from, mut tried) = (0, 0);
    while let Some(at) = text[from..].find(PREFIX).filter(|_| tried < MAX_TRIED) {
        let start = from + at + PREFIX.len();
        from = start;
        let run: String = text[start..]
            .chars()
            .filter(|c| !is_filler(*c))
            .take_while(|c| matches!(c, 'a'..='z' | '2'..='7'))
            .take(MAX_CODE)
            .collect();
        if let Some(code) = decode(&run) {
            return FoundCode::Code(code);
        }
        tried += run.len();
        damaged |= run.len() >= LOOKS_LIKE_A_CODE;
    }
    if damaged {
        FoundCode::CutOff
    } else {
        FoundCode::Nothing
    }
}

/// What mail and chat programs put inside a long line: breaks, quote marks,
/// formatting, soft hyphens and other characters without a width.
fn is_filler(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '>' | '|' | '*' | '_' | '`' | '=' | '\u{ad}' | '\u{200b}'
                ..='\u{200f}' | '\u{2060}' | '\u{feff}'
        )
}

/// The code at the start of `run`, which may be followed by the beginning of
/// the next sentence.
fn decode(run: &str) -> Option<String> {
    // Eight characters hold five bytes, so among nine neighbouring lengths at
    // least one decodes however much text was run together with the code.
    (run.len().saturating_sub(8)..=run.len())
        .rev()
        .find_map(|end| {
            let whole = format!("{PREFIX}{}", &run[..end]);
            // Decoding stops where the code ends, so writing it out again drops
            // anything that came after.
            let exact = whole.parse::<BlobTicket>().ok()?.to_string();
            if whole.starts_with(&exact) {
                Some(exact)
            } else {
                // Written by something that orders it differently. Take it as it is.
                (end == run.len()).then_some(whole)
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::{EndpointAddr, SecretKey, TransportAddr};
    use iroh_blobs::{BlobFormat, Hash};

    fn code(seed: u8, addresses: u16) -> String {
        let peer = SecretKey::from_bytes(&[seed; 32]).public();
        let addrs = (0..addresses)
            .map(|n| TransportAddr::Ip(([192, 168, 1, 10], 4000 + n).into()))
            .collect::<Vec<_>>();
        BlobTicket::new(
            EndpointAddr::from_parts(peer, addrs),
            Hash::new([seed]),
            BlobFormat::HashSeq,
        )
        .to_string()
    }

    fn wrapped(code: &str, width: usize, sep: &str) -> String {
        code.as_bytes()
            .chunks(width)
            .map(|c| std::str::from_utf8(c).expect("ascii"))
            .collect::<Vec<_>>()
            .join(sep)
    }

    /// Several addresses give codes of several lengths, so every remainder of
    /// the encoding is covered.
    #[test]
    fn a_code_is_found_in_any_message() {
        for addresses in 0..9 {
            let code = code(7, addresses);
            let found = FoundCode::Code(code.clone());
            for text in [
                code.clone(),
                format!("  {code}\n"),
                format!("Here you go: {code}. Tell me when it is done!"),
                format!("{code} thanks"),
                format!("{code}\n\nGet Dropwire: https://example.com/"),
                format!("\"{code}\""),
                code.to_uppercase(),
                wrapped(&code, 60, "\n"),
                wrapped(&code, 76, "=\r\n"),
                format!("> {}\n> see you", wrapped(&code, 40, "\n> ")),
                wrapped(&code, 30, "\u{200b}"),
                format!("I have a blob of files for you: {code}"),
            ] {
                assert_eq!(find_code(&text), found, "{addresses} addresses: {text:?}");
            }
        }
    }

    #[test]
    fn a_code_that_was_cut_off_is_told_apart_from_no_code() {
        let code = code(9, 2);
        for keep in [40, code.len() / 2, code.len() - 1] {
            assert_eq!(find_code(&code[..keep]), FoundCode::CutOff, "{keep}");
        }
        for text in [
            "",
            "hello",
            "blob",
            "a blobfish is a fish",
            "https://example.com/blob/main",
        ] {
            assert_eq!(find_code(text), FoundCode::Nothing, "{text:?}");
        }
    }

    /// The first half of one code, then a whole one: the whole one wins.
    #[test]
    fn a_whole_code_wins_over_a_broken_one() {
        let (old, new) = (code(1, 1), code(2, 3));
        let text = format!("{}… sorry, again: {new}", &old[..60]);
        assert_eq!(find_code(&text), FoundCode::Code(new));
    }

    #[test]
    fn a_text_made_to_waste_time_does_not() {
        let started = std::time::Instant::now();
        assert_eq!(find_code(&"blob".repeat(200_000)), FoundCode::CutOff);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }
}
