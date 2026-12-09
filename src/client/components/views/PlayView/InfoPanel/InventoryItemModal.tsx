import { useMemo, useState } from "react";
import {
  CheckboxRow,
  FormGrid,
  SimpleSelect,
  Stack,
  StatusMessage,
  TextArea,
  TextInput,
  type SimpleSelectOption,
} from "../../../base";
import { ConfirmModal } from "../../../common";

const BASE_ITEM_TYPE_OPTIONS: SimpleSelectOption[] = [
  { value: "misc", label: "Misc" },
  { value: "consumable", label: "Consumable" },
  { value: "equipment", label: "Equipment" },
  { value: "weapon", label: "Weapon" },
  { value: "armor", label: "Armor" },
  { value: "key", label: "Key Item" },
  { value: "tool", label: "Tool" },
];

export interface EditableInventoryItem {
  itemId: string;
  name: string;
  type: string;
  description: string;
  stackable: boolean;
  quantity: number;
}

export interface InventoryItemModalProps {
  /** `null` when adding a new item; populated when editing an existing item. */
  item: EditableInventoryItem | null;
  saving: boolean;
  error: string | null;
  onSave: (values: {
    name: string;
    type: string;
    description: string;
    stackable: boolean;
    quantity: number;
  }) => Promise<void>;
  onCancel: () => void;
}

export function InventoryItemModal({
  item,
  saving,
  error,
  onSave,
  onCancel,
}: InventoryItemModalProps) {
  const [name, setName] = useState(item?.name ?? "");
  const [type, setType] = useState(item?.type ?? "misc");
  const [description, setDescription] = useState(item?.description ?? "");
  const [stackable, setStackable] = useState(item?.stackable ?? true);
  const [quantityRaw, setQuantityRaw] = useState(String(item?.quantity ?? 1));

  const typeOptions = useMemo(() => {
    const normalized = type.trim();
    if (
      normalized &&
      !BASE_ITEM_TYPE_OPTIONS.some((o) => o.value === normalized)
    ) {
      return [
        ...BASE_ITEM_TYPE_OPTIONS,
        { value: normalized, label: normalized },
      ];
    }
    return BASE_ITEM_TYPE_OPTIONS;
  }, [type]);

  const parsedQty = Math.max(1, Math.floor(Number(quantityRaw) || 1));
  const trimmedName = name.trim();

  async function handleConfirm() {
    if (!trimmedName || saving) return;
    await onSave({
      name: trimmedName,
      type: type.trim() || "misc",
      description: description.trim(),
      stackable,
      quantity: stackable ? parsedQty : 1,
    });
  }

  return (
    <ConfirmModal
      title={item ? `Edit "${item.name}"` : "Add Inventory Item"}
      confirmLabel={saving ? "Saving…" : item ? "Save Item" : "Add Item"}
      confirmDisabled={!trimmedName || saving}
      isLoading={saving}
      onConfirm={() => void handleConfirm()}
      onCancel={onCancel}
      maxWidth={460}
    >
      <Stack direction="column" align="stretch" gap="sm" fullWidth>
        {error ? (
          <StatusMessage variant="banner" tone="err">
            {error}
          </StatusMessage>
        ) : null}

        <TextInput
          label="Item Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Brass Compass, Healing Potion"
          size="sm"
          autoFocus
        />

        <FormGrid cols={2} gap="sm">
          <SimpleSelect
            label="Type"
            value={type}
            onChange={setType}
            options={typeOptions}
            size="sm"
            fullWidth
            aria-label="Item Type"
          />
          <TextInput
            label="Quantity"
            type="number"
            min={1}
            value={stackable ? quantityRaw : "1"}
            disabled={!stackable}
            onChange={(e) => setQuantityRaw(e.target.value)}
            size="sm"
          />
        </FormGrid>

        <CheckboxRow
          icon="Layers"
          title="Stackable"
          checked={stackable}
          onChange={(e) => setStackable(e.target.checked)}
          description="Allow carrying multiple units of this item in one slot."
        />

        <TextArea
          label="Description"
          rows={3}
          autoGrow
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Short description or narrative significance (optional)"
          size="sm"
        />
      </Stack>
    </ConfirmModal>
  );
}
