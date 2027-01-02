import { describe, expect, it } from "vitest";
import {
  findScreen,
  nextProgress,
  type GuideProgress,
} from "../../../src/services/permission-guide/steps";

// Window frames as recorded on macOS 27.3
const main = { layer: 0, x: 489, y: 102, width: 740, height: 681 };
const sheet = (width: number, height: number) => ({
  layer: 0,
  x: main.x + (main.width - width) / 2,
  y: 154,
  width,
  height,
});
const picker = { layer: 8, x: 316, y: 170, width: 880, height: 448 };
const recentlyRequestedMenu = {
  layer: 101,
  x: 740,
  y: 320,
  width: 220,
  height: 120,
};

describe("findScreen", () => {
  it.each([
    ["list", [main], main],
    ["list", [recentlyRequestedMenu, main], main],
    ["pickApp", [picker, main], picker],
    ["override", [sheet(540, 338), main], sheet(540, 338)],
    ["confirm", [sheet(540, 712), main], sheet(540, 712)],
    ["wrongChoice", [sheet(460, 320), main], sheet(460, 320)],
    ["password", [sheet(260, 321), main], sheet(260, 321)],
    // The front window counts.
    ["password", [sheet(260, 321), sheet(540, 712), main], sheet(260, 321)],
  ])("finds %s", (screen, windows, window) => {
    expect(findScreen(windows)).toEqual({ screen, window });
  });

  it("finds nothing for a window that is not one of the steps", () => {
    const other = { layer: 0, x: 40, y: 40, width: 540, height: 338 };
    expect(findScreen([other, main])).toBeNull();
    expect(findScreen([sheet(640, 400), main])).toBeNull();
    expect(findScreen([])).toBeNull();
  });
});

describe("nextProgress", () => {
  type Screen = Parameters<typeof nextProgress>[1];
  const follow = (steps: [Screen, hasSomeAccess: boolean][]) => {
    let progress: GuideProgress = { step: "add", choseSomeApps: false };
    return steps.map(([screen, hasSomeAccess]) => {
      progress = nextProgress(progress, screen, hasSomeAccess);
      return progress.step;
    });
  };

  it("asks to add the app again after the user removed it", () => {
    expect(
      follow([
        ["list", true],
        ["password", true],
        ["list", false],
      ]),
    ).toEqual(["remove", "password", "add"]);
  });

  it("asks to remove the app after Choose Apps, also when no app was chosen", () => {
    expect(
      follow([
        ["override", false],
        ["wrongChoice", false],
        ["list", false],
        ["password", false],
        ["password", false],
        ["list", false],
      ]),
    ).toEqual([
      "override",
      "wrongChoice",
      "remove",
      "password",
      "password",
      "add",
    ]);
  });

  it("keeps the remove step when the user cancels the password", () => {
    expect(
      follow([
        ["list", true],
        ["password", true],
        ["list", true],
      ]),
    ).toEqual(["remove", "password", "remove"]);
  });
});
