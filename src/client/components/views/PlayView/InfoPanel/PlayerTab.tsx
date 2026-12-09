import { useState } from "react";
import type { InventoryRef, Item, Playthrough } from "../../../../../schemas";
import { ITEMS } from "../../../../../engine/demoData";
import {
  AvatarBadge,
  Badge,
  Button,
  Card,
  Icon,
  Separator,
  Stack,
  StatusMessage,
  Text,
  TextInput,
  type IconName,
} from "../../../base";
import { ConfirmModal } from "../../../common";
import {
  editPlayer,
  getPersonaAvatarUrl,
  inventoryAction,
  type EditPlayerPayload,
  type InventoryActionPayload,
} from "../../../../api";
import { playthroughStore } from "../../../../stores/playthroughStore";
import {
  InventoryItemModal,
  type EditableInventoryItem,
} from "./InventoryItemModal";
import { PlayerProfileModal } from "./PlayerProfileModal";

function getItemDef(
  ref: InventoryRef,
  catalog: Item[] | undefined,
): { name: string; type: string; description?: string; stackable: boolean } {
  const def =
    catalog?.find((i) => i.id === ref.itemId) ??
    ITEMS.find((i) => i.id === ref.itemId);
  return {
    name: def?.name ?? ref.itemId,
    type: def?.type ?? "misc",
    description: def?.description,
    stackable: def?.stackable ?? true,
  };
}

function getItemIconName(type: string): IconName {
  switch (type.toLowerCase()) {
    case "consumable":
      return "FlaskConical";
    case "equipment":
    case "weapon":
      return "Sword";
    case "armor":
      return "Shield";
    case "key":
    case "key item":
      return "Key";
    case "tool":
      return "Wrench";
    default:
      return "Package";
  }
}

export function PlayerTab({
  playthrough,
  isBusy = false,
  onPlaythroughChange,
}: {
  playthrough: Playthrough;
  isBusy?: boolean;
  onPlaythroughChange?: (updated: Playthrough) => void;
}) {
  const pc = playthrough.playerCharacter;
  const inventoryCount = playthrough.inventory.reduce(
    (sum, item) => sum + item.quantity,
    0,
  );

  const [editingProfile, setEditingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [inventoryModalState, setInventoryModalState] = useState<
    | { mode: "add" }
    | { mode: "edit"; item: EditableInventoryItem }
    | null
  >(null);
  const [inventoryModalError, setInventoryModalError] = useState<string | null>(
    null,
  );

  const [editingCondition, setEditingCondition] = useState<{
    index: number;
    value: string;
  } | null>(null);
  const [isAddingCondition, setIsAddingCondition] = useState(false);
  const [newConditionValue, setNewConditionValue] = useState("");

  const [editingFlag, setEditingFlag] = useState<{
    index: number;
    value: string;
  } | null>(null);
  const [isAddingFlag, setIsAddingFlag] = useState(false);
  const [newFlagValue, setNewFlagValue] = useState("");

  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const controlsDisabled = isBusy || actionLoading;

  async function runPlayerEdit(
    patch: EditPlayerPayload,
    onSuccess?: () => void,
    onError?: (msg: string) => void,
  ) {
    if (!onPlaythroughChange || controlsDisabled) return;
    setActionLoading(true);
    setActionError(null);
    try {
      const updated = await playthroughStore
        .getState()
        .runExternalAction(() => editPlayer(playthrough.id, patch));
      onPlaythroughChange(updated);
      onSuccess?.();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to update player state";
      if (onError) {
        onError(msg);
      } else {
        setActionError(msg);
      }
    } finally {
      setActionLoading(false);
    }
  }

  async function runInventoryAction(
    payload: InventoryActionPayload,
    onSuccess?: () => void,
    onError?: (msg: string) => void,
  ) {
    if (!onPlaythroughChange || controlsDisabled) return;
    setActionLoading(true);
    setActionError(null);
    try {
      const updated = await playthroughStore
        .getState()
        .runExternalAction(() => inventoryAction(playthrough.id, payload));
      onPlaythroughChange(updated);
      onSuccess?.();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to update inventory";
      if (onError) {
        onError(msg);
      } else {
        setActionError(msg);
      }
    } finally {
      setActionLoading(false);
    }
  }

  async function handleRemoveCondition(index: number) {
    const updatedConditions = pc.conditions.filter((_, i) => i !== index);
    await runPlayerEdit({ conditions: updatedConditions });
  }

  async function handleSaveEditCondition() {
    if (!editingCondition || !editingCondition.value.trim()) return;
    const updatedConditions = [...pc.conditions];
    updatedConditions[editingCondition.index] = editingCondition.value.trim();
    await runPlayerEdit({ conditions: updatedConditions }, () =>
      setEditingCondition(null),
    );
  }

  async function handleAddCondition() {
    if (!newConditionValue.trim()) return;
    const updatedConditions = [...pc.conditions, newConditionValue.trim()];
    await runPlayerEdit({ conditions: updatedConditions }, () => {
      setIsAddingCondition(false);
      setNewConditionValue("");
    });
  }

  async function handleRemoveFlag(index: number) {
    const currentFlags = pc.flags ?? [];
    const updatedFlags = currentFlags.filter((_, i) => i !== index);
    await runPlayerEdit({ flags: updatedFlags });
  }

  async function handleSaveEditFlag() {
    if (!editingFlag || !editingFlag.value.trim()) return;
    const currentFlags = [...(pc.flags ?? [])];
    currentFlags[editingFlag.index] = editingFlag.value.trim();
    await runPlayerEdit({ flags: currentFlags }, () => setEditingFlag(null));
  }

  async function handleAddFlag() {
    if (!newFlagValue.trim()) return;
    const currentFlags = pc.flags ?? [];
    const updatedFlags = [...currentFlags, newFlagValue.trim()];
    await runPlayerEdit({ flags: updatedFlags }, () => {
      setIsAddingFlag(false);
      setNewFlagValue("");
    });
  }

  const flags = pc.flags ?? [];

  const parseAttributeItems = (
    raw?: string,
  ): Array<{ key?: string; value: string }> => {
    if (!raw) return [];
    return raw
      .split(/\r?\n|\s+(?=-\s*[A-Za-z])/)
      .map((line) => line.replace(/^\s*[-•]\s*/, "").trim())
      .filter((line) => line.length > 0 && !/^\(\s*not established\s*\)$/i.test(line))
      .map((line) => {
        const match = line.match(/^([^:]+):\s*(.+)$/);
        return match
          ? { key: match[1].trim(), value: match[2].trim() }
          : { value: line };
      });
  };

  const bodyItems = parseAttributeItems(pc.bodyType);
  const appearanceItems = parseAttributeItems(pc.appearance);

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {actionError ? (
        <StatusMessage
          variant="banner"
          tone="err"
          onDismiss={() => setActionError(null)}
        >
          {actionError}
        </StatusMessage>
      ) : null}
      {/* Player Overview Card */}
      <Card
        as="article"
        variant="elevated"
        padding="md"
        layout="column"
        fullWidth
      >
        <Stack direction="row" align="start" gap="sm" fullWidth>
          <AvatarBadge
            src={getPersonaAvatarUrl(
              playthrough.personaId ?? "persona_default",
              "profile",
            )}
            name={pc.name}
            icon="User"
            size="md"
          />
          <Stack direction="column" align="start" gap="2xs" flex1>
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              fullWidth
            >
              <Text as="h3" variant="title" size="md" weight="semibold">
                {pc.name}
              </Text>
              {onPlaythroughChange ? (
                <Button
                  variant="ghost"
                  size="xs"
                  leftIcon="Pencil"
                  disabled={controlsDisabled}
                  onClick={() => {
                    setProfileError(null);
                    setEditingProfile(true);
                  }}
                  title="Edit Player Profile"
                >
                  Edit
                </Button>
              ) : null}
            </Stack>
            {pc.description ? (
              <Text variant="body" size="xs" tone="secondary" leading="snug">
                {pc.description}
              </Text>
            ) : null}
          </Stack>
        </Stack>

        {bodyItems.length > 0 || appearanceItems.length > 0 ? (
          <>
            <Separator spacing="none" />
            <Stack direction="column" align="stretch" gap="sm" fullWidth>
              {bodyItems.length > 0 ? (
                <Stack direction="column" align="stretch" gap="xs" fullWidth>
                  <Stack direction="row" align="center" gap="2xs">
                    <Icon name="Activity" size={13} />
                    <Text
                      as="h4"
                      variant="label"
                      size="xs"
                      weight="semibold"
                      tone="secondary"
                      uppercase
                    >
                      Body
                    </Text>
                  </Stack>
                  <Stack direction="row" align="center" gap="xs" wrap fullWidth>
                    {bodyItems.map((item, i) => (
                      <Badge key={i} variant="outline" size="sm">
                        {item.key ? (
                          <Text
                            as="span"
                            size="xs"
                            tone="muted"
                            weight="medium"
                          >
                            {item.key}:
                          </Text>
                        ) : null}
                        <Text as="span" size="xs" weight="medium">
                          {item.value}
                        </Text>
                      </Badge>
                    ))}
                  </Stack>
                </Stack>
              ) : null}
              {appearanceItems.length > 0 ? (
                <Stack direction="column" align="stretch" gap="xs" fullWidth>
                  <Stack direction="row" align="center" gap="2xs">
                    <Icon name="Eye" size={13} />
                    <Text
                      as="h4"
                      variant="label"
                      size="xs"
                      weight="semibold"
                      tone="secondary"
                      uppercase
                    >
                      Appearance
                    </Text>
                  </Stack>
                  <Stack direction="row" align="center" gap="xs" wrap fullWidth>
                    {appearanceItems.map((item, i) => (
                      <Badge key={i} variant="outline" size="sm">
                        {item.key ? (
                          <Text
                            as="span"
                            size="xs"
                            tone="muted"
                            weight="medium"
                          >
                            {item.key}:
                          </Text>
                        ) : null}
                        <Text as="span" size="xs" weight="medium">
                          {item.value}
                        </Text>
                      </Badge>
                    ))}
                  </Stack>
                </Stack>
              ) : null}
            </Stack>
          </>
        ) : null}

        {pc.clothing.length > 0 ? (
          <>
            <Separator spacing="none" />
            <Stack direction="column" align="stretch" gap="xs" fullWidth>
              <Stack direction="row" align="center" gap="2xs">
                <Icon name="Shirt" size={13} />
                <Text
                  as="h4"
                  variant="label"
                  size="xs"
                  weight="semibold"
                  tone="secondary"
                  uppercase
                >
                  Clothing
                </Text>
              </Stack>
              <Stack direction="row" align="center" gap="xs" wrap fullWidth>
                {pc.clothing.map((c, i) => (
                  <Badge key={i} variant="outline" size="sm">
                    <Text as="span" size="xs" tone="muted" weight="medium">
                      {c.slot}:
                    </Text>
                    <Text as="span" size="xs" weight="medium">
                      {c.name}
                    </Text>
                    {c.state ? (
                      <Text as="span" size="xs" tone="secondary" italic>
                        ({c.state})
                      </Text>
                    ) : null}
                  </Badge>
                ))}
              </Stack>
            </Stack>
          </>
        ) : null}
      </Card>

      {/* Player Conditions */}
      <Stack as="section" direction="column" align="stretch" gap="xs" fullWidth>
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Zap" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Conditions
            </Text>
            <Badge variant="neutral" size="xs" pill>
              {pc.conditions.length}
            </Badge>
          </Stack>
          {onPlaythroughChange ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setIsAddingCondition(true);
                setNewConditionValue("");
              }}
              disabled={actionLoading}
              leftIcon={<Icon name="Plus" size={12} />}
            >
              Add
            </Button>
          ) : null}
        </Stack>

        {pc.conditions.length > 0 ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {pc.conditions.map((c, i) => (
              <Card
                key={i}
                variant="panel"
                padding="xs"
                hoverable={Boolean(onPlaythroughChange)}
                fullWidth
                onClick={() =>
                  onPlaythroughChange &&
                  setEditingCondition({ index: i, value: c })
                }
                title={
                  onPlaythroughChange ? "Click to edit condition" : undefined
                }
              >
                <Stack
                  direction="row"
                  align="center"
                  justify="between"
                  gap="xs"
                  fullWidth
                >
                  <Stack direction="row" align="center" gap="xs" flex1>
                    <Text size="xs" weight="medium" truncate>
                      {c}
                    </Text>
                  </Stack>
                  {onPlaythroughChange ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      leftIcon="X"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveCondition(i);
                      }}
                      disabled={actionLoading}
                      title="Remove condition"
                      aria-label={`Remove condition ${c}`}
                    />
                  ) : null}
                </Stack>
              </Card>
            ))}
          </Stack>
        ) : (
          <StatusMessage variant="inline" tone="neutral" icon="ShieldCheck">
            No active conditions
          </StatusMessage>
        )}
      </Stack>

      {/* Player Flags */}
      <Stack as="section" direction="column" align="stretch" gap="xs" fullWidth>
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Bookmark" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Player Flags
            </Text>
            <Badge variant="neutral" size="xs" pill>
              {flags.length}
            </Badge>
          </Stack>
          {onPlaythroughChange ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setIsAddingFlag(true);
                setNewFlagValue("");
              }}
              disabled={actionLoading}
              leftIcon={<Icon name="Plus" size={12} />}
            >
              Add
            </Button>
          ) : null}
        </Stack>

        {flags.length > 0 ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {flags.map((f, i) => (
              <Card
                key={i}
                variant="panel"
                padding="xs"
                hoverable={Boolean(onPlaythroughChange)}
                fullWidth
                onClick={() =>
                  onPlaythroughChange && setEditingFlag({ index: i, value: f })
                }
                title={onPlaythroughChange ? "Click to edit flag" : undefined}
              >
                <Stack
                  direction="row"
                  align="center"
                  justify="between"
                  gap="xs"
                  fullWidth
                >
                  <Stack direction="row" align="center" gap="xs" flex1>
                    <Text size="xs" weight="medium" truncate>
                      {f}
                    </Text>
                  </Stack>
                  {onPlaythroughChange ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      leftIcon="X"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveFlag(i);
                      }}
                      disabled={actionLoading}
                      title="Remove flag"
                      aria-label={`Remove flag ${f}`}
                    />
                  ) : null}
                </Stack>
              </Card>
            ))}
          </Stack>
        ) : (
          <StatusMessage variant="inline" tone="neutral" icon="BookmarkCheck">
            No active player flags
          </StatusMessage>
        )}
      </Stack>

      {/* Inventory */}
      <Stack as="section" direction="column" align="stretch" gap="xs" fullWidth>
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs">
            <Icon name="Package" size={15} />
            <Text
              as="h3"
              variant="label"
              size="xs"
              weight="semibold"
              tone="secondary"
              uppercase
            >
              Inventory
            </Text>
          </Stack>
          <Stack direction="row" align="center" gap="xs">
            <Badge variant="neutral" size="xs" pill>
              {inventoryCount}
            </Badge>
            {onPlaythroughChange ? (
              <Button
                variant="ghost"
                size="xs"
                leftIcon="Plus"
                disabled={controlsDisabled}
                onClick={() => {
                  setInventoryModalError(null);
                  setInventoryModalState({ mode: "add" });
                }}
                title="Add inventory item"
              >
                Add
              </Button>
            ) : null}
          </Stack>
        </Stack>

        {playthrough.inventory.length > 0 ? (
          <Stack direction="column" align="stretch" gap="xs" fullWidth>
            {playthrough.inventory.map((item) => {
              const def = getItemDef(item, playthrough.itemCatalog);
              const iconName = getItemIconName(def.type);
              return (
                <Card
                  key={item.itemId}
                  variant="elevated"
                  padding="sm"
                  layout="column"
                  fullWidth
                >
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                    fullWidth
                  >
                    <Stack direction="row" align="center" gap="xs" flex1>
                      <AvatarBadge icon={iconName} size="xs" />
                      <Text as="strong" size="sm" weight="semibold" truncate>
                        {def.name}
                      </Text>
                    </Stack>
                    <Stack direction="row" align="center" gap="2xs">
                      <Badge variant="outline" size="xs">
                        {def.type}
                      </Badge>
                      {onPlaythroughChange && def.stackable ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          leftIcon="Minus"
                          disabled={controlsDisabled}
                          title={
                            item.quantity <= 1
                              ? `Remove ${def.name}`
                              : `Decrease ${def.name} quantity`
                          }
                          aria-label={
                            item.quantity <= 1
                              ? `Remove ${def.name}`
                              : `Decrease ${def.name} quantity`
                          }
                          onClick={() =>
                            void runInventoryAction(
                              item.quantity <= 1
                                ? { action: "remove", itemId: item.itemId }
                                : {
                                    action: "edit",
                                    itemId: item.itemId,
                                    quantity: item.quantity - 1,
                                  },
                            )
                          }
                        />
                      ) : null}
                      <Badge variant="accent" size="xs">
                        x{item.quantity}
                      </Badge>
                      {onPlaythroughChange && def.stackable ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          leftIcon="Plus"
                          disabled={controlsDisabled}
                          title={`Increase ${def.name} quantity`}
                          aria-label={`Increase ${def.name} quantity`}
                          onClick={() =>
                            void runInventoryAction({
                              action: "edit",
                              itemId: item.itemId,
                              quantity: item.quantity + 1,
                            })
                          }
                        />
                      ) : null}
                      {onPlaythroughChange ? (
                        <>
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            leftIcon="Pencil"
                            disabled={controlsDisabled}
                            title={`Edit ${def.name}`}
                            aria-label={`Edit ${def.name}`}
                            onClick={() => {
                              setInventoryModalError(null);
                              setInventoryModalState({
                                mode: "edit",
                                item: {
                                  itemId: item.itemId,
                                  name: def.name,
                                  type: def.type,
                                  description: def.description ?? "",
                                  stackable: def.stackable,
                                  quantity: item.quantity,
                                },
                              });
                            }}
                          />
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            leftIcon="Trash2"
                            disabled={controlsDisabled}
                            title={`Remove ${def.name}`}
                            aria-label={`Remove ${def.name}`}
                            onClick={() =>
                              void runInventoryAction({
                                action: "remove",
                                itemId: item.itemId,
                              })
                            }
                          />
                        </>
                      ) : null}
                    </Stack>
                  </Stack>
                  {def.description ? (
                    <Text
                      variant="body"
                      size="xs"
                      tone="secondary"
                      leading="snug"
                    >
                      {def.description}
                    </Text>
                  ) : null}
                </Card>
              );
            })}
          </Stack>
        ) : (
          <StatusMessage variant="inline" tone="neutral" icon="PackageOpen">
            Inventory is empty
          </StatusMessage>
        )}
      </Stack>

      {editingProfile ? (
        <PlayerProfileModal
          player={pc}
          saving={actionLoading}
          error={profileError}
          onSave={async (payload) => {
            setProfileError(null);
            await runPlayerEdit(
              payload,
              () => setEditingProfile(false),
              (msg) => setProfileError(msg),
            );
          }}
          onCancel={() => {
            setEditingProfile(false);
            setProfileError(null);
          }}
        />
      ) : null}

      {inventoryModalState ? (
        <InventoryItemModal
          item={
            inventoryModalState.mode === "edit"
              ? inventoryModalState.item
              : null
          }
          saving={actionLoading}
          error={inventoryModalError}
          onSave={async (values) => {
            setInventoryModalError(null);
            if (inventoryModalState.mode === "add") {
              await runInventoryAction(
                { action: "add", ...values },
                () => setInventoryModalState(null),
                (msg) => setInventoryModalError(msg),
              );
            } else {
              await runInventoryAction(
                {
                  action: "edit",
                  itemId: inventoryModalState.item.itemId,
                  ...values,
                },
                () => setInventoryModalState(null),
                (msg) => setInventoryModalError(msg),
              );
            }
          }}
          onCancel={() => {
            setInventoryModalState(null);
            setInventoryModalError(null);
          }}
        />
      ) : null}

      {/* Condition Modals */}
      {isAddingCondition ? (
        <ConfirmModal
          title="Add Player Condition"
          confirmLabel="Add Condition"
          confirmDisabled={!newConditionValue.trim()}
          isLoading={actionLoading}
          onConfirm={handleAddCondition}
          onCancel={() => setIsAddingCondition(false)}
          maxWidth={420}
        >
          <Stack direction="column" gap="sm" fullWidth>
            <TextInput
              label="Condition"
              placeholder="e.g. 🤕 Sprained Ankle, 😴 Exhausted"
              value={newConditionValue}
              onChange={(e) => setNewConditionValue(e.target.value)}
              disabled={actionLoading}
              autoFocus
            />
          </Stack>
        </ConfirmModal>
      ) : null}

      {editingCondition ? (
        <ConfirmModal
          title="Edit Player Condition"
          confirmLabel="Save Changes"
          confirmDisabled={!editingCondition.value.trim()}
          isLoading={actionLoading}
          onConfirm={handleSaveEditCondition}
          onCancel={() => setEditingCondition(null)}
          maxWidth={420}
        >
          <Stack direction="column" gap="sm" fullWidth>
            <TextInput
              label="Condition"
              value={editingCondition.value}
              onChange={(e) =>
                setEditingCondition({
                  ...editingCondition,
                  value: e.target.value,
                })
              }
              disabled={actionLoading}
              autoFocus
            />
          </Stack>
        </ConfirmModal>
      ) : null}

      {/* Flag Modals */}
      {isAddingFlag ? (
        <ConfirmModal
          title="Add Player Flag"
          confirmLabel="Add Flag"
          confirmDisabled={!newFlagValue.trim()}
          isLoading={actionLoading}
          onConfirm={handleAddFlag}
          onCancel={() => setIsAddingFlag(false)}
          maxWidth={420}
        >
          <Stack direction="column" gap="sm" fullWidth>
            <TextInput
              label="Player Flag"
              placeholder="e.g. 🗝️ Knows the Password"
              value={newFlagValue}
              onChange={(e) => setNewFlagValue(e.target.value)}
              disabled={actionLoading}
              autoFocus
            />
          </Stack>
        </ConfirmModal>
      ) : null}

      {editingFlag ? (
        <ConfirmModal
          title="Edit Player Flag"
          confirmLabel="Save Changes"
          confirmDisabled={!editingFlag.value.trim()}
          isLoading={actionLoading}
          onConfirm={handleSaveEditFlag}
          onCancel={() => setEditingFlag(null)}
          maxWidth={420}
        >
          <Stack direction="column" gap="sm" fullWidth>
            <TextInput
              label="Player Flag"
              value={editingFlag.value}
              onChange={(e) =>
                setEditingFlag({ ...editingFlag, value: e.target.value })
              }
              disabled={actionLoading}
              autoFocus
            />
          </Stack>
        </ConfirmModal>
      ) : null}
    </Stack>
  );
}
