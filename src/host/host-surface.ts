// Copied from pi-herdr-agents f1590cb, without the Core provider (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md.
import { createPiScriptShellResolver } from "@weihung1017/maestro/adapters/pi/script-shell";
import { hostFor } from "../hostpick.ts";
import { HerdrSurfaceProvider } from "./herdr/herdr-surface-provider.ts";
import { herdrMarkerWriter, herdrMarkerSessionReader } from "./marker-transport.ts";
import { CoreProvider } from "../sbcore/surface.ts";
import { OrcaProvider } from "./orca.ts";

export const { hostSurfaceBinding, registerOrcaQuit, resolveHerdrBinding, createHerdrProvider, createLaunchSurfaceProvider } = hostFor({
	workers: { HerdrSurfaceProvider, OrcaProvider, CoreProvider, createPiScriptShellResolver, herdrMarkerWriter, herdrMarkerSessionReader },
});
