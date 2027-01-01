#!/bin/sh
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"

if [ "${1:-}" = "--check" ]; then
    echo "=== Would Discord Linux Diagnostic ==="
    echo "OS: $(grep -m1 '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"' || uname -s)"
    echo "Kernel: $(uname -r) | Arch: $(uname -m)"
    echo "Session: ${XDG_SESSION_TYPE:-unknown} | Desktop: ${XDG_CURRENT_DESKTOP:-unknown}"
    echo "AppImage: $([ -n "${APPIMAGE:-}" ] && echo yes || echo no)"
    if [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
        USERNS_VAL="$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo unknown)"
        echo "Ubuntu AppArmor unprivileged userns restriction: ${USERNS_VAL} (if 1, AppImage may need --no-sandbox)"
    fi
    for tool in node npm tar nft iptables ip6tables pkexec sudo pgrep setsid modprobe flatpak; do
        if command -v "$tool" >/dev/null 2>&1; then
            echo "  [OK] $tool -> $(command -v "$tool")"
        else
            echo "  [--] $tool -> missing"
        fi
    done
    if command -v nft >/dev/null 2>&1; then
        echo "nftables version: $(nft --version 2>/dev/null || echo unknown)"
    fi
    echo "Staging dir writability (/run, /tmp, /var/tmp):"
    for d in /run /tmp /var/tmp; do
        if [ -d "$d" ] && [ -w "$d" ]; then
            echo "  [OK] $d (writable)"
        else
            echo "  [--] $d (not writable as current user)"
        fi
    done
    echo "Polkit agent:"
    ps -eo comm 2>/dev/null | grep -E 'polkit|lxqt-policykit|lxpolkit|mate-polkit|hyprpolkit|xfce-polkit' | sort -u || echo "  (none detected — GNOME/KDE may handle built-in)"
    echo "Network modules:"
    lsmod 2>/dev/null | grep -E 'nfnetlink_queue|nft_queue|nf_conntrack|xt_NFQUEUE' || echo "  (not listed — may be built-in or loaded on start)"
    echo "NFQWS2 / Discord probe:"
    node src/launcher/launcher.mjs --dry-run || true
    exit 0
fi

if [ "${1:-}" = "--launch" ]; then
    exec node src/launcher/launcher.mjs --launch
else
    exec node src/launcher/app.mjs "$@"
fi
