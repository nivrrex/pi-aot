#!/usr/bin/env bash
#
# build-aot.sh —— 用未合并的 bun AOT 分支构建带 --aot 的 Bun，再编译 Pi 0.87.1
#
# 前提与陷阱见 docs/AOT-NOTES.md（稳定版 Bun 无 --aot；需要 clang 23.1 / rust nightly / glibc sysroot）。
# 本脚本不写死本机路径：路径全部来自 aot.env（显式配置），可用同名环境变量覆盖。
#
# 用法：
#   ./build-aot.sh               # 编译 Pi 产物（含原生插件静态化补丁）
#   ./build-aot.sh --unpatched   # 额外产出一份"未打补丁"的对照产物 out/aot/pi.unpatched
#   ./build-aot.sh --skip-bun    # 不重建 Bun（只重新编译 Pi）
#
# 产物：$OUT_DIR/pi（+ pi.report.json 摘要）；--unpatched 时另有 $OUT_DIR/pi.unpatched
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$HERE/aot.env"

PI="$PI_SRC"
BUN="$AOT_BUN"
LOG="$LOG_DIR"
mkdir -p "$LOG" "$TMPDIR"

MODE=patched
SKIP_BUN=0
for arg in "$@"; do
	case "$arg" in
		--unpatched) MODE=unpatched ;;
		--skip-bun) SKIP_BUN=1 ;;
		*) echo "未知参数: $arg" >&2; exit 64 ;;
	esac
done

[ -d "$PI/packages/coding-agent/dist" ] || { echo "缺少 $PI/packages/coding-agent/dist（先构建 Pi）" >&2; exit 1; }
[ -x "$BUN" ] || { echo "缺少 AOT 版 bun: $BUN（见 aot.env 的 AOT_BUN）" >&2; exit 1; }
"$BUN" build --help 2>&1 | grep -q -- '--aot' || { echo "FAIL: $BUN 不认识 --aot" >&2; exit 1; }

if [ "$SKIP_BUN" = 0 ] && [ "$MODE" = patched ]; then
	echo "== 1/3 重建 Bun（$AOT_ROOT/bun-src）=="
	( cd "$AOT_ROOT/bun-src" && PATH="$AOT_ROOT/toolchain/LLVM-23.1.1-Linux-X64/bin:$PATH" \
		LD_LIBRARY_PATH="$AOT_ROOT/toolchain/icu70/usr/lib/x86_64-linux-gnu" \
		LINUX_GLIBC_SYSROOT="$AOT_ROOT/toolchain/sysroot" \
		RUSTUP_TOOLCHAIN=nightly-2026-09-15 \
		"$BUN" scripts/build.ts --profile=release --lto=off -j"$(nproc)" ) 2>&1 | tee "$LOG/build-bun.log"
else
	echo "== 1/3 跳过 Bun 构建 =="
fi

# 渲染 tsconfig：唯一源是 config/aot-tsconfig.template.json，路径在构建时填入
render_tsconfig() {
	local dir=$1
	mkdir -p "$dir"
	sed -e "s|__PI_SRC__|$PI|g" -e "s|__PRELUDE__|$dir/aot-prelude.d.ts|g" \
		"$HERE/config/aot-tsconfig.template.json" > "$dir/aot-tsconfig.json"
	cp "$HERE/config/aot-prelude.d.ts" "$dir/aot-prelude.d.ts"
}

if [ "$MODE" = unpatched ]; then
	echo "== 2/3 生成未打补丁的对照产物（不跑补丁脚本）=="
	ENTRY="$PI/packages/coding-agent/dist/bun/cli.js"
	OUTFILE="$OUT_DIR/pi.unpatched"
	WORK="$BUILD_DIR.unpatched"
	render_tsconfig "$WORK"
else
	echo "== 2/3 生成构建目录（dist 副本 + 私有 node_modules + 静态化补丁）=="
	node_or_bun() { if command -v node >/dev/null 2>&1; then node "$@"; else "$BUN" "$@"; fi; }
	node_or_bun "$HERE/aot-patch-native.mjs" \
		--dist "$PI/packages/coding-agent/dist" \
		--out "$BUILD_DIR" \
		--tui "$PI/packages/tui" \
		--native "$PI/packages/tui/native/linux/prebuilds/linux-x64/linux-platform-x11.node" \
		--node-modules "$PI/node_modules" | tee "$LOG/patch.log"
	ENTRY="$BUILD_DIR/bun/cli.js"
	OUTFILE="$OUT_DIR/pi"
	WORK="$BUILD_DIR"
	render_tsconfig "$WORK"
fi

mkdir -p "$OUT_DIR"
echo "== 3/3 编译 Pi（$MODE）=="
START=$(date +%s)
"$BUN" build --compile --format=esm --aot \
	--aot-report="$LOG/pi-aot-report.json" \
	--no-compile-autoload-bunfig \
	--tsconfig-override="$WORK/aot-tsconfig.json" \
	"$ENTRY" \
	"$PI/packages/coding-agent/src/utils/image-resize-worker.ts" \
	--outfile "$OUTFILE" 2>&1 | tee "$LOG/build-pi.log"
echo "构建耗时 $(( $(date +%s) - START ))s" | tee -a "$LOG/build-pi.log"

# 机器码摘要落到产物旁边，供 verify-aot.sh 断言（不依赖构建日志是否还在）
if [ -f "$LOG/pi-aot-report.json" ]; then
	python3 - "$LOG/pi-aot-report.json" "$OUTFILE.report.json" "$MODE" <<'PY'
import json, sys
src, dst, mode = sys.argv[1], sys.argv[2], sys.argv[3]
d = json.load(open(src))
s = d.get("summary", {})
out = {"mode": mode, "functions": s.get("functions"), "codeBytes": s.get("codeBytes"),
       "dataBytes": s.get("dataBytes"), "builder": "bun 1.4.4 a3f9056 + webkit autobuild-preview-pr-757-caf16a92"}
json.dump(out, open(dst, "w"), indent=1)
print("report:", out)
PY
fi

# 运行期资产：Pi 从可执行文件所在目录找 theme/、native/ 等
if [ "$MODE" = patched ]; then
	CORE="theme native assets export-html package.json photon_rs_bg.wasm"
	OPTIONAL="CHANGELOG.md README.md docs examples"
	for f in $CORE; do
		[ -e "$ASSET_SRC/$f" ] || { echo "FAIL: 核心运行期资产缺失 $ASSET_SRC/$f（可用 ASSET_SRC 指定来源）" >&2; exit 1; }
		cp -a "$ASSET_SRC/$f" "$OUT_DIR/" || { echo "FAIL: 复制 $f 失败" >&2; exit 1; }
	done
	for f in $OPTIONAL; do
		if [ -e "$ASSET_SRC/$f" ]; then cp -a "$ASSET_SRC/$f" "$OUT_DIR/"; else echo "  [note] 可选资产缺失，跳过: $f"; fi
	done
fi

echo "== 产物 =="
ls -l "$OUTFILE"
sha256sum "$OUTFILE" | tee "$(dirname "$OUTFILE")/$(basename "$OUTFILE").sha256"
echo "注意：同输入 + 同输出路径重建可得到相同 sha256；换路径会不同（路径写进镜像）。"
