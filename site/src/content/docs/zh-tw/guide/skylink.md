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
上傳及安裝另有時限（`setupMs`，預設十分鐘），之後才開始計算程式的執行時間。
只列入不需要密鑰或本機腳本、重跑也不會留下額外影響的檢查。
每道指令的前十次都會在兩邊執行，比對結束代碼；若不同，以本機為準，該指令也不再外送。
被停止或超時不算一次比對。
修正差異後，在工作樹執行 `node "$cli" skylink reset npm test`，便可重新開始這道指令的十次比對。
之後只要程式自行結束，就採用遠端結果，失敗也算。
斷線後會按執行編號找回原來的工作，最多重試五分鐘，休眠時間不計，喚醒後至少再試一次。
主機替這台電腦開始新檢查時，會刪除超過七天的紀錄。
找不到結果、超時或主機故障，工作就回到原來的順位。

## 多人共用 Linux 主機

先在主機上檢視 `src/skylink/prepare-linux.sh`。
不帶參數時只列出變更；套用需有 root 權限、兩個新帳號、支援 cgroup v2 的 systemd、ACL、nftables 和 sudo。
請把以下兩個路徑換成擁有者的家目錄和工作目錄，兩者都要填實際路徑。
安裝時會以訪客身分測試限制，任一項失敗就不會完成安裝。
沒有訪客工作在跑時也能重新測試：

```sh
sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY
sudo bash prepare-linux.sh --self-test
```

測試會確認訪客不能啟用登出後常駐、讀取受保護的目錄或連上私有網路及虛擬內網，也會確認 DNS 和 npm 套件來源可用、收回權限後沒有訪客行程殘留。
區域網路裡有公開 IPv6 位址的主機，以及信任這台主機公開 IP 的外部服務，仍可能連得到。
開放借用前請先確認這兩類例外。
若主機限制 SSH 登入帳號，請允許 `skylink` 以公鑰登入，但不要給這個帳號一般的 shell 金鑰。
用擁有者的登入身分執行 `skylink add box --closed`，該身分須能執行 `sudo -n -Hu skylink`，也要能授權 `/usr/local/sbin/skylink-grant`。
一個隔離環境只供一台電腦借用。
先確認訪客讀不到受保護的目錄，也能連上套件來源，再把專案加入設定。

`skylink remove box` 會以擁有者的身分移除遠端執行器、紀錄、保留的工作目錄和標有 Skylink 的金鑰。
若還有檢查在跑，必須加上 `--stop` 才會停止檢查並移除。
共用主機也會清除授權及訪客快取。
移除後或安裝失敗時，管理員可執行 `sudo bash prepare-linux.sh --undo`，移除兩個帳號、這兩個帳號的 ACL 項目、防火牆表、開機服務、sudo 規則和輔助程式。
