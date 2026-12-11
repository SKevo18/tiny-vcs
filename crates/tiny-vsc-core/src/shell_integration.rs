//! Shell integration like VS Code's. Startup files injected into zsh and bash mark each prompt and the exit code of
//! each command with OSC 633 sequences, which the terminal shows in its overview ruler.

use std::path::Path;

const ZSH_FILES: [(&str, &str); 4] = [
    (".zshenv", include_str!("shell_integration/zshenv.zsh")),
    (".zprofile", include_str!("shell_integration/zprofile.zsh")),
    (".zshrc", include_str!("shell_integration/zshrc.zsh")),
    ("integration.zsh", include_str!("shell_integration/integration.zsh")),
];

const BASH_FILES: [(&str, &str); 1] = [("bashrc", include_str!("shell_integration/bashrc.bash"))];

/// How to start a shell with the integration.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Injection {
    pub(crate) args: Vec<String>,
    pub(crate) env: Vec<(String, String)>,
}

/// Whether the arguments only ask for a login or interactive shell, and if so, whether for a login shell. Any other
/// argument may run a command or a script, which the startup files would get in the way of.
fn login_shell(args: &[String]) -> Option<bool> {
    args.iter().try_fold(false, |login, arg| match arg.as_str() {
        "-l" | "--login" => Some(true),
        "-i" | "--interactive" => Some(login),
        _ => None,
    })
}

/// Writes the startup files into `dir`, rewriting only files whose content changed.
fn write_files(dir: &Path, files: &[(&str, &str)]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    for (name, content) in files {
        let path = dir.join(name);
        if std::fs::read(&path).ok().as_deref() != Some(content.as_bytes()) {
            std::fs::write(&path, content)?;
        }
    }
    Ok(())
}

/// The arguments and environment that start `shell` with the integration, with its files under `dir`. `user_zdotdir`
/// is the ZDOTDIR the shell would have had. Shells without an integration, and shells asked to run something, start
/// as they are.
pub(crate) fn inject(dir: &Path, shell: &str, args: &[String], user_zdotdir: Option<&str>) -> Option<Injection> {
    if cfg!(windows) {
        return None;
    }
    let login = login_shell(args)?;
    let result = match Path::new(shell).file_name()?.to_str()? {
        "zsh" => {
            let dir = dir.join("zsh");
            write_files(&dir, &ZSH_FILES).map(|()| {
                let mut env = vec![("ZDOTDIR".to_owned(), dir.display().to_string())];
                env.extend(user_zdotdir.map(|user| ("TINY_VSC_USER_ZDOTDIR".to_owned(), user.to_owned())));
                Injection { args: args.to_vec(), env }
            })
        }
        "bash" => {
            let dir = dir.join("bash");
            write_files(&dir, &BASH_FILES).map(|()| Injection {
                args: vec!["--init-file".to_owned(), dir.join("bashrc").display().to_string()],
                env: if login { vec![("TINY_VSC_SHELL_LOGIN".to_owned(), "1".to_owned())] } else { Vec::new() },
            })
        }
        _ => return None,
    };
    result
        .inspect_err(|err| {
            // The shell still starts, only without marks for its commands.
            tracing::warn!("cannot write the shell integration for {shell}: {err}");
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|a| (*a).to_owned()).collect()
    }

    // Windows shells start without the integration.
    #[cfg(not(windows))]
    #[test]
    fn zsh_reads_the_startup_files_from_the_integration_and_keeps_the_user_zdotdir() {
        let dir = tempfile::tempdir().unwrap();
        let injection = inject(dir.path(), "/bin/zsh", &args(&["-l"]), Some("/home/me/.config/zsh")).unwrap();
        let zsh = dir.path().join("zsh");
        assert_eq!(injection.args, args(&["-l"]));
        assert_eq!(
            injection.env,
            vec![
                ("ZDOTDIR".to_owned(), zsh.display().to_string()),
                ("TINY_VSC_USER_ZDOTDIR".to_owned(), "/home/me/.config/zsh".to_owned()),
            ]
        );
        assert!(zsh.join(".zshrc").is_file() && zsh.join("integration.zsh").is_file());
    }

    #[cfg(not(windows))]
    #[test]
    fn bash_gets_an_init_file_and_remembers_a_login_shell() {
        let dir = tempfile::tempdir().unwrap();
        let login = inject(dir.path(), "/usr/bin/bash", &args(&["-l"]), None).unwrap();
        let init = dir.path().join("bash/bashrc").display().to_string();
        assert_eq!(login.args, args(&["--init-file", &init]));
        assert_eq!(login.env, vec![("TINY_VSC_SHELL_LOGIN".to_owned(), "1".to_owned())]);
        assert!(inject(dir.path(), "bash", &[], None).unwrap().env.is_empty());
    }

    #[test]
    fn shells_asked_to_run_something_or_without_an_integration_start_as_they_are() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(inject(dir.path(), "/bin/zsh", &args(&["-c", "make"]), None), None);
        assert_eq!(inject(dir.path(), "/bin/bash", &args(&["-l", "script.sh"]), None), None);
        assert_eq!(inject(dir.path(), "/usr/bin/fish", &[], None), None);
    }
}
