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
要改權限，或主機當時太忙而沒能試跑，再執行一次 `add`。
收回連線或借用算力的權限，執行中的檢查也會停止。

## 指定哪些工作可以送出去

第一次傳送的 Git 檔案可能包含 `HEAD` 的全部歷史，請連同檢查指令一起確認。
在 sb 的 `config.json` 加入以下設定，填入工作目錄的實際絕對路徑，並逐一列出完整指令和參數：

```json
{
  "skylink": { "projects": [{
    "root": "/path/to/checkout", "host": "box", "lockfile": "package-lock.json",
    "install": ["npm", "ci"], "commands": [["npm", "test"]]
  }] }
}
```

切換到該目錄，讓 `cli` 指向 `dist/server/cli.mjs`，再執行：

```sh
node "$cli" turn run --line mac --anywhere --what tests --est 5-10m -- npm test
```

省略 `--what` 和 `--est` 時，這種寫法會以指令為名，預估兩分鐘，上限三分鐘。
指令未列入設定、目錄有未提交的變動、預約了時間、要等別項工作或要代跑別項工作，都留在本機。
主機依鎖定檔保留安裝好的相依套件，要重裝可在 `--` 前加上 `--fresh`。
只列入不需要密鑰或本機腳本、重跑也不會留下額外影響的檢查。
前十次會在兩邊執行，比對結束代碼；若不同，以本機為準，該指令也不再外送。
之後只要程式自行結束，就採用遠端結果，失敗也算。
斷線後會按執行編號找回原來的工作，不會再啟動一次。
找不到結果、超時或主機故障，工作就回到原來的順位。

## 多人共用 Linux 主機

先在主機上檢視 `src/skylink/prepare-linux.sh`。
不帶參數時只列出變更；套用需有 root 權限、兩個新帳號、支援 cgroup v2 的 systemd、ACL、nftables 和 sudo。
請指定擁有者的家目錄和工作目錄，讓腳本保護兩者。
若主機限制 SSH 登入帳號，請允許 `skylink` 以公鑰登入，但不要給這個帳號一般的 shell 金鑰。
用擁有者的登入身分執行 `skylink add box --closed`，該身分須能執行 `sudo -n -Hu skylink`，也要能授權 `/usr/local/sbin/skylink-grant`。
一個隔離環境只供一台電腦借用。
先確認訪客讀不到受保護的目錄，也能連上套件來源，再把專案加入設定。

`skylink remove box` 會以擁有者的身分移除遠端執行器、紀錄、保留的工作目錄和標有 Skylink 的金鑰。
若還有檢查在跑，必須加上 `--stop` 才會停止檢查並移除。
Linux 帳號、ACL、防火牆和 root 管理的權限設定仍由管理員處理。
