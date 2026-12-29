import { describe, expect, it, vi } from "vite-plus/test";
import type { MenuItemConstructorOptions } from "electron";
import {
  buildLanguagesMenu,
  buildMicrophoneMenu,
  type Translate,
} from "@/main/menus/quick-menu";

const t = ((key: string) => key) as unknown as Translate;

function submenuOf(item: MenuItemConstructorOptions) {
  return item.submenu as MenuItemConstructorOptions[];
}

function clickRow(rows: MenuItemConstructorOptions[], label: string) {
  (rows.find((row) => row.label === label)!.click as () => void)();
}

describe("buildMicrophoneMenu", () => {
  const audioInputs = {
    defaultDeviceName: "Built-in",
    devices: [
      { deviceId: "usb", label: "USB Mic" },
      { deviceId: "builtin", label: "Built-in" },
    ],
  };

  it("checks the mic in use and promotes a clicked mic like Settings does", () => {
    const setPriority = vi.fn();
    // "headset" ranks first but is unplugged, so "usb" is in use.
    const priority = [
      { deviceId: "headset", name: "Headset" },
      { deviceId: "usb", name: "USB Mic" },
      { deviceId: "builtin", name: "Built-in" },
    ];
    const rows = submenuOf(
      buildMicrophoneMenu({
        t,
        audioInputs,
        priority,
        idle: true,
        setPriority,
        openMicrophoneSettings: vi.fn(),
      }),
    );

    const checked = rows.filter((row) => row.checked).map((row) => row.label);
    expect(checked).toEqual(["USB Mic"]);

    clickRow(rows, "Built-in");
    // Slotted above the active mic, below the unplugged headset; the system
    // default row is appended to the chain as Settings does.
    expect(setPriority).toHaveBeenCalledWith([
      { deviceId: "headset", name: "Headset" },
      { deviceId: "builtin", name: "Built-in" },
      { deviceId: "usb", name: "USB Mic" },
      {
        deviceId: "default",
        name: "settings.dictation.microphone.systemDefaultWithName",
      },
    ]);
  });

  it("shows only the settings row before the widget reports the mics", () => {
    const rows = submenuOf(
      buildMicrophoneMenu({
        t,
        audioInputs: null,
        priority: [{ deviceId: "usb", name: "USB Mic" }],
        idle: true,
        setPriority: vi.fn(),
        openMicrophoneSettings: vi.fn(),
      }),
    );

    expect(rows.map((row) => row.label)).toEqual(["menu.microphoneSettings"]);
  });

  it("escapes & in mic names on Windows", () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const rows = submenuOf(
        buildMicrophoneMenu({
          t,
          audioInputs: {
            defaultDeviceName: "",
            devices: [{ deviceId: "line", label: "Mic In & Line" }],
          },
          priority: [],
          idle: true,
          setPriority: vi.fn(),
          openMicrophoneSettings: vi.fn(),
        }),
      );

      expect(rows.map((row) => row.label)).toContain("Mic In && Line");
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("disables the mic rows while recording", () => {
    const rows = submenuOf(
      buildMicrophoneMenu({
        t,
        audioInputs,
        priority: [],
        idle: false,
        setPriority: vi.fn(),
        openMicrophoneSettings: vi.fn(),
      }),
    );

    expect(
      rows.filter((row) => row.type === "radio").every((row) => !row.enabled),
    ).toBe(true);
  });
});

describe("buildLanguagesMenu", () => {
  it("lists switched-off languages and disables them while auto-detect is on", () => {
    const rows = submenuOf(
      buildLanguagesMenu({
        t,
        dictation: {
          autoDetectEnabled: true,
          languages: ["en"],
          usedLanguages: ["hi", "en"],
        },
        idle: true,
        toggleLanguage: vi.fn(),
        setAutoDetect: vi.fn(),
        openLanguageSettings: vi.fn(),
      }),
    );

    const languageRows = rows.filter(
      (row) =>
        row.type === "checkbox" &&
        row.label !== "settings.dictation.language.autoDetect.label",
    );
    expect(
      languageRows.map((row) => [row.label, row.checked, row.enabled]),
    ).toEqual([
      ["English", true, false],
      ["Hindi", false, false],
    ]);
    expect(rows[0]).toMatchObject({ checked: true, enabled: true });
  });
});
