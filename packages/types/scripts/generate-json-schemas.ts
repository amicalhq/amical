import { writeFileSync, mkdirSync, existsSync } from "fs";
import path from "path";
import { z } from "zod";

// Import schemas from the types package
import {
  MacWindowsRpcRequestSchema,
  RpcRequestSchema,
} from "../src/schemas/rpc/request.js";
import { RpcResponseSchema } from "../src/schemas/rpc/response.js";
import {
  GetAccessibilityTreeDetailsParamsSchema,
  GetAccessibilityTreeDetailsResultSchema,
} from "../src/schemas/methods/get-accessibility-tree-details.js";
import {
  GetAccessibilityContextParamsSchema,
  GetAccessibilityContextResultSchema,
  GetAccessibilityStatusParamsSchema,
  GetAccessibilityStatusResultSchema,
  RequestAccessibilityPermissionParamsSchema,
  RequestAccessibilityPermissionResultSchema,
} from "../src/schemas/methods/get-accessibility-context.js";
import {
  MacWindowsPasteTextResultSchema,
  PasteTextParamsSchema,
  PasteTextResultSchema,
} from "../src/schemas/methods/paste-text.js";
import {
  StartRecordingParamsSchema,
  StartRecordingResultSchema,
} from "../src/schemas/methods/start-recording.js";
import {
  StopRecordingParamsSchema,
  StopRecordingResultSchema,
} from "../src/schemas/methods/stop-recording.js";
import {
  MacWindowsSetShortcutsParamsSchema,
  SetShortcutsParamsSchema,
  SetShortcutsResultSchema,
} from "../src/schemas/methods/set-shortcuts.js";
import {
  SetDraftEnterCaptureParamsSchema,
  SetDraftEnterCaptureResultSchema,
} from "../src/schemas/methods/set-draft-enter-capture.js";
import {
  SetAllowInjectedKeysParamsSchema,
  SetAllowInjectedKeysResultSchema,
} from "../src/schemas/methods/set-allow-injected-keys.js";
import {
  RecheckPressedKeysParamsSchema,
  RecheckPressedKeysResultSchema,
} from "../src/schemas/methods/recheck-pressed-keys.js";
import {
  GetSelectedTextViaCopyParamsSchema,
  GetSelectedTextViaCopyResultSchema,
} from "../src/schemas/methods/get-selected-text-via-copy.js";
import {
  StartEditWatchParamsSchema,
  StartEditWatchResultSchema,
  ReadEditWatchParamsSchema,
  ReadEditWatchResultSchema,
  StopEditWatchParamsSchema,
  StopEditWatchResultSchema,
} from "../src/schemas/methods/edit-watch.js";
import {
  KeyDownEventSchema,
  KeyUpEventSchema,
  FlagsChangedEventSchema,
  ActiveDisplayChangedEventSchema,
  MacWindowsHelperEventSchema,
  ShortcutActivatedEventSchema,
  ShortcutDeactivatedEventSchema,
  ShortcutsBoundEventSchema,
  CapabilitiesChangedEventSchema,
} from "../src/schemas/events/helper-events.js";
import {
  GetHelperCapabilitiesParamsSchema,
  GetHelperCapabilitiesResultSchema,
} from "../src/schemas/methods/get-helper-capabilities.js";
import {
  PrepareInjectionParamsSchema,
  PrepareInjectionResultSchema,
} from "../src/schemas/methods/prepare-injection.js";

// Output directory
const baseOutputDir = "generated/json-schemas";

// The Swift, C# and Rust generators read these files. A schema that has
// Linux-only parts is here without them, and complete in "linux" for the Rust
// models.
const schemasToGenerate = [
  { zod: MacWindowsRpcRequestSchema, name: "RpcRequest", category: "rpc" },
  { zod: RpcResponseSchema, name: "RpcResponse", category: "rpc" },
  {
    zod: GetAccessibilityTreeDetailsParamsSchema,
    name: "GetAccessibilityTreeDetailsParams",
    category: "methods",
  },
  {
    zod: GetAccessibilityTreeDetailsResultSchema,
    name: "GetAccessibilityTreeDetailsResult",
    category: "methods",
  },
  {
    zod: GetAccessibilityContextParamsSchema,
    name: "GetAccessibilityContextParams",
    category: "methods",
  },
  {
    zod: GetAccessibilityContextResultSchema,
    name: "GetAccessibilityContextResult",
    category: "methods",
  },
  {
    zod: GetAccessibilityStatusParamsSchema,
    name: "GetAccessibilityStatusParams",
    category: "methods",
  },
  {
    zod: GetAccessibilityStatusResultSchema,
    name: "GetAccessibilityStatusResult",
    category: "methods",
  },
  {
    zod: RequestAccessibilityPermissionParamsSchema,
    name: "RequestAccessibilityPermissionParams",
    category: "methods",
  },
  {
    zod: RequestAccessibilityPermissionResultSchema,
    name: "RequestAccessibilityPermissionResult",
    category: "methods",
  },
  { zod: KeyDownEventSchema, name: "KeyDownEvent", category: "events" },
  { zod: KeyUpEventSchema, name: "KeyUpEvent", category: "events" },
  {
    zod: FlagsChangedEventSchema,
    name: "FlagsChangedEvent",
    category: "events",
  },
  {
    zod: ActiveDisplayChangedEventSchema,
    name: "ActiveDisplayChangedEvent",
    category: "events",
  },
  { zod: MacWindowsHelperEventSchema, name: "HelperEvent", category: "events" },
  { zod: PasteTextParamsSchema, name: "PasteTextParams", category: "methods" },
  {
    zod: MacWindowsPasteTextResultSchema,
    name: "PasteTextResult",
    category: "methods",
  },
  {
    zod: StartRecordingParamsSchema,
    name: "StartRecordingParams",
    category: "methods",
  },
  {
    zod: StartRecordingResultSchema,
    name: "StartRecordingResult",
    category: "methods",
  },
  {
    zod: StopRecordingParamsSchema,
    name: "StopRecordingParams",
    category: "methods",
  },
  {
    zod: StopRecordingResultSchema,
    name: "StopRecordingResult",
    category: "methods",
  },
  {
    zod: MacWindowsSetShortcutsParamsSchema,
    name: "SetShortcutsParams",
    category: "methods",
  },
  {
    zod: SetShortcutsResultSchema,
    name: "SetShortcutsResult",
    category: "methods",
  },
  {
    zod: SetDraftEnterCaptureParamsSchema,
    name: "SetDraftEnterCaptureParams",
    category: "methods",
  },
  {
    zod: SetDraftEnterCaptureResultSchema,
    name: "SetDraftEnterCaptureResult",
    category: "methods",
  },
  {
    zod: SetAllowInjectedKeysParamsSchema,
    name: "SetAllowInjectedKeysParams",
    category: "methods",
  },
  {
    zod: SetAllowInjectedKeysResultSchema,
    name: "SetAllowInjectedKeysResult",
    category: "methods",
  },
  {
    zod: RecheckPressedKeysParamsSchema,
    name: "RecheckPressedKeysParams",
    category: "methods",
  },
  {
    zod: RecheckPressedKeysResultSchema,
    name: "RecheckPressedKeysResult",
    category: "methods",
  },
  {
    zod: GetSelectedTextViaCopyParamsSchema,
    name: "GetSelectedTextViaCopyParams",
    category: "methods",
  },
  {
    zod: GetSelectedTextViaCopyResultSchema,
    name: "GetSelectedTextViaCopyResult",
    category: "methods",
  },
  {
    zod: StartEditWatchParamsSchema,
    name: "StartEditWatchParams",
    category: "methods",
  },
  {
    zod: StartEditWatchResultSchema,
    name: "StartEditWatchResult",
    category: "methods",
  },
  {
    zod: ReadEditWatchParamsSchema,
    name: "ReadEditWatchParams",
    category: "methods",
  },
  {
    zod: ReadEditWatchResultSchema,
    name: "ReadEditWatchResult",
    category: "methods",
  },
  {
    zod: StopEditWatchParamsSchema,
    name: "StopEditWatchParams",
    category: "methods",
  },
  {
    zod: StopEditWatchResultSchema,
    name: "StopEditWatchResult",
    category: "methods",
  },
  // Linux helper only
  { zod: RpcRequestSchema, name: "RpcRequest", category: "linux" },
  { zod: PasteTextResultSchema, name: "PasteTextResult", category: "linux" },
  {
    zod: SetShortcutsParamsSchema,
    name: "SetShortcutsParams",
    category: "linux",
  },
  {
    zod: GetHelperCapabilitiesParamsSchema,
    name: "GetHelperCapabilitiesParams",
    category: "methods",
  },
  {
    zod: GetHelperCapabilitiesResultSchema,
    name: "GetHelperCapabilitiesResult",
    category: "methods",
  },
  {
    zod: PrepareInjectionParamsSchema,
    name: "PrepareInjectionParams",
    category: "methods",
  },
  {
    zod: PrepareInjectionResultSchema,
    name: "PrepareInjectionResult",
    category: "methods",
  },
  {
    zod: ShortcutActivatedEventSchema,
    name: "ShortcutActivatedEvent",
    category: "events",
  },
  {
    zod: ShortcutDeactivatedEventSchema,
    name: "ShortcutDeactivatedEvent",
    category: "events",
  },
  {
    zod: ShortcutsBoundEventSchema,
    name: "ShortcutsBoundEvent",
    category: "events",
  },
  {
    zod: CapabilitiesChangedEventSchema,
    name: "CapabilitiesChangedEvent",
    category: "events",
  },
];

schemasToGenerate.forEach(({ zod, name, category }) => {
  const schemaOutputDir = path.join(baseOutputDir, category);

  // Ensure the output directory for the category exists
  if (!existsSync(schemaOutputDir)) {
    mkdirSync(schemaOutputDir, { recursive: true });
  }

  // Convert PascalCase or camelCase name to kebab-case for the filename
  const kebabCaseName = name
    .replace(
      /([A-Z])/g,
      (match, p1, offset) => (offset > 0 ? "-" : "") + p1.toLowerCase(),
    )
    .replace(/^-/, ""); // Remove leading dash if first letter was uppercase

  const outputPath = path.join(schemaOutputDir, `${kebabCaseName}.schema.json`);
  const jsonSchema = z.toJSONSchema(zod, {
    target: "draft-7",
    io: "input",
  });
  jsonSchema.title = `${name}Schema`;
  if (jsonSchema.type === "object") {
    jsonSchema.additionalProperties = false;
  }

  writeFileSync(outputPath, JSON.stringify(jsonSchema, null, 2));
  console.log(`Generated JSON schema for ${name} at ${outputPath}`);
});

console.log(`All JSON schemas generated successfully in ${baseOutputDir}`);
