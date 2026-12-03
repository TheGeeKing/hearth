//! Spoilers in outgoing messages: `||hidden text||` becomes
//! `<span data-mx-spoiler>` in the formatted body, and a placeholder in the
//! plain body, so clients that can't hide it (and the search index) don't
//! show it.

/// Start and end of a spoiler while the message goes through Markdown. They
/// are private-use characters, so nothing in the text can collide with them.
const OPEN: char = '\u{E000}';
const CLOSE: char = '\u{E001}';

/// What the plain body says in place of a spoiler.
const PLACEHOLDER: &str = "[spoiler]";

/// A message with spoilers, in the two forms the send path needs.
pub struct Spoilered {
    /// For the `body` field: spoilers replaced by a placeholder.
    pub plain: String,
    /// To render as Markdown: spoilers wrapped in the markers.
    pub marked: String,
}

/// Find `||spoilers||` in one line; `None` when it has none.
fn mark_line(line: &str) -> Option<(String, String)> {
    // A table row starts with a single bar, and `||` inside it is an empty cell.
    let trimmed = line.trim_start();
    if trimmed.starts_with('|') && !trimmed.starts_with("||") {
        return None;
    }
    let mut plain = String::with_capacity(line.len());
    let mut marked = String::with_capacity(line.len());
    let mut rest = line;
    let mut found = false;
    while let Some(start) = rest.find("||") {
        let before = &rest[..start];
        let after = &rest[start + 2..];
        // Inside an inline code span: leave it alone.
        let in_code = (line.len() - rest.len() + start).min(line.len());
        let ticks = line[..in_code].matches('`').count();
        let Some(end) = after.find("||").filter(|e| *e > 0) else {
            break;
        };
        if ticks % 2 == 1 || after[..end].trim().is_empty() {
            plain.push_str(&rest[..start + 2]);
            marked.push_str(&rest[..start + 2]);
            rest = after;
            continue;
        }
        plain.push_str(before);
        plain.push_str(PLACEHOLDER);
        marked.push_str(before);
        marked.push(OPEN);
        marked.push_str(&after[..end]);
        marked.push(CLOSE);
        rest = &after[end + 2..];
        found = true;
    }
    plain.push_str(rest);
    marked.push_str(rest);
    found.then_some((plain, marked))
}

/// The message with its spoilers marked, or `None` when it has none.
/// Fenced code blocks are left as they are.
pub fn find(body: &str) -> Option<Spoilered> {
    let mut plain = Vec::new();
    let mut marked = Vec::new();
    let mut fenced = false;
    let mut any = false;
    for line in body.split('\n') {
        if line.trim_start().starts_with("```") {
            fenced = !fenced;
        }
        match (!fenced).then(|| mark_line(line)).flatten() {
            Some((p, m)) => {
                any = true;
                plain.push(p);
                marked.push(m);
            }
            None => {
                plain.push(line.to_owned());
                marked.push(line.to_owned());
            }
        }
    }
    any.then(|| Spoilered {
        plain: plain.join("\n"),
        marked: marked.join("\n"),
    })
}

/// Turn the markers in rendered HTML into the spoiler tags.
pub fn finish(html: &str) -> String {
    html.replace(OPEN, "<span data-mx-spoiler>")
        .replace(CLOSE, "</span>")
}

/// HTML for text Markdown found nothing in.
pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\n', "<br>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_spoilers() {
        let s = find("the butler ||did it|| and ||left||").unwrap();
        assert_eq!(s.plain, "the butler [spoiler] and [spoiler]");
        assert_eq!(
            finish(&s.marked),
            "the butler <span data-mx-spoiler>did it</span> and <span data-mx-spoiler>left</span>"
        );
    }

    #[test]
    fn ignores_things_that_are_not_spoilers() {
        assert!(find("no spoilers here").is_none());
        assert!(find("a || b").is_none());
        assert!(find("||||").is_none());
        assert!(find("| a || b |").is_none());
        assert!(find("`a ||b|| c`").is_none());
        assert!(find("```\n||x||\n```").is_none());
    }

    #[test]
    fn spoilers_stay_on_their_line() {
        let s = find("||a\nb||").is_none();
        assert!(s);
        let s = find("one\n||two||").unwrap();
        assert_eq!(s.plain, "one\n[spoiler]");
    }

    #[test]
    fn escapes_plain_text() {
        assert_eq!(escape("a <b> & c\nd"), "a &lt;b&gt; &amp; c<br>d");
    }
}
