import { ITEMS } from "../engine/demoData";
import { commitHeadSwipeState } from "../engine/headSwipes";
import { instantiateTemplate } from "../engine/playthroughFactory";
import type {
  CharacterTemplate,
  InventoryActionInput,
  Item,
  Playthrough,
} from "../schemas";
import { getCharacterTemplate, mutatePlaythroughAsync } from "./store";

export type { InventoryActionInput };

export type MidStoryActionResult =
  | { ok: true; state: Playthrough }
  | { ok: false; status: number; error: string };

const STARTER_ITEM_IDS = new Set(ITEMS.map((i) => i.id));

function slugifyItemId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return `item_${base || "custom"}`;
}

function uniqueItemId(name: string, catalog: readonly Item[]): string {
  const taken = new Set<string>([
    ...STARTER_ITEM_IDS,
    ...catalog.map((i) => i.id),
  ]);
  const base = slugifyItemId(name);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

/**
 * Manual mid-story Inventory CRUD (`add` / `edit` / `remove`), serialized under
 * the per-playthrough async mutex. Never mutates historical `TurnSnapshot`s or
 * the shared `ITEMS` constant.
 */
export async function inventoryAction(
  dataDir: string,
  playthroughId: string,
  input: InventoryActionInput,
): Promise<MidStoryActionResult> {
  return mutatePlaythroughAsync(
    dataDir,
    playthroughId,
    (fresh): { state?: Playthrough; result: MidStoryActionResult } => {
      if (!fresh) {
        return {
          result: { ok: false, status: 404, error: "Playthrough not found" },
        };
      }

      if (input.action === "add") {
        const trimmedName = input.name.trim();
        if (!trimmedName) {
          return {
            result: {
              ok: false,
              status: 400,
              error: "Item name cannot be empty",
            },
          };
        }
        const quantity =
          input.quantity !== undefined ? Math.floor(input.quantity) : 1;
        if (!Number.isFinite(quantity) || quantity < 1) {
          return {
            result: {
              ok: false,
              status: 400,
              error: "Quantity must be at least 1",
            },
          };
        }

        // Legacy saves with `itemCatalog === undefined` inherit starter ITEMS;
        // explicit blank `[]` catalogs remain clean.
        if (fresh.itemCatalog === undefined) {
          fresh.itemCatalog = structuredClone(ITEMS);
        }

        const itemId = uniqueItemId(trimmedName, fresh.itemCatalog);
        const stackable = input.stackable ?? true;
        const itemDef: Item = {
          id: itemId,
          name: trimmedName,
          type: input.type?.trim() || "misc",
          description: input.description?.trim() ?? "",
          stackable,
        };

        fresh.itemCatalog.push(itemDef);
        fresh.inventory.push({
          itemId,
          quantity: stackable ? quantity : 1,
        });
        commitHeadSwipeState(fresh);
        fresh.updatedAt = new Date().toISOString();
        return { state: fresh, result: { ok: true, state: fresh } };
      }

      if (input.action === "edit") {
        const ref = fresh.inventory.find((r) => r.itemId === input.itemId);
        if (!ref) {
          return {
            result: { ok: false, status: 404, error: "Inventory item not found" },
          };
        }
        const existingCatalogDef = fresh.itemCatalog?.find(
          (i) => i.id === input.itemId,
        );
        const existingStarterDef = ITEMS.find((i) => i.id === input.itemId);
        const effectiveStackable =
          input.stackable ??
          existingCatalogDef?.stackable ??
          existingStarterDef?.stackable ??
          true;

        if (input.quantity !== undefined) {
          const nextQty = Math.floor(input.quantity);
          if (!Number.isFinite(nextQty) || nextQty < 1) {
            return {
              result: {
                ok: false,
                status: 400,
                error: "Quantity must be at least 1",
              },
            };
          }
          ref.quantity = effectiveStackable ? nextQty : 1;
        } else if (!effectiveStackable && ref.quantity > 1) {
          ref.quantity = 1;
        }

        const hasCatalogUpdate =
          input.name !== undefined ||
          input.type !== undefined ||
          input.description !== undefined ||
          input.stackable !== undefined;

        if (hasCatalogUpdate) {
          if (fresh.itemCatalog === undefined) {
            fresh.itemCatalog = structuredClone(ITEMS);
          }
          let def = fresh.itemCatalog.find((i) => i.id === input.itemId);
          if (!def) {
            def = existingStarterDef
              ? structuredClone(existingStarterDef)
              : {
                  id: input.itemId,
                  name: input.name?.trim() || input.itemId,
                  type: input.type?.trim() || "misc",
                  description: input.description?.trim() ?? "",
                  stackable: effectiveStackable,
                };
            fresh.itemCatalog.push(def);
          }

          if (input.name !== undefined) {
            const trimmedName = input.name.trim();
            if (!trimmedName) {
              return {
                result: {
                  ok: false,
                  status: 400,
                  error: "Item name cannot be empty",
                },
              };
            }
            def.name = trimmedName;
          }
          if (input.type !== undefined) {
            def.type = input.type.trim() || "misc";
          }
          if (input.description !== undefined) {
            def.description = input.description.trim();
          }
          if (input.stackable !== undefined) {
            def.stackable = input.stackable;
            if (!def.stackable && ref.quantity > 1) {
              ref.quantity = 1;
            }
          }
        }

        commitHeadSwipeState(fresh);
        fresh.updatedAt = new Date().toISOString();
        return { state: fresh, result: { ok: true, state: fresh } };
      }

      // action === "remove"
      const idx = fresh.inventory.findIndex((r) => r.itemId === input.itemId);
      if (idx === -1) {
        return {
          result: { ok: false, status: 404, error: "Inventory item not found" },
        };
      }
      fresh.inventory.splice(idx, 1);

      // Prune unreferenced non-starter custom catalog items so prompt `Allowed IDs` stays clean.
      if (
        fresh.itemCatalog &&
        !STARTER_ITEM_IDS.has(input.itemId) &&
        !fresh.inventory.some((r) => r.itemId === input.itemId)
      ) {
        fresh.itemCatalog = fresh.itemCatalog.filter(
          (i) => i.id !== input.itemId,
        );
      }

      commitHeadSwipeState(fresh);
      fresh.updatedAt = new Date().toISOString();
      return { state: fresh, result: { ok: true, state: fresh } };
    },
  );
}

/**
 * Instantiate an existing Character Library template into an active playthrough
 * mid-story under the per-playthrough async mutex. Rejects unconverted CCv2
 * cards (`400`) and duplicate `templateId`s (`409`), deduplicates display names
 * (`Name (2)`), clones the template into `characterTemplates`, and never mutates
 * historical `TurnSnapshot`s.
 */
export async function addCharacterFromLibraryAction(
  dataDir: string,
  playthroughId: string,
  input: { templateId: string; inScene?: boolean },
  options?: {
    charactersDir?: string;
    getTemplate?: (id: string) => CharacterTemplate | null;
  },
): Promise<MidStoryActionResult> {
  const lookupTemplate =
    options?.getTemplate ??
    ((id: string) => getCharacterTemplate(id, options?.charactersDir));
  const template = lookupTemplate(input.templateId);
  if (!template) {
    return { ok: false, status: 404, error: "Character template not found" };
  }
  if (template.format === "ccv2") {
    return {
      ok: false,
      status: 400,
      error:
        "CCv2 character cards must be converted to BobbinLoom format before adding to a story.",
    };
  }

  return mutatePlaythroughAsync(
    dataDir,
    playthroughId,
    (fresh): { state?: Playthrough; result: MidStoryActionResult } => {
      if (!fresh) {
        return {
          result: { ok: false, status: 404, error: "Playthrough not found" },
        };
      }

      if (fresh.characters.some((c) => c.templateId === template.id)) {
        return {
          result: {
            ok: false,
            status: 409,
            error: "This library character is already in the playthrough.",
          },
        };
      }

      const existingNames = new Set(
        fresh.characters.map((c) => c.name.trim().toLowerCase()),
      );
      let resolvedName = template.name.trim() || "Unnamed Character";
      if (existingNames.has(resolvedName.toLowerCase())) {
        let suffix = 2;
        while (existingNames.has(`${resolvedName} (${suffix})`.toLowerCase())) {
          suffix += 1;
        }
        resolvedName = `${resolvedName} (${suffix})`;
      }

      const instance = instantiateTemplate(
        template,
        fresh.id,
        fresh.branchId,
      );
      instance.name = resolvedName;

      fresh.characters.push(instance);
      if (!fresh.characterTemplates.some((t) => t.id === template.id)) {
        fresh.characterTemplates.push(structuredClone(template));
      }
      if (input.inScene !== false) {
        const active = new Set(fresh.activeCharacters ?? []);
        active.add(instance.id);
        fresh.activeCharacters = Array.from(active);
      }
      commitHeadSwipeState(fresh);
      fresh.updatedAt = new Date().toISOString();

      return { state: fresh, result: { ok: true, state: fresh } };
    },
  );
}
