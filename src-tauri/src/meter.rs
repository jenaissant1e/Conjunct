//! Memory use for the diagnostics overlay. Development builds only: the installed app does not contain this file.
use serde::Serialize;
use std::collections::HashSet;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

#[derive(Serialize, Debug)]
pub struct MemoryUse {
    app: u64,
    total: u64,
}

/// The working set of the app's own process, and of it with everything it started (the web view's processes and the AI engines).
#[tauri::command]
pub async fn memory_use() -> Result<MemoryUse, String> {
    crate::workspace::blocking(measure).await
}

fn measure() -> Result<MemoryUse, String> {
    let own = std::process::id();
    let total = family(own, &processes()?).into_iter().filter_map(working_set).sum();
    Ok(MemoryUse { app: working_set(own).unwrap_or(0), total })
}

/// `own` and all its descendants, from (process, parent) pairs. Windows reuses numbers, so a loop is possible and must end.
fn family(own: u32, all: &[(u32, u32)]) -> HashSet<u32> {
    let mut found = HashSet::from([own]);
    loop {
        let more: Vec<u32> = all.iter().filter(|(id, parent)| found.contains(parent) && !found.contains(id)).map(|(id, _)| *id).collect();
        if more.is_empty() {
            return found;
        }
        found.extend(more);
    }
}

fn processes() -> Result<Vec<(u32, u32)>, String> {
    let mut out = vec![];
    // SAFETY: the entry is sized as Windows asks, and the snapshot is closed once.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| format!("The running programs could not be listed: {e}"))?;
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut next = Process32FirstW(snap, &mut e);
        while next.is_ok() {
            out.push((e.th32ProcessID, e.th32ParentProcessID));
            next = Process32NextW(snap, &mut e);
        }
        let _ = CloseHandle(snap);
    }
    Ok(out)
}

fn working_set(id: u32) -> Option<u64> {
    let mut m = PROCESS_MEMORY_COUNTERS::default();
    // SAFETY: the handle is closed once, and the size passed is the size of `m`.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?;
        let r = GetProcessMemoryInfo(h, &mut m, std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32);
        let _ = CloseHandle(h);
        r.ok()?;
    }
    Some(m.WorkingSetSize as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_all_descendants_once() {
        assert_eq!(family(1, &[(2, 1), (3, 2), (4, 9), (1, 3)]), HashSet::from([1, 2, 3]));
    }

    #[test]
    fn measures_this_process() {
        let m = measure().unwrap();
        assert!(m.app > 1_000_000 && m.total >= m.app, "{m:?}");
    }
}
