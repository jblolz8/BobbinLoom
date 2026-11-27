import { useEffect, useRef, useState } from "react";
import type {
  CharacterFormat,
  CharacterFormatSection,
} from "../../../../schemas";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  DragHandle,
  FormSection,
  Stack,
  TextArea,
  TextInput,
} from "../../base";

function examplesToText(examples?: string[]): string {
  return (examples ?? []).join("\n");
}

function textToExamples(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

type CharacterFormatRowProps = {
  section: CharacterFormatSection;
  baselineSection?: CharacterFormatSection;
  hasBaseline: boolean;
  index: number;
  isDragging: boolean;
  isDropTarget: boolean;
  rowRef: (el: HTMLElement | null) => void;
  onGripPointerDown: (e: React.PointerEvent, index: number) => void;
  onChange: (index: number, patch: Partial<CharacterFormatSection>) => void;
  onRemove: (index: number) => void;
};

function CharacterFormatRow({
  section,
  baselineSection,
  hasBaseline,
  index,
  isDragging,
  isDropTarget,
  rowRef,
  onGripPointerDown,
  onChange,
  onRemove,
}: CharacterFormatRowProps) {
  const [draft, setDraft] = useState(() => examplesToText(section.examples));
  const lastCommittedExamplesRef = useRef<string>(
    JSON.stringify(section.examples ?? []),
  );

  useEffect(() => {
    const serialized = JSON.stringify(section.examples ?? []);
    if (serialized !== lastCommittedExamplesRef.current) {
      lastCommittedExamplesRef.current = serialized;
      setDraft(examplesToText(section.examples));
    }
  }, [section.examples]);

  const isNewSection = hasBaseline && !baselineSection;
  const nameDirty =
    hasBaseline && (!baselineSection || section.name !== baselineSection.name);
  const orderDirty =
    hasBaseline && !!baselineSection && section.order !== baselineSection.order;
  const inlineDirty =
    hasBaseline &&
    (!baselineSection || !!section.inline !== !!baselineSection.inline);
  const instructionDirty =
    hasBaseline &&
    (!baselineSection ||
      (section.instruction ?? "") !== (baselineSection.instruction ?? ""));
  const examplesDirty =
    hasBaseline &&
    (!baselineSection ||
      JSON.stringify(section.examples ?? []) !==
        JSON.stringify(baselineSection.examples ?? []));
  const bodyDirty =
    hasBaseline &&
    (!baselineSection ||
      (section.exampleBody ?? "") !== (baselineSection.exampleBody ?? ""));
  const sectionDirty =
    isNewSection ||
    nameDirty ||
    orderDirty ||
    inlineDirty ||
    instructionDirty ||
    examplesDirty ||
    bodyDirty;

  return (
    <Card
      ref={rowRef}
      variant="elevated"
      padding="sm"
      dirty={sectionDirty}
      dragging={isDragging}
      dropTarget={isDropTarget}
      data-section-row={index}
    >
      <Stack direction="column" align="stretch" gap="xs">
        <Stack direction="row" align="center" gap="xs" wrap>
          <Badge variant={orderDirty ? "warning" : "neutral"} size="xs">
            {index + 1}
          </Badge>
          <Stack direction="row" align="center" flex1>
            <TextInput
              size="sm"
              fullWidth
              dirty={nameDirty}
              value={section.name}
              onChange={(e) => onChange(index, { name: e.target.value })}
              placeholder="Section name, e.g. Occupation"
              aria-label={`Section ${index + 1} name`}
            />
          </Stack>
          {sectionDirty && (
            <Badge variant="warning" size="xs">
              {isNewSection ? "New" : "Modified"}
            </Badge>
          )}
          <Checkbox
            label="Inline"
            tooltip="Render as [Name]: value on one line instead of a multi-line section."
            dirty={inlineDirty}
            checked={!!section.inline}
            onChange={(e) => onChange(index, { inline: e.target.checked })}
          />
          <Stack direction="row" align="center" gap="2xs">
            <DragHandle onPointerDown={(e) => onGripPointerDown(e, index)} />
            <Button
              variant="danger"
              size="xs"
              iconOnly
              leftIcon="X"
              tooltip="Delete section"
              aria-label={`Delete section ${index + 1}`}
              onClick={() => onRemove(index)}
            />
          </Stack>
        </Stack>

        <TextArea
          label="Instruction"
          tooltip="Instruction for the model explaining what this section should contain."
          dirty={instructionDirty}
          size="sm"
          rows={2}
          value={section.instruction}
          onChange={(e) => onChange(index, { instruction: e.target.value })}
          placeholder="Instruction for the model: what this section should contain."
          aria-label={`Section ${index + 1} instruction`}
        />
        <TextArea
          label="Expected Content (One per line)"
          tooltip="Expected content — one line per bullet. Shown to the model as examples of what this section should contain."
          dirty={examplesDirty}
          size="sm"
          rows={3}
          value={draft}
          onChange={(e) => {
            const nextText = e.target.value;
            setDraft(nextText);
            const nextExamples = textToExamples(nextText);
            const serialized = JSON.stringify(nextExamples);
            if (serialized !== lastCommittedExamplesRef.current) {
              lastCommittedExamplesRef.current = serialized;
              onChange(index, { examples: nextExamples });
            }
          }}
          onBlur={() => setDraft(examplesToText(section.examples))}
          placeholder="Expected content — one line per bullet."
          aria-label={`Section ${index + 1} examples`}
        />
        <TextArea
          label="Sample Sheet Body"
          tooltip="How this section looks in a finished character sheet. Multi-line is supported; this is the shape the model imitates."
          dirty={bodyDirty}
          size="sm"
          rows={4}
          value={section.exampleBody ?? ""}
          onChange={(e) => onChange(index, { exampleBody: e.target.value })}
          placeholder="Sample sheet body — how this section looks in a finished sheet."
          aria-label={`Section ${index + 1} sample body`}
        />
      </Stack>
    </Card>
  );
}

export type CharacterFormatTabProps = {
  activePresetId: string;
  hasBaseline: boolean;
  format: CharacterFormat;
  baselineFormat: CharacterFormat | null;
  baselineSectionsByName: Map<string, CharacterFormatSection>;
  draggingFromIndex: number | null;
  overIndex: number | null;
  setSectionRowRef: (index: number) => (el: HTMLElement | null) => void;
  onGripPointerDown: (e: React.PointerEvent, index: number) => void;
  onChangeSection: (
    index: number,
    patch: Partial<CharacterFormatSection>,
  ) => void;
  onRemoveSection: (index: number) => void;
  onAddSection: () => void;
};

export function CharacterFormatTab({
  activePresetId,
  hasBaseline,
  format,
  baselineFormat,
  baselineSectionsByName,
  draggingFromIndex,
  overIndex,
  setSectionRowRef,
  onGripPointerDown,
  onChangeSection,
  onRemoveSection,
  onAddSection,
}: CharacterFormatTabProps) {
  return (
    <FormSection
      icon="FileText"
      title="Character Sheet Structure"
      tooltip="Sections define what generated or AI-updated character sheets must contain, in this order. Extra sections are always allowed in individual sheets — this list sets the defaults, guidance, and layout. Drag the grip handle on any section to reorder."
    >
      <Stack direction="column" align="stretch" gap="xs">
        {format.sections.map((s, idx) => {
          const baselineSec =
            baselineFormat?.sections[idx]?.name === s.name
              ? baselineFormat.sections[idx]
              : baselineSectionsByName.get(s.name);
          return (
            <CharacterFormatRow
              key={`${activePresetId}-${idx}`}
              section={s}
              baselineSection={baselineSec}
              hasBaseline={hasBaseline}
              index={idx}
              isDragging={draggingFromIndex === idx}
              isDropTarget={draggingFromIndex !== null && overIndex === idx}
              rowRef={setSectionRowRef(idx)}
              onGripPointerDown={onGripPointerDown}
              onChange={onChangeSection}
              onRemove={onRemoveSection}
            />
          );
        })}
        <Stack direction="row" align="center" justify="start">
          <Button
            variant="outline"
            size="sm"
            leftIcon="Plus"
            onClick={onAddSection}
          >
            Add Section
          </Button>
        </Stack>
      </Stack>
    </FormSection>
  );
}
