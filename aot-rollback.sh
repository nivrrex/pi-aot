#!/usr/bin/env bash
# aot-rollback.sh —— 一条命令退回 bytecode
#
# 与 aot-switch.sh 共用 out/pi-active 软链，只改链接，不动任何二进制文件。
# 这里**不跑** verify.sh 作为门禁：回退是失败时的兜底动作，不能因为门禁本身出问题而把
# 用户卡在坏产物上。仅检查目标存在且可执行。
#
# 用法：
#   ./aot-rollback.sh            # 预演（默认）
#   ./aot-rollback.sh --apply    # 实际回退
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
LINK="$ROOT/out/pi-active"
BYTECODE="$ROOT/out/bytecode/pi"
MODE="${1:-}"

current() {
	if [ -L "$LINK" ]; then readlink -f "$LINK"; elif [ -e "$LINK" ]; then echo "$LINK（实体文件，不是软链）"; else echo "(未建立)"; fi
}

echo "当前: $(current)"
[ -x "$BYTECODE" ] || { echo "ERROR: 缺少 $BYTECODE" >&2; exit 1; }

case "$MODE" in
--apply)
	tmp="$LINK.tmp.$$"
	ln -s "$BYTECODE" "$tmp" && mv -Tf "$tmp" "$LINK" || { rm -f "$tmp"; echo "ERROR: 回退失败" >&2; exit 1; }
	echo "已回退: $(current)"
	;;
""|--dry-run)
	echo "[dry-run] 将执行: ln -s $BYTECODE <临时> && mv -Tf <临时> $LINK"
	echo "[dry-run] 不跑门禁（回退是兜底路径，只校验目标可执行）"
	echo "[dry-run] 未做任何修改"
	;;
*)
	echo "用法: $0 [--dry-run|--apply]" >&2; exit 64
	;;
esac
