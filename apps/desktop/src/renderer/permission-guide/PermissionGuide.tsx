import type { ReactNode } from "react";
import { Minus, Plus, TriangleAlert, type LucideIcon } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type en from "@/i18n/locales/en.json";
import { api } from "@/trpc/react";
import type { PermissionGuideView } from "../../types/permission-guide";
import { EDGE, placeCard, type Side } from "./layout";

// The buttons at the bottom of a System Settings sheet, on macOS 27.3
const BUTTON_CENTER_FROM_BOTTOM = 32;
// The first "OK" in the list of items to confirm
const FIRST_OK_FROM_TOP = 200;
// Where the pointer is on a card
const POINTER_FROM_CARD_TOP = 40;

type GuideText = keyof typeof en.onboarding.permissions.guide;

const RED = "bg-foreground/10 text-red-600 dark:text-red-400";
const BLUE = "bg-blue-500 text-white";

/** Cards beside the System Settings windows that show where to click next. */
export function PermissionGuide() {
  const { data: view } = api.onboarding.permissionGuide.useSubscription();
  return view ? <Step view={view} /> : null;
}

function Step({ view }: { view: PermissionGuideView }) {
  const { t } = useTranslation();
  const { buttons, target } = view;
  const buttonY = target.y + target.height - BUTTON_CENTER_FROM_BOTTOM;
  const text = (key: GuideText) => t(`onboarding.permissions.guide.${key}`);

  switch (view.step) {
    case "add":
      return (
        <Card view={view} side="end" width={250}>
          <ListPicture highlight={Plus} view={view} />
          <Instruction i18nKey="add" />
        </Card>
      );
    case "remove":
      return (
        <Card view={view} side="end" width={304} warning={text("noFullAccess")}>
          <ListPicture highlight={Minus} view={view} />
          <Instruction i18nKey="remove" />
          <Detail>{text("addAgain")}</Detail>
        </Card>
      );
    case "pickApp":
      return (
        <Card view={view} side="end" width={288} pointerY={buttonY}>
          <Instruction i18nKey="pickApp" button={buttons.add} color={BLUE} />
        </Card>
      );
    case "override":
      return (
        <>
          <ButtonRing view={view} label={buttons.override} />
          <Card view={view} side="start" width={302} pointerY={buttonY}>
            <Instruction i18nKey="click" button={buttons.override} />
            <Detail>{text("overrideReason")}</Detail>
          </Card>
        </>
      );
    case "confirm":
      return (
        <>
          <Card
            view={view}
            side="end"
            width={330}
            pointerY={target.y + FIRST_OK_FROM_TOP}
            number={1}
          >
            <Instruction i18nKey="confirm" button={buttons.ok} color={RED} />
            <Detail>{text("confirmScroll")}</Detail>
            <Detail>{text("confirmReason")}</Detail>
          </Card>
          <ButtonRing view={view} label={buttons.allow} />
          <Card
            view={view}
            side="start"
            width={302}
            pointerY={buttonY}
            number={2}
          >
            <Instruction i18nKey="click" button={buttons.allow} color={RED} />
          </Card>
        </>
      );
    case "wrongChoice":
      return (
        <Card
          view={view}
          side="end"
          width={330}
          pointerY={buttonY}
          warning={text("onlySomeApps")}
        >
          <Instruction i18nKey="goBack" button={buttons.done} color={BLUE} />
        </Card>
      );
  }
}

function Card({
  view,
  side: readingSide,
  width: preferredWidth,
  pointerY,
  number,
  warning,
  children,
}: {
  view: PermissionGuideView;
  /** In the reading direction of System Settings */
  side: "start" | "end";
  width: number;
  /** The height of the button; without it the card is beside the middle. */
  pointerY?: number;
  number?: number;
  warning?: string;
  children: ReactNode;
}) {
  const preferredSide: Side =
    (readingSide === "start") === view.isRightToLeft ? "right" : "left";
  const { side, left, width } = placeCard(view, preferredSide, preferredWidth);
  const border = warning ? "border-2 border-warn" : "border border-border";

  return (
    <>
      <div
        className="absolute grid"
        style={
          pointerY === undefined
            ? {
                left,
                width,
                top: view.target.y,
                height: view.target.height,
                alignContent: "center",
              }
            : {
                left,
                width,
                top: EDGE,
                bottom: EDGE,
                alignContent: "start",
                // The first row gets smaller when the card would not fit.
                gridTemplateRows: `minmax(0, ${pointerY - POINTER_FROM_CARD_TOP - EDGE}px) auto`,
              }
        }
      >
        <div
          className={cn(
            "row-start-2 flex gap-2.5 rounded-2xl bg-popover p-3.5 text-popover-foreground shadow-xl",
            border,
          )}
        >
          {number && (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-foreground">
              {number}
            </span>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            {warning && (
              <p className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-warn">
                <TriangleAlert className="size-4 shrink-0" />
                <span className="text-balance">{warning}</span>
              </p>
            )}
            {children}
          </div>
        </div>
      </div>
      {pointerY !== undefined && (
        <span
          className={cn(
            "absolute size-4 rotate-45 bg-popover",
            border,
            side === "left" ? "border-b-0 border-l-0" : "border-t-0 border-r-0",
          )}
          style={{
            top: pointerY - 8,
            left: side === "left" ? left + width - 9 : left - 7,
          }}
        />
      )}
    </>
  );
}

function Instruction({
  i18nKey,
  button,
  color = "bg-foreground/10",
}: {
  i18nKey: GuideText;
  button?: string;
  color?: string;
}) {
  return (
    <p className="text-base leading-7 font-semibold text-balance [word-break:auto-phrase]">
      <Trans
        i18nKey={`onboarding.permissions.guide.${i18nKey}`}
        values={{ button }}
        components={{
          app: <AppName />,
          name: (
            <span
              className={cn(
                "inline-block rounded-md px-2 text-sm leading-6 font-medium",
                color,
              )}
            />
          ),
          plus: <ListButton icon={Plus} />,
          minus: <ListButton icon={Minus} />,
        }}
      />
    </p>
  );
}

function Detail({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm text-pretty text-muted-foreground [word-break:auto-phrase]">
      {children}
    </p>
  );
}

function AppName() {
  return (
    <span className="whitespace-nowrap">
      <AppIcon /> Amical
    </span>
  );
}

function AppIcon() {
  return (
    <img
      src="assets/logo.svg"
      alt=""
      className="inline size-5 rounded-sm align-text-bottom"
    />
  );
}

function ListButton({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="inline-flex h-6 items-center rounded-md bg-foreground/10 px-2 align-text-bottom">
      <Icon className="size-4" />
    </span>
  );
}

/** The bottom of the list, with a ring around the correct button. */
function ListPicture({
  highlight,
  view,
}: {
  highlight: LucideIcon;
  view: PermissionGuideView;
}) {
  const row = (
    <div className="flex h-7 items-center border-b border-border px-3">
      <span className="h-1.5 w-24 rounded-full bg-foreground/10" />
    </div>
  );
  return (
    <div
      dir={view.isRightToLeft ? "rtl" : "ltr"}
      className="mb-3 overflow-hidden rounded-lg border border-border"
    >
      {row}
      {highlight === Plus ? (
        row
      ) : (
        <div className="flex h-8 items-center gap-2 bg-blue-500 px-3 text-sm text-white">
          <AppIcon />
          Amical
        </div>
      )}
      <div className="flex h-14 items-center justify-center gap-8 bg-foreground/10">
        {([Plus, Minus] as const).map((Icon) => (
          <span
            key={Icon.displayName}
            className={cn(
              "flex size-11 items-center justify-center rounded-full",
              Icon === highlight
                ? "border-3 border-brand bg-background ring-4 ring-brand/20"
                : "opacity-30",
            )}
          >
            <Icon className="size-6" />
          </span>
        ))}
      </div>
    </div>
  );
}

/** A ring around the button at the bottom of the sheet, on the start side. */
function ButtonRing({
  view: { target, isRightToLeft },
  label,
}: {
  view: PermissionGuideView;
  label: string;
}) {
  return (
    <div
      dir={isRightToLeft ? "rtl" : "ltr"}
      className="absolute"
      style={{
        left: target.x,
        top: target.y,
        width: target.width,
        height: target.height,
      }}
    >
      {/* The button is 24 points high, 20 from both sides, and 24 wider than
          its name in the system font. The ring is 5 points outside it. */}
      <span
        className="absolute start-[15px] bottom-[15px] flex h-[34px] items-center rounded-xl border-3 border-brand px-3.5 whitespace-nowrap text-transparent ring-4 ring-brand/20"
        style={{ font: "13px system-ui" }}
      >
        {label}
      </span>
    </div>
  );
}
