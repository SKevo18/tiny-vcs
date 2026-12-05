# Changelog

All notable changes to Tiny VSC are listed here. The format follows [Keep a Changelog](https://keepachangelog.com)
and versions follow [Semantic Versioning](https://semver.org).

## [0.1.0] - 2026-12-05

### Features

- Scaffold Thicket editor (Tauri 2 + Rust core + Solid + Monaco)
- **workbench**: Custom title bar on Windows and Linux, safe quit, hot exit, Emmet
- **search**: Workspace search and replace view
- **insights**: Repository insights page
- **github**: Pull requests, issues and Actions runs built in
- **terminal**: Integrated terminal and task runner
- **gitgraph**: Commit graph, Git repository view and GitFlow
- **scm**: Source Control view, git commands and status bar
- **intellij**: Local history, TODOs, bookmarks, settings and shortcuts editors
- **languages**: Markdownlint, Python interpreters and test CodeLens
- **lsp**: Language server client, Problems, Outline and Output
- **gitlens**: Inline blame, blame gutter, change markers, hunk staging and history
- **debug**: Run and Debug with the Debug Adapter Protocol
- **extensions**: Let extensions wait for optional dependencies
- **workbench**: Clickable breadcrumbs, Open Recent submenu, explorer chains and no white flash
- **workbench**: Customizable activity bar, resizable sections, movable docks and panel tabs
- **extensions**: VS Code contribution points, Open VSX and the Extensions view
- **git**: Repository open policy, graph section, gitflow detection, branch cleanup and protection
- **extensions**: Vscode API host for browser and Node extensions
- **extensions**: Show contributed explorer/context, editor/title and scm/title menu items
- **github**: Commit and create pull request, purge merged branches, PR badges and protection
- **extensions**: Enable, disable, update and uninstall installed extensions without a reload
- **extensions**: Actionable badge, update checks, health warnings and dependency help
- **workbench**: Every section is a view, drag to reorder, hide, add and custom view containers

### Bug fixes

- **core**: Trash files through NSFileManager on macOS
- **core**: Let searches run side by side
- **keybindings**: Keep VS Code defaults where IntelliJ extras collided
- **keybindings**: Label commands with their primary key
- **editor**: Never drop untitled text on close
- **workbench**: Even palette rows, keyboard dialogs, hover copy button clear of text
- Terminal and TODO follow their views when moved out of the panel
- **settings**: Restore the right schema and language default when registrations go in any order
- **gitlens**: Hovering the space before inline blame no longer opens its hover

### Performance

- Faster startup and a Developer: Startup Performance report

### Refactoring

- **terminal**: Split the find widget's key handling and summary out of the component
- **editor**: Share line marker tracking between features
- Move built-in features into disableable extensions
- Keep preferences, notifications and welcome in core, split markdown preview out
- Register extension keybindings from their extensions
- **core**: Share the stdio transport of language servers and the extension host
- Rename Thicket to Tiny VSC (breaking)

### Documentation

- Add README, MIT license and architecture notes
- Document the debugger, language extras and keybinding policy
- Describe built-in extensions, menus, startup timing and VS Code extension support
- Update the changelog

### Maintenance

- Add rustfmt config and format the Rust sources
- Build every tag into a GitHub release for macOS, Linux and Windows
- Cover globs, fuzzy matching, paths, keybindings and git parsers


