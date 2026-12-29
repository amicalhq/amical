import { eq, and, or } from "drizzle-orm";
import { db } from ".";
import { models, type Model, type NewModel } from "./schema";
import type { ModelSelectionType } from "../utils/model-selection";

/**
 * Database operations for unified models table
 */

/**
 * Get all models
 */
export async function getAllModels(): Promise<Model[]> {
  return await db.select().from(models);
}

/**
 * Get models by provider
 */
export async function getModelsByProvider(
  providerType: string,
): Promise<Model[]> {
  return await db
    .select()
    .from(models)
    .where(eq(models.providerType, providerType));
}

/**
 * Get models by provider instance
 */
export async function getModelsByProviderInstance(
  providerInstanceId: string,
): Promise<Model[]> {
  return await db
    .select()
    .from(models)
    .where(eq(models.providerInstanceId, providerInstanceId));
}

/**
 * Get models by type
 */
export async function getModelsByType(type: string): Promise<Model[]> {
  return await db.select().from(models).where(eq(models.type, type));
}

/**
 * Get models by provider and type
 */
export async function getModelsByProviderAndType(
  providerType: string,
  type: string,
): Promise<Model[]> {
  return await db
    .select()
    .from(models)
    .where(and(eq(models.providerType, providerType), eq(models.type, type)));
}

/**
 * Get a specific model by provider instance, type, and ID
 */
export async function getModelById(
  providerInstanceId: string,
  type: ModelSelectionType,
  id: string,
): Promise<Model | null> {
  const result = await db
    .select()
    .from(models)
    .where(
      and(
        eq(models.providerInstanceId, providerInstanceId),
        eq(models.type, type),
        eq(models.id, id),
      ),
    );

  return result.length > 0 ? result[0] : null;
}

/**
 * Get downloaded Whisper models (where localPath is not null)
 */
export async function getDownloadedWhisperModels(): Promise<Model[]> {
  return await db
    .select()
    .from(models)
    .where(
      and(eq(models.providerType, "local-whisper"), eq(models.type, "speech")),
    );
}

/**
 * Create or update a model
 */
export async function upsertModel(model: NewModel): Promise<void> {
  // Check if model exists
  const existing = await getModelById(
    model.providerInstanceId,
    model.type as ModelSelectionType,
    model.id,
  );

  if (existing) {
    // Update existing model
    await db
      .update(models)
      .set({
        ...model,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(models.providerInstanceId, model.providerInstanceId),
          eq(models.type, model.type),
          eq(models.id, model.id),
        ),
      );
  } else {
    // Insert new model
    await db.insert(models).values(model);
  }
}

/**
 * Sync models for a provider instance (replace all models)
 */
export async function syncModelsForProviderInstance(
  providerInstanceId: string,
  newModels: NewModel[],
): Promise<void> {
  db.transaction((tx) => {
    // Delete existing models for this provider instance
    tx.delete(models)
      .where(eq(models.providerInstanceId, providerInstanceId))
      .run();

    // Insert new models
    if (newModels.length > 0) {
      tx.insert(models).values(newModels).run();
    }
  });
}

/**
 * Remove a model
 */
export async function removeModel(
  providerInstanceId: string,
  type: ModelSelectionType,
  id: string,
): Promise<void> {
  await db
    .delete(models)
    .where(
      and(
        eq(models.providerInstanceId, providerInstanceId),
        eq(models.type, type),
        eq(models.id, id),
      ),
    );
}

/**
 * Remove all models for a provider instance
 */
export async function removeModelsForProviderInstance(
  providerInstanceId: string,
): Promise<void> {
  await db
    .delete(models)
    .where(eq(models.providerInstanceId, providerInstanceId));
}

/**
 * Check if a model exists
 */
export async function modelExists(
  providerInstanceId: string,
  type: ModelSelectionType,
  id: string,
): Promise<boolean> {
  const result = await db
    .select({ id: models.id })
    .from(models)
    .where(
      and(
        eq(models.providerInstanceId, providerInstanceId),
        eq(models.type, type),
        eq(models.id, id),
      ),
    );

  return result.length > 0;
}

/**
 * Get models by IDs (for batch operations)
 */
export async function getModelsByIds(
  modelIds: Array<{
    providerInstanceId: string;
    type: ModelSelectionType;
    id: string;
  }>,
): Promise<Model[]> {
  if (modelIds.length === 0) return [];

  // Build OR conditions for each provider instance / type / id tuple
  const conditions = modelIds.map(({ providerInstanceId, type, id }) =>
    and(
      eq(models.providerInstanceId, providerInstanceId),
      eq(models.type, type),
      eq(models.id, id),
    ),
  );

  return await db
    .select()
    .from(models)
    .where(or(...conditions));
}

/** Where the downloaded files of one kind of local model are recorded. */
export interface LocalModelTarget {
  providerType: string;
  providerInstanceId: string;
  provider: string; // value of the provider column ("local-whisper", "Local")
  type: "speech" | "language";
  fileExtension: string;
}

/**
 * Sync local model records with the files in the models directory
 */
export async function syncLocalModelFiles(
  modelsDirectory: string,
  target: LocalModelTarget,
  availableModels: Array<{
    id: string;
    name: string;
    description: string;
    size: string;
    checksum?: string;
    speed: number;
    accuracy: number;
    filename: string;
  }>,
): Promise<{ added: number; updated: number; removed: number }> {
  const fs = await import("fs");
  const path = await import("path");

  let added = 0;
  let updated = 0;
  let removed = 0;

  const existingModels = await getModelsByProvider(target.providerType);
  const existingModelMap = new Map(existingModels.map((m) => [m.id, m]));

  const modelFiles = new Set<string>();
  if (fs.existsSync(modelsDirectory)) {
    const files = fs.readdirSync(modelsDirectory);
    for (const file of files) {
      if (file.endsWith(target.fileExtension)) {
        modelFiles.add(file);
      }
    }
  }

  // Map available models by ID for easy lookup
  // (we already have them indexed by ID, so we don't need this map)

  // Process each available model
  for (const model of availableModels) {
    const filePath = path.join(modelsDirectory, model.filename);
    const fileExists = modelFiles.has(model.filename);
    const existingRecord = existingModelMap.get(model.id);

    if (fileExists) {
      // File exists on disk
      const stats = fs.statSync(filePath);

      if (existingRecord) {
        // Update existing record if needed
        if (
          existingRecord.localPath !== filePath ||
          existingRecord.sizeBytes !== stats.size
        ) {
          await upsertModel({
            ...existingRecord,
            localPath: filePath,
            sizeBytes: stats.size,
            downloadedAt: existingRecord.downloadedAt || new Date(),
          });
          updated++;
        }
      } else {
        // Add new record for found file
        await upsertModel({
          id: model.id,
          providerType: target.providerType,
          providerInstanceId: target.providerInstanceId,
          provider: target.provider,
          name: model.name,
          type: target.type,
          size: model.size,
          description: model.description,
          checksum: model.checksum,
          speed: model.speed,
          accuracy: model.accuracy,
          localPath: filePath,
          sizeBytes: stats.size,
          downloadedAt: new Date(),
          context: null,
          originalModel: null,
        });
        added++;
      }

      // Mark as processed
      existingModelMap.delete(model.id);
    } else if (existingRecord && existingRecord.localPath) {
      // File doesn't exist but we have a record with download info - remove it
      await removeModel(
        existingRecord.providerInstanceId,
        target.type,
        existingRecord.id,
      );
      removed++;

      // Mark as processed
      existingModelMap.delete(model.id);
    }
  }

  // Remove any remaining records that don't have corresponding available models
  // (these would be orphaned records)
  for (const [, model] of existingModelMap) {
    await removeModel(model.providerInstanceId, target.type, model.id);
    removed++;
  }

  return { added, updated, removed };
}

// Re-export types for use in other modules
export type { Model, NewModel } from "./schema";
