#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 ]]; then echo 'Usage: bash build-guest.sh /path/to/clean-buildroot-2026.02.1 /path/to/new-output-dir' >&2; exit 2; fi
here="$(cd "$(dirname "$0")" && pwd)"
src="$(realpath "$1")"
out="$(realpath -m "$2")"
[[ ! -e "$out" ]] || { echo 'Output exists' >&2; exit 1; }
[[ "$(git -C "$src" rev-parse HEAD)" == 0141ca3fa5302c0c3c583cb898bd3f8792bced69 && -z "$(git -C "$src" status --porcelain)" ]] || { echo 'Expected clean pinned Buildroot checkout' >&2; exit 1; }
[[ "$out" != *" "* && "$here" != *" "* ]] || { echo 'Paths with spaces unsupported' >&2; exit 1; }
mkdir -p "$out/overlay"
cp "$here/init" "$out/overlay/init"
chmod 755 "$out/overlay/init"
cp "$here/package-catalog.py" "$out/package-catalog.py"
chmod 755 "$out/package-catalog.py"
cat > "$out/defconfig" <<EOF
BR2_x86_pentiumpro=y
BR2_TOOLCHAIN_EXTERNAL=y
BR2_TOOLCHAIN_EXTERNAL_BOOTLIN=y
BR2_TOOLCHAIN_EXTERNAL_BOOTLIN_X86_I686_MUSL_STABLE=y
BR2_ROOTFS_DEVICE_CREATION_DYNAMIC_DEVTMPFS=y
BR2_DOWNLOAD_FORCE_CHECK_HASHES=y
BR2_LINUX_KERNEL=y
BR2_LINUX_KERNEL_CUSTOM_VERSION=y
BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE="6.18.7"
BR2_LINUX_KERNEL_USE_CUSTOM_CONFIG=y
BR2_LINUX_KERNEL_CUSTOM_CONFIG_FILE="board/qemu/x86/linux.config"
BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES="$here/linux.fragment"
BR2_PACKAGE_BUSYBOX_CONFIG_FRAGMENT_FILES="$here/busybox.fragment"
BR2_ROOTFS_OVERLAY="$out/overlay"
BR2_PACKAGE_JQ=y
BR2_PACKAGE_TREE=y
BR2_PACKAGE_LUA=y
BR2_PACKAGE_LUA_5_4=y
BR2_PACKAGE_SQLITE=y
BR2_PACKAGE_ZSTD=y
BR2_PACKAGE_GIT=y
BR2_PACKAGE_DROPBEAR=y
BR2_PACKAGE_DROPBEAR_CLIENT=y
BR2_PACKAGE_DROPBEAR_DISABLE_REVERSEDNS=y
BR2_ROOTFS_POST_BUILD_SCRIPT="$out/package-catalog.py"
BR2_ROOTFS_POST_SCRIPT_ARGS="$out/packages.json"
BR2_ROOTFS_USERS_TABLES="$here/users.txt"
BR2_TARGET_ROOTFS_CPIO=y
BR2_TARGET_ROOTFS_CPIO_GZIP=y
# BR2_TARGET_ROOTFS_TAR is not set
EOF
# Acquire source archives in a separate reviewed cache, then run with OS egress denied.
make -C "$src" O="$out/build" BR2_DEFCONFIG="$out/defconfig" defconfig
make -C "$src" O="$out/build" source
make -C "$src" O="$out/build" -j"${JOBS:-4}"
make -C "$src" O="$out/build" legal-info
# Retain actual source archives, notices and generated configurations for review.
mkdir -p "$out/source-evidence"
cp -a "$out/build/legal-info" "$out/source-evidence/legal-info"
cp "$out/build/.config" "$out/source-evidence/buildroot.config"
cp "$out/defconfig" "$out/source-evidence/defconfig"
cp "$out"/build/build/busybox-*/.config "$out/source-evidence/busybox.config"
git -C "$src" archive --format=tar.gz --prefix=buildroot-2026.02.1/ HEAD > "$out/source-evidence/buildroot-2026.02.1.tar.gz"
cp -a "$here" "$out/source-evidence/guest-recipe"
kernel="$(find "$out/build/build" -maxdepth 1 -type d -name 'linux-6.18.7' -print -quit)"
[[ -n "$kernel" ]]
grep -qx 'CONFIG_NET=y' "$kernel/.config"
grep -qx 'CONFIG_INET=y' "$kernel/.config"
grep -qx '# CONFIG_NETDEVICES is not set' "$kernel/.config"
grep -qx '# CONFIG_IPV6 is not set' "$kernel/.config"
grep -qx 'CONFIG_BLK_DEV_INITRD=y' "$kernel/.config"
grep -qx 'CONFIG_SERIAL_8250_CONSOLE=y' "$kernel/.config"
grep -qx 'CONFIG_X86_32=y' "$kernel/.config"
grep -qx 'CONFIG_MULTIUSER=y' "$kernel/.config"
grep -qx 'CONFIG_UID16=y' "$kernel/.config"
# Keep evidence of the actual generated configuration (not just requested fragment).
cp "$kernel/.config" "$out/kernel.config"
cp "$kernel/.config" "$out/source-evidence/linux.config"
find "$out/source-evidence/legal-info" -maxdepth 2 -type f -printf "%P %s bytes\n" | sort
grep -qx 'BR2_TOOLCHAIN_EXTERNAL_BOOTLIN_X86_I686_MUSL_STABLE=y' "$out/build/.config"
for k in CONFIG_SU CONFIG_SETSID CONFIG_CTTYHACK; do
  grep -qx "$k=y" "$out"/build/build/busybox-*/.config
done
test -s "$out/packages.json"
cp "$out/packages.json" "$out/source-evidence/packages.json"
cp "$out/build/images/bzImage" "$out/bzImage"
cp "$out/build/images/rootfs.cpio.gz" "$out/rootfs.cpio.gz"
(cd "$out" && sha256sum bzImage rootfs.cpio.gz packages.json > SHA256SUMS)
