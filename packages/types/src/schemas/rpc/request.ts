import { z } from "zod";
import { GetAccessibilityTreeDetailsParamsSchema } from "../methods/get-accessibility-tree-details.js";
import { GetAccessibilityContextParamsSchema } from "../methods/get-accessibility-context.js";
import { PasteTextParamsSchema } from "../methods/paste-text.js";
import { RecheckPressedKeysParamsSchema } from "../methods/recheck-pressed-keys.js";

// Methods that every helper has. The Swift and C# models are generated from
// this list, so Linux-only methods stay out of it.
const MacWindowsMethodNameSchema = z.union([
  z.literal("getAccessibilityTreeDetails"),
  z.literal("getAccessibilityContext"),
  z.literal("getAccessibilityStatus"),
  z.literal("requestAccessibilityPermission"),
  z.literal("pasteText"),
  z.literal("startRecording"),
  z.literal("stopRecording"),
  z.literal("setShortcuts"),
  z.literal("setDraftEnterCapture"),
  z.literal("setAllowInjectedKeys"),
  z.literal("recheckPressedKeys"),
  z.literal("getSelectedTextViaCopy"),
  z.literal("startEditWatch"),
  z.literal("readEditWatch"),
  z.literal("stopEditWatch"),
]);

// Define a union of all possible RPC method names
const RPCMethodNameSchema = z.union([
  ...MacWindowsMethodNameSchema.options,
  z.literal("getHelperCapabilities"),
  z.literal("prepareInjection"),
]);

export const RpcRequestSchema = z.object({
  id: z.string().uuid(), // Changed to uuid for stricter validation
  method: RPCMethodNameSchema,
  // Using z.any() for params. The Swift side will handle decoding based on the method.
  // Type safety on the TypeScript side for params is handled by the RPCMethods interface in swift-rpc-client.ts.
  params: z.any().optional(),
});

export type RpcRequest = z.infer<typeof RpcRequestSchema>;

export const MacWindowsRpcRequestSchema = RpcRequestSchema.extend({
  method: MacWindowsMethodNameSchema,
});

// --- Specific Request Schemas (Optional but good for clarity and potential future use) ---

export const GetAccessibilityTreeDetailsRequestSchema = RpcRequestSchema.extend(
  {
    method: z.literal("getAccessibilityTreeDetails"),
    params: GetAccessibilityTreeDetailsParamsSchema.optional(),
  },
);
export type GetAccessibilityTreeDetailsRequest = z.infer<
  typeof GetAccessibilityTreeDetailsRequestSchema
>;

export const GetAccessibilityContextRequestSchema = RpcRequestSchema.extend({
  method: z.literal("getAccessibilityContext"),
  params: GetAccessibilityContextParamsSchema.optional(),
});
export type GetAccessibilityContextRequest = z.infer<
  typeof GetAccessibilityContextRequestSchema
>;

export const PasteTextRequestSchema = RpcRequestSchema.extend({
  method: z.literal("pasteText"),
  params: PasteTextParamsSchema, // Assuming pasteText always requires params
});
export type PasteTextRequest = z.infer<typeof PasteTextRequestSchema>;

export const RecheckPressedKeysRequestSchema = RpcRequestSchema.extend({
  method: z.literal("recheckPressedKeys"),
  params: RecheckPressedKeysParamsSchema,
});
export type RecheckPressedKeysRequest = z.infer<
  typeof RecheckPressedKeysRequestSchema
>;

// Example for another method if you had one:
/*
export const SetLogLevelParamsSchema = z.object({ level: z.string() });
export const SetLogLevelRequestSchema = RpcRequestSchema.extend({
  method: z.literal('setLogLevel'),
  params: SetLogLevelParamsSchema,
});
export type SetLogLevelRequest = z.infer<typeof SetLogLevelRequestSchema>;
*/
