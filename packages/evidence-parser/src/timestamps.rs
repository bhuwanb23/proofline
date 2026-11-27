//! Timestamp extraction from diff headers (Phase 2.2.4).
//!
//! Port of `src-ts/timestamps.ts`. Parity is enforced by the fixture suite, so
//! the two implementations must agree exactly — including on which inputs yield
//! `None`.
//!
//! No chrono, no time crate. Converting a civil date to Unix seconds is the
//! days-from-civil algorithm (Howard Hinnant's, public domain, exact for the
//! whole proleptic Gregorian calendar), about twenty lines. A date library would
//! add tens of kilobytes to a 108 kB WASM module to solve a problem that is
//! already solved, and would introduce a dependency whose handling of the
//! nine-digit fractional seconds git emits differs between versions.
//!
//! The rule that matters: a missing timestamp stays `None`. Never `now`, never
//! zero. See the TypeScript module for the full reasoning — an invented date
//! would make every undated diff look maximally fresh, which corrupts staleness
//! detection in the one direction that produces false confidence.

/// Defaults for a diff with no dates at all — the common case.
#[derive(Debug, Default, Clone, Copy)]
pub struct DiffTimestamps {
    pub latest_commit_timestamp: Option<i64>,
    pub oldest_file_timestamp: Option<i64>,
    pub newest_file_timestamp: Option<i64>,
}

/// Days since 1970-01-01 for a civil date (year, month 1-12, day 1-31).
///
/// Howard Hinnant's `days_from_civil`. Exact for any Gregorian date; the shift
/// of the era base to 0000-03-01 is what makes leap years land at the end of an
/// era and removes every special case.
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400; // [0, 399]
    let mp = (m as i64 + 9) % 12; // Mar = 0, ..., Feb = 11
    let doy = (153 * mp + 2) / 5 + d as i64 - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146_097 + doe - 719_468
}

/// Seconds since the epoch for a UTC civil timestamp, or `None` if out of range.
fn unix_seconds(y: i64, mo: u32, d: u32, h: i64, mi: i64, s: i64, offset_seconds: i64) -> Option<i64> {
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || !(0..24).contains(&h) {
        return None;
    }
    if !(0..60).contains(&mi) || !(0..=60).contains(&s) {
        return None;
    }
    let days = days_from_civil(y, mo, d);
    Some(days * 86_400 + h * 3_600 + mi * 60 + s - offset_seconds)
}

/// `+HHMM` / `-HHMM` → offset in seconds east of UTC.
fn parse_offset(raw: &str) -> Option<i64> {
    let bytes = raw.as_bytes();
    if bytes.len() != 5 {
        return None;
    }
    let sign = match bytes[0] {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let hh: i64 = raw[1..3].parse().ok()?;
    let mm: i64 = raw[3..5].parse().ok()?;
    if hh > 23 || mm > 59 {
        return None;
    }
    Some(sign * (hh * 3_600 + mm * 60))
}

fn digits(raw: &str) -> Option<i64> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<i64>().ok()
}

/// Parses the three timestamp shapes git emits. Mirrors `parseGitTimestamp`.
///
/// Formats:
///   1. `2026-11-27T14:32:00Z` / `2026-11-27T14:32:00+00:00`  (ISO 8601)
///   2. `2026-11-27 14:32:00.000000000 +0000`                  (filesystem)
///   3. `Mon Nov 25 14:32:00 2026 +0000`                        (git log)
pub fn parse_git_timestamp(raw: &str) -> Option<i64> {
    let value = raw.trim();

    /*
     * Dispatch by SHAPE before any positional check.
     *
     * The first version asserted `value[4] == '-'` up front, which silently
     * rejected the git-log format (`Mon Nov 25 14:32:00 2026 +0000`) — it has no
     * hyphen at index 4. A date that parsed correctly in TypeScript came back
     * `None` here, and the parity gate is the only reason that would have been
     * caught before a user saw a diff described as undated.
     */
    if !value.is_empty() && value.as_bytes()[0].is_ascii_alphabetic() {
        return parse_git_log_timestamp(value);
    }
    if value.len() < 19 {
        return None;
    }

    // --- ISO 8601 and the filesystem format share a prefix ---------------
    // Both begin `YYYY-MM-DD` followed by `T` or a space, then `HH:MM:SS`.
    let y = digits(&value[0..4])?;
    if &value[4..5] != "-" {
        return None;
    }
    let mo = digits(&value[5..7])?;
    if &value[7..8] != "-" {
        return None;
    }
    let d = digits(&value[8..10])?;

    let sep = &value[10..11];
    if sep != "T" && sep != " " {
        // Could still be the `git log` shape — try that before giving up.
        return parse_git_log_timestamp(value);
    }

    let h = digits(&value[11..13])?;
    if &value[13..14] != ":" {
        return None;
    }
    let mi = digits(&value[14..16])?;
    if &value[16..17] != ":" {
        return None;
    }
    let s = digits(&value[17..19])?;

    // Everything after the seconds: optional `.fraction`, then the offset.
    let mut rest = &value[19..];
    if let Some(stripped) = rest.strip_prefix('.') {
        // Nine digits of nanoseconds in git's filesystem format; strip them all.
        let end = stripped
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(stripped.len());
        rest = &stripped[end..];
    }
    let rest = rest.trim();

    let offset = if rest.is_empty() {
        /*
         * No offset at all. Only the filesystem format omits it, and only when
         * the writer used local time — treated as UTC, which is what git does
         * by default and what the TypeScript reference does (`+0000` default).
         */
        0
    } else if rest == "Z" {
        0
    } else if rest.starts_with('+') || rest.starts_with('-') {
        if rest.len() == 3 && !rest[1..].contains(':') {
            // `+05` — some loggers trim the minutes.
            let sign = if rest.starts_with('-') { -1 } else { 1 };
            sign * digits(&rest[1..3])? * 3_600
        } else if rest.len() == 6 && rest.as_bytes()[3] == b':' {
            // `+05:30`
            let flat = format!("{}{}", &rest[0..3], &rest[4..6]);
            parse_offset(&flat)?
        } else {
            parse_offset(rest)?
        }
    } else {
        return None;
    };

    unix_seconds(y, mo as u32, d as u32, h, mi, s, offset)
}

/// `Mon Nov 25 14:32:00 2026 +0000`
fn parse_git_log_timestamp(value: &str) -> Option<i64> {
    let parts: Vec<&str> = value.split_whitespace().collect();
    if parts.len() != 6 {
        return None;
    }
    // [weekday, month, day, time, year, offset]
    let day = digits(parts[2])?;
    let year = digits(parts[4])?;
    if parts[1].len() != 3 {
        return None;
    }
    let month = match parts[1] {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let time: Vec<&str> = parts[3].split(':').collect();
    if time.len() != 3 {
        return None;
    }
    let h = digits(time[0])?;
    let mi = digits(time[1])?;
    let s = digits(time[2])?;
    let offset = parse_offset(parts[5])?;

    unix_seconds(year, month, day as u32, h, mi, s, offset)
}

/// Extracts the three timestamp fields from a diff. Mirrors `extractDiffTimestamps`.
pub fn extract_diff_timestamps(text: &str) -> DiffTimestamps {
    let mut out = DiffTimestamps::default();
    if text.is_empty() {
        return out;
    }

    for line in text.lines() {
        // `Date: Mon Nov 25 ...` — git log. First one wins: `git log -p` prints
        // newest first, and the newest commit is the one that describes when
        // this change landed.
        if out.latest_commit_timestamp.is_none() {
            if let Some(rest) = line.strip_prefix("Date:") {
                if let Some(ts) = parse_git_timestamp(rest) {
                    out.latest_commit_timestamp = Some(ts);
                }
                continue;
            }
        }

        /*
         * `--- a/file<TAB>2026-11-27 14:32:00.000000000 +0000`
         *
         * The TAB is required. Without it this would match a removed line whose
         * CONTENT starts with a date, putting a fabricated timestamp into the
         * evidence — and a fabricated timestamp is exactly what staleness
         * detection must never receive.
         */
        let (is_new, rest) = if let Some(r) = line.strip_prefix("+++ ") {
            (true, r)
        } else if let Some(r) = line.strip_prefix("--- ") {
            (false, r)
        } else {
            continue;
        };

        let Some((_path, ts_part)) = rest.split_once('\t') else {
            continue;
        };
        let Some(ts) = parse_git_timestamp(ts_part) else {
            continue;
        };

        let _ = is_new; // both sides contribute to oldest/newest
        out.oldest_file_timestamp = Some(match out.oldest_file_timestamp {
            Some(v) if v < ts => v,
            _ => ts,
        });
        out.newest_file_timestamp = Some(match out.newest_file_timestamp {
            Some(v) if v > ts => v,
            _ => ts,
        });
    }

    // A commit timestamp IS a modification time and the strongest available
    // signal, so it folds into `newest` — one field for staleness to read.
    if let Some(commit) = out.latest_commit_timestamp {
        out.newest_file_timestamp = Some(match out.newest_file_timestamp {
            Some(v) if v > commit => v,
            _ => commit,
        });
    }

    out
}
