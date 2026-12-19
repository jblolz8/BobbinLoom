import {
  type Dispatch,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ImageApiStyle, RegionDirection } from "../../../../schemas";
import {
  IMAGE_DIALECT_LIST,
  IMAGE_DIALECTS,
  isImageFeatureSupported,
  normalizeImageBaseUrl,
  resolveImageDialect,
} from "../../../../schemas/imageDialects";
import {
  fetchProviderImageStyles,
  type ModelCapabilities,
  type ProviderConnection,
  type ProviderConnectionPayload,
  type ProviderModelCapabilities,
} from "../../../api";
import {
  type ApiKeyIntent,
  apiKeyPayloadFromIntent,
} from "../../../utils/connectionDraft";
import {
  CUSTOM_STYLE_OPTION,
  imageStyleDisplay,
} from "../../../utils/imageStyleOptions";
import {
  Accordion,
  Badge,
  Button,
  Card,
  FormGrid,
  FormSection,
  Icon,
  SimpleSelect,
  Slider,
  Stack,
  StatusMessage,
  SwitchRow,
  Text,
  TextInput,
} from "../../base";
import { ApiKeyField, type ApiKeyFieldProps } from "./ApiKeyField";
import {
  ConnectionEditorShell,
  type EditorStatusMessage,
} from "./ConnectionEditorShell";

const API_STYLE_OPTIONS: Array<{ value: ImageApiStyle; label: string }> =
  IMAGE_DIALECT_LIST.map((dialect) => ({
    value: dialect.id,
    label: dialect.label,
  }));

const REGION_DIRECTION_OPTIONS: Array<{
  value: RegionDirection;
  label: string;
}> = [
  { value: "Horizontal", label: "Horizontal — left to right" },
  { value: "Vertical", label: "Vertical — top to bottom" },
];

function optionalNumber(raw: string): number | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function timeoutSecondsToMs(raw: string): number | undefined {
  const seconds = optionalNumber(raw);
  return seconds === undefined
    ? undefined
    : Math.max(1, Math.round(seconds)) * 1000;
}

type StyleListState = { styles: string[]; status: EditorStatusMessage };

const imageStyleCache = new Map<string, string[]>();

function readCachedStyles(cacheKey: string | null): string[] | null {
  if (!cacheKey) return null;
  const cached = imageStyleCache.get(cacheKey);
  return cached && cached.length ? cached : null;
}

function stylesLoadedStatus(styles: string[]): EditorStatusMessage {
  return {
    kind: "ok",
    text: `${styles.length} style${styles.length === 1 ? "" : "s"} loaded.`,
  };
}

const IMAGE_SIZE_OPTIONS = [
  "auto",
  "1024x1024",
  "1536x1024",
  "1024x1536",
  "1024x1792",
  "1792x1024",
];

const VARIANT_OPTIONS = ["1", "2", "3", "4"];

/** Read-only capability lines for provider-published `model_spec.constraints`. */
function capabilityLines(caps: ModelCapabilities | undefined): string[] {
  if (!caps) return [];
  const lines: string[] = [];

  if (caps.promptCharacterLimit !== undefined) {
    lines.push(`Prompt limit: ${caps.promptCharacterLimit} characters.`);
  }

  if (caps.steps) {
    const parts: string[] = [];
    if (caps.steps.default !== undefined)
      parts.push(`${caps.steps.default} default`);
    if (caps.steps.max !== undefined) parts.push(`up to ${caps.steps.max}`);
    if (parts.length) lines.push(`Steps: ${parts.join(", ")}.`);
  }

  const ratios = caps.aspectRatios?.length ? caps.aspectRatios.join(", ") : "";
  const defaultRatio = caps.defaultAspectRatio
    ? ` (default ${caps.defaultAspectRatio})`
    : "";
  const divisor = caps.widthHeightDivisor;
  if (divisor !== undefined && ratios) {
    lines.push(
      `Sizing: width/height in multiples of ${divisor}, or aspect_ratio from ${ratios}${defaultRatio}.`,
    );
  } else if (divisor !== undefined) {
    lines.push(
      `Sizing: this model takes width/height, in multiples of ${divisor}.`,
    );
  } else if (ratios) {
    lines.push(
      `Sizing: this model takes aspect_ratio, one of ${ratios}${defaultRatio} — it does not take width/height, so set Aspect Ratio above (Image Size is then not sent).`,
    );
  }

  if (caps.resolutions?.length) {
    lines.push(`Resolutions: ${caps.resolutions.join(", ")}.`);
  }

  return lines;
}

export type ImageConnectionEditorProps = {
  mode: "create" | "edit";
  editing: ProviderConnection | null;
  isActive: boolean;
  isFirstOfKind: boolean;
  overrideBadges?: ReactNode;
  hasOverrides?: boolean;
  form: ProviderConnectionPayload;
  setForm: Dispatch<SetStateAction<ProviderConnectionPayload>>;
  keyIntent: ApiKeyIntent;
  apiKey: ApiKeyFieldProps;
  models: string[];
  modelSpecs: ProviderModelCapabilities;
  dialectOptions?: {
    samplers?: string[];
    schedulers?: string[];
    forgeCouple?: boolean;
  };
  modelsStatus: EditorStatusMessage;
  fetchingModels: boolean;
  onFetchModels: () => void;
  connectionTestStatus?: EditorStatusMessage;
  onDismissConnectionTestStatus?: () => void;
  footerStatus?: EditorStatusMessage;
  onDismissFooterStatus?: () => void;
  testingConnection?: boolean;
  busy: boolean;
  dirty: boolean;
  onSubmit: (e: FormEvent) => void;
  onSaveAndActivate: () => void;
  onActivate: () => void;
  onTest: (e: MouseEvent) => void;
  onCancel: () => void;
  onDelete: () => void;
  textConnections: ProviderConnection[];
};

export function ImageConnectionEditor({
  mode,
  editing,
  isActive,
  isFirstOfKind,
  overrideBadges,
  hasOverrides = false,
  form,
  setForm,
  keyIntent,
  apiKey,
  models,
  modelSpecs,
  dialectOptions,
  modelsStatus,
  fetchingModels,
  onFetchModels,
  connectionTestStatus = null,
  onDismissConnectionTestStatus,
  footerStatus = null,
  onDismissFooterStatus,
  testingConnection = false,
  busy,
  dirty,
  onSubmit,
  onSaveAndActivate,
  onActivate,
  onTest,
  onCancel,
  onDelete,
  textConnections,
}: ImageConnectionEditorProps) {
  const apiStyle = resolveImageDialect(form.apiStyle);
  const dialectSpec = IMAGE_DIALECTS[apiStyle];

  const supportsAspectRatio = isImageFeatureSupported(apiStyle, "aspectRatio");
  const supportsVariants = isImageFeatureSupported(apiStyle, "variants");
  const supportsSeed = isImageFeatureSupported(apiStyle, "seed");
  const supportsStylePreset = isImageFeatureSupported(apiStyle, "stylePreset");
  const supportsHideWatermark = isImageFeatureSupported(
    apiStyle,
    "hideWatermark",
  );
  const supportsSafeMode = isImageFeatureSupported(apiStyle, "safeMode");
  const supportsStepsCfg = isImageFeatureSupported(apiStyle, "stepsCfg");
  const supportsSamplerScheduler = isImageFeatureSupported(
    apiStyle,
    "samplerScheduler",
  );
  const supportsTimeout = isImageFeatureSupported(apiStyle, "timeout");
  const supportsRegions = isImageFeatureSupported(apiStyle, "regions");

  const sizeOptions =
    form.size && !IMAGE_SIZE_OPTIONS.includes(form.size)
      ? [...IMAGE_SIZE_OPTIONS, form.size]
      : IMAGE_SIZE_OPTIONS;

  const promptWriterOptions = [
    { value: "", label: "Current active text provider" },
    ...textConnections.map((c) => ({ value: c.id, label: c.label })),
  ];
  const promptWriterId = form.promptProviderId ?? "";
  if (
    promptWriterId &&
    !textConnections.some((c) => c.id === promptWriterId)
  ) {
    promptWriterOptions.push({
      value: promptWriterId,
      label: `${promptWriterId} (not found)`,
    });
  }

  const forgeCoupleDetected = dialectOptions?.forgeCouple === true;
  const styleValue = form.stylePreset ?? "";

  function styleProbeTarget(): {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
  } | null {
    const keyOverride = apiKeyPayloadFromIntent(keyIntent);
    if (mode === "edit" && editing) {
      const savedStyle = resolveImageDialect(editing.apiStyle);
      const sameHost =
        normalizeImageBaseUrl(form.baseUrl, apiStyle) ===
        normalizeImageBaseUrl(editing.baseUrl, savedStyle);
      if (sameHost && keyIntent === "unchanged") {
        return { id: editing.id };
      }
    }
    const baseUrl = form.baseUrl.trim();
    const explicitKey = typeof keyOverride === "string" ? keyOverride : undefined;
    if (baseUrl) return { baseUrl, apiKey: explicitKey };
    return explicitKey ? { apiKey: explicitKey } : null;
  }

  function styleCacheKey(): string | null {
    const target = styleProbeTarget();
    const baseUrl = target?.baseUrl ?? editing?.baseUrl ?? "";
    const normalized = normalizeImageBaseUrl(baseUrl, apiStyle).toLowerCase();
    return normalized || null;
  }

  const [styleList, setStyleList] = useState<StyleListState>(() => {
    const cached = readCachedStyles(styleCacheKey());
    return cached
      ? { styles: cached, status: stylesLoadedStatus(cached) }
      : { styles: [], status: null };
  });
  const { styles, status: stylesStatus } = styleList;
  const [fetchingStyles, setFetchingStyles] = useState(false);
  const [customStyle, setCustomStyle] = useState(false);
  const styleSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      styleSeqRef.current += 1;
    };
  }, []);

  const styleDisplay = imageStyleDisplay({
    value: styleValue,
    styles,
    customRequested: customStyle,
  });

  async function loadStyles() {
    const target = styleProbeTarget();
    if (!target) {
      styleSeqRef.current += 1;
      setFetchingStyles(false);
      setStyleList({
        styles: [],
        status: {
          kind: "err",
          text: "Set a Base URL first (or save the connection).",
        },
      });
      return;
    }
    const seq = ++styleSeqRef.current;
    const cacheKey = styleCacheKey();
    setFetchingStyles(true);
    setStyleList((s) => ({ ...s, status: null }));
    try {
      const r = await fetchProviderImageStyles(target);
      if (styleSeqRef.current !== seq) return;
      if (r.ok && r.styles.length > 0 && cacheKey) {
        imageStyleCache.set(cacheKey, r.styles);
      }
      setStyleList({
        styles: r.styles,
        status: r.ok
          ? r.styles.length
            ? stylesLoadedStatus(r.styles)
            : {
                kind: "err",
                text: "Connected, but the provider listed no styles — use Custom… to type one.",
              }
          : {
              kind: "err",
              text: r.message
                ? `Failed (${r.status ?? ""}): ${r.message}`
                : "Failed to load styles.",
            },
      });
    } catch (err) {
      if (styleSeqRef.current !== seq) return;
      setStyleList({
        styles: [],
        status: {
          kind: "err",
          text: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      if (styleSeqRef.current === seq) {
        setFetchingStyles(false);
      }
    }
  }

  useEffect(() => {
    if (mode !== "edit" || !editing) return;
    if (!supportsStylePreset) return;
    const cached = readCachedStyles(styleCacheKey());
    if (cached) {
      styleSeqRef.current += 1;
      setFetchingStyles(false);
      setStyleList({ styles: cached, status: stylesLoadedStatus(cached) });
      return;
    }
    void loadStyles();
  }, [mode, editing?.id, supportsStylePreset]);

  function handleStyleChange(next: string) {
    if (next === CUSTOM_STYLE_OPTION) {
      setCustomStyle(true);
      return;
    }
    setCustomStyle(false);
    setForm((f) => ({ ...f, stylePreset: next }));
  }

  const capsLines = capabilityLines(
    form.model ? modelSpecs[form.model] : undefined,
  );

  // Build active summary chips for the collapsed Additional Options accordion
  const secondaryChips: string[] = [];
  if (supportsVariants && (form.variants ?? 1) > 1) {
    secondaryChips.push(`${form.variants} variants`);
  }
  if (supportsSeed && form.seed !== undefined && form.seed !== null) {
    secondaryChips.push(`Seed ${form.seed}`);
  }
  if (supportsSamplerScheduler) {
    if (form.sampler?.trim()) secondaryChips.push(form.sampler.trim());
    if (form.scheduler?.trim()) secondaryChips.push(form.scheduler.trim());
  }
  if (supportsTimeout && typeof form.timeoutMs === "number" && form.timeoutMs > 0) {
    secondaryChips.push(`${Math.round(form.timeoutMs / 1000)}s timeout`);
  }
  if (supportsHideWatermark && form.hideWatermark) {
    secondaryChips.push("Hide watermark");
  }
  if (supportsSafeMode && form.safeMode) {
    secondaryChips.push("Safe mode on");
  }

  const showResetBaseUrl =
    Boolean(dialectSpec.defaultBaseUrl) &&
    form.baseUrl.trim().replace(/\/+$/, "") !==
      dialectSpec.defaultBaseUrl.replace(/\/+$/, "");

  const regionDirection = form.regionDirection ?? "Horizontal";
  const regionsEnabled = form.regionsEnabled ?? true;

  return (
    <ConnectionEditorShell
      kind="image"
      mode={mode}
      title={mode === "edit" ? (editing?.label ?? form.label) : form.label}
      isActive={isActive}
      isFirstOfKind={isFirstOfKind}
      overrideBadges={overrideBadges}
      hasOverrides={hasOverrides}
      dirty={dirty}
      busy={busy}
      testingConnection={testingConnection}
      connectionTestStatus={connectionTestStatus}
      onDismissConnectionTestStatus={onDismissConnectionTestStatus}
      onTestConnection={onTest}
      footerStatus={footerStatus}
      onDismissFooterStatus={onDismissFooterStatus}
      onSubmit={onSubmit}
      onSaveAndActivate={onSaveAndActivate}
      onActivate={onActivate}
      onCancel={onCancel}
      onDelete={onDelete}
      sourceControl={
        <SimpleSelect<ImageApiStyle>
          label="API Style"
          tooltip={dialectSpec.tooltip}
          size="sm"
          variant="filled"
          fullWidth
          value={apiStyle}
          onChange={(style) => setForm((f) => ({ ...f, apiStyle: style }))}
          options={API_STYLE_OPTIONS}
          aria-label="Image API style"
        />
      }
      nameControl={
        <TextInput
          label="Connection Name"
          tooltip="A friendly display name to identify this image provider in your list."
          size="sm"
          value={form.label}
          onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
          placeholder={dialectSpec.namePlaceholder}
        />
      }
      baseUrlControl={
        <TextInput
          label="Base URL"
          tooltip={dialectSpec.baseUrlTooltip}
          size="sm"
          value={form.baseUrl}
          onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
          placeholder={dialectSpec.baseUrlPlaceholder}
          leftIcon={<Icon name="Globe" size={13} />}
          rightElement={
            showResetBaseUrl ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                leftIcon="RotateCcw"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    baseUrl: dialectSpec.defaultBaseUrl,
                  }))
                }
                title={`Reset to default ${dialectSpec.shortLabel} endpoint`}
              >
                Default
              </Button>
            ) : undefined
          }
        />
      }
      apiKeyControl={<ApiKeyField {...apiKey} />}
      modelControl={
        <Stack direction="column" align="stretch" gap="2xs">
          <FormGrid cols={models.length > 0 ? "2-asymmetric" : 1} gap="xs">
            <TextInput
              label={dialectSpec.modelLabel}
              tooltip={dialectSpec.modelTooltip}
              size="sm"
              value={form.model}
              onChange={(e) =>
                setForm((f) => ({ ...f, model: e.target.value }))
              }
              placeholder={dialectSpec.modelPlaceholder}
              leftIcon={<Icon name="Images" size={13} />}
              rightElement={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={onFetchModels}
                  disabled={
                    fetchingModels ||
                    testingConnection ||
                    busy ||
                    (mode !== "edit" && !form.baseUrl.trim())
                  }
                  isLoading={fetchingModels}
                  leftIcon="RefreshCw"
                  aria-label="Fetch models"
                >
                  Fetch models
                </Button>
              }
            />
            {models.length > 0 && (
              <SimpleSelect
                label={
                  apiStyle === "a1111"
                    ? `Fetched Checkpoints (${models.length})`
                    : `Fetched Models (${models.length})`
                }
                size="sm"
                variant="filled"
                fullWidth
                value={models.includes(form.model) ? form.model : ""}
                onChange={(selectedModel) => {
                  if (selectedModel) {
                    setForm((f) => ({ ...f, model: selectedModel }));
                  }
                }}
                placeholder="-- Select a fetched model --"
                options={models.map((m) => ({
                  value: m,
                  label: m,
                  icon: <Icon name="Images" size={12} />,
                }))}
                aria-label="Fetched models"
              />
            )}
          </FormGrid>
          {modelsStatus && (
            <StatusMessage variant="inline" tone={modelsStatus.kind}>
              {modelsStatus.text}
            </StatusMessage>
          )}
          {capsLines.length > 0 && (
            <Card variant="panel" padding="xs">
              <Stack direction="column" align="stretch" gap="2xs">
                <Text
                  as="span"
                  variant="label"
                  size="xs"
                  weight="semibold"
                  tone="primary"
                >
                  What “{form.model}” accepts
                </Text>
                {capsLines.map((line) => (
                  <Text key={line} as="p" size="2xs" tone="secondary">
                    {line}
                  </Text>
                ))}
                <Text as="p" size="2xs" tone="muted">
                  Read-only — from the provider's own model listing.
                </Text>
              </Stack>
            </Card>
          )}
        </Stack>
      }
    >
      {/* Core Canvas & Prompting (always visible, roomy 2-up rows) */}
      <FormSection icon="Aperture" title="Canvas & Prompting">
        <Stack direction="column" align="stretch" gap="xs">
          <FormGrid cols={2} gap="sm">
            <SimpleSelect
              label="Image Size"
              tooltip={
                apiStyle === "a1111"
                  ? 'Sent as width/height to the WebUI. "auto" sends no size at all, so the WebUI\'s own default applies.'
                  : 'Sent as width/height. "auto" lets the provider choose.'
              }
              size="sm"
              variant="filled"
              fullWidth
              value={form.size ?? "auto"}
              onChange={(size) => setForm((f) => ({ ...f, size }))}
              options={sizeOptions.map((s) => ({ value: s, label: s }))}
              aria-label="Image size"
            />

            <SimpleSelect
              label="Prompt Writer"
              tooltip='The text connection that writes the image prompt. "Current active text provider" follows whichever text connection is active, and falls back to it if the chosen one is deleted.'
              size="sm"
              variant="filled"
              fullWidth
              value={promptWriterId}
              onChange={(id) =>
                setForm((f) => ({
                  ...f,
                  promptProviderId: id === "" ? null : id,
                }))
              }
              options={promptWriterOptions}
              placeholder="Current active text provider"
              aria-label="Prompt writer"
            />
          </FormGrid>

          {(supportsStylePreset || supportsAspectRatio) && (
            <FormGrid
              cols={supportsStylePreset && supportsAspectRatio ? 2 : 1}
              gap="sm"
            >
              {supportsStylePreset && (
                <Stack direction="column" align="stretch" gap="2xs">
                  <SimpleSelect
                    label="Style Preset"
                    tooltip="Fetched from Venice's /image/styles endpoint (case-sensitive and title-cased). None sends no style_preset."
                    size="sm"
                    variant="filled"
                    fullWidth
                    value={styleDisplay.selectValue}
                    onChange={handleStyleChange}
                    options={styleDisplay.options}
                    placeholder="None (send no style)"
                    aria-label="Style preset"
                    rightElement={
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void loadStyles()}
                        disabled={
                          fetchingStyles ||
                          (mode !== "edit" && !form.baseUrl.trim())
                        }
                        isLoading={fetchingStyles}
                        leftIcon="RefreshCw"
                      >
                        Fetch styles
                      </Button>
                    }
                  />
                  {styleDisplay.showCustomInput && (
                    <TextInput
                      label="Custom style"
                      size="sm"
                      value={styleValue}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, stylePreset: e.target.value }))
                      }
                      placeholder="The exact value the provider expects"
                    />
                  )}
                  {fetchingStyles ? (
                    <StatusMessage variant="inline" loading>
                      Loading styles…
                    </StatusMessage>
                  ) : (
                    stylesStatus && (
                      <StatusMessage variant="inline" tone={stylesStatus.kind}>
                        {stylesStatus.text}
                      </StatusMessage>
                    )
                  )}
                  {styleDisplay.showWarning && (
                    <StatusMessage variant="banner" tone="warn">
                      Warning: “{styleValue}” is not one of the styles this
                      provider lists, so generating with it fails with a 400
                      (Invalid style requested)
                      {styleDisplay.suggestion
                        ? ` — did you mean “${styleDisplay.suggestion}”?`
                        : ""}
                      . Pick a listed value, or None — a blank value is not sent
                      at all.
                    </StatusMessage>
                  )}
                </Stack>
              )}

              {supportsAspectRatio && (
                <TextInput
                  label="Aspect Ratio"
                  tooltip="Used instead of Image Size for models that reject width/height (such as the Venice qwen-image family). Leave empty to send the Image Size."
                  size="sm"
                  value={form.aspectRatio ?? ""}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, aspectRatio: e.target.value }))
                  }
                  placeholder="e.g. 3:2"
                  leftIcon={<Icon name="Ratio" size={13} />}
                />
              )}
            </FormGrid>
          )}

          {supportsStepsCfg && (
            <FormGrid cols={2} gap="sm">
              <Slider
                label="Steps"
                description="1–150 sampling steps. Empty (Default) sends no steps so the WebUI's own default applies."
                min={1}
                max={150}
                step={1}
                value={form.steps ?? undefined}
                defaultPreview={25}
                integer
                clearable
                clearedValue={undefined}
                onChange={(val) =>
                  setForm((f) => ({ ...f, steps: val ?? undefined }))
                }
              />

              <Slider
                label="CFG scale"
                description="How strictly the prompt is followed (0–30). Empty (Default) sends no value."
                min={0}
                max={30}
                step={0.5}
                value={form.cfgScale ?? undefined}
                defaultPreview={7}
                clearable
                clearedValue={undefined}
                onChange={(val) =>
                  setForm((f) => ({ ...f, cfgScale: val ?? undefined }))
                }
              />
            </FormGrid>
          )}
        </Stack>
      </FormSection>

      {/* Progressive Disclosure: Additional Options (dialect-gated) */}
      <Accordion
        icon="SlidersHorizontal"
        title="Additional Options"
        variant="panel"
        defaultOpen={false}
        summary={
          <Stack direction="row" align="center" gap="2xs" wrap>
            {secondaryChips.length > 0 ? (
              secondaryChips.map((chip) => (
                <Badge key={chip} variant="neutral" size="xs">
                  {chip}
                </Badge>
              ))
            ) : (
              <Badge variant="outline" size="xs">
                Provider defaults
              </Badge>
            )}
          </Stack>
        }
      >
        <Stack direction="column" align="stretch" gap="xs">
          {(supportsVariants || supportsSeed) && (
            <FormGrid cols={supportsVariants && supportsSeed ? 2 : 1} gap="sm">
              {supportsVariants && (
                <SimpleSelect
                  label={
                    apiStyle === "a1111"
                      ? "Variants (batch size)"
                      : "Variants"
                  }
                  tooltip={
                    apiStyle === "a1111"
                      ? "Sent as batch_size: one request renders the whole batch, so 2 takes about twice as long."
                      : "Keep at 1 unless you want several results per request."
                  }
                  size="sm"
                  variant="filled"
                  fullWidth
                  value={String(form.variants ?? 1)}
                  onChange={(variants) =>
                    setForm((f) => ({ ...f, variants: Number(variants) }))
                  }
                  options={VARIANT_OPTIONS.map((v) => ({ value: v, label: v }))}
                  aria-label="Image variants"
                />
              )}

              {supportsSeed && (
                <TextInput
                  label="Seed"
                  tooltip={
                    apiStyle === "a1111"
                      ? "Leave empty for a random seed (sent as -1). 0 is a real seed here."
                      : "Leave empty for a random seed. Set a number to make re-rolls comparable."
                  }
                  size="sm"
                  type="number"
                  min={0}
                  step={1}
                  value={
                    form.seed === undefined || form.seed === null
                      ? ""
                      : String(form.seed)
                  }
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "");
                    setForm((f) => ({
                      ...f,
                      seed: digits === "" ? null : Number(digits),
                    }));
                  }}
                  placeholder="Random"
                  leftIcon={<Icon name="Dices" size={13} />}
                />
              )}
            </FormGrid>
          )}

          {supportsSamplerScheduler && (
            <FormGrid cols={2} gap="sm">
              {dialectOptions?.samplers?.length ? (
                <SimpleSelect
                  label="Sampler"
                  tooltip='Sent as sampler_name from the WebUI (/sdapi/v1/samplers). "WebUI default" sends nothing.'
                  size="sm"
                  variant="filled"
                  fullWidth
                  value={form.sampler ?? ""}
                  onChange={(sampler) => setForm((f) => ({ ...f, sampler }))}
                  options={[
                    { value: "", label: "WebUI default" },
                    ...dialectOptions.samplers.map((name) => ({
                      value: name,
                      label: name,
                    })),
                  ]}
                  aria-label="Sampler"
                />
              ) : (
                <TextInput
                  label="Sampler"
                  tooltip="Sent as sampler_name. Leave empty to send none so the WebUI's own default applies."
                  size="sm"
                  value={form.sampler ?? ""}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, sampler: e.target.value }))
                  }
                  placeholder="e.g. DPM++ 2M"
                  leftIcon={<Icon name="SlidersHorizontal" size={13} />}
                />
              )}

              {dialectOptions?.schedulers?.length ? (
                <SimpleSelect
                  label="Scheduler"
                  tooltip='Sent as scheduler from the WebUI (/sdapi/v1/schedulers). "WebUI default" sends nothing.'
                  size="sm"
                  variant="filled"
                  fullWidth
                  value={form.scheduler ?? ""}
                  onChange={(scheduler) =>
                    setForm((f) => ({ ...f, scheduler }))
                  }
                  options={[
                    { value: "", label: "WebUI default" },
                    ...dialectOptions.schedulers.map((name) => ({
                      value: name,
                      label: name,
                    })),
                  ]}
                  aria-label="Scheduler"
                />
              ) : (
                <TextInput
                  label="Scheduler"
                  tooltip="Sent as scheduler. Empty sends none so the WebUI's own default applies."
                  size="sm"
                  value={form.scheduler ?? ""}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, scheduler: e.target.value }))
                  }
                  placeholder="e.g. Karras"
                  leftIcon={<Icon name="Aperture" size={13} />}
                />
              )}
            </FormGrid>
          )}

          {supportsTimeout && (
            <TextInput
              label="Timeout (seconds)"
              tooltip="How long one image may take (stored in milliseconds). Empty uses the dialect default — 10 minutes (600s) for Automatic1111."
              size="sm"
              type="number"
              min={1}
              step={1}
              value={
                form.timeoutMs === undefined || form.timeoutMs === null
                  ? ""
                  : String(Math.round(form.timeoutMs / 1000))
              }
              onChange={(e) => {
                const ms = timeoutSecondsToMs(e.target.value);
                setForm((f) => ({
                  ...f,
                  timeoutMs: ms === undefined ? null : ms,
                }));
              }}
              placeholder="600"
              leftIcon={<Icon name="Timer" size={13} />}
            />
          )}

          {supportsHideWatermark && (
            <SwitchRow
              icon="EyeOff"
              title="Hide Watermark"
              tooltip="Venice-specific option (hide_watermark) to omit the Venice watermark from generated images."
              description="Request results without the Venice watermark."
              checked={form.hideWatermark ?? false}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  hideWatermark: e.target.checked,
                }))
              }
            />
          )}

          {supportsSafeMode && (
            <SwitchRow
              icon="Shield"
              title="Safe Mode"
              tooltip="Ask the provider to blur or filter adult content when supported."
              description="Ask the provider to blur adult content. Leave off."
              checked={form.safeMode ?? false}
              onChange={(e) =>
                setForm((f) => ({ ...f, safeMode: e.target.checked }))
              }
            />
          )}
        </Stack>
      </Accordion>

      {/* Progressive Disclosure: A1111 Character Regions (Forge Couple) — collapsed, calm neutral chip */}
      {supportsRegions && (
        <Accordion
          icon="LayoutGrid"
          title="Character Regions (Forge Couple)"
          tooltip="Optional WebUI extension detected via /sdapi/v1/script-info. Regions are never sent unless the extension is detected."
          variant="panel"
          defaultOpen={false}
          summary={
            <Stack direction="row" align="center" gap="2xs" wrap>
              {forgeCoupleDetected ? (
                regionsEnabled ? (
                  <Badge variant="success" size="xs" leftIcon="Check">
                    Active · {regionDirection}
                  </Badge>
                ) : (
                  <Badge variant="neutral" size="xs">
                    Forge Couple: Disabled
                  </Badge>
                )
              ) : (
                <Badge variant="neutral" size="xs">
                  Forge Couple: Not detected
                </Badge>
              )}
            </Stack>
          }
        >
          <Stack direction="column" align="stretch" gap="xs">
            <SimpleSelect<RegionDirection>
              label="Region direction"
              tooltip="How the canvas is divided between characters. Horizontal gives each one a column (left to right); Vertical gives each one a band (top to bottom)."
              size="sm"
              variant="filled"
              fullWidth
              value={regionDirection}
              onChange={(direction) =>
                setForm((f) => ({ ...f, regionDirection: direction }))
              }
              options={REGION_DIRECTION_OPTIONS}
              aria-label="Region direction"
            />

            <SwitchRow
              icon="Users"
              title="Regions"
              tooltip="A scene with one character has no regions at all, whatever this is set to."
              description="Give each character its own attention region when the scene has two or more characters."
              checked={regionsEnabled}
              onChange={(e) =>
                setForm((f) => ({ ...f, regionsEnabled: e.target.checked }))
              }
            />

            <StatusMessage
              variant="inline"
              tone={forgeCoupleDetected ? "ok" : "neutral"}
            >
              {forgeCoupleDetected
                ? "Forge Couple detected in this WebUI — multi-character scenes automatically receive per-character attention regions."
                : "Optional: install sd-forge-couple in your WebUI and restart it, then Fetch models or Test connection to enable multi-character regions."}
            </StatusMessage>
          </Stack>
        </Accordion>
      )}
    </ConnectionEditorShell>
  );
}
