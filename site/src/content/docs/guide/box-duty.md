---
title: Answer questions from unattended devices
---

One standing main on your computer can answer questions from unattended devices across workspaces.
Have it call `boss_duty {duty:"standing", boxes:true, reason:"Answer box questions"}` and confirm the appointment.
A handover or reload keeps the seat. Use `boxes:false` to give it up.

## Read and answer

Use `board_read {only:"boxes"}` to list open matters, then `board_read {only:"boxes", wait:"L12@w3"}` to read one.
Keep the workspace suffix when answering with `call_tower {linkWait:{id:"L12@w3", state:"done"}, message:"Use the test environment"}`.
For an approval, `done` grants it. Use `declined` for a refusal, even when quoting the boss.
A decision reserved for the boss still needs his words.

## Ask or notify a main

On a box that reports to this computer, use `call_tower {why:"blocked", message:"Which environment?"}` and put the returned `wait:` link in the todo’s `waitsOn`.
A receipt is not an answer.
The duty holder or a project lead can address a main by name with `standing.main`, for example `call_tower {why:"milestone", standing:{device:"lab", main:"checks"}, message:"The build is ready"}`.
Notices lapse after one day and do not require an answer.
