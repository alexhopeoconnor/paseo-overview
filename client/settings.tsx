import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { overviewAppearance, overviewVisibility, type OverviewAppearance, type OverviewVisibility } from "../shared/settings";

const themeOptions: readonly { label: string; value: OverviewAppearance["theme"] }[] = [
  { label: "Follow Paseo", value: "paseo" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
];

const backgroundOptions: readonly { label: string; value: OverviewAppearance["background"] }[] = [
  { label: "Animated", value: "animated" },
  { label: "Static", value: "static" },
  { label: "Off", value: "off" },
];

const depthOptions: readonly { label: string; value: OverviewAppearance["depth"] }[] = [
  { label: "Off", value: "off" },
  { label: "Subtle", value: "subtle" },
  { label: "Balanced", value: "balanced" },
  { label: "Strong", value: "strong" },
];

const responseOptions: readonly { label: string; value: OverviewAppearance["response"] }[] = [
  { label: "Relaxed", value: "relaxed" },
  { label: "Balanced", value: "balanced" },
  { label: "Responsive", value: "responsive" },
];

const speedOptions: readonly { label: string; value: OverviewAppearance["backgroundSpeed"] }[] = [
  { label: "Slow", value: "slow" },
  { label: "Normal", value: "normal" },
  { label: "Fast", value: "fast" },
];

/**
 * Host settings screen. It uses the host-supplied theme and settings primitives;
 * explicit Light and Dark choices only repaint the Overview graph surface.
 */
export function AppearanceSettings() {
  const settings = useSettings(overviewAppearance);
  const writing = useRef(false);
  const [writeError, setWriteError] = useState("");
  const failure = writeError || settings.saveError;

  const reload = () => {
    setWriteError("");
    void settings.reload().catch(() => undefined);
  };

  const blocked = settings.saving || Boolean(failure);

  const commit = (patch: Partial<OverviewAppearance>) => {
    if (settings.status !== "ready" || blocked || writing.current) return;
    writing.current = true;
    setWriteError("");
    void settings.save({ ...settings.values, ...patch }, settings.revision).catch(() => {
      setWriteError("Appearance could not be saved. Reload, then try again.");
    }).finally(() => {
      writing.current = false;
    });
  };

  const reset = () => {
    if (blocked || writing.current) return;
    writing.current = true;
    setWriteError("");
    void settings.reset().catch(() => {
      setWriteError("Appearance could not be reset. Reload, then try again.");
    }).finally(() => {
      writing.current = false;
    });
  };

  if (settings.status === "loading") {
    return <SettingsSection title="Appearance" testID="overview-appearance-settings">
      <SettingsCard>
        <SettingsRow testID="overview-appearance-loading" label="Loading appearance settings…" hint="Saved values are not replaced while they load." />
      </SettingsCard>
    </SettingsSection>;
  }

  if (settings.status === "error") {
    return <SettingsSection title="Appearance" testID="overview-appearance-settings">
      <SettingsCard>
        <SettingsRow testID="overview-appearance-error" label="Appearance settings could not be loaded" error={settings.error}
          hint="Overview keeps its current appearance until the host reconnects." />
        <SettingsAction testID="overview-appearance-retry" label="Connection" actionLabel="Retry" onPress={reload} disabled={settings.saving} />
      </SettingsCard>
    </SettingsSection>;
  }

  if (settings.status === "invalid") {
    return <SettingsSection title="Appearance" testID="overview-appearance-settings">
      <SettingsCard>
        <SettingsRow testID="overview-appearance-invalid" label="Stored appearance settings are invalid" error={settings.error}
          hint="The stored document is preserved. Reload it, or explicitly restore the defaults." />
        <SettingsAction testID="overview-appearance-invalid-reload" label="Read the document again" actionLabel="Reload" onPress={reload} disabled={settings.saving} />
        <SettingsAction testID="overview-appearance-invalid-reset" label="Restore defaults" actionLabel="Reset" onPress={reset} disabled={blocked}
          hint="Replaces the invalid document with the default appearance." />
        {failure ? <SettingsAction label="Changes were not saved" actionLabel="Reload" onPress={reload}
          error={failure} disabled={settings.saving} /> : null}
      </SettingsCard>
    </SettingsSection>;
  }

  return <SettingsSection title="Appearance" testID="overview-appearance-settings"
    trailing={settings.saving ? "Saving…" : undefined}>
    <SettingsCard>
      <SettingsSelect testID="overview-appearance-theme" label="Theme" value={settings.values.theme} options={themeOptions}
        onValueChange={theme => commit({ theme })} disabled={blocked}
        hint="Follow Paseo keeps the host theme. Light and Dark repaint only Overview." />
      <SettingsSelect testID="overview-appearance-background" label="Background" value={settings.values.background} options={backgroundOptions}
        onValueChange={background => commit({ background })} disabled={blocked}
        hint="Off removes only the plugin background; native and foreground motion continue." />
      <SettingsSelect testID="overview-appearance-speed" label="Background speed" value={settings.values.backgroundSpeed} options={speedOptions}
        onValueChange={backgroundSpeed => commit({ backgroundSpeed })} disabled={blocked || settings.values.background !== "animated"}
        hint="Applies while the plugin background is Animated." />
      <SettingsSelect testID="overview-appearance-depth" label="Depth" value={settings.values.depth} options={depthOptions}
        onValueChange={depth => commit({ depth })} disabled={blocked}
        hint="Controls how strongly raised projects separate from the graph surface." />
      <SettingsSelect testID="overview-appearance-response" label="Response" value={settings.values.response} options={responseOptions}
        onValueChange={response => commit({ response })} disabled={blocked}
        hint="Controls how quickly projects rise or recede with activity." />
      <SettingsAction testID="overview-appearance-reset" label="Restore defaults" actionLabel="Reset" onPress={reset} disabled={blocked}
        hint="Replaces the saved document with Follow Paseo, Animated, Balanced depth and response, Normal speed." />
      {failure ? <SettingsAction testID="overview-appearance-save-error" label="Changes were not saved" actionLabel="Reload" onPress={reload}
        error={failure} disabled={settings.saving}
        hint="Another client may have saved a newer revision. Reload, then apply the change again." /> : null}
    </SettingsCard>
  </SettingsSection>;
}

const visibilityModeOptions: readonly { label: string; value: OverviewVisibility["mode"] }[] = [
  { label: "Compact", value: "compact" },
  { label: "Classic", value: "classic" },
  { label: "All agents", value: "all" },
];

const unreadOptions = [
  { label: "Group when settled", value: "group" },
  { label: "Keep visible", value: "visible" },
] as const;

const mainUnreadOptions = [
  { label: "Keep primary visible", value: "visible" },
  { label: "Group when settled", value: "group" },
] as const;

const routineOptions = [
  { label: "Badge only", value: "group" },
  { label: "Reveal member", value: "reveal" },
] as const;

/** Host-shared visibility defaults. Session mode/expansion choices stay in the screen. */
export function VisibilitySettings() {
  const settings = useSettings(overviewVisibility);
  const writing = useRef(false);
  const [writeError, setWriteError] = useState("");
  const failure = writeError || settings.saveError;

  const reload = () => {
    setWriteError("");
    void settings.reload().catch(() => undefined);
  };

  const commit = (patch: Partial<OverviewVisibility>) => {
    if (settings.status !== "ready" || settings.saving || failure || writing.current) return;
    writing.current = true;
    setWriteError("");
    void settings.save({ ...settings.values, ...patch }, settings.revision).then(saved => {
      if (saved === false) setWriteError("Visibility was not saved. Another client may have changed it; reload or open visibility settings.");
    }).catch(() => {
      setWriteError("Visibility could not be saved. Reload, then try again.");
    }).finally(() => {
      writing.current = false;
    });
  };

  const reset = () => {
    if ((settings.status !== "ready" && settings.status !== "invalid") || settings.saving || writing.current) return;
    writing.current = true;
    setWriteError("");
    void settings.reset().then(saved => {
      if (saved === false) setWriteError("Visibility could not be reset. Reload, then try again.");
    }).catch(() => {
      setWriteError("Visibility could not be reset. Reload, then try again.");
    }).finally(() => {
      writing.current = false;
    });
  };

  if (settings.status === "loading") {
    return <SettingsSection title="Visibility" testID="overview-visibility-settings">
      <SettingsCard>
        <SettingsRow testID="overview-visibility-loading" label="Loading visibility defaults…" hint="Saved values are not replaced while they load." />
      </SettingsCard>
    </SettingsSection>;
  }

  if (settings.status === "error") {
    return <SettingsSection title="Visibility" testID="overview-visibility-settings">
      <SettingsCard>
        <SettingsRow testID="overview-visibility-error" label="Visibility settings could not be loaded" error={settings.error}
          hint="Overview keeps the default Compact behavior until the host reconnects." />
        <SettingsAction testID="overview-visibility-retry" label="Connection" actionLabel="Retry" onPress={reload} disabled={settings.saving} />
      </SettingsCard>
    </SettingsSection>;
  }

  if (settings.status === "invalid") {
    return <SettingsSection title="Visibility" testID="overview-visibility-settings">
      <SettingsCard>
        <SettingsRow testID="overview-visibility-invalid" label="Stored visibility settings are invalid" error={settings.error}
          hint="The stored document is preserved. Reload it, or explicitly restore the defaults." />
        <SettingsAction testID="overview-visibility-invalid-reload" label="Read the document again" actionLabel="Reload" onPress={reload} disabled={settings.saving} />
        <SettingsAction testID="overview-visibility-invalid-reset" label="Restore defaults" actionLabel="Reset" onPress={reset} disabled={settings.saving || Boolean(failure)}
          hint="Replaces the invalid document with Compact defaults." />
        {failure ? <SettingsAction label="Changes were not saved" actionLabel="Reload" onPress={reload}
          error={failure} disabled={settings.saving} /> : null}
      </SettingsCard>
    </SettingsSection>;
  }

  const blocked = settings.saving || Boolean(failure);
  return <SettingsSection title="Visibility" testID="overview-visibility-settings"
    trailing={settings.saving ? "Saving…" : undefined}>
    <SettingsCard>
      <SettingsSelect testID="overview-visibility-mode" label="Default view" value={settings.values.mode} options={visibilityModeOptions}
        onValueChange={mode => commit({ mode })} disabled={blocked}
        hint="Compact summarizes settled routine agents. Classic preserves the previous behavior. All agents bypasses grouping." />
      <SettingsSwitch testID="overview-visibility-workspace" label="Group workspace-level inactive agents"
        value={settings.values.groupWorkspaceAgents} onValueChange={groupWorkspaceAgents => commit({ groupWorkspaceAgents })} disabled={blocked}
        hint="Groups direct workspace and Unassigned agents, including singletons, when Compact is active." />
      <SettingsSelect testID="overview-visibility-subagent-unread" label="Subagent unread results"
        value={settings.values.subagentUnread} options={unreadOptions}
        onValueChange={subagentUnread => commit({ subagentUnread })} disabled={blocked}
        hint="Grouped unread results retain an explicit unread count and are never marked read." />
      <SettingsSelect testID="overview-visibility-main-unread" label="Primary agent unread results"
        value={settings.values.mainAgentUnread} options={mainUnreadOptions}
        onValueChange={mainAgentUnread => commit({ mainAgentUnread })} disabled={blocked}
        hint="Primary unread results stay visible by default." />
      <SettingsSelect testID="overview-visibility-routine" label="Routine activity"
        value={settings.values.routineActivity} options={routineOptions}
        onValueChange={routineActivity => commit({ routineActivity })} disabled={blocked}
        hint="Badge only keeps a collapsed group folded; Reveal restores the old automatic expansion for ordinary activity." />
      <SettingsAction testID="overview-visibility-reset" label="Restore defaults" actionLabel="Reset" onPress={reset} disabled={blocked}
        hint="Restores Compact, workspace grouping, unread grouping and badge-only activity." />
      {failure ? <SettingsAction label="Changes were not saved" actionLabel="Reload" onPress={reload}
        error={failure} disabled={settings.saving}
        hint="Another client may have saved a newer revision. Reload, then apply the change again." /> : null}
    </SettingsCard>
  </SettingsSection>;
}
