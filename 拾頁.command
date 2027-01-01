#!/bin/zsh
set -eu
cd "${0:A:h}"
if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 24 ? 1 : 0)'; then
  nodes=("$HOME"/.local/share/fnm/node-versions/v24.*/installation/bin/node(Nom))
  if (( ${#nodes} == 0 )); then echo '需要 Node.js 24'; exit 1; fi
  export PATH="${nodes[1]:h}:$PATH"
fi
umask 077
export INBOX_HOME="$HOME/Library/Application Support/ChatInbox" PORT=8797
if [[ ! -f "$INBOX_HOME/source.json" ]]; then echo '請先在 Codex 執行拾頁來源盤點'; exit 1; fi
check_reader() {
  curl --noproxy '*' --max-time 2 -fsS http://127.0.0.1:8797/ 2>/dev/null | grep -q '<title>拾頁 · Chat Inbox</title>'
}
if ! check_reader; then
  mkdir -p "$INBOX_HOME/runtime"
  cp updates.mjs update-state.mjs immediate.mjs direct-state.mjs desktop.mjs web-sync.mjs writer.mjs server.mjs store.mjs candidates.mjs app.js reading.mjs index.html style.css "$INBOX_HOME/runtime/"
  cli=${CODEX_APP_RUNTIME_CLI_PATH:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex}
  if [[ ! -x "$cli" ]]; then cli=$(command -v codex || true); fi
  node --input-type=module - "$cli" <<'JS'
import fs from 'node:fs'
const file=process.env.INBOX_HOME+'/desktop.json'
const thread=process.env.INBOX_THREAD_ID||(fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).thread:null)
if(!thread)process.exit(0)
if(!/^[a-f0-9-]{36}$/.test(thread))throw Error('Invalid INBOX_THREAD_ID')
const cfg={cli:process.argv[2],thread,project:process.cwd()}
fs.writeFileSync(file,JSON.stringify(cfg),{mode:0o600})
JS
  launchctl submit -l local.chat-inbox.reader -o "$INBOX_HOME/reader.log" -e "$INBOX_HOME/reader.err" -- "$(node -p 'process.execPath')" "$INBOX_HOME/runtime/server.mjs"
  for n in {1..40}; do check_reader && break; sleep .15; done
fi
if check_reader; then
  echo '拾頁已啟動 http://127.0.0.1:8797/'
  if [[ "${INBOX_NO_OPEN:-}" != 1 ]]; then open http://127.0.0.1:8797/; fi
else
  echo "無法啟動，請查看 $INBOX_HOME/reader.log"
  exit 1
fi
