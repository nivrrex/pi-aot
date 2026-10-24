#!/usr/bin/env bash
# aot-switch.sh —— 切到 AOT 产物（一条命令），带门禁
#
# 机制：out/pi-active 是指向真实二进制的软链，切换只改这个链接（rename 原子替换），
#       不动 out/aot/pi 与 out/bytecode/pi 本身。
#
# 用法：
#   ./aot-switch.sh            # 预演（默认）：只打印将要做什么，不改任何东西
#   ./aot-switch.sh --apply    # 实际切换：先跑 verify-aot.sh，通过才切；失败拒绝切换
#
# 退出码：0 成功/预演完成；1 门禁不通过或目标缺失
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
LINK="$ROOT/out/pi-active"
AOT="$ROOT/out/aot/pi"
BYTECODE="$ROOT/out/bytecode/pi"
MODE="${1:-}"

current() {
	if [ -L "$LINK" ]; then readlink -f "$LINK"; elif [ -e "$LINK" ]; then echo "$LINK（实体文件，不是软链）"; else echo "(未建立)"; fi
}

echo "当前: $(current)"
[ -x "$AOT" ] || { echo "ERROR: 缺少 $AOT（先跑 ./build-aot.sh）" >&2; exit 1; }

case "$MODE" in
--apply)
	echo "== 门禁: ./verify-aot.sh =="
	if ! "$ROOT/verify-aot.sh" --quiet; then
		echo "拒绝切换：verify-aot.sh 未通过（当前链接保持不变）" >&2
		exit 1
	fi
	# rename 原子替换软链，运行中的进程继续持有旧 inode
	tmp="$LINK.tmp.$$"
	ln -s "$AOT" "$tmp" && mv -Tf "$tmp" "$LINK" || { rm -f "$tmp"; echo "ERROR: 切换失败" >&2; exit 1; }
	echo "已切换: $(current)"
	echo "回退: ./aot-rollback.sh --apply"
	;;
""|--dry-run)
	echo "[dry-run] 将执行: ./verify-aot.sh --quiet"
	echo "[dry-run] 门禁通过则: ln -s $AOT <临时> && mv -Tf <临时> $LINK"
	echo "[dry-run] 若门禁失败: 拒绝切换，$LINK 保持指向 $(current)"
	echo "[dry-run] 回退命令: ./aot-rollback.sh --apply（目标 $BYTECODE）"
	echo "[dry-run] 未做任何修改"
	;;
*)
	echo "用法: $0 [--dry-run|--apply]" >&2; exit 64
	;;
esac
