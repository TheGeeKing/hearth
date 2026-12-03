//! Maths in outgoing messages: a formula between double dollar signs becomes
//! `<span data-mx-maths="x^2">` (or a `<div>` when it is alone on its line),
//! with the LaTeX also as the fallback text, as other clients expect. The
//! formulas are swapped for tokens while the message goes through Markdown,
//! which would otherwise eat the underscores and stars in them.

const OPEN: char = '\u{E002}';
const CLOSE: char = '\u{E003}';
const DELIM: &str = "$$";

/// Longest formula we send.
pub const MAX_LATEX_CHARS: usize = 2000;

pub struct Formula {
    latex: String,
    display: bool,
}

fn token(index: usize) -> String {
    format!("{OPEN}{index}{CLOSE}")
}

/// Formulas on one line; `None` when it has none. Delimiters inside an inline
/// code span don't count.
fn extract_line(line: &str, out: &mut Vec<Formula>) -> Option<String> {
    let mut result = String::with_capacity(line.len());
    let mut rest = line;
    let mut found = false;
    while let Some(start) = rest.find(DELIM) {
        let after = &rest[start + DELIM.len()..];
        let consumed = line.len() - rest.len() + start;
        let in_code = line[..consumed].matches('`').count() % 2 == 1;
        let Some(end) = after.find(DELIM) else { break };
        let latex = after[..end].trim();
        if in_code || latex.is_empty() || latex.chars().count() > MAX_LATEX_CHARS {
            result.push_str(&rest[..start + DELIM.len()]);
            rest = after;
            continue;
        }
        result.push_str(&rest[..start]);
        let tail = &after[end + DELIM.len()..];
        let alone = result.trim().is_empty() && tail.trim().is_empty();
        result.push_str(&token(out.len()));
        out.push(Formula {
            latex: latex.to_owned(),
            display: alone,
        });
        rest = tail;
        found = true;
    }
    result.push_str(rest);
    found.then_some(result)
}

/// The message with each formula replaced by a token, and the formulas.
/// Fenced code blocks are left as they are.
pub fn extract(body: &str) -> (String, Vec<Formula>) {
    let mut formulas = Vec::new();
    let mut fenced = false;
    let lines: Vec<String> = body
        .split('\n')
        .map(|line| {
            if line.trim_start().starts_with("```") {
                fenced = !fenced;
            }
            if fenced {
                return line.to_owned();
            }
            extract_line(line, &mut formulas).unwrap_or_else(|| line.to_owned())
        })
        .collect();
    (lines.join("\n"), formulas)
}

/// Put the formulas back as typed, for the plain-text body.
pub fn restore_plain(text: &str, formulas: &[Formula]) -> String {
    let mut out = text.to_owned();
    for (i, f) in formulas.iter().enumerate() {
        out = out.replace(&token(i), &format!("{DELIM}{}{DELIM}", f.latex));
    }
    out
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Swap the tokens in rendered HTML for the maths markup.
pub fn finish_html(html: &str, formulas: &[Formula]) -> String {
    let mut out = html.to_owned();
    for (i, f) in formulas.iter().enumerate() {
        let latex = escape(&f.latex);
        let tok = token(i);
        if f.display {
            let div =
                format!("<div data-mx-maths=\"{latex}\"><pre><code>{latex}</code></pre></div>");
            // A block must not sit inside the paragraph Markdown made for it.
            out = out
                .replace(&format!("<p>{tok}</p>"), &div)
                .replace(&tok, &div);
        } else {
            out = out.replace(
                &tok,
                &format!("<span data-mx-maths=\"{latex}\"><code>{latex}</code></span>"),
            );
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dollars(inner: &str) -> String {
        format!("{DELIM}{inner}{DELIM}")
    }

    #[test]
    fn finds_inline_and_display_formulas() {
        let typed = format!(
            "so {} holds\n{}",
            dollars("x_1 + y^2"),
            dollars("\\int_0^1 x\\,dx")
        );
        let (text, f) = extract(&typed);
        assert_eq!(f.len(), 2);
        assert!(!f[0].display && f[1].display);
        assert!(!text.contains('$'));
        assert_eq!(restore_plain(&text, &f), typed);
    }

    #[test]
    fn leaves_money_and_code_alone() {
        let fence = format!("```\n{}\n```", dollars("x"));
        let code = format!("`{}`", dollars("x"));
        let cases = [
            "it costs $5 and $10".to_owned(),
            code,
            fence,
            DELIM.repeat(2),
            dollars(" "),
        ];
        for s in cases {
            let (text, f) = extract(&s);
            assert!(f.is_empty(), "{s}");
            assert_eq!(text, s);
        }
    }

    #[test]
    fn builds_spec_markup() {
        let (text, f) = extract(&format!("a {} b", dollars("x<y")));
        let html = finish_html(&format!("<p>{text}</p>"), &f);
        assert_eq!(
            html,
            "<p>a <span data-mx-maths=\"x&lt;y\"><code>x&lt;y</code></span> b</p>"
        );
        let (text, f) = extract(&dollars("x"));
        let html = finish_html(&format!("<p>{text}</p>"), &f);
        assert!(html.starts_with("<div data-mx-maths=\"x\">"), "{html}");
        assert!(!html.contains("<p>"));
    }
}
