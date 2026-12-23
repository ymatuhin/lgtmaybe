use std::process::Command;

pub(crate) fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    if cfg!(target_os = "macos") {
        // Apps launched from Finder may inherit only the system directories.
        let path =
            std::env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into());
        let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
        command.env("PATH", search_path(&path, home.as_deref()));
    }
    command
}

fn search_path(path: &std::ffi::OsStr, home: Option<&std::path::Path>) -> std::ffi::OsString {
    let mut dirs: Vec<_> = std::env::split_paths(path).collect();
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    if let Some(home) = home {
        dirs.push(home.join(".local/bin"));
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| path.to_owned())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn keeps_existing_path_first_and_adds_macos_cli_directories() {
        let path = search_path("/usr/bin:/bin".as_ref(), Some("/Users/test".as_ref()));
        assert_eq!(
            path,
            "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/test/.local/bin"
        );
    }
}
