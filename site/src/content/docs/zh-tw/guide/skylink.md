---
title: Skylink
description: 透過 SSH，讓有空的主機檢查還沒推送的提交。
---

`mac` 正在跑別人的工作時，`--anywhere` 可以把檢查送到另一台主機，保留原來的排隊順位。
Skylink 直接使用系統的 SSH，不經 Straw Link，也不需要模型帳號或儲存庫帳號。

## 配對主機

主機須有 git 和 tar，系統為 x64 或 arm64 的 macOS，或使用 glibc 的 Linux。
若從原始碼執行，先用 `npm run build:server` 建置。
在套件目錄執行以下指令，把 `box` 換成 SSH 主機名稱：

```sh
node dist/server/cli.mjs skylink add box
node dist/server/cli.mjs skylink status box
```

一般安裝會讓借用者以主機擁有者的身分執行任意程式，能讀取擁有者的檔案，也能改權限。
這種裝法只適合自己信任的檢查。
如果檢查啟動獨立的子行程後立即結束，執行器可能來不及記下子行程，移除後它仍會繼續跑。
若多人共用 Linux 主機，**配對前**先看下方的隔離設定。

SSH 負責核對主機金鑰和登入身分。
首次安裝時，用戶端會傳送經過校驗的 Node 和執行器，並在 sb 狀態目錄為這台電腦產生專用金鑰。
主機會分別詢問是否允許這把金鑰連線、借用算力及遠端值守。
三項預設都不允許，遠端值守目前只記錄選擇。
如果主機當時太忙而沒能試跑，再執行一次 `add`。
收回連線或借用算力的權限，執行中的檢查也會停止。
一般安裝可由擁有者直接在主機上列出已配對的電腦編號及調整權限，不必等借用者提出要求：

```sh
~/.skylink/current/bin/skylink grants
~/.skylink/current/bin/skylink revoke ID lend
~/.skylink/current/bin/skylink grant ID connect
```

最後一個參數可填 `connect`、`lend` 或 `duty`。
共用主機的權限只由管理員以 `sudo /usr/local/sbin/skylink-grant ID` 調整。

## 指定哪些工作可以送出去

第一次傳送的 Git 檔案可能包含 `HEAD` 的全部歷史，請連同檢查指令一起確認。
一筆設定涵蓋共用同一個 Git 目錄的所有工作樹。
在 sb 的 `config.json` 加入以下設定，填入其中一個工作樹根目錄的絕對路徑，並逐一列出完整指令和參數：

```json
{
  "skylink": { "projects": [{
    "root": "/path/to/checkout", "host": "box", "lockfile": "package-lock.json",
    "install": ["npm", "ci"], "setupMs": 600000, "commands": [["npm", "test"]]
  }] }
}
```

切換到該目錄，讓 `cli` 指向 `dist/server/cli.mjs`，再執行：

```sh
node "$cli" turn run --line mac --anywhere --what tests --est 5-10m -- npm test
```

省略 `--what` 和 `--est` 時，這種寫法會以指令為名，預估兩分鐘，上限三分鐘。
指令未列入設定、目錄有未提交的變動、含有 Git 子模組或 Git LFS 檔案、預約了時間、要等別項工作或要代跑別項工作，都留在本機。
舊版 sb 不認得 `away`，可能會一直排在借出去的工作後面，等它回來才能跑。
主機會保留安裝時產生而由 Git 忽略的路徑，每次檢查前清掉其他被忽略的產物；要重裝可在 `--` 前加上 `--fresh`。
`install` 只能依賴鎖定檔，因為只改原始碼不會觸發重裝。
產生檔案的步驟要寫在檢查指令裡，不要放進 `install`。
例如 sb 不能只列 `check:fast`，檢查指令得先執行 `npm run gui:i18n`。
上傳及安裝另有時限（`setupMs`，預設十分鐘），之後才開始計算程式的執行時間。
只列入不需要密鑰或本機腳本、重跑也不會留下額外影響的檢查。
每道指令的前十次都會在兩邊執行，比對結束代碼；若不同，以本機為準，該指令也不再外送。
被停止或超時不算一次比對。
修正差異後，在工作樹執行 `node "$cli" skylink reset npm test`，便可重新開始這道指令的十次比對。
之後只要程式自行結束，就採用遠端結果，失敗也算。
斷線後會按執行編號找回原來的工作，最多重試五分鐘，休眠時間不計，喚醒後至少再試一次。
重新連線滿三十秒後，若再斷線，五分鐘會重新計算。
主機替這台電腦開始新檢查時，會刪除超過七天的紀錄。
找不到結果、超時或主機故障，工作就回到原來的順位。

## 多人共用 Linux 主機

先在主機上檢視 `src/skylink/prepare-linux.sh`。
不帶參數時只列出變更；套用需有 root 權限、兩個新帳號、支援 cgroup v2 的 systemd、ACL、nftables 和 sudo。
一個隔離環境只供一台電腦借用。
擁有者的登入身分須能執行 `sudo -n -Hu skylink`，也要能授權 `/usr/local/sbin/skylink-grant`。
區域網路裡有公開 IPv6 位址的主機，以及信任這台主機公開 IP 的外部服務，仍可能連得到。

### 首次安裝時逐步確認

1. 先在 Linux 通過 SSH 中途斷線的測試。
   確認主機的 DNS 使用 `127.0.0.53`，兩個新帳號中只有 `skylink` 能登入 SSH，而且只能執行指定指令。
   確認正式服務不依賴 `/dev/shm` 的剩餘空間，也不會憑這台主機的公開 IP 放行。
   把擁有者的家目錄和工作目錄換成實際路徑，保存 `sudo nft list ruleset`、`sudo ipcs -a` 和 `sudo getfacl -p OWNER_HOME WORK_DIRECTORY` 的輸出。
2. 在主機執行 `sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY [DIRECTORY...]`，並列出訪客不得進入的其他目錄，等到出現以 `Skylink guest:` 開頭的成功訊息。
3. 趁沒有訪客工作時執行 `sudo systemctl reload skylink-filter`，再執行 `sudo bash prepare-linux.sh --self-test`。
   它會在沙箱外測試兩個帳號、核對已安裝的檔案和生效的防火牆規則，再測試登出後常駐、私有位址、DNS、npm 套件來源和撤權後的清理。
   比對生效的規則與 `/etc/skylink/filter.nft`，確認其他防火牆規則沒變。
4. SSH 若設有 `AllowUsers`，另加一個只含 `AllowUsers skylink` 的設定檔，用 `sshd -t` 檢查，並保留第二個登入連線再重新載入。
   在用戶端執行 `node "$cli" skylink add HOST --closed`。
   金鑰檔歸 root 所有；經 tailnet 配對的金鑰只能從該位址使用。
   允許連線和借用算力，不允許遠端值守。
5. 用臨時測試設定和尚未推送的提交，分別試跑會成功、會失敗和中途切斷 SSH 的檢查。
   從檢查內確認讀不到擁有者的檔案，也連不上本機和虛擬內網。
6. 在檢查執行期間，於主機執行 `sudo /usr/local/sbin/skylink-grant ID`，三項都回答否。
   `pgrep -u skylink-guest` 必須找不到行程，`/var/lib/systemd/linger/skylink-guest` 不得存在，`sudo find /dev/shm -user skylink-guest` 也不應列出任何檔案。
   比對 `sudo ipcs -a` 與先前的紀錄，不得留下訪客的項目。
   確認後才恢復需要的權限，加入已審查的專案。

**檢查執行期間，不要重新載入或重啟 nftables，也不要手動執行 `nft -f`。**
這可能讓執行中的檢查失去防火牆限制；規則恢復前，新的檢查一律拒絕。

**遇到以下任一情況就停止並還原**：能讀取受保護的目錄或連上私有位址，撤權後還有訪客行程，其他防火牆規則或服務有變，或正式主機的負載或磁碟空間受到影響。
先撤權；若已配對，在用戶端執行 `node "$cli" skylink remove HOST --stop`，再於主機執行 `sudo bash prepare-linux.sh --undo`。
把還原後的防火牆規則和 ACL 與先前的紀錄比對。
若還原中斷，依訊息處理後再執行一次，不要自行刪除 `/etc/skylink`。

`skylink remove HOST` 會移除執行器、紀錄、保留的工作目錄和標有 Skylink 的金鑰；若檢查仍在執行，則拒絕移除。
共用主機也會清除授權和訪客快取。
`--undo` 會移除兩個帳號、對應的 ACL 項目、防火牆表、開機服務、sudo 規則和輔助程式。
