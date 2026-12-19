import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { AiTaskKey } from "../../../schemas/settingsDefaults";
import {
  setEmbeddingTextProvider,
  setTaskProviderOverrides,
} from "../../api";
import { useProviderRegistry } from "../../hooks/useProviderRegistry";
import {
  Badge,
  Button,
  Card,
  FormSection,
  Icon,
  type IconName,
  Separator,
  SimpleSelect,
  type SimpleSelectOption,
  Stack,
  StatusMessage,
  Text,
  TextInput,
} from "../base";
import {
  AI_TASK_OVERRIDE_DESCRIPTORS,
  getTaskOverrideId,
} from "./providers/providerOverrideDescriptors";

type OverrideFieldRowProps = {
  icon: IconName;
  label: string;
  value: string;
  options: SimpleSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  badges?: ReactNode;
};

function OverrideFieldRow({
  icon,
  label,
  value,
  options,
  onChange,
  ariaLabel,
  badges,
}: OverrideFieldRowProps) {
  return (
    <Card variant="panel" padding="xs">
      <Stack direction="column" align="stretch" gap="2xs">
        <Stack direction="row" align="center" justify="between" gap="xs" wrap>
          <Stack direction="row" align="center" gap="xs">
            <Icon name={icon} size={14} className="text-accent-highlight" />
            <Text as="span" size="xs" weight="semibold" tone="primary">
              {label}
            </Text>
          </Stack>
          {badges && (
            <Stack direction="row" align="center" gap="2xs" wrap>
              {badges}
            </Stack>
          )}
        </Stack>
        <SimpleSelect
          size="sm"
          variant="filled"
          fullWidth
          value={value}
          onChange={onChange}
          options={options}
          aria-label={ariaLabel}
        />
      </Stack>
    </Card>
  );
}

export type ProviderOverridesPanelProps = {
  active?: boolean;
  /** Jumps directly to editing an image connection inside the Image Providers sub-tab. */
  onEditImageConnection?: (connectionId: string) => void;
};

export function ProviderOverridesPanel({
  active = true,
  onEditImageConnection,
}: ProviderOverridesPanelProps) {
  const {
    registry,
    error: registryError,
    setRegistry,
  } = useProviderRegistry(active);
  const [embeddingModelDraft, setEmbeddingModelDraft] = useState<string>("");
  const [savingEmbeddingModel, setSavingEmbeddingModel] = useState(false);
  const [status, setStatus] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!registry) return;
    setEmbeddingModelDraft(registry.embeddingModel ?? "");
  }, [registry?.embeddingModel]);

  useEffect(() => {
    if (registryError) {
      setStatus({ kind: "err", text: registryError });
    }
  }, [registryError]);

  const textConnections = useMemo(
    () => (registry?.connections ?? []).filter((c) => c.kind === "text"),
    [registry],
  );

  const imageConnections = useMemo(
    () => (registry?.connections ?? []).filter((c) => c.kind === "image"),
    [registry],
  );

  const activeText = useMemo(
    () => textConnections.find((c) => c.id === registry?.activeTextProviderId),
    [textConnections, registry?.activeTextProviderId],
  );

  const textOptions = useMemo(
    () => [
      {
        value: "",
        label: activeText
          ? `Follow active (${activeText.label})`
          : "Follow active text provider",
      },
      ...textConnections.map((c) => ({ value: c.id, label: c.label })),
    ],
    [textConnections, activeText],
  );

  const isTextOverrideMissing = (id: string) =>
    registry !== null && !!id && !textConnections.some((t) => t.id === id);

  const textOptionsFor = (selectedId: string) => {
    if (isTextOverrideMissing(selectedId)) {
      return [
        ...textOptions,
        { value: selectedId, label: `${selectedId} (not found)` },
      ];
    }
    return textOptions;
  };

  function renderOverrideStatusBadge(
    selectedId?: string | null,
    missing = false,
  ) {
    if (missing) {
      return (
        <Badge variant="warning" size="xs" leftIcon="AlertTriangle">
          Provider missing
        </Badge>
      );
    }
    if (selectedId) {
      return (
        <Badge variant="info" size="xs" leftIcon="Sliders">
          Custom override
        </Badge>
      );
    }
    return (
      <Badge variant="outline" size="xs">
        Following active
      </Badge>
    );
  }

  const embeddingProviderId = registry?.embeddingTextProviderId ?? "";

  function handleTaskOverrideChange(task: AiTaskKey, val: string) {
    setStatus(null);
    void setTaskProviderOverrides({ [task]: val || null })
      .then(setRegistry)
      .catch((err) =>
        setStatus({
          kind: "err",
          text: err instanceof Error ? err.message : String(err),
        }),
      );
  }

  const selectedEmbeddingConn = useMemo(
    () => textConnections.find((c) => c.id === embeddingProviderId) ?? null,
    [textConnections, embeddingProviderId],
  );

  const embeddingOptions = useMemo(() => {
    const base: SimpleSelectOption[] = [
      { value: "", label: "Disabled — Keyword Only" },
      ...textConnections.map((c) => ({ value: c.id, label: c.label })),
    ];
    if (isTextOverrideMissing(embeddingProviderId)) {
      base.push({
        value: embeddingProviderId,
        label: `${embeddingProviderId} (not found)`,
      });
    }
    return base;
  }, [textConnections, embeddingProviderId, registry]);

  const embeddingModelDirty =
    embeddingModelDraft.trim() !== (registry?.embeddingModel ?? "").trim();

  async function handleSaveEmbeddingModel() {
    if (!embeddingProviderId) return;
    setSavingEmbeddingModel(true);
    setStatus(null);
    try {
      const updated = await setEmbeddingTextProvider(
        embeddingProviderId,
        embeddingModelDraft.trim() || null,
      );
      setRegistry(updated);
      setEmbeddingModelDraft(updated.embeddingModel ?? "");
    } catch (err) {
      setStatus({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingEmbeddingModel(false);
    }
  }

  return (
    <Stack direction="column" align="stretch" gap="sm">
      {status && (
        <StatusMessage
          variant="banner"
          tone={status.kind}
          onDismiss={() => setStatus(null)}
        >
          {status.text}
        </StatusMessage>
      )}

      <Card variant="elevated" padding="md">
        <Stack direction="column" align="stretch" gap="sm">
          <FormSection
            icon="Sliders"
            title="Text Workflow Overrides"
            description="Assign dedicated text connections to specific tasks (e.g. a reasoning model for story setup, chapter compaction, or character creation while keeping a fast model active for chat turns)."
            action={
              activeText ? (
                <Badge variant="neutral" size="xs" leftIcon="Zap">
                  Active default: {activeText.label}
                </Badge>
              ) : undefined
            }
          >
            {textConnections.length === 0 ? (
              <Text as="p" size="sm" tone="secondary">
                No text providers configured yet. Add a text provider in the
                Text Providers tab first.
              </Text>
            ) : (
              <Stack direction="column" align="stretch" gap="xs">
                {AI_TASK_OVERRIDE_DESCRIPTORS.map((task) => {
                  const selectedId = getTaskOverrideId(registry, task.key);
                  return (
                    <OverrideFieldRow
                      key={task.key}
                      icon={task.icon}
                      label={task.label}
                      value={selectedId}
                      options={textOptionsFor(selectedId)}
                      ariaLabel={task.ariaLabel}
                      badges={renderOverrideStatusBadge(
                        selectedId,
                        isTextOverrideMissing(selectedId),
                      )}
                      onChange={(val) =>
                        handleTaskOverrideChange(task.key, val)
                      }
                    />
                  );
                })}

                <Card variant="panel" padding="xs">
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
                          name="Database"
                          size={14}
                          className="text-accent-highlight"
                        />
                        <Text
                          as="span"
                          size="xs"
                          weight="semibold"
                          tone="primary"
                        >
                          Memory Embeddings
                        </Text>
                      </Stack>
                      <Stack direction="row" align="center" gap="2xs" wrap>
                        {isTextOverrideMissing(embeddingProviderId) ? (
                          <Badge
                            variant="warning"
                            size="xs"
                            leftIcon="AlertTriangle"
                          >
                            Provider missing
                          </Badge>
                        ) : embeddingProviderId ? (
                          <Badge variant="info" size="xs" leftIcon="Sliders">
                            Semantic vectors
                          </Badge>
                        ) : (
                          <Badge variant="outline" size="xs">
                            Keyword only
                          </Badge>
                        )}
                      </Stack>
                    </Stack>
                    <SimpleSelect
                      size="sm"
                      variant="filled"
                      fullWidth
                      value={embeddingProviderId}
                      onChange={(val) => {
                        setStatus(null);
                        void setEmbeddingTextProvider(
                          val || null,
                          val ? embeddingModelDraft.trim() || null : null,
                        )
                          .then((updated) => {
                            setRegistry(updated);
                            setEmbeddingModelDraft(
                              updated.embeddingModel ?? "",
                            );
                          })
                          .catch((err) =>
                            setStatus({
                              kind: "err",
                              text:
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                            }),
                          );
                      }}
                      options={embeddingOptions}
                      aria-label="Memory Embeddings Provider"
                    />
                    <Text as="p" size="xs" tone="muted">
                      Defaults to Keyword Only so chat-only models are never
                      probed for /embeddings. Pick a connection (e.g. OpenAI,
                      Ollama, LM Studio) to enable semantic vector recall.
                    </Text>
                    {embeddingProviderId && (
                      <Stack direction="row" align="end" gap="xs" fullWidth>
                        <Stack flex1>
                          <TextInput
                            size="sm"
                            label="Embedding Model Override (optional)"
                            value={embeddingModelDraft}
                            onChange={(e) =>
                              setEmbeddingModelDraft(e.target.value)
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && embeddingModelDirty) {
                                e.preventDefault();
                                void handleSaveEmbeddingModel();
                              }
                            }}
                            placeholder={
                              selectedEmbeddingConn?.model
                                ? `Default: ${selectedEmbeddingConn.model} (e.g. text-embedding-3-small)`
                                : "e.g. text-embedding-3-small or nomic-embed-text"
                            }
                          />
                        </Stack>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={
                            savingEmbeddingModel || !embeddingModelDirty
                          }
                          onClick={() => void handleSaveEmbeddingModel()}
                        >
                          {savingEmbeddingModel ? "Saving…" : "Save"}
                        </Button>
                      </Stack>
                    )}
                  </Stack>
                </Card>
              </Stack>
            )}
          </FormSection>

          <Separator spacing="xs" />

          <FormSection
            icon="Wand2"
            title="Image Prompt Writers"
            description="Each image connection owns its Prompt Writer setting. Review effective prompt writers below or jump straight into editing a connection."
          >
            {imageConnections.length === 0 ? (
              <Text as="p" size="sm" tone="secondary">
                No image providers configured yet. Add an image provider in the
                Image Providers tab to configure its prompt writer.
              </Text>
            ) : (
              <Stack direction="column" align="stretch" gap="xs">
                {imageConnections.map((img) => {
                  const isActiveImg =
                    img.id === registry?.activeImageProviderId;
                  const explicitWriter = img.promptProviderId
                    ? textConnections.find((t) => t.id === img.promptProviderId)
                    : null;
                  const missingWriter =
                    !!img.promptProviderId && !explicitWriter;
                  const effectiveLabel = explicitWriter
                    ? explicitWriter.label
                    : activeText
                      ? `Following active (${activeText.label})`
                      : "Following active text provider";

                  return (
                    <Card key={img.id} variant="panel" padding="xs">
                      <Stack
                        direction="row"
                        align="center"
                        justify="between"
                        gap="xs"
                        wrap
                      >
                        <Stack direction="column" align="stretch" gap="2xs">
                          <Stack direction="row" align="center" gap="xs" wrap>
                            <Icon
                              name="Image"
                              size={14}
                              className="text-accent-highlight"
                            />
                            <Text
                              as="span"
                              size="xs"
                              weight="semibold"
                              tone="primary"
                            >
                              {img.label}
                            </Text>
                            {isActiveImg && (
                              <Badge
                                variant="accent"
                                size="xs"
                                leftIcon="Check"
                              >
                                Active
                              </Badge>
                            )}
                            {renderOverrideStatusBadge(
                              img.promptProviderId,
                              missingWriter,
                            )}
                          </Stack>
                          <Text as="span" size="xs" tone="secondary">
                            Prompt writer: {effectiveLabel}
                          </Text>
                        </Stack>

                        {onEditImageConnection && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            leftIcon="Pencil"
                            onClick={() => onEditImageConnection(img.id)}
                            aria-label={`Edit ${img.label}`}
                          >
                            Edit
                          </Button>
                        )}
                      </Stack>
                    </Card>
                  );
                })}
              </Stack>
            )}
          </FormSection>
        </Stack>
      </Card>
    </Stack>
  );
}
