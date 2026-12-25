//! Minimal JSONC parser: strips UTF-8 BOM, // and /* */ comments, and trailing commas without altering line/column positions.
use serde_json::Value;

/// Parses JSON with comments, trailing commas, and an optional UTF-8 BOM.
pub fn parse(text: &str) -> Result<Value, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let clean = strip_comments(text)?;
    let normalized = strip_trailing_commas(clean);
    serde_json::from_str(&normalized).map_err(|e| format_json_error(&e))
}

/// Parses UTF-8 bytes as JSONC, stripping a UTF-8 BOM if present.
#[allow(dead_code)]
pub fn parse_bytes(bytes: &[u8]) -> Result<Value, String> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| "Invalid UTF-8 encoding in JSON file.".to_string())?;
    parse(text)
}

fn strip_comments(text: &str) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let (mut line, mut col) = (1usize, 1usize);
    let mut in_string = false;

    while let Some(ch) = chars.next() {
        if in_string {
            out.push(ch);
            if ch == '\\' {
                col += 1;
                if let Some(esc) = chars.next() {
                    out.push(esc);
                    if esc == '\n' {
                        line += 1;
                        col = 1;
                    } else if esc != '\r' {
                        col += 1;
                    }
                }
            } else if ch == '"' {
                in_string = false;
                col += 1;
            } else if ch == '\n' {
                line += 1;
                col = 1;
            } else if ch != '\r' {
                col += 1;
            }
            continue;
        }

        if ch == '"' {
            in_string = true;
            out.push(ch);
            col += 1;
        } else if ch == '/' && chars.peek() == Some(&'/') {
            chars.next();
            out.push_str("  ");
            col += 2;
            while let Some(&next) = chars.peek() {
                if next == '\n' || next == '\r' {
                    break;
                }
                chars.next();
                out.push(' ');
                col += 1;
            }
        } else if ch == '/' && chars.peek() == Some(&'*') {
            let (start_line, start_col) = (line, col);
            chars.next();
            out.push_str("  ");
            col += 2;
            let mut closed = false;
            while let Some(c) = chars.next() {
                if c == '\n' {
                    out.push('\n');
                    line += 1;
                    col = 1;
                } else if c == '\r' {
                    out.push('\r');
                } else if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    out.push_str("  ");
                    col += 2;
                    closed = true;
                    break;
                } else {
                    out.push(' ');
                    col += 1;
                }
            }
            if !closed {
                return Err(format!("Syntax error at line {start_line}, column {start_col}: unclosed block comment."));
            }
        } else {
            out.push(ch);
            if ch == '\n' {
                line += 1;
                col = 1;
            } else if ch != '\r' {
                col += 1;
            }
        }
    }

    Ok(out)
}

fn strip_trailing_commas(text: String) -> String {
    let mut bytes = text.into_bytes();
    let mut i = 0usize;
    let mut in_string = false;
    let mut prev_non_ws: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            if b == b'\\' {
                i = (i + 2).min(bytes.len());
                continue;
            }
            if b == b'"' {
                in_string = false;
                prev_non_ws = Some(b'"');
            }
            i += 1;
            continue;
        }

        if b == b'"' {
            in_string = true;
            i += 1;
        } else if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
            i += 1;
        } else if b == b',' {
            let can_end_value = matches!(prev_non_ws, Some(b'"' | b'}' | b']' | b'0'..=b'9' | b'e' | b'l'));
            let next_non_ws = bytes[i + 1..].iter().copied().find(|c| !matches!(c, b' ' | b'\t' | b'\r' | b'\n'));
            if can_end_value && matches!(next_non_ws, Some(b'}' | b']')) {
                bytes[i] = b' ';
            } else {
                prev_non_ws = Some(b',');
            }
            i += 1;
        } else {
            prev_non_ws = Some(b);
            i += 1;
        }
    }

    // Only ASCII `,` bytes were replaced with ASCII ` `, so UTF-8 validity is preserved.
    String::from_utf8(bytes).unwrap_or_default()
}

fn format_json_error(e: &serde_json::Error) -> String {
    let msg = e.to_string();
    let reason = msg.split(" at line ").next().unwrap_or("invalid JSON syntax").trim();
    let safe = !reason.is_empty() && reason.len() <= 100 && !reason.contains('"');
    let detail = if safe {
        reason
    } else {
        match e.classify() {
            serde_json::error::Category::Eof => "unexpected end of file",
            serde_json::error::Category::Syntax | serde_json::error::Category::Data => "invalid JSON syntax",
            serde_json::error::Category::Io => "could not read JSON",
        }
    };
    format!("Invalid JSON at line {}, column {}: {detail}.", e.line(), e.column())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_bom_comments_and_trailing_commas() {
        let src = "\u{feff}{\n  // line comment\n  \"a\": 1, /* inline\n  block */ \"b\": [true, false, ],\n}\n";
        let v = parse(src).unwrap();
        assert_eq!(v["a"], 1);
        assert_eq!(v["b"][0], true);
        assert_eq!(v["b"][1], false);

        let bytes = [0xEF, 0xBB, 0xBF, b'{', b'"', b'k', b'"', b':', b'2', b',', b'}'];
        let v2 = parse_bytes(&bytes).unwrap();
        assert_eq!(v2["k"], 2);
    }

    #[test]
    fn preserves_comment_markers_and_escapes_in_strings() {
        let src = r#"{
            "url": "https://example.com/a/*not-comment*/b",
            "escaped": "quote \"//keep\" and slash \\",
            "comma_in_str": "x,}",
            "trailing_slash": "abc\\", // comment after escaped backslash
        }"#;
        let v = parse(src).unwrap();
        assert_eq!(v["url"], "https://example.com/a/*not-comment*/b");
        assert_eq!(v["escaped"], "quote \"//keep\" and slash \\");
        assert_eq!(v["comma_in_str"], "x,}");
        assert_eq!(v["trailing_slash"], "abc\\");
    }

    #[test]
    fn broken_json_reports_line_and_column_without_leaking_secrets() {
        let err = parse("{\n  \"secret\": \"SUPER_SECRET_TOKEN_XYZ\",\n  \"broken\": [1,,]\n}").unwrap_err();
        assert!(err.contains("line 3") && err.contains("column"), "unexpected error: {err}");
        assert!(!err.contains("SUPER_SECRET_TOKEN_XYZ"));

        let err_empty_comma = parse("[,]").unwrap_err();
        assert!(err_empty_comma.contains("line 1"));

        let err_unclosed = parse("{\n  /* unclosed\n  \"secret\": \"SECRET_ABC\"\n}").unwrap_err();
        assert!(err_unclosed.contains("line 2") && err_unclosed.contains("column 3"));
        assert!(!err_unclosed.contains("SECRET_ABC"));

        let err_slash_star_slash = parse("/*/").unwrap_err();
        assert!(err_slash_star_slash.contains("line 1") && err_slash_star_slash.contains("unclosed"));
    }
}
