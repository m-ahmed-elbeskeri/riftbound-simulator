//! A sampling profiler for Windows that needs no admin rights and nothing
//! installed (plan A7). A second thread suspends the measured thread about
//! once a millisecond, walks its stack with the unwind tables every x64 binary
//! carries, and writes down the addresses; names come from the PDB through
//! dbghelp afterwards. Build with debug info:
//! `--config 'profile.<name>.debug="line-tables-only"'`.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const DEPTH: usize = 96;
const CONTEXT_FULL: u32 = 0x0010_000B;

#[repr(C, align(16))]
struct Context([u8; 1232]);

impl Context {
    fn rsp(&mut self) -> &mut u64 {
        unsafe { &mut *(self.0.as_mut_ptr().add(152) as *mut u64) }
    }
    fn rip(&mut self) -> &mut u64 {
        unsafe { &mut *(self.0.as_mut_ptr().add(248) as *mut u64) }
    }
}

#[repr(C)]
struct SymbolInfo {
    size_of_struct: u32,
    type_index: u32,
    reserved: [u64; 2],
    index: u32,
    size: u32,
    mod_base: u64,
    flags: u32,
    value: u64,
    address: u64,
    register: u32,
    scope: u32,
    tag: u32,
    name_len: u32,
    max_name_len: u32,
    name: [u8; 1024],
}

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThread() -> *mut c_void;
    fn GetCurrentProcess() -> *mut c_void;
    fn DuplicateHandle(a: *mut c_void, b: *mut c_void, c: *mut c_void, d: *mut *mut c_void, access: u32, inherit: i32, options: u32) -> i32;
    fn SuspendThread(thread: *mut c_void) -> u32;
    fn ResumeThread(thread: *mut c_void) -> u32;
    fn GetThreadContext(thread: *mut c_void, context: *mut Context) -> i32;
    fn Sleep(ms: u32);
    fn RtlLookupFunctionEntry(pc: u64, image_base: *mut u64, history: *mut c_void) -> *mut c_void;
    fn RtlVirtualUnwind(kind: u32, image_base: u64, pc: u64, entry: *mut c_void, context: *mut Context, handler: *mut *mut c_void, frame: *mut u64, pointers: *mut c_void) -> *mut c_void;
}

#[link(name = "winmm")]
extern "system" {
    fn timeBeginPeriod(ms: u32) -> u32;
}

#[link(name = "dbghelp")]
extern "system" {
    fn SymSetOptions(options: u32) -> u32;
    fn SymInitialize(process: *mut c_void, path: *const u8, invade: i32) -> i32;
    fn SymFromAddr(process: *mut c_void, address: u64, displacement: *mut u64, symbol: *mut SymbolInfo) -> i32;
}

/// A handle another thread can use: `GetCurrentThread` is only a pseudo handle.
pub fn this_thread() -> usize {
    let mut out = std::ptr::null_mut();
    unsafe {
        DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &mut out, 0, 0, 2);
    }
    out as usize
}

pub struct Sampler {
    stop: Arc<AtomicBool>,
    worker: std::thread::JoinHandle<Vec<u64>>,
}

/// Starts sampling `thread`. Allocates once up front: allocating while the
/// other thread is suspended could wait forever on the lock it holds.
pub fn start(thread: usize, capacity: usize) -> Sampler {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let worker = std::thread::spawn(move || {
        let mut samples: Vec<u64> = Vec::with_capacity(capacity * (DEPTH + 1));
        let thread = thread as *mut c_void;
        unsafe { timeBeginPeriod(1) };
        while !flag.load(Ordering::Relaxed) && samples.len() + DEPTH + 1 <= samples.capacity() {
            unsafe {
                Sleep(1);
                if SuspendThread(thread) == u32::MAX {
                    break;
                }
                let mut context = Context([0; 1232]);
                *(context.0.as_mut_ptr().add(48) as *mut u32) = CONTEXT_FULL;
                let start = samples.len();
                samples.push(0);
                if GetThreadContext(thread, &mut context) != 0 {
                    for _ in 0..DEPTH {
                        let pc = *context.rip();
                        if pc == 0 {
                            break;
                        }
                        samples.push(pc);
                        let mut base = 0u64;
                        let entry = RtlLookupFunctionEntry(pc, &mut base, std::ptr::null_mut());
                        if entry.is_null() {
                            let rsp = *context.rsp();
                            *context.rip() = *(rsp as *const u64);
                            *context.rsp() = rsp + 8;
                        } else {
                            let mut handler = std::ptr::null_mut();
                            let mut frame = 0u64;
                            RtlVirtualUnwind(0, base, pc, entry, &mut context, &mut handler, &mut frame, std::ptr::null_mut());
                        }
                    }
                }
                samples[start] = (samples.len() - start - 1) as u64;
                ResumeThread(thread);
            }
        }
        samples
    });
    Sampler { stop, worker }
}

impl Sampler {
    /// Stops, resolves names, prints the top of the profile, and writes the
    /// stacks in collapsed form (`a;b;c count`, outermost first) to `out`.
    pub fn finish(self, out: &str) {
        self.stop.store(true, Ordering::Relaxed);
        let samples = self.worker.join().unwrap();
        let process = unsafe { GetCurrentProcess() };
        unsafe {
            SymSetOptions(0x2 | 0x4); // undecorated names, deferred loads
            SymInitialize(process, std::ptr::null(), 1);
        }
        let mut names: HashMap<u64, String> = HashMap::new();
        let mut name_of = |pc: u64| -> String {
            names
                .entry(pc)
                .or_insert_with(|| unsafe {
                    let mut symbol: Box<SymbolInfo> = Box::new(std::mem::zeroed());
                    symbol.size_of_struct = 88;
                    symbol.max_name_len = 1024;
                    let mut displacement = 0u64;
                    if SymFromAddr(process, pc, &mut displacement, &mut *symbol) != 0 {
                        String::from_utf8_lossy(&symbol.name[..(symbol.name_len as usize).min(1023)]).into_owned()
                    } else {
                        format!("{pc:#x}")
                    }
                })
                .clone()
        };
        let mut own: HashMap<String, usize> = HashMap::new();
        let mut within: HashMap<String, usize> = HashMap::new();
        let mut stacks: HashMap<String, usize> = HashMap::new();
        let (mut at, mut total) = (0usize, 0usize);
        while at < samples.len() {
            let len = samples[at] as usize;
            let frames: Vec<String> = samples[at + 1..at + 1 + len].iter().map(|pc| name_of(*pc)).collect();
            at += 1 + len;
            if frames.is_empty() {
                continue;
            }
            total += 1;
            *own.entry(frames[0].clone()).or_default() += 1;
            let mut unique = frames.clone();
            unique.sort();
            unique.dedup();
            for frame in unique {
                *within.entry(frame).or_default() += 1;
            }
            let mut reversed = frames;
            reversed.reverse();
            *stacks.entry(reversed.join(";")).or_default() += 1;
        }
        let top = |title: &str, map: &HashMap<String, usize>, count: usize| {
            let mut rows: Vec<(&String, &usize)> = map.iter().collect();
            rows.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
            println!("\n{title} ({total} samples)");
            for (name, n) in rows.into_iter().take(count) {
                println!("{:6.2}% {}", 100.0 * *n as f64 / total as f64, name);
            }
        };
        top("self", &own, 50);
        top("inclusive", &within, 70);
        let mut text = String::new();
        for (stack, n) in &stacks {
            text.push_str(&format!("{stack} {n}\n"));
        }
        std::fs::write(out, text).unwrap();
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn GetThreadTimes(thread: *mut c_void, created: *mut u64, exited: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
}

/// CPU seconds this thread has used: steadier than the clock on a PC that is
/// compiling something else at the same time.
pub fn cpu_seconds() -> f64 {
    let (mut a, mut b, mut kernel, mut user) = (0u64, 0u64, 0u64, 0u64);
    unsafe {
        GetThreadTimes(GetCurrentThread(), &mut a, &mut b, &mut kernel, &mut user);
    }
    (kernel + user) as f64 / 1e7
}
