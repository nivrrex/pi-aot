#!/usr/bin/env bash
# aot-observe.sh —— 观察期轻量包装
#
# 每次启动记录：退出码、信号（SIGSEGV=139 等）、持续时间、峰值 RSS、stderr 末尾 15 行，
# 追加到 ~/.local/state/pi-aot/observe.jsonl（可用 AOT_OBS_LOG 覆盖）。
#
# 用法：
#   ./aot-observe.sh -- out/aot/pi -p "hello"        # 记录一次启动
#   ./aot-observe.sh -- out/aot/pi --mode rpc ...    # 任何参数原样透传
#   ./aot-observe.sh --summary [--days 7]            # 按天汇总 + 判定
#
# 建议把日常入口换成 `aot-observe.sh -- out/pi-active ...`，这样 AOT/bytecode 切换都自动记录。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$ROOT/aot.env"
ENGINE="$ROOT/probe/aot-observe.mjs"

# node 只用于跑采集脚本；没有 node 时退回存档的 bun（两者都支持 node:* 内置模块）
if command -v node >/dev/null 2>&1; then RUNNER=node
elif [ -x "$AOT_BUN" ]; then RUNNER="$AOT_BUN"
else echo "需要 node 或 aot.env 里 AOT_BUN 指向的 bun（当前: $AOT_BUN）" >&2; exit 1; fi

case "${1:-}" in
--summary)
	shift
	exec "$RUNNER" "$ENGINE" summary "$@"
	;;
--)
	shift
	exec "$RUNNER" "$ENGINE" run -- "$@"
	;;
*)
	echo "用法: aot-observe.sh -- <pi 二进制> [参数...] | --summary [--days N]" >&2
	exit 64
	;;
esac
