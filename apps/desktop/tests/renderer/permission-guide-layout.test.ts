import { expect, it } from "vitest";
import { placeCard } from "../../src/renderer/permission-guide/layout";

const view = (x: number, width: number, displayWidth: number) =>
  ({ target: { x, y: 100, width, height: 400 }, displayWidth }) as never;

it("puts the card beside the window on the preferred side", () => {
  const sheet = view(486, 540, 1512);
  expect(placeCard(sheet, "left", 302)).toEqual({
    side: "left",
    left: 168,
    width: 302,
  });
  expect(placeCard(sheet, "right", 330)).toEqual({
    side: "right",
    left: 1042,
    width: 330,
  });
});

it("changes sides when the preferred side has no space", () => {
  expect(placeCard(view(40, 540, 1512), "left", 302)).toEqual({
    side: "right",
    left: 596,
    width: 302,
  });
});

it("gets narrower when no side has enough space, so it covers no button", () => {
  expect(placeCard(view(200, 880, 1280), "right", 288)).toEqual({
    side: "right",
    left: 1096,
    width: 172,
  });
  expect(placeCard(view(72, 880, 1024), "right", 288)).toEqual({
    side: "left",
    left: 12,
    width: 170,
  });
});
