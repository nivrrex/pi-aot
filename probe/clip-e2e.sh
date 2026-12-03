#!/usr/bin/env bash
# clip-e2e.sh —— X11/Wayland 剪贴板端到端（走 Pi 自己的 Ctrl+V 粘贴路径）
#
# 用法: ./clip-e2e.sh <binary> <image|text|empty> [native|xclip|wl]
#   native  去掉 xclip/xsel/wl-paste（PATH 只留 /usr/bin:/bin），只剩内嵌原生插件
#   xclip   常规路径，PATH 含 /usr/local/bin，Pi 先走 xclip 外部命令
#   wl      WAYLAND_DISPLAY 存在，走 wl-paste 分支；本机未装 wl-clipboard，
#           用 stub 提供 wl-paste（--list-types / --type <mime> / --no-newline）
#
# 退出码: 0 通过；1 失败
set -uo pipefail

BIN=${1:?用法: clip-e2e.sh <binary> <image|text|empty> [native|xclip|wl]}
MODE=${2:?image|text|empty}
BACKEND=${3:-native}
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
XCLIP=/usr/local/bin/xclip
KNOWN_PNG="${CLIP_FIXTURE:-$ROOT/probe/fixtures/clip-known.png}"
TEXT='clip-text-0.87.1-aot'

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export DISPLAY=${DISPLAY:-:0}
export TERM=xterm-256color
export TMPDIR=$TMP
export PI_CODING_AGENT_DIR="$ROOT/probe/agent"
unset WAYLAND_DISPLAY

case "$BACKEND" in
native)
	export PATH=/usr/bin:/bin            # 无 xclip/xsel/wl-paste
	;;
xclip)
	export PATH=/usr/local/bin:/usr/bin:/bin
	;;
wl)
	# 本机没有 wl-clipboard：造一个只实现 Pi 用到的那几个参数的最小 stub
	mkdir -p "$TMP/wlbin" "$TMP/wldata"
	cat > "$TMP/wlbin/wl-paste" <<'STUB'
#!/bin/sh
dir="$WL_STUB_DIR"
want=""
list=0
for a in "$@"; do
	case "$a" in
		--list-types) list=1 ;;
		*) [ -n "$prev_type" ] && { want="$a"; prev_type=""; } ;;
	esac
	[ "$a" = "--type" ] && prev_type=1
done
if [ "$list" = 1 ]; then cat "$dir/types"; exit 0; fi
case "$want" in
	"") cat "$dir/text" ;;
	text|text/plain) cat "$dir/text" ;;
	*) f="$dir/type-$want"; [ -f "$f" ] && cat "$f" ;;
esac
exit 0
STUB
	chmod +x "$TMP/wlbin/wl-paste"
	printf 'text/plain\nimage/png\n' > "$TMP/wldata/types"
	export WAYLAND_DISPLAY=wayland-0
	export WL_STUB_DIR="$TMP/wldata"
	export PATH="$TMP/wlbin:/usr/bin:/bin"   # 不含 xclip/xsel
	;;
*) echo "未知 backend: $BACKEND"; exit 1 ;;
esac

# 上一次运行留下的 xclip owner 会占着 selection，导致新写入的内容读不到（本机实测过）。
cleanup_xclip_owners() {
	for pid in $(pgrep -x xclip 2>/dev/null); do kill "$pid" 2>/dev/null; done
	sleep 0.2
}

case "$MODE" in
image)
	[ -f "$KNOWN_PNG" ] || { echo "缺少 $KNOWN_PNG"; exit 1; }
	want=$(sha256sum "$KNOWN_PNG" | cut -d' ' -f1)
	case "$BACKEND" in
	xclip) cleanup_xclip_owners; "$XCLIP" -selection clipboard -t image/png -i "$KNOWN_PNG" || exit 1 ;;
	wl)    mkdir -p "$TMP/wldata/type-image"; cp "$KNOWN_PNG" "$TMP/wldata/type-image/png" ;;
	native) cleanup_xclip_owners; "$XCLIP" -selection clipboard -t image/png -i "$KNOWN_PNG" || exit 1 ;;
	esac
	;;
text)
	want=$TEXT
	case "$BACKEND" in
	xclip)  printf '%s' "$TEXT" | "$XCLIP" -selection clipboard || exit 1 ;;
	wl)     printf '%s' "$TEXT" > "$TMP/wldata/text" ;;
	native) printf '%s' "$TEXT" | "$XCLIP" -selection clipboard || exit 1 ;;
	esac
	;;
empty)
	case "$BACKEND" in
	xclip)  : | "$XCLIP" -selection clipboard || exit 1 ;;
	wl)     : > "$TMP/wldata/types" ;;   # 无任何可用类型
	native) : | "$XCLIP" -selection clipboard || exit 1 ;;
	esac
	;;
*) echo "未知 mode: $MODE"; exit 1 ;;
esac

feed() {
	if [ "$MODE" = "text" ]; then
		sleep 5; printf '\x16'; sleep 2; printf '\r'; sleep 4; printf '\x03'
	else
		sleep 5; printf '\x16'; sleep 4; printf '\x03'
	fi
}

feed | timeout 60 script -qfec "$BIN --provider probe --model probe-model" /dev/null >"$TMP/screen.log" 2>&1
rc=$?
[ $rc -eq 124 ] && { echo "FAIL: TUI 超时（挂起）"; exit 1; }

case "$MODE" in
image)
	f=$(ls -1t "$TMP"/pi-clipboard-*.png 2>/dev/null | head -1)
	[ -z "$f" ] && { echo "FAIL: 没有落盘的剪切板图片（backend=$BACKEND）"; exit 1; }
	got=$(sha256sum "$f" | cut -d' ' -f1)
	[ "$got" = "$want" ] && echo "PASS image[$BACKEND] sha256=$got" \
		|| { echo "FAIL: 图片哈希不符 got=$got want=$want"; exit 1; }
	;;
text)
	if [ -z "${FAKE_LOG:-}" ] || [ ! -f "$FAKE_LOG" ]; then
		echo "FAIL: 缺少 FAKE_LOG（文本模式需要 fake-openai 记录请求体）"; exit 1
	fi
	grep -qF "$want" "$FAKE_LOG" && echo "PASS text[$BACKEND] 原样进入提示词: $want" \
		|| { echo "FAIL: 提示词里没有剪贴板文本（backend=$BACKEND）"; exit 1; }
	;;
empty)
	if ls -1 "$TMP"/pi-clipboard-*.png >/dev/null 2>&1; then
		echo "FAIL: 空剪贴板却落盘了图片（backend=$BACKEND）"; exit 1
	fi
	grep -qiE "panic|segmentation|aborted" "$TMP/screen.log" \
		&& { echo "FAIL: 空剪贴板时崩溃"; exit 1; }
	echo "PASS empty[$BACKEND] 无落盘、无崩溃"
	;;
esac
