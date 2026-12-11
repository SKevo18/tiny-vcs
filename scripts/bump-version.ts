const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    console.error('usage: bun scripts/bump-version.ts <major.minor.patch[-pre]>');
    process.exit(1);
}

const cargoPath = new URL('../Cargo.toml', import.meta.url);
const cargo = await Bun.file(cargoPath).text();
const updatedCargo = cargo.replace(/(\[workspace\.package\][^[]*?\nversion = ")[^"]+(")/, `$1${version}$2`);
if (updatedCargo === cargo && !cargo.includes(`version = "${version}"`)) {
    console.error('could not find version in [workspace.package] of Cargo.toml');
    process.exit(1);
}
await Bun.write(cargoPath, updatedCargo);

const packagePath = new URL('../package.json', import.meta.url);
const pkg = (await Bun.file(packagePath).json()) as { version: string };
pkg.version = version;
await Bun.write(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);

console.log(`version set to ${version}`);
