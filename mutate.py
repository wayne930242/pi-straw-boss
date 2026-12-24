import subprocess
S='src/samework.ts'; orig=open(S).read()
def test():
  o=subprocess.run(['node','--import','./tests/setup.ts','--test','tests/same-work.test.ts'],capture_output=True,text=True).stdout.split('failing tests:')[0]
  return [l[2:90] for l in o.splitlines() if l.startswith('\u2716') and '(' in l]
TIP='if (!tip) return undefined;'
M=[
('start: ticket match only','.filter((h) => h.match === "ticket").map(','.map('),
('start: needs branch or worker','?? rows.find((d) => c.worked?.includes(d.todo!))','?? rows[0]'),
('start: worker counts','?? rows.find((d) => c.worked?.includes(d.todo!))',''),
('start: live','if (!live || own','if (own'),
('start: repo','x.ref === b.ref && repoOf(x.repo) === b.repo','x.ref === b.ref'),
('start: bare number','(/^\\W?\\d+$/.test(key)','(false'),
('start: origin','if (task.origin || (','if (('),
('start: returned','if (task.origin || (Array.isArray(task.returned) && task.returned.length)) return','if (task.origin) return'),
('start: git silent','if (at && tip === undefined) continue;',''),
('start: opener','.some(([opener, by]) =>','.some(([opener, by]) => false &&'),
('start: lineage','holdsFor(guiDir, id, self) ||',''),
('claim: no branch named','ref = bound?.ref ?? head, repo = bound ? repoOf(bound.repo) : folder && repoOf(folder);','ref = bound?.ref ?? head ?? "main", repo = (bound ? repoOf(bound.repo) : folder && repoOf(folder)) || repoOf(cwd);'),
('claim: folder is no worktree','if (!ref || !repo || (there && !head)) return','if (!ref || !repo) return'),
('claim: repository gone','repo = bound ? repoOf(bound.repo) :','repo = bound ? repoOf(bound.repo) ?? repoOf(cwd) :'),
('claim: branch gone','const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS)','const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS).then((x) => (x === null ? { sha: "x", at: 0 } : x))'),
('claim: git silent','const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS)','const [tip, sessions] = await Promise.all([newestCommit(repo, ref, GIT_MS).then((x) => (x === undefined ? { sha: "x", at: 0 } : x))'),
('claim: sessions silent','GIT_MS), s.c.listSessions()])','GIT_MS), s.c.listSessions().catch(() => [])])'),
]
print('MUTANT base ->',test(),flush=True)
for n,a,b in M:
  assert orig.count(a)==1,(n,orig.count(a))
  m=orig.replace(a,b)
  if n=='start: live': m=m.replace('const live = sessions.find((x) => x.id === c.session);','const live = sessions.find((x) => x.id === c.session) ?? ({ id: c.session, name: "x" } as Session);')
  open(S,'w').write(m); print('MUTANT',n,'->',test(),flush=True)
open(S,'w').write(orig)
