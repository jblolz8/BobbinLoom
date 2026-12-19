import {
  type Dispatch,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { TextJsonMode } from "../../../../schemas";
import {
  DEFAULT_PROVIDER_TEST_PROMPT,
  getSourceParamSpec,
  isBuiltInCloudBaseUrl,
  isParamSupportedBySource,
  OPTIONAL_TEXT_SAMPLER_KEYS,
  type OptionalTextSamplerKey,
  resolveTextProviderSource,
  TEXT_PROVIDER_SOURCE_LIST,
  TEXT_PROVIDER_SOURCES,
  type TextProviderSource,
} from "../../../../schemas/textProviderSources";
import type {
  ConnectionTestResponseResult,
  ProviderConnection,
  ProviderConnectionPayload,
  ProviderModelCapabilities,
} from "../../../api";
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
  Text,
  TextInput,
} from "../../base";
import { ApiKeyField, type ApiKeyFieldProps } from "./ApiKeyField";
import {
  ConnectionEditorShell,
  type EditorStatusMessage,
} from "./ConnectionEditorShell";

const SOURCE_OPTIONS = TEXT_PROVIDER_SOURCE_LIST.map((src) => ({
  value: src.id,
  label: src.label,
  icon: <Icon name="Globe" size={12} />,
}));

export type TextConnectionEditorProps = {
  mode: "create" | "edit";
  editing: ProviderConnection | null;
  isActive: boolean;
  isFirstOfKind: boolean;
  overrideBadges?: ReactNode;
  hasOverrides?: boolean;
  form: ProviderConnectionPayload;
  setForm: Dispatch<SetStateAction<ProviderConnectionPayload>>;
  apiKey: ApiKeyFieldProps;
  models: string[];
  modelSpecs?: ProviderModelCapabilities;
  modelsStatus: EditorStatusMessage;
  fetchingModels: boolean;
  onFetchModels: () => void;
  connectionTestStatus?: EditorStatusMessage;
  onDismissConnectionTestStatus?: () => void;
  footerStatus?: EditorStatusMessage;
  onDismissFooterStatus?: () => void;
  testingConnection?: boolean;
  testingResponse?: boolean;
  testPrompt?: string;
  onTestPromptChange?: (nextPrompt: string) => void;
  onSaveTestPrompt?: (promptToSave: string) => void;
  testResponseResult?: ConnectionTestResponseResult | null;
  busy: boolean;
  dirty: boolean;
  onSubmit: (e: FormEvent) => void;
  onSaveAndActivate: () => void;
  onActivate: () => void;
  onTest: (e: MouseEvent) => void;
  onTestResponse?: (e: MouseEvent) => void;
  onCancel: () => void;
  onDelete: () => void;
};

export function TextConnectionEditor({
  mode,
  editing,
  isActive,
  isFirstOfKind,
  overrideBadges,
  hasOverrides = false,
  form,
  setForm,
  apiKey,
  models,
  modelSpecs = {},
  modelsStatus,
  fetchingModels,
  onFetchModels,
  connectionTestStatus = null,
  onDismissConnectionTestStatus,
  footerStatus = null,
  onDismissFooterStatus,
  testingConnection = false,
  testingResponse = false,
  testPrompt = DEFAULT_PROVIDER_TEST_PROMPT,
  onTestPromptChange,
  onSaveTestPrompt,
  testResponseResult = null,
  busy,
  dirty,
  onSubmit,
  onSaveAndActivate,
  onActivate,
  onTest,
  onTestResponse,
  onCancel,
  onDelete,
}: TextConnectionEditorProps) {
  const currentSource: TextProviderSource = resolveTextProviderSource(
    form.textSource,
    form.baseUrl,
  );
  const sourceSpec = TEXT_PROVIDER_SOURCES[currentSource];
  const tempSpec = getSourceParamSpec(currentSource, "temperature");

  const supportedOptionalSamplers = OPTIONAL_TEXT_SAMPLER_KEYS.filter((key) =>
    isParamSupportedBySource(currentSource, key),
  );

  const activeSamplers = supportedOptionalSamplers
    .filter((key) => form[key] != null)
    .map((key) => ({
      key,
      label: getSourceParamSpec(currentSource, key).label,
      value: form[key] as number,
    }));

  const selectedModelCaps = form.model ? modelSpecs[form.model] : undefined;
  const reportedContextLength = selectedModelCaps?.contextLength;
  const reportedMaxOutput = selectedModelCaps?.maxCompletionTokens;

  function handleSourceChange(nextSource: TextProviderSource) {
    const nextSpec = TEXT_PROVIDER_SOURCES[nextSource];
    setForm((prev) => {
      const next: ProviderConnectionPayload = {
        ...prev,
        textSource: nextSource,
      };
      if (isBuiltInCloudBaseUrl(prev.baseUrl)) {
        next.baseUrl = nextSpec.defaultBaseUrl;
      }
      const nextTempSpec = getSourceParamSpec(nextSource, "temperature");
      if (
        typeof next.temperature === "number" &&
        next.temperature > nextTempSpec.max
      ) {
        next.temperature = nextTempSpec.max;
      }
      return next;
    });
  }

  function handleSamplerChange(
    key: OptionalTextSamplerKey,
    nextVal: number | null | undefined,
  ) {
    setForm((prev) => ({
      ...prev,
      [key]: nextVal === undefined ? null : nextVal,
    }));
  }

  const showResetBaseUrl =
    Boolean(sourceSpec.defaultBaseUrl) &&
    form.baseUrl.trim().replace(/\/+$/, "") !==
      sourceSpec.defaultBaseUrl.replace(/\/+$/, "");

  const isPromptModified = testPrompt.trim() !== DEFAULT_PROVIDER_TEST_PROMPT;
  const anyBusy = busy || testingConnection || testingResponse;

  return (
    <ConnectionEditorShell
      kind="text"
      mode={mode}
      title={mode === "edit" ? (editing?.label ?? form.label) : form.label}
      isActive={isActive}
      isFirstOfKind={isFirstOfKind}
      overrideBadges={overrideBadges}
      hasOverrides={hasOverrides}
      dirty={dirty}
      busy={busy}
      testingConnection={testingConnection}
      testingResponse={testingResponse}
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
        <SimpleSelect<TextProviderSource>
          label="Chat Completion Source"
          tooltip={sourceSpec.description}
          size="sm"
          variant="filled"
          fullWidth
          value={currentSource}
          onChange={handleSourceChange}
          options={SOURCE_OPTIONS}
          aria-label="Chat Completion Source"
        />
      }
      nameControl={
        <TextInput
          label="Connection Name"
          tooltip="A friendly display name to identify this connection in your provider list."
          size="sm"
          value={form.label}
          onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
          placeholder={`e.g. ${sourceSpec.label}`}
        />
      }
      baseUrlControl={
        <TextInput
          label="Base URL"
          tooltip="The root OpenAI-compatible API endpoint (e.g. https://openrouter.ai/api/v1 or http://localhost:1234/v1)."
          size="sm"
          value={form.baseUrl}
          onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
          placeholder={sourceSpec.baseUrlPlaceholder}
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
                    baseUrl: sourceSpec.defaultBaseUrl,
                  }))
                }
                title={`Reset to default ${sourceSpec.label} URL (${sourceSpec.defaultBaseUrl})`}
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
              label="Model ID"
              tooltip="The model identifier sent in chat completion requests. Click Fetch models to query available models from the server."
              size="sm"
              value={form.model}
              onChange={(e) =>
                setForm((f) => ({ ...f, model: e.target.value }))
              }
              placeholder={sourceSpec.modelPlaceholder}
              leftIcon={<Icon name="Cpu" size={13} />}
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
                label={`Fetched Models (${models.length})`}
                size="sm"
                variant="filled"
                fullWidth
                value={models.includes(form.model) ? form.model : ""}
                onChange={(selectedModel) => {
                  if (selectedModel) {
                    setForm((f) => ({
                      ...f,
                      model: selectedModel,
                    }));
                  }
                }}
                placeholder={`Select fetched model (${models.length})…`}
                options={models.map((m) => {
                  const caps = modelSpecs[m];
                  const ctxLabel = caps?.contextLength
                    ? ` (${Math.round(caps.contextLength / 1024)}k ctx)`
                    : "";
                  return {
                    value: m,
                    label: `${m}${ctxLabel}`,
                    icon: <Icon name="Cpu" size={12} />,
                  };
                })}
                aria-label="Fetched models"
              />
            )}
          </FormGrid>
          {modelsStatus && (
            <StatusMessage variant="inline" tone={modelsStatus.kind}>
              {modelsStatus.text}
            </StatusMessage>
          )}
        </Stack>
      }
    >
      {/* Core Generation (always visible, roomy 2-up rows) */}
      <FormSection icon="Sliders" title="Core Generation">
        <Stack direction="column" align="stretch" gap="xs">
          <FormGrid cols={2} gap="sm">
            <Slider
              label={tempSpec.label}
              rangeHint={tempSpec.rangeHint}
              description={tempSpec.description}
              min={tempSpec.min}
              max={tempSpec.max}
              step={tempSpec.step}
              defaultPreview={tempSpec.defaultPreview}
              value={form.temperature}
              onChange={(val) =>
                setForm((f) => ({
                  ...f,
                  temperature:
                    val === null || val === undefined ? undefined : val,
                }))
              }
            />

            <SimpleSelect
              label="JSON Response Mode"
              tooltip="Controls whether requests include response_format: { type: 'json_object' }. Keep on Auto for standard APIs; switch to Off for local GGUF or reasoning models that reject json_object."
              size="sm"
              variant="filled"
              fullWidth
              value={form.jsonMode === "off" ? "off" : "auto"}
              onChange={(val) => {
                const nextMode: TextJsonMode | null =
                  val === "off" ? "off" : null;
                setForm((f) => ({ ...f, jsonMode: nextMode }));
              }}
              options={[
                {
                  value: "auto",
                  label: "Auto (json_object)",
                  icon: <Icon name="Braces" size={12} />,
                },
                {
                  value: "off",
                  label: "Off — Prompt-only (GGUF / Reasoning)",
                  icon: <Icon name="FileText" size={12} />,
                },
              ]}
              aria-label="JSON Response Mode"
            />
          </FormGrid>

          <FormGrid cols={2} gap="sm">
            <Slider
              label="Context Window"
              rangeHint="tokens"
              description="Total token budget for prompt assembly. Defaults to 32,768 tokens."
              min={2048}
              max={2000000}
              sliderMax={
                reportedContextLength
                  ? Math.max(65536, reportedContextLength)
                  : 131072
              }
              step={1024}
              defaultPreview={32768}
              integer
              value={form.contextWindow}
              onChange={(val) =>
                setForm((f) => ({
                  ...f,
                  contextWindow:
                    val === null || val === undefined ? undefined : val,
                }))
              }
              headerExtra={
                reportedContextLength ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        contextWindow: reportedContextLength,
                      }))
                    }
                    title="Click to apply the model's reported context window"
                  >
                    Model max context:{" "}
                    <strong>{reportedContextLength.toLocaleString()}</strong>
                  </Button>
                ) : undefined
              }
            />

            <Slider
              label="Max Response Tokens"
              rangeHint="tokens"
              description="Maximum tokens reserved for the assistant's completion on each turn. Defaults to 1,200 tokens."
              min={128}
              max={131072}
              sliderMax={
                reportedMaxOutput ? Math.max(4096, reportedMaxOutput) : 8192
              }
              step={64}
              defaultPreview={1200}
              integer
              value={form.maxTokens}
              onChange={(val) =>
                setForm((f) => ({
                  ...f,
                  maxTokens:
                    val === null || val === undefined ? undefined : val,
                }))
              }
              headerExtra={
                reportedMaxOutput ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      setForm((f) => ({ ...f, maxTokens: reportedMaxOutput }))
                    }
                    title="Click to apply the model's reported maximum completion tokens"
                  >
                    Model max output:{" "}
                    <strong>{reportedMaxOutput.toLocaleString()}</strong>
                  </Button>
                ) : undefined
              }
            />
          </FormGrid>
        </Stack>
      </FormSection>

      {/* Progressive Disclosure: Optional Sampling Parameters */}
      {supportedOptionalSamplers.length > 0 && (
        <Accordion
          icon="Sparkles"
          title={`Advanced Sampling (${sourceSpec.shortLabel})`}
          variant="panel"
          defaultOpen={false}
          badge={
            activeSamplers.length > 0 ? (
              <Badge variant="accent" size="xs" pill>
                {activeSamplers.length} custom
              </Badge>
            ) : undefined
          }
          summary={
            <Stack direction="row" align="center" gap="2xs" wrap>
              {activeSamplers.length > 0 ? (
                activeSamplers.map((item) => (
                  <Badge key={item.key} variant="neutral" size="xs">
                    {item.label} {item.value}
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
          <FormGrid cols={2} gap="xs">
            {supportedOptionalSamplers.map((paramKey) => {
              const spec = getSourceParamSpec(currentSource, paramKey);
              return (
                <Slider
                  key={paramKey}
                  label={spec.label}
                  rangeHint={spec.rangeHint}
                  description={spec.description}
                  min={spec.min}
                  max={spec.max}
                  sliderMax={spec.sliderMax}
                  step={spec.step}
                  defaultPreview={spec.defaultPreview}
                  integer={spec.integer}
                  clearable
                  clearedValue={null}
                  value={form[paramKey]}
                  onChange={(val) => handleSamplerChange(paramKey, val)}
                />
              );
            })}
          </FormGrid>
        </Accordion>
      )}

      {/* Dedicated Inline Live Response Test Card */}
      {onTestResponse && (
        <Card variant="panel" padding="sm">
          <Stack direction="column" align="stretch" gap="xs">
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
            >
              <Stack direction="row" align="center" gap="xs">
                <Icon
                  name="MessageSquare"
                  size={14}
                  className="text-accent-highlight"
                />
                <Text as="span" size="xs" weight="semibold" tone="primary">
                  Live Response Test
                </Text>
              </Stack>

              <Stack direction="row" align="center" gap="2xs">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={onTestResponse}
                  disabled={anyBusy}
                  isLoading={testingResponse}
                  leftIcon="Send"
                >
                  Test response
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  leftIcon="RotateCcw"
                  disabled={anyBusy || !isPromptModified}
                  onClick={() => {
                    onTestPromptChange?.(DEFAULT_PROVIDER_TEST_PROMPT);
                    onSaveTestPrompt?.(DEFAULT_PROVIDER_TEST_PROMPT);
                  }}
                  aria-label="Reset test prompt"
                  title="Reset test prompt to default"
                />
              </Stack>
            </Stack>

            <Accordion
              title="Custom test prompt"
              size="sm"
              variant="ghost"
              titleTone="subtle"
              defaultOpen={false}
              badge={
                <Badge variant="neutral" size="xs">
                  Global test prompt — shared across connections
                </Badge>
              }
            >
              <TextInput
                size="sm"
                fullWidth
                value={testPrompt}
                onChange={(e) => onTestPromptChange?.(e.target.value)}
                onBlur={() => onSaveTestPrompt?.(testPrompt)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    onSaveTestPrompt?.(testPrompt);
                  }
                }}
                placeholder={DEFAULT_PROVIDER_TEST_PROMPT}
                aria-label="Global test prompt"
                rightElement={
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    leftIcon="Send"
                    isLoading={testingResponse}
                    disabled={anyBusy}
                    onClick={onTestResponse}
                  >
                    Send
                  </Button>
                }
              />
            </Accordion>

            {(testingResponse || testResponseResult) && (
              <Card variant="elevated" padding="xs">
                {testingResponse ? (
                  <StatusMessage variant="inline" loading>
                    Waiting for model completion…
                  </StatusMessage>
                ) : (
                  testResponseResult && (
                    <Stack direction="column" align="stretch" gap="2xs">
                      <Stack direction="row" align="center" gap="2xs" wrap>
                        <Badge
                          variant={
                            testResponseResult.ok ? "success" : "danger"
                          }
                          size="xs"
                          leftIcon={
                            testResponseResult.ok
                              ? "CheckCircle2"
                              : "AlertCircle"
                          }
                        >
                          {testResponseResult.ok
                            ? "Reply"
                            : `Failed${testResponseResult.status ? ` (${testResponseResult.status})` : ""}`}
                        </Badge>
                        {typeof testResponseResult.latencyMs === "number" && (
                          <Badge variant="neutral" size="xs" leftIcon="Timer">
                            {testResponseResult.latencyMs}ms
                          </Badge>
                        )}
                        {testResponseResult.model && (
                          <Badge variant="outline" size="xs" leftIcon="Cpu">
                            {testResponseResult.model}
                          </Badge>
                        )}
                        {testResponseResult.usage &&
                          (testResponseResult.usage.promptTokens !==
                            undefined ||
                            testResponseResult.usage.completionTokens !==
                              undefined) && (
                            <Badge variant="neutral" size="xs" leftIcon="Hash">
                              {testResponseResult.usage.promptTokens ?? "?"} in
                              ·{" "}
                              {testResponseResult.usage.completionTokens ?? "?"}{" "}
                              out
                            </Badge>
                          )}
                      </Stack>
                      <Text
                        as="div"
                        size="xs"
                        leading="snug"
                        preWrap
                        tone={testResponseResult.ok ? "primary" : "danger"}
                      >
                        {testResponseResult.ok
                          ? testResponseResult.reply || "(Empty response)"
                          : testResponseResult.message || "Request failed."}
                      </Text>
                    </Stack>
                  )
                )}
              </Card>
            )}
          </Stack>
        </Card>
      )}
    </ConnectionEditorShell>
  );
}
