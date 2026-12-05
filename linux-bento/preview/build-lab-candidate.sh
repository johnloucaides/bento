#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(realpath "$1")"
export HOME=/home/node
export JOBS=4
mkdir -p "$work/assets" "$work/npm"
cd "$work"
echo "LAB STAGE: reuse independently built guest image layer"
mkdir -p guest
cp /guest-cache/bzImage /guest-cache/rootfs.cpio.gz /guest-cache/SHA256SUMS /guest-cache/packages.json guest/
(cd guest && sha256sum -c SHA256SUMS)
echo "LAB STAGE: acquire emulator and terminal packages"
# Exact package versions; npm checks registry integrity. This is a development acquisition,
# not an independently approved supply-chain manifest. Record observed provenance.
(cd npm && npm view v86@0.5.494 dist.integrity gitHead --json > v86-metadata.json && npm pack --ignore-scripts v86@0.5.494 --json > v86-pack.json)
(cd npm && npm view @xterm/xterm@5.5.0 dist.integrity gitHead --json > xterm-metadata.json && npm pack --ignore-scripts @xterm/xterm@5.5.0 --json > xterm-pack.json)
mkdir -p npm/v86 npm/xterm
tar -xzf npm/v86-0.5.494.tgz -C npm/v86 --strip-components=1
tar -xzf npm/xterm-xterm-5.5.0.tgz -C npm/xterm --strip-components=1
git init -q firmware
git -C firmware remote add origin https://github.com/copy/v86.git
git -C firmware fetch --depth 1 origin 3d290f2fcdde31e41a70374fc87fc6ba19bc6849
git -C firmware checkout --detach FETCH_HEAD
test "$(git -C firmware rev-parse HEAD)" = 3d290f2fcdde31e41a70374fc87fc6ba19bc6849
cp npm/v86/build/libv86.js assets/libv86.js
cp npm/v86/build/v86.wasm assets/v86.wasm
cp firmware/bios/seabios.bin firmware/bios/vgabios.bin assets/
# The pinned v86 checkout contains the upstream firmware build script and config.
# Preserve the exact source commit named by that script; do not claim byte-identical rebuild.
git init -q seabios-source
git -C seabios-source remote add origin https://github.com/coreboot/seabios.git
git -C seabios-source fetch --depth 1 origin ea1b7a0733906b8425d948ae94fba63c32b1d425
git -C seabios-source checkout --detach FETCH_HEAD
test "$(git -C seabios-source rev-parse HEAD)" = ea1b7a0733906b8425d948ae94fba63c32b1d425
grep -Fq 'git checkout rel-1.16.2' firmware/bios/fetch-and-build-seabios.sh
cp npm/xterm/lib/xterm.js assets/
cp npm/xterm/css/xterm.css assets/
cp guest/bzImage assets/
mkdir -p "$work/qa-fixtures" "$work/bundles"
# The official Alpine archive is downloaded directly by the editor, not rehosted.
alpine_url='https://dl-cdn.alpinelinux.org/alpine/v3.22/releases/x86/alpine-minirootfs-3.22.8-x86.tar.gz'
curl --fail --location --retry 2 "$alpine_url.sha256" -o "$work/qa-fixtures/alpine.sha256"
curl --fail --location --retry 2 "$alpine_url" -o "$work/qa-fixtures/alpine.tar.gz"
python3 "$root/preview/prepare-downloads.py" "$work" "$alpine_url"
# Browser CORS is separate from byte integrity; report the actual CDN headers.
curl -sSI --max-time 20 -H "Origin: null" "$alpine_url" > "$work/qa-fixtures/alpine-response-headers.txt" || true
grep -i "^access-control-allow-origin:" "$work/qa-fixtures/alpine-response-headers.txt" || echo "Alpine CDN CORS not advertised; manual official download/import may be required."
sh -n "$root/bento-tools/terminal/guest-launcher/init"
echo "LAB STAGE: build audited guest privilege-drop launcher"
as --32 "$root/bento-tools/terminal/guest-launcher/drop.S" -o "$work/drop.o"
ld -m elf_i386 -static -nostdlib -z noexecstack "$work/drop.o" -o "$work/bento-drop"
readelf -h "$work/bento-drop"
python3 "$root/bento-tools/terminal/guest-launcher/overlay.py" guest/rootfs.cpio.gz "$root/bento-tools/terminal/guest-launcher/init" "$work/bento-drop" assets/rootfs.cpio.gz
python3 "$root/bento-tools/terminal/guest-launcher/overlay.py" /dev/null "$root/bento-tools/terminal/guest-launcher/init" "$work/bento-drop" assets/alpine-adapter.cpio.gz
echo "LAB STAGE: prepare enhanced Bento source"
git init -q bento
git -C bento remote add origin https://github.com/johnloucaides/bento.git
git -C bento fetch --depth 1 origin aa5b6405a9c4e61964825abd2071f6aa3c35e2f1
git -C bento checkout --detach FETCH_HEAD
test "$(git -C bento rev-parse HEAD)" = aa5b6405a9c4e61964825abd2071f6aa3c35e2f1
(cd bento/slides && npm ci --no-audit --no-fund)
esbuild="$work/bento/slides/node_modules/@esbuild/linux-x64/bin/esbuild"
test -x "$esbuild"
node - "$work" "$esbuild" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const [root,esbuild]=process.argv.slice(2), hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const names={v86:'libv86.js',xterm:'xterm.js',css:'xterm.css',wasm:'v86.wasm',bios:'seabios.bin',vgaBios:'vgabios.bin',kernel:'bzImage',initrd:'rootfs.cpio.gz',packages:'packages.json',downloads:'downloads.json',alpineAdapter:'alpine-adapter.cpio.gz'}
const assets=Object.fromEntries(Object.entries(names).map(([k,n])=>[k,{path:n,sha256:hash(path.join(root,'assets',n))}]))
const meta={qualification:'observed development build inputs, not independently reviewed',v86Package:'0.5.494',xtermPackage:'5.5.0',firmwareCommit:'3d290f2fcdde31e41a70374fc87fc6ba19bc6849',esbuildSha256:hash(esbuild),assets}
fs.writeFileSync(path.join(root,'assets','observed.json'),JSON.stringify(meta,null,2))
NODE
echo "LAB STAGE: package terminal frame and build enhanced shell"
node "$root/bento-tools/terminal/pack-frame.mjs" "$work/assets/observed.json" "$work/frame.html" "$esbuild"
bash "$root/bento-tools/hardening/build-offline-shell.sh" "$work/bento" "$work/shell" "$work/frame.html"
node "$root/bento-tools/build.mjs" "$root/bento-tools/terminal/example.md" "$work/shell/Bento_Slides.bento.html" "$work/lab.bento.html" 25dbcd27-6fb1-4d1c-96a9-0a713069798e "$work/shell/shell-pin.json"
echo "LAB STAGE: collect source and license review evidence"
mkdir -p "$work/source-review/frontend" "$work/source-review/firmware" "$work/source-review/guest-overlay"
cp "$work/bento/LICENSE" "$work/source-review/frontend/Bento-LICENSE"
cp "$work/bento/slides/package-lock.json" "$work/source-review/frontend/Bento-package-lock.json"
cp "$work/npm/v86-metadata.json" "$work/npm/v86-pack.json" "$work/npm/xterm-metadata.json" "$work/npm/xterm-pack.json" "$work/source-review/frontend/"
# Notices from installed npm distributions, including transitive packages.
cd "$work"
find bento/slides/node_modules npm/v86 npm/xterm -type f \( -iname 'license' -o -iname 'license.*' -o -iname 'copying' -o -iname 'copying.*' -o -iname 'notice' -o -iname 'notice.*' \) -print0 | tar --null -T - -cf "$work/source-review/frontend/npm-notices.tar"
git -C "$work/firmware" log -1 --format=fuller > "$work/source-review/firmware/upstream-commit.txt"
git -C "$work/seabios-source" archive --format=tar.gz --prefix=seabios-rel-1.16.2/ HEAD > "$work/source-review/firmware/seabios-rel-1.16.2.tar.gz"
cp "$work/firmware/bios/"{fetch-and-build-seabios.sh,seabios.config,COPYING.LESSER} "$work/source-review/firmware/"
cp "$work/firmware/LICENSE" "$work/source-review/frontend/v86-upstream-LICENSE"
cp "$work/seabios-source/"{COPYING,COPYING.LESSER} "$work/source-review/firmware/"
printf '%s\n' 'SeaBIOS source ea1b7a0733906b8425d948ae94fba63c32b1d425 (rel-1.16.2); config and recipe from pinned v86 checkout. Binary reproducibility not asserted.' > "$work/source-review/firmware/correspondence.txt"
grep -aFq 'rel-1.16.2-0-gea1b7a0' "$work/assets/seabios.bin"
strings "$work/assets/seabios.bin" > "$work/source-review/firmware/seabios-strings.txt"
strings "$work/assets/vgabios.bin" > "$work/source-review/firmware/vgabios-strings.txt"
cp "$root/bento-tools/terminal/guest-launcher/"{drop.S,init,overlay.py} "$work/source-review/guest-overlay/"
cp "$work/assets/observed.json" "$work/assets/downloads.json" "$work/source-review/"
cp "$work/npm/v86/package.json" "$work/source-review/frontend/v86-package.json"
cp "$work/npm/xterm/package.json" "$work/source-review/frontend/xterm-package.json"
git -C "$work/bento" rev-parse HEAD > "$work/source-review/frontend/Bento-revision.txt"
# Include the exact musl source version used by the external Bootlin toolchain.
# Official source, extracted license and digest retained for correspondence.
mkdir -p "$work/source-review/toolchain"
curl --fail --location --retry 2 https://musl.libc.org/releases/musl-1.2.5.tar.gz -o "$work/source-review/toolchain/musl-1.2.5.tar.gz"
tar -xOf "$work/source-review/toolchain/musl-1.2.5.tar.gz" musl-1.2.5/COPYRIGHT > "$work/source-review/toolchain/musl-COPYRIGHT"
sha256sum "$work/source-review/toolchain/musl-1.2.5.tar.gz" | sed 's| .*/|  |' > "$work/source-review/toolchain/SHA256SUMS"
printf '%s\n' 'External toolchain: Bootlin x86-i686 musl stable 2025.08-1. See Buildroot legal-info manifest and toolchain source information at https://toolchains.bootlin.com/. Host compiler is not embedded in the Linux lab.' > "$work/source-review/toolchain/README.txt"
tar -C "$work/source-review" -cf "$work/source-review.tar" .
echo "LAB STAGE: run real Linux guest browser checks"
/opt/qa/bin/python "$root/bento-tools/terminal/verify-lab.py" "$work/lab.bento.html" "$work/evidence" --bundle-dir "$work/qa-fixtures"
