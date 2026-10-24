#!/usr/bin/env bash
#
# verify-aot.sh —— AOT 产物的守门器（6 项）
#
# 与 verify.sh（bytecode）的区别：
#   - 体积不作门禁（AOT 产物约 190MB）
#   - 增加「--aot 确实生效」门禁：同路径 plain/--aot 的 sha256 必须不同，
#     且未知标志的产物必须与 plain 逐比特相同（Bun 会静默忽略未知标志）
#   - 增加「产物带机器码」断言：读 $OUT_DIR/pi.report.json 的 functions/codeBytes
#   - 启动阈值先定后测：≤ 298.1ms（bytecode 基线 372.6ms × 0.8）
#   - 负向对照（未打补丁产物）缺失时判 FAIL：没有对照就无法证明第 6 项能拦住回归
#
# 用法：./verify-aot.sh [--quiet]
# 退出码：0 全通过；1 有门禁不通过
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$HERE/aot.env"

BIN="${AOT_BIN:-$OUT_DIR/pi}"
BUN="$AOT_BUN"
BYTECODE="${BYTECODE:-$HERE/out/bytecode/pi}"
PROBE_AGENT="$HERE/probe/agent"
STARTUP_AGENT_DIR="${STARTUP_AGENT_DIR:-$HOME/.pi/agent}"
STARTUP_MAX_MS="${STARTUP_MAX_MS:-298.1}"
FAKE_PORT="${FAKE_PORT:-8899}"
QUIET=0
[ "${1:-}" = "--quiet" ] && QUIET=1

FAILS=0
T=$(mktemp -d)
SERVER_PID=""
cleanup() {
	[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
	rm -rf "$T"
}
trap cleanup EXIT

ok()   { [ "$QUIET" = "1" ] || printf '  [ok]   %s\n' "$*"; }
bad()  { printf '  [FAIL] %s\n' "$*"; FAILS=$((FAILS + 1)); }
head_(){ [ "$QUIET" = "1" ] || printf '\n== %s ==\n' "$*"; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ -x "$BIN" ] || die "缺少 $BIN（先跑 ./build-aot.sh）"
[ -x "$BUN" ] || die "缺少 AOT 版 bun: $BUN（见 aot.env）"
command -v node >/dev/null || die "需要 node（测试 harness）"

# 假 provider：start_fake_provider 只起一次；pid/日志/请求体全部落在 $T 内
FAKE_BODY="$T/fake-body.json"
FAKE_PIDFILE="$T/fake.pid"
start_fake_provider() {
	[ -n "$SERVER_PID" ] && return 0
	if curl -s -o /dev/null --max-time 2 -X POST "http://127.0.0.1:$FAKE_PORT/v1/chat/completions" -d '{}'; then
		bad "端口 $FAKE_PORT 已被占用，且不是本次启动的假 provider（无法保证请求体落盘）"
		return 1
	fi
	FAKE_LOG="$FAKE_BODY" FAKE_PID_FILE="$FAKE_PIDFILE" PROBE_PORT="$FAKE_PORT" \
		node "$HERE/probe/fake-openai.js" >"$T/fake.log" 2>&1 &
	SERVER_PID=$!
	for _ in $(seq 1 30); do
		curl -s -o /dev/null --max-time 1 -X POST "http://127.0.0.1:$FAKE_PORT/v1/chat/completions" -d '{}' && return 0
		sleep 0.2
	done
	bad "假 provider 未就绪（$T/fake.log）"
	return 1
}

# ---------- 1. --aot 生效 ----------
head_ "1/6 --aot 生效（help + 逐比特对照）"
if "$BUN" build --help 2>&1 | grep -q -- '--aot'; then
	ok "bun $("$BUN" --version) 的 build --help 含 --aot"
else
	bad "--aot 不在 help 中：这是稳定版 Bun 的行为（静默忽略）"
fi
cat > "$T/p.ts" <<'EOF'
console.log("aot-probe");
EOF
(cd "$T" && "$BUN" build --compile --format=esm p.ts --outfile app >/dev/null 2>&1) || bad "plain 构建失败"
h_plain=$(sha256sum "$T/app" | cut -d' ' -f1)
(cd "$T" && "$BUN" build --compile --format=esm --definitely-not-a-flag p.ts --outfile app >/dev/null 2>&1)
h_neg=$(sha256sum "$T/app" | cut -d' ' -f1)
(cd "$T" && "$BUN" build --compile --format=esm --aot p.ts --outfile app >/dev/null 2>&1)
h_aot=$(sha256sum "$T/app" | cut -d' ' -f1)
[ "$h_plain" = "$h_neg" ] && ok "负向对照：未知标志与 plain 逐比特相同（标志确被忽略）" \
	|| bad "未知标志改变了产物，--aot 判据需重新解释"
[ "$h_plain" != "$h_aot" ] && ok "--aot 产物与 plain 不同（sha256 $h_aot）" \
	|| bad "--aot 产物与 plain 逐比特相同 → 没有生效"

# 产物本身是否真的带机器码（构建时写的摘要）
REPORT="$OUT_DIR/pi.report.json"
if [ -f "$REPORT" ]; then
	summary=$(python3 - "$REPORT" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(d.get("mode"), d.get("functions") or 0, d.get("codeBytes") or 0)
PY
)
	set -- $summary
	if [ "$1" = "patched" ] && [ "$2" -gt 0 ] && [ "$3" -gt 0 ]; then
		ok "产物带机器码：functions=$2 codeBytes=$3（$REPORT）"
	else
		bad "产物摘要异常：mode=$1 functions=$2 codeBytes=$3（$REPORT）"
	fi
else
	bad "缺少 $REPORT：无法断言产物含机器码（build-aot.sh 应生成）"
fi

# ---------- 2. 启动 ----------
head_ "2/6 启动（spawn → get_state，10 次中位数，真实扩展集）"
a_json=$(node "$HERE/probe/startup.js" "$BIN" 10 "$STARTUP_AGENT_DIR") || die "AOT 启动测量失败"
a_med=$(printf '%s' "$a_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).median))')
a_med_r=$(printf '%.0f' "$a_med")
if awk -v a="$a_med" -v m="$STARTUP_MAX_MS" 'BEGIN{exit !(a<=m)}'; then
	ok "AOT 启动 ${a_med_r}ms ≤ 阈值 ${STARTUP_MAX_MS}ms（bytecode 基线 372.6ms 的 80%）"
else
	bad "AOT 启动 ${a_med_r}ms > 阈值 ${STARTUP_MAX_MS}ms → 收益不足，保留 bytecode"
fi
if [ -x "$BYTECODE" ]; then
	b_json=$(node "$HERE/probe/startup.js" "$BYTECODE" 5 "$STARTUP_AGENT_DIR") || true
	b_med=$(printf '%s' "$b_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).median))' 2>/dev/null)
	[ -n "${b_med:-}" ] && awk -v a="$a_med" -v b="$b_med" 'BEGIN{printf "  [note] bytecode %dms → AOT %dms，降幅 %.1f%%\n", b, a, (b-a)/b*100}'
fi

# ---------- 3. 扩展加载 ----------
head_ "3/6 扩展加载（真实 9 个）"
ext_err="$T/ext.err"
printf '{"id":"1","type":"get_state"}\n' | PI_TIMING=1 PI_CODING_AGENT_DIR="$STARTUP_AGENT_DIR" \
	timeout 120 "$BIN" --mode rpc --no-session 2>"$ext_err" >/dev/null
ext_count=$(grep -c "module import:" "$ext_err" || true)
self_disabled=$(grep -c '本扩展未启用' "$ext_err" || true)
if grep -q "Failed to load extension" "$ext_err"; then
	bad "存在扩展加载失败：$(grep -m2 "Failed to load extension" "$ext_err" | tr '\n' ' ')"
elif [ "$ext_count" -ge 9 ] && [ "$self_disabled" -eq 0 ]; then
	ok "扩展加载 $ext_count 个，零加载失败、零自禁用"
else
	bad "扩展加载异常：导入 $ext_count 个（期望 ≥9），自禁用 $self_disabled 个"
	grep -m2 "本扩展未启用" "$ext_err" | sed 's/^/         /' || true
fi

# ---------- 4. 工具调用 ----------
head_ "4/6 工具真实调用（扩展工具 probe_direct）"
if start_fake_provider; then
	tool_out=$(PI_CODING_AGENT_DIR="$PROBE_AGENT" timeout 120 "$BIN" -p "use the probe tool" \
		--provider probe --model probe-model --no-session --tools probe_direct 2>&1)
	printf '%s' "$tool_out" | grep -q "TOOL_RESULT=direct:hello" \
		&& ok "扩展工具执行并回传 TOOL_RESULT=direct:hello" \
		|| bad "工具调用失败：$(printf '%s' "$tool_out" | tail -c 200)"
fi

# ---------- 5. 会话恢复 ----------
head_ "5/6 5 轮会话 + --continue 恢复"
soak=$(timeout 600 node "$HERE/probe/soak.js" "$BIN" 5) || bad "soak 脚本执行失败"
soak_ok=$(printf '%s' "$soak" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.sameSession===true&&j.firstRun.errors.length===0&&j.firstRun.promptErrors.length===0&&j.resume.messageCount===j.firstRun.messageCount?"1":"0")})' 2>/dev/null)
[ "$soak_ok" = "1" ] && ok "5 轮 + 恢复同一 session，消息数一致，0 error" || bad "会话恢复异常：$soak"

# ---------- 6. AOT 特有：原生插件端到端 ----------
head_ "6/6 AOT 特有：原生插件（X11 剪贴板，端到端）"
CLIP_E2E="$HERE/probe/clip-e2e.sh"
if [ ! -x "$CLIP_E2E" ]; then
	bad "缺少 $CLIP_E2E"
else
	# 6.1-6.3 内嵌插件（PATH 无 xclip/wl-paste）
	"$CLIP_E2E" "$BIN" image native >"$T/c1.log" 2>&1; rc=$?
	[ $rc -eq 0 ] && ok "内嵌插件·图片：PNG 读回 sha256 一致" || bad "内嵌插件·图片：$(cat "$T/c1.log")"
	if start_fake_provider; then
		FAKE_LOG="$FAKE_BODY" "$CLIP_E2E" "$BIN" text native >"$T/c2.log" 2>&1; rc=$?
		[ $rc -eq 0 ] && ok "内嵌插件·文本：原样进入提示词" || bad "内嵌插件·文本：$(cat "$T/c2.log")"
	fi
	"$CLIP_E2E" "$BIN" empty native >"$T/c3.log" 2>&1; rc=$?
	[ $rc -eq 0 ] && ok "内嵌插件·空剪贴板：无落盘、无崩溃、无挂起" || bad "内嵌插件·空剪贴板：$(cat "$T/c3.log")"

	# 6.4-6.5 日常路径（xclip 在 PATH）
	"$CLIP_E2E" "$BIN" image xclip >"$T/c4.log" 2>&1; rc=$?
	[ $rc -eq 0 ] && ok "日常路径 xclip·图片：sha256 一致" || bad "日常路径 xclip·图片：$(cat "$T/c4.log")"
	if start_fake_provider; then
		FAKE_LOG="$FAKE_BODY" "$CLIP_E2E" "$BIN" text xclip >"$T/c5.log" 2>&1; rc=$?
		[ $rc -eq 0 ] && ok "日常路径 xclip·文本：原样进入提示词" || bad "日常路径 xclip·文本：$(cat "$T/c5.log")"
	fi

	# 6.6-6.7 Wayland 分支（本机无 wl-clipboard，用最小 stub）
	"$CLIP_E2E" "$BIN" image wl >"$T/c6.log" 2>&1; rc=$?
	[ $rc -eq 0 ] && ok "Wayland(wl-paste stub)·图片：sha256 一致" || bad "Wayland·图片：$(cat "$T/c6.log")"
	if start_fake_provider; then
		FAKE_LOG="$FAKE_BODY" "$CLIP_E2E" "$BIN" text wl >"$T/c7.log" 2>&1; rc=$?
		[ $rc -eq 0 ] && ok "Wayland(wl-paste stub)·文本：原样进入提示词" || bad "Wayland·文本：$(cat "$T/c7.log")"
	fi

	# 6.8 负向对照（缺了就判 FAIL）
	UNPATCHED="${AOT_BIN_UNPATCHED:-$OUT_DIR/pi.unpatched}"
	if [ ! -x "$UNPATCHED" ]; then
		bad "缺少负向对照 $UNPATCHED（用 ./build-aot.sh --unpatched 生成）——没有对照就无法证明第 6 项能拦住回归"
	else
		"$CLIP_E2E" "$UNPATCHED" image native >"$T/c8.log" 2>&1; rc=$?
		[ $rc -ne 0 ] && ok "负向对照：未打补丁的产物如预期失败（第 6 项能拦住）" \
			|| bad "负向对照失败：未打补丁的产物竟然通过了，说明这个门禁无效"
	fi
fi

# ---------- 结论 ----------
printf '\n'
printf '  产物 %s  %s 字节  sha256=%s\n' "$BIN" "$(stat -c%s "$BIN")" "$(sha256sum "$BIN" | cut -d' ' -f1)"
if [ "$FAILS" -eq 0 ]; then
	printf 'VERIFY-AOT PASS\n'; exit 0
fi
printf 'VERIFY-AOT FAIL: %d 项未通过\n' "$FAILS"; exit 1
