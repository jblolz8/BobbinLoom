import {
  DEFAULT_IMAGE_GENERATION_SETTINGS,
  IMAGE_HISTORY_MESSAGES_MAX,
  applyInstructionMode,
  instructionModeApplies,
} from "../../../../engine/imageDefaults";
import type {
  ImageGenerationSettings,
  ImageInstructionMode,
} from "../../../../schemas";
import {
  FormGrid,
  FormSection,
  SimpleSelect,
  Slider,
  Stack,
  SwitchRow,
  TextArea,
  TextInput,
  type SimpleSelectOption,
} from "../../base";

const INSTRUCTION_MODE_OPTIONS: Array<
  SimpleSelectOption<ImageInstructionMode>
> = [
  { value: "pov", label: "POV — the scene is seen through the player's eyes" },
  {
    value: "scene",
    label: "Scene — third-person frame, everyone in it is a character",
  },
];

export type ImageSettingsTabProps = {
  image: ImageGenerationSettings;
  baseImage: ImageGenerationSettings | null;
  onUpdateImage: (patch: Partial<ImageGenerationSettings>) => void;
};

export function ImageSettingsTab({
  image,
  baseImage,
  onUpdateImage,
}: ImageSettingsTabProps) {
  return (
    <Stack direction="column" align="stretch" gap="sm">
      <FormSection
        icon="Wand2"
        title="Prompt Writer Instruction"
        tooltip='The image prompt the text model writes for a message, before it is handed to the image provider. The model must answer with JSON only — {"prompt": "…", "negative": "…"} — with one line of comma-separated booru-style tags, and the positive prefix below is prepended to it. The negative prefix is joined onto the model&apos;s own negative tags. Keep style and quality keywords out of the instruction: the positive prefix is where art direction lives, so a preset can be restyled by editing one line.'
      >
        <Stack direction="column" align="stretch" gap="xs">
          <SimpleSelect
            label="Instruction Mode"
            tooltip={
              !instructionModeApplies(image.instruction)
                ? "This instruction carries neither the POV nor the Scene perspective rules, so the mode does not change it — it is your own custom text."
                : "Switching rewrites the instruction below: Scene makes the player a person in the frame (their own clothing and appearance, like any character), and POV makes the frame the player's own eyes, with no player tags at all. The cast block the writer receives follows the mode too."
            }
            dirty={
              !!baseImage && image.instructionMode !== baseImage.instructionMode
            }
            value={image.instructionMode}
            onChange={(mode) =>
              onUpdateImage({
                instructionMode: mode,
                instruction: applyInstructionMode(image.instruction, mode),
              })
            }
            options={INSTRUCTION_MODE_OPTIONS}
            size="sm"
            variant="filled"
            fullWidth
            aria-label="Instruction mode"
          />

          <TextArea
            label="Instruction"
            tooltip="How the text model should describe the current moment as one still image."
            dirty={!!baseImage && image.instruction !== baseImage.instruction}
            rows={12}
            size="sm"
            value={image.instruction}
            onChange={(e) => onUpdateImage({ instruction: e.target.value })}
            placeholder="How the model should describe the current moment as one still image…"
            characterCount={image.instruction.length}
          />
        </Stack>
      </FormSection>

      <FormSection icon="Palette" title="Prefixes & Limits">
        <Stack direction="column" align="stretch" gap="xs">
          <TextInput
            label="Positive Prefix"
            tooltip="Prefixed to every generated prompt — the one place art direction lives, so the instruction itself stays style-free."
            dirty={
              !!baseImage && image.positivePrefix !== baseImage.positivePrefix
            }
            value={image.positivePrefix}
            onChange={(e) => onUpdateImage({ positivePrefix: e.target.value })}
            placeholder="anime style"
            size="sm"
          />
          <TextInput
            label="Negative Prefix"
            tooltip="Appended after the shipped negative tags, not instead of them."
            dirty={
              !!baseImage && image.negativePrefix !== baseImage.negativePrefix
            }
            value={image.negativePrefix}
            onChange={(e) => onUpdateImage({ negativePrefix: e.target.value })}
            placeholder="lowres, bad anatomy, watermark, text…"
            size="sm"
          />

          <FormGrid cols={2} gap="xs">
            <Slider
              label="Character Limit"
              description="A soft cap on the composed prompt: the writer is told it and the composer cuts the tag line to it. 0 leaves the provider's own cap as the only limit."
              dirty={
                !!baseImage &&
                image.promptCharacterLimit !== baseImage.promptCharacterLimit
              }
              min={0}
              max={4000}
              step={50}
              value={image.promptCharacterLimit}
              defaultPreview={
                DEFAULT_IMAGE_GENERATION_SETTINGS.promptCharacterLimit
              }
              integer
              onChange={(val) =>
                onUpdateImage({
                  promptCharacterLimit: Math.max(0, Math.floor(val ?? 0)),
                })
              }
            />

            <Slider
              label="Previous Messages of History"
              description="How many messages behind the frame the writer sees as continuity. 0 turns the block off."
              dirty={
                !!baseImage &&
                image.historyMessages !== baseImage.historyMessages
              }
              min={0}
              max={IMAGE_HISTORY_MESSAGES_MAX}
              step={1}
              value={image.historyMessages}
              defaultPreview={DEFAULT_IMAGE_GENERATION_SETTINGS.historyMessages}
              integer
              onChange={(val) =>
                onUpdateImage({
                  historyMessages: Math.min(
                    IMAGE_HISTORY_MESSAGES_MAX,
                    Math.max(0, Math.floor(val ?? 0)),
                  ),
                })
              }
            />
          </FormGrid>
        </Stack>
      </FormSection>

      <FormSection
        icon="Sliders"
        title="Context Inclusion"
        tooltip="This block is applied to every playthrough. A generation reads the current values at call time; history and the shape reference are pulled from whichever playthrough is generating."
      >
        <Stack direction="column" align="stretch" gap="xs">
          <SwitchRow
            icon="Activity"
            title="Include current state"
            tooltip="Sends the player's visible conditions and current narrative state to the image prompt writer."
            description="The player's visible conditions and current narrative state."
            dirty={!!baseImage && image.includeState !== baseImage.includeState}
            checked={image.includeState}
            onChange={(e) => onUpdateImage({ includeState: e.target.checked })}
          />
          <SwitchRow
            icon="Users"
            title="Include present characters"
            tooltip="Sends who is in frame, along with their clothing, mood, and character sheet identity."
            description="Who is in frame, with their clothing, mood and sheet identity."
            dirty={!!baseImage && image.includeCast !== baseImage.includeCast}
            checked={image.includeCast}
            onChange={(e) => onUpdateImage({ includeCast: e.target.checked })}
          />
          <SwitchRow
            icon="History"
            title="Include previous image prompt response"
            tooltip="One earlier answer, for shape reference only — its scene, clothing and pose belong to that earlier moment. Off by default because an in-context example can anchor a tag model."
            description="One earlier answer, for shape reference only. Off by default."
            dirty={
              !!baseImage &&
              image.includePreviousAnswer !== baseImage.includePreviousAnswer
            }
            checked={image.includePreviousAnswer}
            onChange={(e) =>
              onUpdateImage({ includePreviousAnswer: e.target.checked })
            }
          />
        </Stack>
      </FormSection>
    </Stack>
  );
}
