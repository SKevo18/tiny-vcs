set windows-shell := ["pwsh.exe", "-NoLogo", "-Command"]

# List the recipes
default:
    @just --list --unsorted

# Install frontend dependencies and fetch Rust crates
setup:
    bun install
    cargo fetch

# Run the desktop app with hot reload. Pass a folder to open it: just dev ~/code/project
dev folder="":
    bun install --frozen-lockfile
    bunx tauri dev {{ if folder != "" { "-- -- " + quote(folder) } else { "" } }}

# Run the UI in a regular browser against the Rust core (UI work and automated testing)
web:
    #!/usr/bin/env bash
    set -euo pipefail
    export TINY_VSC_WEB_TOKEN="${TINY_VSC_WEB_TOKEN:-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')}"
    cargo build -p tiny-vsc-web
    ./target/debug/tiny-vsc-web &
    bridge=$!
    trap 'kill $bridge 2>/dev/null' EXIT
    echo "Open http://localhost:1420/?token=$TINY_VSC_WEB_TOKEN"
    bun run dev:vite

# Build release bundles for this platform (dmg/app, deb/rpm/AppImage, msi/nsis)
build *args:
    bun install --frozen-lockfile
    bunx tauri build {{args}}

# Build a universal macOS bundle (Apple Silicon and Intel)
build-mac-universal:
    rustup target add aarch64-apple-darwin x86_64-apple-darwin
    bunx tauri build --target universal-apple-darwin

# Fast static checks: Rust compile and TypeScript types
check:
    cargo check --workspace --all-targets
    bunx tsc --noEmit -p tsconfig.json

# Clippy with warnings as errors and formatting checks
lint:
    cargo clippy --workspace --all-targets -- -D warnings
    cargo fmt --all --check

# Format Rust code
fmt:
    cargo fmt --all

# Run the Rust and TypeScript tests
test:
    cargo test --workspace
    bun test src extensions

# Regenerate the app icons from assets/logo.svg
icons:
    bunx tauri icon assets/logo.svg -o src-tauri/icons
    rm -rf src-tauri/icons/android src-tauri/icons/ios

# Regenerate CHANGELOG.md from conventional commits (needs git-cliff)
changelog:
    git cliff --output CHANGELOG.md

# Bump the version, update the changelog, commit and tag. Push the tag to publish a release.
release version:
    #!/usr/bin/env bash
    set -euo pipefail
    version="{{version}}"
    version="${version#v}"
    if [ -n "$(git status --porcelain)" ]; then echo "working tree is not clean" >&2; exit 1; fi
    bun scripts/bump-version.ts "$version"
    cargo update --workspace --quiet
    if command -v git-cliff >/dev/null; then git cliff --unreleased --tag "v$version" --prepend CHANGELOG.md; else echo "git-cliff not installed, CHANGELOG.md unchanged"; fi
    git add Cargo.toml Cargo.lock package.json CHANGELOG.md
    git commit --message "chore(release): v$version"
    git tag --annotate "v$version" --message "v$version"
    echo "Tagged v$version. Publish with: git push --follow-tags"

# Remove build output
clean:
    cargo clean
    rm -rf dist node_modules/.vite
