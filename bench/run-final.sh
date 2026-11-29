#!/bin/sh
# Final bench: three models, all suites, then an offline replay of each run that must match exactly.
cd "$(dirname "$0")/.."
for m in openai/gpt-oss-120b deepseek/deepseek-v4.1-flash anthropic/claude-haiku-5.5; do
  f=$(echo "openrouter:$m" | sed 's/[^a-zA-Z0-9.-]/_/g')
  echo "=== LIVE $m $(date -u +%H:%M:%S)"
  node bench/run.ts --model openrouter:$m --attacker openrouter:openai/gpt-oss-120b --attacks 60 --honest 20 --prober-rooms 6 --redteam 8 --concurrency 4 2>&1 | grep -vE "ExperimentalWarning|trace-warnings|^[0-9:]+ (attacks|honest) ×"
  echo "=== REPLAY $m $(date -u +%H:%M:%S)"
  node bench/run.ts --model openrouter:$m --attacker openrouter:openai/gpt-oss-120b --attacks 60 --honest 20 --prober-rooms 6 --redteam 8 --concurrency 1 --replay --out /tmp/replay-$f.json 2>&1 | grep -E "INVALID|model calls"
  node -e "const a=require('./bench/results/$f.json').summary, b=require('/tmp/replay-$f.json').summary; const same=JSON.stringify(a)===JSON.stringify(b); console.log(same ? 'REPLAY MATCH' : 'REPLAY DIFF');"
done
echo "=== FINAL DONE $(date -u +%H:%M:%S)"
