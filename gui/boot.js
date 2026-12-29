// The first frame's view, before the body exists (docs/specs/2026-11-07-raven-view/spec.md §1.2). A classic script with no imports, so it blocks nothing but the parser: the page entry's module has not run yet.
// It resolves the page's face as gui/view.ts and gui/mode.ts do on a fresh load: Zen while the mode is on (`sb.zen` 1, or with none stored the legacy `sb.view` zen; docs/specs/2026-11-26-storybook-theme/spec.md A3; the route is not known yet, and main.ts
// corrects a settings route), else the device's theme (the stored choice, then the server's default in <meta name="sb-view">, then prefers-contrast). It puts the face on <html> as data-view, sets the theme-color and the tab icon, and, when the
// face is a theme whose stylesheet the server did not already link, writes that link (parser-inserted, so it blocks the first paint). tests/view.test.ts and tests/zen-mode.test.ts run this file against view.ts's `resolve` and mode.ts.
// The theme map is <meta name="sb-themes"> (the build writes it into index.html); an entry marked `mode` (Zen) is no view name. Anything wrong here (no storage, no map) leaves the page as the server wrote it: main.ts corrects the face and loads the theme as today.
(function () {
	var d = document, root = d.documentElement;
	function meta(name) {
		var m = d.querySelector('meta[name="' + name + '"]');
		return m ? m.getAttribute("content") : null;
	}
	var themes = {};
	try {
		themes = JSON.parse(meta("sb-themes") || "{}") || {};
	} catch (e) {}
	var names = ["standard"];
	for (var k in themes) if (Object.prototype.hasOwnProperty.call(themes, k) && !(themes[k] && themes[k].mode)) names.push(k);
	/** A name of a view, anything else is Auto. */
	function choice(value) {
		return typeof value === "string" && names.indexOf(value) >= 0 ? value : "auto";
	}
	/** gui/view.ts `resolve(choiceOf(stored), contrast, choiceOf(server))`. */
	function resolve(stored, contrast, server) {
		var own = choice(stored), shared = choice(server);
		if (own !== "auto") return own;
		if (shared !== "auto") return shared;
		return contrast && names.indexOf("geek") >= 0 ? "geek" : "standard";
	}
	/** gui/mode.ts: `sb.zen` is 1 for Zen, 0 for Dashboard, and the name of any other mode (prefs.ts CODES); with none stored the legacy `sb.view` says (prefs.ts LEGACY). A name this build does not have lights no button until main.ts, which knows the list, corrects it. */
	function mode(storedMode, storedView) {
		if (storedMode === null) return storedView === "zen" ? "zen" : "dashboard";
		return storedMode === "1" ? "zen" : /^(0|zen|)$/.test(storedMode) ? "dashboard" : storedMode;
	}
	/** What the page shows first: the mode's own look (an entry of the theme map marked `mode`: Zen), else its theme: ADE's own (`sb.view.ade`; with none stored Quiet, or Geek under more contrast), else the device's. */
	function face(storedView, storedMode, contrast, server, storedAde) {
		var now = mode(storedMode, storedView);
		return now === "zen" || (Object.prototype.hasOwnProperty.call(themes, now) && themes[now].mode) ? now : now !== "ade" ? resolve(storedView, contrast, server) : typeof storedAde === "string" ? resolve(storedAde, contrast, server) : resolve(contrast ? "geek" : "quiet", contrast, server);
	}
	/** gui/phase.ts `phaseAt`: day from 06:00 to 17:59 by the device's clock, night otherwise (docs/specs/2026-11-26-storybook-theme/spec.md §B2). */
	function phase(hours) {
		return hours >= 6 && hours < 18 ? "day" : "night";
	}
	/** The view of gui/router.ts `parseRoute`, as main.ts writes it on the body (the head page and an agent's are the session view): the header's place follows it (style.css), so the mode switch stands still from the first frame. */
	function route(rel) {
		var at = rel.replace(/^\/+|\/+$/g, "").split("/");
		if (at[0] === "settings") return "settings";
		if ((at[0] === "head" && !at[1]) || (at[0] === "a" && at[1] && !at[2])) return "session";
		return at[0] !== "w" || !at[1] ? "map" : at[2] === "s" && at[3] ? "session" : "workspace";
	}
	globalThis.sbBoot = { resolve: resolve, face: face, phase: phase, route: route };
	try {
		var slot = route(location.pathname.slice(new URL(d.baseURI).pathname.length));
		new MutationObserver(function (_, seen) {
			if (d.body) (seen.disconnect(), (d.body.dataset.route = slot)); // the parser has just made the body: nothing is painted yet
		}).observe(root, { childList: true });
	} catch (e) {} // main.ts writes it a little later
	try {
		var stored = null, storedMode = null, storedAde = null;
		try {
			stored = localStorage.getItem("sb.view");
			storedMode = localStorage.getItem("sb.zen");
			storedAde = localStorage.getItem("sb.view.ade");
		} catch (e) {} // storage refused: the screen and the server decide, and the mode is Dashboard
		root.dataset.mode = mode(storedMode, stored); // the header's mode switch (gui/modeswitch.ts)
		root.classList.toggle("ade", root.dataset.mode === "ade"); // what the built sheets of ADE ask for (scripts/ade-scope.ts)
		var view = face(stored, storedMode, matchMedia("(prefers-contrast: more)").matches, meta("sb-view"), storedAde);
		root.dataset.view = view;
		var now = phase(new Date().getHours());
		var theme = Object.prototype.hasOwnProperty.call(themes, view) ? themes[view] : undefined;
		if (theme && theme.dayBy === "screen") now = matchMedia("(prefers-color-scheme: light)").matches ? "day" : "night"; // Quiet follows the device's appearance, not the clock
		if (theme && theme.dayIn && theme.dayIn !== root.dataset.mode) now = "night"; // and is light in ADE alone (gui/view.ts)
		if (theme && theme.phases === "day-night") root.dataset.phase = now;
		if (view !== "standard" && theme && theme.color) {
			var bar = d.querySelector('meta[name="theme-color"]');
			if (bar) {
				if (!bar.hasAttribute("data-standard")) bar.setAttribute("data-standard", bar.getAttribute("content") || ""); // Standard's, which view.ts paints on leaving Zen or another theme (RV-F002)
				bar.setAttribute("content", typeof theme.color === "string" ? theme.color : theme.color[now]);
			}
		}
		var icon = d.querySelector('link[rel="icon"]');
		if (icon && !(theme && theme.icon) && icon.hasAttribute("data-standard")) icon.setAttribute("href", icon.getAttribute("data-standard")); // the server wrote its default's icon; this device's view has none
		if (theme && theme.icon) {
			if (icon) {
				if (!icon.hasAttribute("data-standard")) icon.setAttribute("data-standard", icon.getAttribute("href") || ""); // main.ts draws Standard's icon from it
				icon.setAttribute("href", theme.icon);
			}
		}
		if (theme && theme.css && !d.querySelector('link[data-theme="' + view + '"]')) d.write('<link rel="stylesheet" data-theme="' + view + '" href="' + theme.css + '">');
	} catch (e) {}
})();
