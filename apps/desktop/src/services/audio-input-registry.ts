import { EventEmitter } from "events";
import type { AudioDevice } from "../utils/audio-devices";

export interface AudioInputsSnapshot {
  // The device behind the system "default" alias ("" when unknown).
  defaultDeviceName: string;
  // Connected audio inputs with labels, without the default aliases.
  devices: AudioDevice[];
}

/**
 * The audio inputs the widget renderer last reported. Main cannot enumerate
 * devices itself, so the tray and widget menus read them here. In memory
 * only; null until the first report. Emits "changed".
 */
class AudioInputRegistry extends EventEmitter {
  private snapshot: AudioInputsSnapshot | null = null;

  get(): AudioInputsSnapshot | null {
    return this.snapshot;
  }

  set(snapshot: AudioInputsSnapshot): void {
    this.snapshot = snapshot;
    this.emit("changed");
  }
}

export const audioInputRegistry = new AudioInputRegistry();
