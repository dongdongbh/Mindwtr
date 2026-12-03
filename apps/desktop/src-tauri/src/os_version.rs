#[cfg(any(target_os = "windows", test))]
const WINDOWS_11_FIRST_BUILD: u32 = 22000;

#[tauri::command(async)]
pub(crate) fn get_os_major() -> Option<String> {
    read_os_major()
}

#[cfg(target_os = "windows")]
#[repr(C)]
struct OsVersionInfoW {
    size: u32,
    major: u32,
    minor: u32,
    build: u32,
    platform_id: u32,
    service_pack: [u16; 128],
}

#[cfg(target_os = "windows")]
#[link(name = "ntdll", kind = "raw-dylib")]
extern "system" {
    fn RtlGetVersion(info: *mut OsVersionInfoW) -> i32;
}

#[cfg(target_os = "windows")]
fn read_os_major() -> Option<String> {
    let mut info = OsVersionInfoW {
        size: std::mem::size_of::<OsVersionInfoW>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform_id: 0,
        service_pack: [0; 128],
    };
    let status = unsafe { RtlGetVersion(&mut info) };
    (status == 0 && info.major > 0).then(|| windows_os_major(info.major, info.build))
}

#[cfg(target_os = "macos")]
fn read_os_major() -> Option<String> {
    let mut buffer = [0u8; 64];
    let mut length = buffer.len();
    let status = unsafe {
        libc::sysctlbyname(
            c"kern.osproductversion".as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    };
    if status != 0 {
        return None;
    }
    let text = std::ffi::CStr::from_bytes_until_nul(&buffer[..length.min(buffer.len())])
        .ok()?
        .to_str()
        .ok()?;
    macos_os_major(text)
}

#[cfg(target_os = "linux")]
fn read_os_major() -> Option<String> {
    let (major, minor) = unsafe {
        (
            webkit2gtk::ffi::webkit_get_major_version(),
            webkit2gtk::ffi::webkit_get_minor_version(),
        )
    };
    (major > 0).then(|| linux_webkitgtk_os_major(major, minor))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn read_os_major() -> Option<String> {
    None
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_os_major(major: u32, build: u32) -> String {
    match major {
        10 if build >= WINDOWS_11_FIRST_BUILD => "windows-11".to_string(),
        _ => format!("windows-{major}"),
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_os_major(product_version: &str) -> Option<String> {
    let major: u32 = product_version.trim().split('.').next()?.parse().ok()?;
    Some(format!("macos-{major}"))
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn linux_webkitgtk_os_major(major: u32, minor: u32) -> String {
    format!("linux-webkitgtk-{major}.{minor}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_build_selects_windows_10_or_11() {
        assert_eq!(windows_os_major(10, 19045), "windows-10");
        assert_eq!(windows_os_major(10, 21999), "windows-10");
        assert_eq!(windows_os_major(10, 22000), "windows-11");
        assert_eq!(windows_os_major(10, 26100), "windows-11");
        assert_eq!(windows_os_major(6, 9600), "windows-6");
    }

    #[test]
    fn macos_product_version_gives_major() {
        assert_eq!(macos_os_major("14.6.1").as_deref(), Some("macos-14"));
        assert_eq!(macos_os_major("26.0").as_deref(), Some("macos-26"));
        assert_eq!(macos_os_major("10.15.7").as_deref(), Some("macos-10"));
        assert_eq!(macos_os_major(" 15 ").as_deref(), Some("macos-15"));
        assert_eq!(macos_os_major(""), None);
        assert_eq!(macos_os_major("abc"), None);
    }

    #[test]
    fn webkitgtk_version_gives_major_and_minor() {
        assert_eq!(linux_webkitgtk_os_major(2, 44), "linux-webkitgtk-2.44");
        assert_eq!(linux_webkitgtk_os_major(2, 50), "linux-webkitgtk-2.50");
    }
}
