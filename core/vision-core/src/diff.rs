//! The diff behind "Review changes": Myers over whole lines, each with its own line ending, so every change can be
//! taken over or put back byte for byte.
use crate::ipc::{DiffResult, DiffSide, Hunk};
use std::collections::HashMap;

/// More differences than this and the changed middle counts as one change; still exact, only coarser.
const MAX_EDITS: usize = 2000;

/// Lines with their own endings: `\n`, `\r\n` or a lone `\r`.
pub fn split_lines(t: &str) -> Vec<&str> {
    let (b, mut out, mut from, mut i) = (t.as_bytes(), vec![], 0, 0);
    while i < b.len() {
        let end = match b[i] {
            b'\r' if b.get(i + 1) == Some(&b'\n') => i + 2,
            b'\r' | b'\n' => i + 1,
            _ => {
                i += 1;
                continue;
            }
        };
        out.push(&t[from..end]);
        (from, i) = (end, end);
    }
    if from < t.len() {
        out.push(&t[from..]);
    }
    out
}

/// Marks removed lines of `a` and added lines of `b`. False when there are too many.
fn mark(a: &[u32], b: &[u32], gone: &mut [bool], made: &mut [bool]) -> bool {
    let (n, m) = (a.len() as i32, b.len() as i32);
    let max = (a.len() + b.len()).min(MAX_EDITS) as i32;
    let o = max + 1;
    let mut v = vec![0i32; 2 * max as usize + 3];
    let mut trace: Vec<Vec<i32>> = vec![];
    for d in 0..=max {
        for k in (-d..=d).step_by(2) {
            let (left, right) = (v[(o + k - 1) as usize], v[(o + k + 1) as usize]);
            let mut x = if d == 0 { 0 } else if k == -d || (k != d && left < right) { right } else { left + 1 };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[(o + k) as usize] = x;
            if x < n || y < m {
                continue;
            }
            let mut q = k;
            for e in (1..=d).rev() {
                let p = &trace[e as usize - 1];
                let at = |i: i32| p[(i + e - 1) as usize];
                let down = q == -e || (q != e && at(q - 1) < at(q + 1));
                let from = if down { q + 1 } else { q - 1 };
                let px = at(from);
                if down {
                    made[(px - from) as usize] = true;
                } else {
                    gone[px as usize] = true;
                }
                q = from;
            }
            return true;
        }
        trace.push(v[(o - d) as usize..=(o + d) as usize].to_vec());
    }
    false
}

pub fn compute(old: &str, new: &str) -> DiffResult {
    if old == new {
        return DiffResult { clean: true, hunks: vec![] };
    }
    let (a, b) = (split_lines(old), split_lines(new));
    let start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let end = a[start..].iter().rev().zip(b[start..].iter().rev()).take_while(|(x, y)| x == y).count();
    let mut ids: HashMap<&str, u32> = HashMap::new();
    let (mid_a, mid_b) = (&a[start..a.len() - end], &b[start..b.len() - end]);
    let (mut x, mut y) = (Vec::with_capacity(mid_a.len()), Vec::with_capacity(mid_b.len()));
    for (from, to) in [(mid_a, &mut x), (mid_b, &mut y)] {
        for l in from {
            let next = ids.len() as u32;
            to.push(*ids.entry(l).or_insert(next));
        }
    }
    let (mut gone, mut made) = (vec![false; x.len()], vec![false; y.len()]);
    if !mark(&x, &y, &mut gone, &mut made) {
        gone.fill(true);
        made.fill(true);
    }
    let on = |l: &[bool], i: usize| l.get(i).copied().unwrap_or(false);
    let own = |l: &[&str]| l.iter().map(|s| s.to_string()).collect();
    let (mut hunks, mut i, mut j) = (vec![], 0, 0);
    while i < x.len() || j < y.len() {
        if !on(&gone, i) && !on(&made, j) {
            i += 1;
            j += 1;
            continue;
        }
        let (i0, j0) = (i, j);
        while on(&gone, i) || on(&made, j) {
            if on(&gone, i) {
                i += 1;
            } else {
                j += 1;
            }
        }
        hunks.push(Hunk { old_start: (start + i0) as u32, old_lines: own(&mid_a[i0..i]), new_start: (start + j0) as u32, new_lines: own(&mid_b[j0..j]) });
    }
    DiffResult { clean: false, hunks }
}

/// `Accept` takes the change over into the baseline; `Revert` puts it back in the current text.
pub fn apply(text: &str, h: &Hunk, side: DiffSide) -> Result<String, String> {
    let (at, from, to) = match side {
        DiffSide::Accept => (h.old_start as usize, &h.old_lines, &h.new_lines),
        DiffSide::Revert => (h.new_start as usize, &h.new_lines, &h.old_lines),
    };
    let l = split_lines(text);
    let end = at.saturating_add(from.len());
    if l.get(at..end).is_none_or(|x| x.iter().ne(from.iter())) {
        return Err("That part of the file changed in the meantime.".into());
    }
    let mut out = l[..at].concat();
    out += &to.concat();
    out += &l[end..].concat();
    Ok(out)
}
