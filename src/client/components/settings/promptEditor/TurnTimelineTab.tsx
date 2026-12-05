import { useMemo } from "react";
import {
  filterPromptEntries,
  moduleContentDiffers,
  type PromptEntryFilter,
} from "../../../../engine/promptEditorState";
import {
  isEngineMarker,
  isNonDeletableMarker,
} from "../../../../engine/promptTimeline";
import type {
  PromptConfig,
  PromptEntryRole,
  TextJsonMode,
} from "../../../../schemas";
import type { Preset, PresetModule } from "../../../api";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  DragHandle,
  FormGrid,
  FormSection,
  Header,
  Modal,
  SearchBar,
  SimpleSelect,
  Stack,
  SwitchRow,
  Text,
  TextArea,
  TextInput,
  TooltipIcon,
  type SimpleSelectOption,
} from "../../base";

export type EditModuleFormState = {
  name: string;
  description: string;
  content: string;
  role: PromptEntryRole;
  injectionPosition: 0 | 1;
  injectionDepth: number;
  injectionOrder: number;
};

export type TurnTimelineTabProps = {
  config: PromptConfig;
  activePreset: Preset | null;
  sortedModules: PresetModule[];
  presetModulesById: Map<string, PresetModule>;
  entryFilter: PromptEntryFilter;
  setEntryFilter: React.Dispatch<React.SetStateAction<PromptEntryFilter>>;
  activeTextJsonMode: TextJsonMode;
  draggingFromIndex: number | null;
  overIndex: number | null;
  setModuleRowRef: (index: number) => (el: HTMLElement | null) => void;
  onGripPointerDown: (
    e: React.PointerEvent,
    index: number,
    name: string,
  ) => void;
  onToggleModule: (moduleId: string) => void;
  onOpenEditModule: (mod: PresetModule) => void;
  onDeleteModule: (moduleId: string, name: string) => void;
  onAddNewModule: () => void;
  onPersistPatch: (patch: Partial<PromptConfig>) => void;
  editingModule: PresetModule | null;
  editModuleForm: EditModuleFormState;
  setEditModuleForm: React.Dispatch<React.SetStateAction<EditModuleFormState>>;
  onCloseEditModule: () => void;
  onSaveEditModule: () => void;
};

const ROLE_FILTER_OPTIONS: Array<
  SimpleSelectOption<PromptEntryFilter["role"]>
> = [
  { value: "all", label: "All roles" },
  { value: "system", label: "System" },
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
  { value: "marker", label: "Engine Markers" },
];

const POSITION_FILTER_OPTIONS: Array<
  SimpleSelectOption<PromptEntryFilter["position"]>
> = [
  { value: "all", label: "All positions" },
  { value: "relative", label: "Relative" },
  { value: "inChat", label: "In-Chat (@Depth)" },
];

const ENTRY_ROLE_OPTIONS: Array<SimpleSelectOption<PromptEntryRole>> = [
  { value: "system", label: "System" },
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
];

const INJECTION_POSITION_OPTIONS: Array<SimpleSelectOption<"0" | "1">> = [
  { value: "0", label: "Relative (timeline order)" },
  { value: "1", label: "In-Chat (@Depth)" },
];

export function TurnTimelineTab({
  config,
  activePreset,
  sortedModules,
  presetModulesById,
  entryFilter,
  setEntryFilter,
  activeTextJsonMode,
  draggingFromIndex,
  overIndex,
  setModuleRowRef,
  onGripPointerDown,
  onToggleModule,
  onOpenEditModule,
  onDeleteModule,
  onAddNewModule,
  onPersistPatch,
  editingModule,
  editModuleForm,
  setEditModuleForm,
  onCloseEditModule,
  onSaveEditModule,
}: TurnTimelineTabProps) {
  const isFiltered =
    entryFilter.query.trim().length > 0 ||
    entryFilter.enabledOnly ||
    entryFilter.role !== "all" ||
    entryFilter.position !== "all";

  const filteredModules = useMemo(
    () => filterPromptEntries(sortedModules, entryFilter),
    [sortedModules, entryFilter],
  );
  const sortedIndexById = useMemo(
    () => new Map(sortedModules.map((m, i) => [m.id, i])),
    [sortedModules],
  );

  const editingBaseModule = editingModule
    ? presetModulesById.get(editingModule.id)
    : undefined;
  const editingIsMarker = editingModule ? isEngineMarker(editingModule) : false;

  return (
    <>
      <Stack direction="column" align="stretch" gap="sm">
        <FormSection
          icon="Sliders"
          title="Turn Prompt Entries"
          tooltip="Unified marker-ordered timeline sent on every story turn when enabled. Drag the grip handle on any entry to reorder (clear filters first when filtering)."
        >
          <Stack direction="column" align="stretch" gap="xs">
            <Stack direction="row" align="center" gap="xs" wrap>
              <SearchBar
                size="sm"
                flex1
                value={entryFilter.query}
                onChange={(query) => setEntryFilter((f) => ({ ...f, query }))}
                placeholder="Search entries by name, id, or content…"
                aria-label="Filter prompt entries"
              />
              <SimpleSelect
                size="sm"
                variant="filled"
                value={entryFilter.role}
                onChange={(role) => setEntryFilter((f) => ({ ...f, role }))}
                options={ROLE_FILTER_OPTIONS}
                aria-label="Filter by role"
              />
              <SimpleSelect
                size="sm"
                variant="filled"
                value={entryFilter.position}
                onChange={(position) =>
                  setEntryFilter((f) => ({ ...f, position }))
                }
                options={POSITION_FILTER_OPTIONS}
                aria-label="Filter by position"
              />
              <Checkbox
                checked={entryFilter.enabledOnly}
                onChange={(e) =>
                  setEntryFilter((f) => ({
                    ...f,
                    enabledOnly: e.target.checked,
                  }))
                }
                label="Enabled only"
              />
            </Stack>

            {isFiltered && (
              <Stack direction="row" align="center" justify="between" gap="xs">
                <Text as="span" size="xs" tone="muted">
                  Showing {filteredModules.length} of {sortedModules.length}{" "}
                  entries — clear filters to drag-reorder.
                </Text>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    setEntryFilter({
                      query: "",
                      enabledOnly: false,
                      role: "all",
                      position: "all",
                    })
                  }
                >
                  Clear filters
                </Button>
              </Stack>
            )}

            {filteredModules.map((mod) => {
              const idx = sortedIndexById.get(mod.id) ?? 0;
              const isDragging = draggingFromIndex === idx;
              const isDropTarget =
                draggingFromIndex !== null && overIndex === idx;
              const hasDescription = mod.description.trim().length > 0;
              const baseMod = presetModulesById.get(mod.id);
              const isNewModule = !!activePreset && !baseMod;
              const isOrderModified =
                !!activePreset && !!baseMod && mod.order !== baseMod.order;
              const isContentModified =
                !!activePreset &&
                !!baseMod &&
                moduleContentDiffers(mod, baseMod);
              const isModuleDirty = isNewModule || isContentModified;
              const isMarker = isEngineMarker(mod);
              const nonDeletable = isNonDeletableMarker(mod.id);
              const entryRole = mod.role ?? "system";

              return (
                <Card
                  key={mod.id}
                  ref={!isFiltered ? setModuleRowRef(idx) : undefined}
                  variant="elevated"
                  padding="xs"
                  dirty={isModuleDirty}
                  dragging={isDragging}
                  dropTarget={isDropTarget}
                  data-module-row={idx}
                >
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                  >
                    <Stack direction="row" align="center" gap="xs" flex1 wrap>
                      <Badge
                        variant={isOrderModified ? "warning" : "neutral"}
                        size="xs"
                      >
                        {idx + 1}
                      </Badge>
                      <Checkbox
                        checked={mod.enabled}
                        onChange={() => onToggleModule(mod.id)}
                        label={
                          <Text
                            as="span"
                            size="sm"
                            weight="semibold"
                            tone={mod.enabled ? "primary" : "muted"}
                          >
                            {mod.name}
                          </Text>
                        }
                      />
                      {isMarker ? (
                        <Badge variant="info" size="xs">
                          Marker
                        </Badge>
                      ) : entryRole !== "system" ? (
                        <Badge variant="accent" size="xs">
                          {entryRole}
                        </Badge>
                      ) : null}
                      {!isMarker && mod.injectionPosition === 1 && (
                        <Badge variant="outline" size="xs">
                          @D{mod.injectionDepth ?? 4}
                        </Badge>
                      )}
                      {hasDescription && (
                        <TooltipIcon content={mod.description} />
                      )}
                      {isModuleDirty && (
                        <Badge variant="warning" size="xs">
                          {isNewModule ? "New" : "Modified"}
                        </Badge>
                      )}
                    </Stack>

                    <Stack direction="row" align="center" gap="2xs">
                      {!isFiltered && (
                        <DragHandle
                          onPointerDown={(e) =>
                            onGripPointerDown(e, idx, mod.name)
                          }
                        />
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        leftIcon="Pencil"
                        tooltip={`Edit ${mod.name}`}
                        aria-label={`Edit ${mod.name}`}
                        onClick={() => onOpenEditModule(mod)}
                      />
                      {!nonDeletable && (
                        <Button
                          variant="danger"
                          size="xs"
                          iconOnly
                          leftIcon="X"
                          tooltip={`Delete ${mod.name}`}
                          aria-label={`Delete ${mod.name}`}
                          onClick={() => onDeleteModule(mod.id, mod.name)}
                        />
                      )}
                    </Stack>
                  </Stack>
                </Card>
              );
            })}

            <Stack direction="row" align="center" justify="start">
              <Button
                variant="outline"
                size="sm"
                leftIcon="Plus"
                onClick={onAddNewModule}
              >
                Add Prompt Entry
              </Button>
            </Stack>
          </Stack>
        </FormSection>

        <FormSection
          icon="Sliders"
          title="SillyTavern Prompt Options"
          tooltip="Preset-level assembly options matching SillyTavern's Chat Completion preset behavior."
        >
          <Stack direction="column" align="stretch" gap="xs">
            <SwitchRow
              icon="Sliders"
              title="Squash consecutive system messages"
              tooltip="When enabled, adjacent system entries are merged with a newline into a single system message (matches SillyTavern's squash_system_messages)."
              description="Merge adjacent system entries into one system message."
              dirty={
                !!activePreset &&
                Boolean(config.squashSystemMessages ?? true) !==
                  Boolean(activePreset.squashSystemMessages ?? true)
              }
              checked={config.squashSystemMessages !== false}
              onChange={(e) =>
                onPersistPatch({ squashSystemMessages: e.target.checked })
              }
            />

            <Stack direction="column" align="stretch" gap="2xs">
              <TextArea
                label="Assistant Prefill"
                tooltip="Optional trailing assistant message sent at the very end of the prompt to steer the model's opening tokens. Automatically skipped with a warning whenever the active Text Provider uses JSON Mode."
                dirty={
                  !!activePreset &&
                  (config.assistantPrefill ?? "") !==
                    (activePreset.assistantPrefill ?? "")
                }
                rows={3}
                size="sm"
                value={config.assistantPrefill ?? ""}
                onChange={(e) =>
                  onPersistPatch({ assistantPrefill: e.target.value })
                }
                placeholder="Optional trailing assistant prefill…"
              />
              {(config.assistantPrefill ?? "").trim().length > 0 &&
                activeTextJsonMode !== "off" && (
                  <Stack direction="row" align="center" gap="xs">
                    <Badge variant="warning" size="xs" leftIcon="AlertCircle">
                      Skipped while active Text Provider uses JSON Mode (
                      {activeTextJsonMode})
                    </Badge>
                  </Stack>
                )}
            </Stack>
          </Stack>
        </FormSection>
      </Stack>

      <Modal
        open={!!editingModule}
        onClose={onCloseEditModule}
        size="md"
        ariaLabel="Edit Module"
      >
        <Header
          variant="modal"
          title={
            editingModule ? `Edit Entry: ${editingModule.name}` : "Edit Entry"
          }
          bordered
          actions={
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              leftIcon="X"
              tooltip="Close"
              onClick={onCloseEditModule}
              aria-label="Close Edit Module"
            />
          }
        />
        <Modal.Body>
          <Modal.Content>
            <Stack direction="column" align="stretch" gap="xs">
              <TextInput
                label="Name"
                size="sm"
                dirty={
                  !!editingBaseModule &&
                  editModuleForm.name !== editingBaseModule.name
                }
                value={editModuleForm.name}
                onChange={(e) =>
                  setEditModuleForm((f) => ({ ...f, name: e.target.value }))
                }
              />
              <TextArea
                label="Description"
                tooltip="Shown inside the info tooltip icon beside the entry's name in the Turn tab. Leave empty to hide the tooltip icon."
                size="sm"
                rows={2}
                dirty={
                  !!editingBaseModule &&
                  editModuleForm.description !== editingBaseModule.description
                }
                value={editModuleForm.description}
                onChange={(e) =>
                  setEditModuleForm((f) => ({
                    ...f,
                    description: e.target.value,
                  }))
                }
              />
              {!editingIsMarker && (
                <FormGrid cols={2} gap="xs">
                  <SimpleSelect
                    label="Role"
                    size="sm"
                    variant="filled"
                    fullWidth
                    dirty={
                      !!editingBaseModule &&
                      editModuleForm.role !==
                        (editingBaseModule.role ?? "system")
                    }
                    value={editModuleForm.role}
                    onChange={(role) =>
                      setEditModuleForm((f) => ({ ...f, role }))
                    }
                    options={ENTRY_ROLE_OPTIONS}
                    aria-label="Entry role"
                  />
                  <SimpleSelect
                    label="Position"
                    size="sm"
                    variant="filled"
                    fullWidth
                    dirty={
                      !!editingBaseModule &&
                      editModuleForm.injectionPosition !==
                        (editingBaseModule.injectionPosition ?? 0)
                    }
                    value={String(editModuleForm.injectionPosition) as "0" | "1"}
                    onChange={(val) =>
                      setEditModuleForm((f) => ({
                        ...f,
                        injectionPosition: val === "1" ? 1 : 0,
                      }))
                    }
                    options={INJECTION_POSITION_OPTIONS}
                    aria-label="Injection position"
                  />
                </FormGrid>
              )}
              {!editingIsMarker && editModuleForm.injectionPosition === 1 && (
                <FormGrid cols={2} gap="xs">
                  <TextInput
                    label="Injection Depth"
                    tooltip="0 places this entry after the player's current turn; 1 places it immediately before the player's current turn."
                    type="number"
                    min={0}
                    size="sm"
                    dirty={
                      !!editingBaseModule &&
                      editModuleForm.injectionDepth !==
                        (editingBaseModule.injectionDepth ?? 4)
                    }
                    value={String(editModuleForm.injectionDepth)}
                    onChange={(e) =>
                      setEditModuleForm((f) => ({
                        ...f,
                        injectionDepth: Math.max(
                          0,
                          Math.floor(Number(e.target.value) || 0),
                        ),
                      }))
                    }
                  />
                  <TextInput
                    label="Injection Order"
                    tooltip="Tie-break priority when multiple entries share the same depth (higher runs later, matching SillyTavern)."
                    type="number"
                    size="sm"
                    dirty={
                      !!editingBaseModule &&
                      editModuleForm.injectionOrder !==
                        (editingBaseModule.injectionOrder ?? 100)
                    }
                    value={String(editModuleForm.injectionOrder)}
                    onChange={(e) =>
                      setEditModuleForm((f) => ({
                        ...f,
                        injectionOrder: Math.floor(Number(e.target.value) || 0),
                      }))
                    }
                  />
                </FormGrid>
              )}
              <TextArea
                label="Content"
                tooltip={
                  editingIsMarker
                    ? "Engine Marker content is generated dynamically by BobbinLoom when building the prompt."
                    : "Sent to the model when enabled. Supports {{user}}, {{char}}, {{group}}, {{playthroughTags}}, {{description}}, {{persona}}, {{scenario}}, {{setvar::k::v}}, {{getvar::k}}, {{// comment}}, and {{trim}}."
                }
                helperText={
                  editingIsMarker
                    ? "Engine Marker — populated dynamically by BobbinLoom at prompt build time."
                    : undefined
                }
                size="sm"
                rows={editingIsMarker ? 3 : 10}
                readOnly={editingIsMarker}
                disabled={editingIsMarker}
                dirty={
                  !editingIsMarker &&
                  !!editingBaseModule &&
                  editModuleForm.content !== editingBaseModule.content
                }
                value={editModuleForm.content}
                onChange={(e) =>
                  setEditModuleForm((f) => ({ ...f, content: e.target.value }))
                }
              />
            </Stack>
          </Modal.Content>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            size="sm"
            onClick={onCloseEditModule}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon="Check"
            onClick={onSaveEditModule}
          >
            Save
          </Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
