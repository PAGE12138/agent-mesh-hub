// Reuse exactly the same resource measurements for discovery and health.
// Respect cgroup v2 quotas where /proc reports the larger host instead.
export const POSIX_RESOURCES = `
MEM_TOTAL=$(awk '/MemTotal:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_TOTAL" ] && command -v sysctl >/dev/null 2>&1 && MEM_TOTAL=$(sysctl -n hw.memsize 2>/dev/null | awk '{print int($1/1048576)}')
MEM_AVAIL=$(awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
[ -z "$MEM_AVAIL" ] && MEM_AVAIL=$(awk '/MemFree:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null)
MEM_TOTAL=\${MEM_TOTAL:-0}
MEM_AVAIL=\${MEM_AVAIL:-$MEM_TOTAL}
CORES=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
CORES=\${CORES:-1}
if [ -r /sys/fs/cgroup/memory.max ]; then M=$(awk '$1 ~ /^[0-9]+$/ {print int($1/1048576)}' /sys/fs/cgroup/memory.max); if [ -n "$M" ] && [ "$M" -lt "$MEM_TOTAL" ]; then MEM_TOTAL=$M; MEM_AVAIL=$(awk -v m="$M" '{a=m-int($1/1048576); print (a>0?a:0)}' /sys/fs/cgroup/memory.current 2>/dev/null || echo 0); fi; fi
if [ -r /sys/fs/cgroup/cpu.max ]; then C=$(awk '$1 ~ /^[0-9]+$/ && $2>0 {print int(($1+$2-1)/$2)}' /sys/fs/cgroup/cpu.max); if [ -n "$C" ] && [ "$C" -gt 0 ] && [ "$C" -lt "$CORES" ]; then CORES=$C; fi; fi
LOAD=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null || echo "0 0 0")
HAS_TMUX=0
command -v tmux >/dev/null 2>&1 && HAS_TMUX=1
`.trim().split('\n').join('; ');
