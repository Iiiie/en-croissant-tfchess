use std::process::{Command, Stdio};

/// Launchers tried, in order, to open a file with the operating system's
/// default handler. Each entry is `(program, arguments before the path)`.
fn launcher_candidates() -> Vec<(&'static str, &'static [&'static str])> {
    #[cfg(target_os = "linux")]
    {
        vec![
            ("xdg-open", &[]),
            ("gio", &["open"]),
            ("kde-open6", &[]),
            ("kde-open5", &[]),
            ("kde-open", &[]),
        ]
    }
    #[cfg(target_os = "macos")]
    {
        vec![("open", &[])]
    }
    #[cfg(target_os = "windows")]
    {
        vec![("cmd", &["/C", "start", ""])]
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Vec::new()
    }
}

/// Opens `path` with the system's default application.
///
/// This is a small, dependency-free alternative to `tauri-plugin-opener`,
/// whose `open` crate launcher chain is unreliable on some Linux desktops
/// (it can fail with a bare `Permission denied`). We try the common launchers
/// directly and report whether one accepted the file.
#[tauri::command]
#[specta::specta]
pub fn open_with_system_player(path: String) -> Result<bool, String> {
    for (program, args) in launcher_candidates() {
        let mut command = Command::new(program);
        command.args(args);
        command.arg(&path);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        match command.spawn() {
            Ok(mut child) => {
                // Reap the detached launcher when it exits so it does not
                // linger as a zombie.
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                log::info!("[system-player] opened {path} with {program}");
                return Ok(true);
            }
            Err(error) => {
                log::warn!("[system-player] {program} could not open {path}: {error}");
            }
        }
    }

    log::error!("[system-player] no system launcher accepted {path}");
    Ok(false)
}
