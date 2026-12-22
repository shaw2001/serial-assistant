// One handle per COM port. Each half owns a separate manual-reset event.
// Cancellation is level triggered so a close racing an I/O submission cannot be lost.
use std::{
    io::{self, Read, Write},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    ptr::{null, null_mut},
    sync::Arc,
};
use windows_sys::Win32::{
    Foundation::*,
    Storage::FileSystem::*,
    System::{IO::*, Threading::*},
};
fn event() -> io::Result<OwnedHandle> {
    unsafe {
        let h = CreateEventW(null(), 1, 0, null());
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(OwnedHandle::from_raw_handle(h))
    }
}
#[derive(Clone)]
pub struct Cancel(Arc<OwnedHandle>);
impl Cancel {
    pub fn signal(&self) {
        unsafe {
            SetEvent(self.0.as_raw_handle());
        }
    }
}
pub struct NativePort {
    file: Arc<OwnedHandle>,
    done: OwnedHandle,
    pub cancel: Cancel,
}
impl AsRawHandle for NativePort {
    fn as_raw_handle(&self) -> RawHandle {
        self.file.as_raw_handle()
    }
}
impl NativePort {
    pub fn open(name: &str) -> io::Result<Self> {
        let name: Vec<u16> = format!(r"\\.\{}", name.trim_start_matches(r"\\.\"))
            .encode_utf16()
            .chain([0])
            .collect();
        unsafe {
            let h = CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                null_mut(),
            );
            if h == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(Self {
                file: Arc::new(OwnedHandle::from_raw_handle(h)),
                done: event()?,
                cancel: Cancel(Arc::new(event()?)),
            })
        }
    }
    pub fn writer(&self) -> io::Result<Self> {
        Ok(Self {
            file: self.file.clone(),
            done: event()?,
            cancel: self.cancel.clone(),
        })
    }
    // The caller keeps the borrowed buffer alive until completion, including after CancelIoEx.
    fn perform(&mut self, buf: *mut u8, len: usize, read: bool) -> io::Result<usize> {
        if len == 0 {
            return Ok(0);
        }
        let h = self.as_raw_handle();
        let signal = self.cancel.0.as_raw_handle();
        let mut ov = OVERLAPPED {
            hEvent: self.done.as_raw_handle(),
            ..Default::default()
        };
        let mut n = 0;
        let len = len.min(u32::MAX as usize) as u32;
        unsafe {
            if WaitForSingleObject(signal, 0) == WAIT_OBJECT_0 {
                return Err(io::Error::other("串口已关闭"));
            }
            if ResetEvent(ov.hEvent) == 0 {
                return Err(io::Error::last_os_error());
            }
            let ok = if read {
                ReadFile(h, buf, len, &mut n, &mut ov)
            } else {
                WriteFile(h, buf, len, &mut n, &mut ov)
            };
            if ok == 0 {
                if GetLastError() != ERROR_IO_PENDING {
                    return Err(io::Error::last_os_error());
                }
                let handles = [ov.hEvent, signal];
                let status = WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE);
                if status != WAIT_OBJECT_0 {
                    CancelIoEx(h, &ov);
                }
                // Never unwind or return while the kernel may still reference ov or buf.
                if GetOverlappedResult(h, &ov, &mut n, 1) == 0 {
                    return Err(io::Error::last_os_error());
                }
            }
        }
        if read && n == 0 {
            return Err(io::ErrorKind::TimedOut.into());
        }
        Ok(n as usize)
    }
}
impl Read for NativePort {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        self.perform(b.as_mut_ptr(), b.len(), true)
    }
}
impl Write for NativePort {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        self.perform(b.as_ptr().cast_mut(), b.len(), false)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
