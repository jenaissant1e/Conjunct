//! Every engine belongs to a Windows job that dies with the app, so a crash can't leave one running.
use std::ffi::c_void;
use std::sync::OnceLock;

#[repr(C)]
#[derive(Default)]
struct Basic {
    per_process_time: i64,
    per_job_time: i64,
    flags: u32,
    min_ws: usize,
    max_ws: usize,
    active: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct Extended {
    basic: Basic,
    io: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process: usize,
    peak_job: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attrs: *const c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, len: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
    fn TerminateJobObject(job: *mut c_void, code: u32) -> i32;
    fn CloseHandle(h: *mut c_void) -> i32;
}

/// Closing it (also when our process dies) ends everything inside.
pub struct Job(usize);

impl Job {
    pub fn new() -> Option<Job> {
        const KILL_ON_CLOSE: u32 = 0x2000;
        const EXTENDED_LIMITS: i32 = 9;
        // SAFETY: plain Win32 calls; the struct matches JOBOBJECT_EXTENDED_LIMIT_INFORMATION and outlives the call.
        unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return None;
            }
            let info = Extended { basic: Basic { flags: KILL_ON_CLOSE, ..Default::default() }, ..Default::default() };
            if SetInformationJobObject(h, EXTENDED_LIMITS, &info as *const Extended as *const c_void, size_of::<Extended>() as u32) == 0 {
                CloseHandle(h);
                return None;
            }
            Some(Job(h as usize))
        }
    }
    pub fn add(&self, process: *mut c_void) -> bool {
        // SAFETY: both handles are open for the duration of the call.
        unsafe { AssignProcessToJobObject(self.0 as *mut c_void, process) != 0 }
    }
    /// Ends the process and anything it started.
    pub fn kill(&self) {
        // SAFETY: the handle stays open until drop.
        unsafe { TerminateJobObject(self.0 as *mut c_void, 1) };
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: closed exactly once.
        unsafe { CloseHandle(self.0 as *mut c_void) };
    }
}

/// Outer job for the whole app; per-process jobs nest inside it.
fn app_job() -> Option<&'static Job> {
    static JOB: OnceLock<Option<Job>> = OnceLock::new();
    JOB.get_or_init(Job::new).as_ref()
}

/// Puts a freshly started child in the app's job and in a job of its own.
pub fn adopt(child: &tokio::process::Child) -> Option<Job> {
    let h = child.raw_handle()?;
    if let Some(j) = app_job() {
        j.add(h);
    }
    let own = Job::new()?;
    own.add(h).then_some(own)
}
