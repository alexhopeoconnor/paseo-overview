import { Platform } from "react-native";

/**
 * Task-only native-branch override for RN-Web acceptance. This is not a physical
 * native device and is not DOM-free/Hermes evidence. Platform must be set before
 * operations-entry evaluates OverviewScreen and mounts its fixture controls.
 */
Platform.OS = "ios";
Object.assign(globalThis, {
  __overviewNativeEntry: { platform: Platform.OS, branch: "rn-web-ios" },
});

declare const require: (path: string) => void;
require("./operations-entry");
