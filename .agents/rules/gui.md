---
paths:
  - "gui/**"
---

# Browser view

- A new or changed view gets its pictures in `docs/` from the demo build (`npm run gui:demo`), never from a live page or real data. The commit that changes the view brings them.
- Look at the demo with `node_modules/.bin/vite preview gui --outDir ../dist/demo --port <port>`. Python's `http.server` leaves headless Chrome at "Connecting…" now and then. Use a fresh browser session after a rebuild, because chunks of the same name are cached.
- The live server keeps `index.html` from its start: restart it after `npm run gui:build`, or the page loads no assets.
- While any `IntersectionObserver` has a target, a running CSS animation costs a main-thread frame at every vsync, and so does SVG `animateMotion`. Keep an observer connected only while it is needed.
