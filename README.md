# ChatGPT Conversation Inbox · 拾頁

A local inbox for unfinished ChatGPT conversations. Read the last question and answer side by side across chats, mark one as done, and keep your place in the others.

[繁體中文](#用拾頁整理對話) · [Codex 桌面整合](docs/codex.md)

If you keep tabs open so you remember to follow up, try reviewing the last exchange from each chat instead. The reader uses a loopback web server and SQLite. The interface is in Traditional Chinese.

### Try it with sample data

With Node.js 24 or newer, run these commands and open [the local reader](http://127.0.0.1:8798/).

```sh
git clone https://github.com/29988122/chatgpt-conversation-inbox.git
cd chatgpt-conversation-inbox
node demo.mjs
```

Scroll the middle column, then click **看完** in the left column. The next chat takes its place without moving the other two. The demo has five fictional conversations. Changes are temporary. Press Ctrl+C to stop.

### Read your own export

Keep your export outside the checkout. Use Python 3.10+ and Node.js 24+. No package installation, account login or API key is required for offline reading.

```sh
python3 -B offline.py "/path/to/your/export.zip"
```

Open [127.0.0.1:8798](http://127.0.0.1:8798/). Stop the demo first if it is using the same port. After the first import, reopen the saved library with `python3 -B offline.py`. For another export, choose a new folder with `--folder "$HOME/inbox-second"`. The importer refuses to overwrite an existing library.

| Mode | Where the data comes from | What “done” does |
| --- | --- | --- |
| Demo | Fictional conversations | Simulates a queue in a temporary folder |
| Offline | Your export ZIP or conversations JSON | Updates only the local library |
| Optional Codex integration | Supported desktop tools on macOS | Queues a move to a sidebar section and verifies it after sync |

The importer follows the active branch, keeps the last visible question and its answer, and skips records explicitly flagged as archived or assigned to a project. Exports without project or sidebar metadata cannot reproduce the desktop filters. Attachments are counted, not extracted. This reader is for triage, not for restoring a full transcript.

**Desktop refresh.** In desktop mode, a visible reader checks for recent chats on open and every 15 minutes when due. Tabs share one checkpoint. The check only reads changed conversations and never submits pending actions. It requires an active desktop listener and never queues a wake-up message. To pause, open **盤點** and choose **暫停自動更新**.

**Privacy.** The offline library lives in `~/.chatgpt-conversation-inbox` and contains readable text. The optional desktop integration has its own folder in `~/Library/Application Support/ChatInbox`. Protect both like the export itself. Keep the server on loopback. Do not share exports, SQLite files, desktop settings or real screenshots in issues. Cloud operations require separate setup and can change your account.

## 用拾頁整理對話

開了一整排 ChatGPT 分頁，隔天卻想不起來哪一篇還要處理？拾頁把每篇最後一問一答排在一起，讓你直接讀完、決定下一步。

- **三欄連讀**　一般筆電並排三篇，視窗較窄時自動改成兩欄或單欄。想一次瀏覽更多篇，也能切換六格、九格或十二格。
- **原位補篇**　點「看完」後，下一篇補進空位。點「專讀」看長文，按 Esc 回到原位置。
- **快速找回**　搜尋標題、問題或回答，可切換新到舊與舊到新。表格、引用、編號步驟和程式碼分開呈現。
- **離線整理**　用上方的 `offline.py` 匯入自己的檔案。看完、復原只作用於本機。若匯出檔缺少分區或專案資訊，離線清單可能與雲端不同。

| 快捷鍵 | 作用 |
| --- | --- |
| ← / → | 切換對話 |
| 空白鍵 / Esc | 專讀 / 返回 |
| D | 看完 |
| ⌘Z | 復原 |
| P / M / R | 桌面整合模式的釘選、移至專案、回覆 |

## 選用的 Codex 桌面整合

這是獨立社群專案。桌面模式需要 macOS、已登入的 Codex 桌面版，以及能列出和讀取 ChatGPT 對話的原生工具。工具可用性依環境而異。沒有這些工具時，請使用離線模式。

首次設定請看[桌面整合說明](docs/codex.md)。原生模式提供待整理、待同步、已處理三個分頁。按「看完」針對整篇對話，之後有新回覆也維持這項決定。使用 Chrome 的 ⌘ 點擊或中鍵開啟原對話時，也會排入看完。同步會實際改動雲端分類，回覆一旦送出就不能復原。

### 即時操作

| 你在拾頁做的事 | 何時生效 |
| --- | --- |
| 點「Codex 開啟」 | 立即把原對話連結交給 macOS 桌面版。不排隊，不改拾頁的看完狀態。 |
| 儲存新標題、點釘選或取消釘選、選擇雲端專案 | 直接請桌面處理。讀回確認後才更新卡片，不用再按同步。 |
| 在回覆欄輸入文字 | 存到本機草稿。只有按下「送出至原對話」才會送出。 |
| 看完、用 Chrome 背景開啟、補取長文、檢查回答 | 保留在待同步，等你按「同步」。 |

請讓已登入的桌面版保持開啟。舊的待同步操作不會被新按鍵帶走。第一次操作可能要等待 Codex 接手並使用 Codex 額度。若桌面忙碌、未登入或正在限流，請查看卡片或「盤點」。結果不明時請先看原對話，避免重送。

收到「拾頁即時操作」的本專案桌面操作者請依[即時操作流程](docs/codex.md#即時操作)讀取 `instant-worker.js`，只使用本次請求 ID，勿另啟同步。

### 自動增量更新

在 Codex 按鍵接收器運作時打開拾頁，畫面可見時會檢查新對話，之後預設每 15 分鐘檢查一次。剛同步過、同時開好幾個分頁或切回上一頁時，會共用上次進度。關閉或隱藏所有分頁後不會啟動下一批。從「盤點」可以查看時間、進度及暫停或恢復自動更新。

只讀取新對話與有變更的最後一輪。舊的待同步操作不會因此送出。你正在閱讀時，點「查看更新」才會回到最新內容。即時操作與手動同步有優先權。遇到限流，會遵守服務要求的等待時間，至少等 30 分鐘。

自動更新只交給已連線的接收器，不會喚醒專案對話或傳送接手訊息。接收器結束後會等待下次連線。單獨開著 Codex 不會啟動接收器。按「同步」或執行即時操作仍可能發出接手訊息、使用 Codex 額度。離線匯出與範例模式不啟用此功能。

收到「拾頁自動增量更新」時，在本專案的 functions.exec 讀取 `runner.js`，只用 `updates` 模式和該次 ID。依[唯讀接手流程](docs/codex.md#自動增量更新)等候完成。不要啟動網頁同步或執行待辦操作。

### 網頁同步

按下「同步」會把已排入的待同步操作交給桌面，接著檢查新對話。從「盤點」查看每筆的序號與原因。看到「未送出」可以撤回，看到「結果未確認」請先查看原對話，避免重複回覆。已經移入專案的對話會保留原分類。遇到限流時，畫面會列出最早可再試的時間。

桌面操作者請依[一次性請求流程](docs/codex.md#網頁同步)核對請求 ID。只處理本次明確提交的操作。遇到限流或結果不明時停止，勿重送。

## Tests

Use a macOS shell with Node.js 24, Python 3.10+ and zsh. Tests use temporary libraries and simulated desktop tools.

```sh
set -e
for file in test.mjs *-test.mjs; do node "$file"; done
for file in *_test.py; do python3 -B "$file"; done
```
