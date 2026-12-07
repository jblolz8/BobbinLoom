import { useEffect, useMemo, useState } from "react";
import type { CustomCategoryConfig, TagTaxonomyConfig } from "../../../schemas";
import {
  BUILT_IN_CATEGORIES,
  cleanTag,
  deriveLightColor,
  discoverLibraryNamespaces,
  type TaxonomyScope,
} from "../../../engine/tagTaxonomy";
export type { TaxonomyScope };
import { PLAYTHROUGH_BUILT_IN_CATEGORIES } from "../../../engine/playthroughTagTaxonomy";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  ColorSwatchPair,
  ColorSwatchPicker,
  FormGrid,
  Header,
  Separator,
  SimpleSelect,
  Stack,
  StatusMessage,
  SwatchBadge,
  Tabs,
  TagChip,
  Text,
  TextInput,
  ThemePreviewSurface,
  type TabItem,
} from "../base";
import {
  getTagTaxonomy,
  listCharacters,
  listPlaythroughs,
  updateTagTaxonomy,
} from "../../api";

const PRESET_COLOR_SWATCHES = [
  "#f87171", // Red / Crimson
  "#fb923c", // Orange
  "#fbbf24", // Amber
  "#facc15", // Yellow
  "#4ade80", // Green
  "#2dd4bf", // Teal
  "#22d3ee", // Cyan
  "#38bdf8", // Light Blue
  "#60a5fa", // Blue
  "#818cf8", // Indigo
  "#c084fc", // Purple
  "#f472b6", // Pink
  "#e879f9", // Fuchsia
  "#94a3b8", // Slate
];

const PRESET_LIGHT_COLOR_SWATCHES = [
  "#dc2626", // Crimson
  "#ea580c", // Orange
  "#d97706", // Amber
  "#b45309", // Dark Gold
  "#16a34a", // Forest Green
  "#0d9488", // Deep Teal
  "#0891b2", // Cyan
  "#0284c7", // Sky Blue
  "#2563eb", // Royal Blue
  "#4f46e5", // Indigo
  "#7c3aed", // Purple
  "#db2777", // Pink
  "#c026d3", // Fuchsia
  "#475569", // Slate
];

const TAXONOMY_SCOPE_TABS: TabItem<TaxonomyScope>[] = [
  { id: "character", label: "Characters", icon: "Users" },
  { id: "playthrough", label: "Playthroughs", icon: "BookOpen" },
];

type PreviewThemeMode = "both" | "dark" | "light";

const PREVIEW_THEME_TABS: TabItem<PreviewThemeMode>[] = [
  { id: "both", label: "Side-by-Side" },
  { id: "dark", label: "Dark Theme" },
  { id: "light", label: "Light Theme" },
];

const CUSTOM_HEX_OPTION = "__custom_hex__";

export type TagTaxonomyPanelProps = {
  /** Which built-in taxonomy tab to focus initially ("character" or "playthrough"). */
  initialScope?: TaxonomyScope;
  /** Incrementing request nonce so repeat deep-links reset the kept-mounted panel scope. */
  scopeNonce?: number;
  /** Optional pre-supplied character tags; when omitted, fetched automatically on mount. */
  allLibraryTags?: string[];
  currentConfig?: TagTaxonomyConfig | null;
  onConfigUpdated?: (config: TagTaxonomyConfig) => void;
};

export function TagTaxonomyPanel({
  initialScope = "character",
  scopeNonce,
  allLibraryTags,
  currentConfig,
  onConfigUpdated,
}: TagTaxonomyPanelProps) {
  const [scope, setScope] = useState<TaxonomyScope>(initialScope);
  const [config, setConfig] = useState<TagTaxonomyConfig>(() => {
    return currentConfig ?? { customCategories: [], tagOverrides: {} };
  });

  const [fetchedCharacterTags, setFetchedCharacterTags] = useState<string[]>(
    [],
  );
  const [fetchedPlaythroughTags, setFetchedPlaythroughTags] = useState<
    string[]
  >([]);

  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{
    text: string;
    tone: "ok" | "err";
  } | null>(null);
  const [previewInput, setPreviewInput] = useState(
    initialScope === "playthrough" ? "theme:dark_fantasy" : "species:cat-girl",
  );
  const [previewTheme, setPreviewTheme] = useState<PreviewThemeMode>("both");

  // Form state for creating/editing a custom category
  const [newCatLabel, setNewCatLabel] = useState("");
  const [newCatPrefixes, setNewCatPrefixes] = useState("");
  const [newCatColor, setNewCatColor] = useState("#2dd4bf");
  const [newCatColorLight, setNewCatColorLight] = useState<string>("");
  const [useAutoLightColor, setUseAutoLightColor] = useState(true);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);

  // Form state for custom tag override
  const [overrideTag, setOverrideTag] = useState("");
  const [overrideSelectValue, setOverrideSelectValue] = useState("");
  const [overrideHex, setOverrideHex] = useState("#2dd4bf");

  useEffect(() => {
    setScope(initialScope);
    if (initialScope === "playthrough") {
      setPreviewInput((prev) =>
        prev === "species:cat-girl" || !prev.trim() ? "theme:dark_fantasy" : prev,
      );
    } else {
      setPreviewInput((prev) =>
        prev === "theme:dark_fantasy" || !prev.trim() ? "species:cat-girl" : prev,
      );
    }
  }, [initialScope, scopeNonce]);

  useEffect(() => {
    if (currentConfig) {
      setConfig(currentConfig);
    } else {
      void getTagTaxonomy()
        .then((res) => setConfig(res.tagTaxonomy))
        .catch(() => {});
    }
  }, [currentConfig]);

  // Self-fetch library tags so namespace discovery works when rendered inside SettingsModal.
  useEffect(() => {
    let cancelled = false;
    if (!allLibraryTags) {
      void listCharacters()
        .then((chars) => {
          if (cancelled) return;
          const tags: string[] = [];
          for (const c of chars) {
            for (const t of c.tags ?? []) {
              if (t) tags.push(t);
            }
          }
          setFetchedCharacterTags(tags);
        })
        .catch(() => {});
    }

    void listPlaythroughs({ page: 1, pageSize: 1 })
      .then((res) => {
        if (cancelled) return;
        const tags: string[] = [];
        for (const item of res.tagCounts ?? []) {
          for (let i = 0; i < Math.max(1, item.count); i++) {
            tags.push(item.tag);
          }
        }
        setFetchedPlaythroughTags(tags);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [allLibraryTags]);

  const activeBuiltIns =
    scope === "playthrough"
      ? PLAYTHROUGH_BUILT_IN_CATEGORIES
      : BUILT_IN_CATEGORIES;

  const activeScopeTags = useMemo(() => {
    if (scope === "playthrough") return fetchedPlaythroughTags;
    return allLibraryTags ?? fetchedCharacterTags;
  }, [scope, allLibraryTags, fetchedCharacterTags, fetchedPlaythroughTags]);

  const discoveredNamespaces = useMemo(() => {
    return discoverLibraryNamespaces(activeScopeTags);
  }, [activeScopeTags]);

  const unmappedNamespaces = useMemo(() => {
    const allKnownPrefixes = new Set<string>();
    for (const b of activeBuiltIns) {
      for (const p of b.prefixes) {
        allKnownPrefixes.add(p.toLowerCase().replace(/:.*$/, ""));
      }
    }
    for (const c of config.customCategories) {
      for (const p of c.prefixes) {
        allKnownPrefixes.add(p.toLowerCase().replace(/:.*$/, ""));
      }
    }
    return discoveredNamespaces.filter(
      (d) => !allKnownPrefixes.has(d.prefix.toLowerCase()),
    );
  }, [activeBuiltIns, discoveredNamespaces, config.customCategories]);

  const effectiveLightColor = useMemo(() => {
    return useAutoLightColor
      ? deriveLightColor(newCatColor)
      : newCatColorLight || deriveLightColor(newCatColor);
  }, [useAutoLightColor, newCatColor, newCatColorLight]);

  const overrideOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string; description?: string }> =
      [];
    for (const c of config.customCategories) {
      opts.push({
        value: c.id,
        label: `${c.label} (Custom)`,
        description: c.prefixes.map((p) => `${p}:`).join(", "),
      });
    }
    for (const b of activeBuiltIns) {
      opts.push({
        value: b.id,
        label: b.label,
        description:
          b.prefixes.length > 0
            ? b.prefixes.map((p) => (p.endsWith(":") ? p : `${p}:`)).join(", ")
            : "Built-in category",
      });
    }
    opts.push({
      value: CUSTOM_HEX_OPTION,
      label: "Custom Hex Color…",
      description: "Assign an arbitrary hex color directly",
    });
    return opts;
  }, [activeBuiltIns, config.customCategories]);

  const categoryLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of BUILT_IN_CATEGORIES) map.set(b.id, b.label);
    for (const b of PLAYTHROUGH_BUILT_IN_CATEGORIES) map.set(b.id, b.label);
    for (const c of config.customCategories) map.set(c.id, c.label);
    return map;
  }, [config.customCategories]);

  function handleScopeChange(nextScope: TaxonomyScope) {
    setScope(nextScope);
    setOverrideSelectValue("");
    if (
      nextScope === "playthrough" &&
      (previewInput === "species:cat-girl" || !previewInput.trim())
    ) {
      setPreviewInput("theme:dark_fantasy");
    } else if (
      nextScope === "character" &&
      (previewInput === "theme:dark_fantasy" || !previewInput.trim())
    ) {
      setPreviewInput("species:cat-girl");
    }
  }

  function handleAddOrUpdateCategory() {
    const label = newCatLabel.trim();
    if (!label) return;

    const prefixes = newCatPrefixes
      .split(/[,|\s]+/)
      .map((p) => p.trim().toLowerCase().replace(/:$/, ""))
      .filter(Boolean);

    if (prefixes.length === 0) {
      prefixes.push(label.toLowerCase().replace(/\s+/g, "_"));
    }

    const id = editingCatId ?? `custom_${Date.now()}`;
    const category: CustomCategoryConfig = {
      id,
      label,
      prefixes,
      color: newCatColor,
      colorLight: useAutoLightColor ? undefined : newCatColorLight || undefined,
    };

    setConfig((prev) => {
      const existingIdx = prev.customCategories.findIndex((c) => c.id === id);
      let updatedList: CustomCategoryConfig[];
      if (existingIdx >= 0) {
        updatedList = [...prev.customCategories];
        updatedList[existingIdx] = category;
      } else {
        updatedList = [...prev.customCategories, category];
      }
      return { ...prev, customCategories: updatedList };
    });

    setNewCatLabel("");
    setNewCatPrefixes("");
    setNewCatColor("#2dd4bf");
    setNewCatColorLight("");
    setUseAutoLightColor(true);
    setEditingCatId(null);
  }

  function handleEditCategory(cat: CustomCategoryConfig) {
    setEditingCatId(cat.id);
    setNewCatLabel(cat.label);
    setNewCatPrefixes(cat.prefixes.join(", "));
    setNewCatColor(cat.color);
    if (cat.colorLight) {
      setUseAutoLightColor(false);
      setNewCatColorLight(cat.colorLight);
    } else {
      setUseAutoLightColor(true);
      setNewCatColorLight(deriveLightColor(cat.color));
    }
  }

  function handleDeleteCategory(id: string) {
    setConfig((prev) => ({
      ...prev,
      customCategories: prev.customCategories.filter((c) => c.id !== id),
    }));
    if (editingCatId === id) {
      setEditingCatId(null);
      setNewCatLabel("");
      setNewCatPrefixes("");
      setNewCatColor("#2dd4bf");
      setNewCatColorLight("");
      setUseAutoLightColor(true);
    }
  }

  function handleQuickAddNamespace(prefix: string) {
    const label = prefix.charAt(0).toUpperCase() + prefix.slice(1);
    const color =
      PRESET_COLOR_SWATCHES[
        Math.floor(Math.random() * PRESET_COLOR_SWATCHES.length)
      ];
    setEditingCatId(null);
    setNewCatLabel(label);
    setNewCatPrefixes(prefix);
    setNewCatColor(color);
    setUseAutoLightColor(true);
    setNewCatColorLight(deriveLightColor(color));
  }

  const resolvedOverrideTarget =
    overrideSelectValue === CUSTOM_HEX_OPTION
      ? overrideHex.trim()
      : overrideSelectValue.trim();

  function handleAddTagOverride() {
    const tag = cleanTag(overrideTag);
    const target = resolvedOverrideTarget;
    if (!tag || !target) return;

    setConfig((prev) => ({
      ...prev,
      tagOverrides: {
        ...prev.tagOverrides,
        [tag]: target,
      },
    }));

    setOverrideTag("");
    setOverrideSelectValue("");
  }

  function handleRemoveTagOverride(tag: string) {
    setConfig((prev) => {
      const next = { ...prev.tagOverrides };
      delete next[tag];
      return { ...prev, tagOverrides: next };
    });
  }

  async function handleSave() {
    setSaving(true);
    setStatus(null);
    try {
      const res = await updateTagTaxonomy(config);
      onConfigUpdated?.(res.tagTaxonomy);
      setStatus({
        text: "Taxonomy configuration saved successfully!",
        tone: "ok",
      });
      setTimeout(() => {
        setStatus(null);
      }, 3000);
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : String(e),
        tone: "err",
      });
    } finally {
      setSaving(false);
    }
  }

  const sampleTags =
    scope === "playthrough"
      ? [
          previewInput || "theme:dark_fantasy",
          "setting:academy",
          "trope:slow_burn",
          "faction:solar",
          "sandbox",
        ]
      : [
          previewInput || "species:cat-girl",
          "nsfw",
          "rating:sfw",
          "copyright:cyberpunk",
          "adventurer",
        ];

  return (
    <Stack direction="column" align="stretch" gap="md">
      {/* Scope Switcher */}
      <Stack
        direction="row"
        align="center"
        justify="between"
        gap="sm"
        wrap
        fullWidth
      >
        <Tabs<TaxonomyScope>
          tabs={TAXONOMY_SCOPE_TABS}
          activeTab={scope}
          onChange={handleScopeChange}
          variant="segmented"
          size="sm"
          ariaLabel="Taxonomy library scope"
        />
        <Text size="xs" tone="muted">
          Custom categories &amp; overrides apply across both Character and
          Playthrough tags.
        </Text>
      </Stack>

      {/* Live Preview Card */}
      <Card variant="elevated" padding="sm">
        <Stack direction="column" align="stretch" gap="xs">
          <Stack
            direction="row"
            align="center"
            justify="between"
            gap="sm"
            wrap
          >
            <Text as="strong" size="xs" weight="semibold" tone="secondary">
              Live {scope === "playthrough" ? "Playthrough" : "Character"} Tag
              Preview:
            </Text>
            <Tabs<PreviewThemeMode>
              tabs={PREVIEW_THEME_TABS}
              activeTab={previewTheme}
              onChange={setPreviewTheme}
              variant="segmented"
              size="sm"
              ariaLabel="Preview theme mode"
            />
          </Stack>

          <FormGrid cols={previewTheme === "both" ? 2 : 1} gap="xs">
            {(previewTheme === "both" || previewTheme === "dark") && (
              <ThemePreviewSurface theme="dark" label="Dark Mode">
                <Stack direction="row" align="center" gap="xs" wrap>
                  {sampleTags.map((tag, idx) => (
                    <TagChip
                      key={`dark_${idx}_${tag}`}
                      tag={tag}
                      taxonomy={scope}
                      userConfig={config}
                      size="md"
                    />
                  ))}
                </Stack>
              </ThemePreviewSurface>
            )}

            {(previewTheme === "both" || previewTheme === "light") && (
              <ThemePreviewSurface theme="light" label="Light Mode">
                <Stack direction="row" align="center" gap="xs" wrap>
                  {sampleTags.map((tag, idx) => (
                    <TagChip
                      key={`light_${idx}_${tag}`}
                      tag={tag}
                      taxonomy={scope}
                      userConfig={config}
                      size="md"
                    />
                  ))}
                </Stack>
              </ThemePreviewSurface>
            )}
          </FormGrid>

          <TextInput
            size="sm"
            fullWidth
            placeholder={
              scope === "playthrough"
                ? "Type any story tag to test (e.g. theme:horror, faction:solar)…"
                : "Type any character tag to test (e.g. species:dragon, faction:solar)…"
            }
            value={previewInput}
            onChange={(e) => setPreviewInput(e.target.value)}
            aria-label="Test tag input"
          />
        </Stack>
      </Card>

      {/* Unmapped Namespaces Banner */}
      {unmappedNamespaces.length > 0 ? (
        <StatusMessage variant="banner" tone="neutral" icon="Sparkles">
          <Stack direction="column" align="start" gap="xs">
            <Text as="strong" size="xs" weight="semibold">
              Discovered {scope === "playthrough" ? "playthrough" : "character"}{" "}
              prefixes without a custom category:
            </Text>
            <Stack direction="row" align="center" gap="xs" wrap>
              {unmappedNamespaces.map((d) => (
                <Button
                  key={d.prefix}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => handleQuickAddNamespace(d.prefix)}
                  title={`Create a category for "${d.prefix}:" (${d.count} uses)`}
                >
                  + {d.prefix}: ({d.count})
                </Button>
              ))}
            </Stack>
          </Stack>
        </StatusMessage>
      ) : null}

      {/* Built-in Categories Reference */}
      <Card variant="elevated" padding="sm">
        <Stack direction="column" align="stretch" gap="sm">
          <Header
            variant="section"
            icon="Layers"
            title={
              scope === "playthrough"
                ? "Built-in Playthrough Categories"
                : "Built-in Character Categories"
            }
          />
          <FormGrid cols={3} gap="xs">
            {activeBuiltIns.map((cat) => (
              <Card
                key={cat.id}
                variant="panel"
                padding="xs"
                className="border-l-[3px] border-l-muted"
              >
                <Stack direction="column" align="stretch" gap="2xs">
                  <Stack direction="row" align="center" gap="xs">
                    <ColorSwatchPair
                      darkColor={cat.color}
                      lightColor={cat.colorLight}
                    />
                    <Text
                      as="strong"
                      size="xs"
                      weight="semibold"
                      tone="primary"
                    >
                      {cat.label}
                    </Text>
                  </Stack>

                  <Text as="p" variant="caption" tone="secondary">
                    {cat.description}
                  </Text>

                  <Stack direction="row" align="center" gap="2xs" wrap>
                    {cat.prefixes.map((p) => (
                      <SwatchBadge key={p} color={cat.color}>
                        {p.endsWith(":") ? p : `${p}:`}
                      </SwatchBadge>
                    ))}
                    {cat.id === "rating_nsfw" && (
                      <SwatchBadge color={cat.color}>
                        nsfw, explicit, lewd, 18+ (values)
                      </SwatchBadge>
                    )}
                    {cat.id === "rating_sfw" && (
                      <SwatchBadge color={cat.color}>
                        sfw, safe, general (values)
                      </SwatchBadge>
                    )}
                    {cat.prefixes.length === 0 ? (
                      <Badge variant="neutral" size="xs">
                        Standalone tags
                      </Badge>
                    ) : null}
                  </Stack>
                </Stack>
              </Card>
            ))}
          </FormGrid>
        </Stack>
      </Card>

      {/* User Custom Categories */}
      <Card variant="elevated" padding="sm">
        <Stack direction="column" align="stretch" gap="sm">
          <Header
            variant="section"
            icon="Sliders"
            title="Custom Categories & Namespaces"
          />

          {config.customCategories.length > 0 ? (
            <FormGrid cols={3} gap="xs">
              {config.customCategories.map((cat) => {
                const lightColor = cat.colorLight || deriveLightColor(cat.color);
                return (
                  <Card
                    key={cat.id}
                    variant="panel"
                    padding="xs"
                    className="border-l-[3px] border-l-accent-highlight"
                  >
                    <Stack direction="column" align="stretch" gap="xs">
                      <Stack
                        direction="row"
                        align="center"
                        justify="between"
                        gap="xs"
                      >
                        <Stack direction="row" align="center" gap="xs">
                          <ColorSwatchPair
                            darkColor={cat.color}
                            lightColor={lightColor}
                          />
                          <Text
                            as="strong"
                            size="xs"
                            weight="semibold"
                            tone="primary"
                          >
                            {cat.label}
                          </Text>
                        </Stack>
                        <Stack direction="row" align="center" gap="2xs">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            iconOnly
                            leftIcon="Pencil"
                            onClick={() => handleEditCategory(cat)}
                            title="Edit category"
                            aria-label={`Edit ${cat.label}`}
                          />
                          <Button
                            type="button"
                            variant="danger"
                            size="xs"
                            iconOnly
                            leftIcon="Trash2"
                            onClick={() => handleDeleteCategory(cat.id)}
                            title="Delete category"
                            aria-label={`Delete ${cat.label}`}
                          />
                        </Stack>
                      </Stack>

                      <Stack direction="row" align="center" gap="2xs" wrap>
                        {cat.prefixes.map((p) => (
                          <SwatchBadge key={p} color={cat.color}>
                            {p}:
                          </SwatchBadge>
                        ))}
                      </Stack>
                    </Stack>
                  </Card>
                );
              })}
            </FormGrid>
          ) : (
            <Text as="p" size="xs" tone="muted">
              No custom categories added yet. You can create custom prefixes
              (like <Text as="code" mono>clan:</Text>,{" "}
              <Text as="code" mono>world:</Text>,{" "}
              <Text as="code" mono>faction:</Text>) below.
            </Text>
          )}

          {/* Add / Edit Category Form */}
          <Card variant="panel" padding="sm">
            <Stack direction="column" align="stretch" gap="sm">
              <Text as="strong" size="xs" weight="semibold" tone="primary">
                {editingCatId
                  ? "Edit Custom Category"
                  : "Add New Custom Category"}
              </Text>

              <FormGrid cols={2} gap="sm">
                <TextInput
                  label="Category Label"
                  size="sm"
                  fullWidth
                  placeholder="e.g. Faction, World, Clan…"
                  value={newCatLabel}
                  onChange={(e) => setNewCatLabel(e.target.value)}
                />
                <TextInput
                  label="Prefixes (comma separated)"
                  size="sm"
                  fullWidth
                  placeholder="e.g. faction, clan, house"
                  value={newCatPrefixes}
                  onChange={(e) => setNewCatPrefixes(e.target.value)}
                />
              </FormGrid>

              <FormGrid cols={2} gap="sm">
                <Stack direction="column" align="stretch" gap="2xs">
                  <Text as="span" size="xs" weight="medium" tone="secondary">
                    Dark Theme Color
                  </Text>
                  <ColorSwatchPicker
                    value={newCatColor}
                    presets={PRESET_COLOR_SWATCHES.slice(0, 7)}
                    inputTitle="Dark theme base color"
                    presetAriaPrefix="Select dark color"
                    onChange={(hex) => {
                      setNewCatColor(hex);
                      if (useAutoLightColor) {
                        setNewCatColorLight(deriveLightColor(hex));
                      }
                    }}
                  />
                </Stack>

                <Stack direction="column" align="stretch" gap="2xs">
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                    wrap
                  >
                    <Text as="span" size="xs" weight="medium" tone="secondary">
                      Light Theme Color
                    </Text>
                    <Checkbox
                      label="Auto-contrast"
                      checked={useAutoLightColor}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setUseAutoLightColor(checked);
                        if (checked) {
                          setNewCatColorLight(deriveLightColor(newCatColor));
                        }
                      }}
                    />
                  </Stack>
                  <ColorSwatchPicker
                    value={effectiveLightColor}
                    presets={PRESET_LIGHT_COLOR_SWATCHES.slice(0, 7)}
                    inputTitle={
                      useAutoLightColor
                        ? "Auto-derived from dark color"
                        : "Custom light theme color"
                    }
                    presetAriaPrefix="Select light color"
                    onChange={(hex) => {
                      setUseAutoLightColor(false);
                      setNewCatColorLight(hex);
                    }}
                  />
                </Stack>
              </FormGrid>

              <Stack direction="row" align="center" justify="end" gap="xs" wrap>
                {editingCatId ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEditingCatId(null);
                      setNewCatLabel("");
                      setNewCatPrefixes("");
                      setNewCatColor("#2dd4bf");
                      setNewCatColorLight("");
                      setUseAutoLightColor(true);
                    }}
                  >
                    Cancel Edit
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  leftIcon="Plus"
                  onClick={handleAddOrUpdateCategory}
                  disabled={!newCatLabel.trim()}
                >
                  {editingCatId ? "Update Category" : "Add Category"}
                </Button>
              </Stack>
            </Stack>
          </Card>
        </Stack>
      </Card>

      {/* Specific Tag Overrides */}
      <Card variant="elevated" padding="sm">
        <Stack direction="column" align="stretch" gap="sm">
          <Header
            variant="section"
            icon="Bookmark"
            title="Specific Tag Overrides"
            subtitle="Map individual standalone tags directly to a specific category or Hex color."
          />

          {Object.keys(config.tagOverrides).length > 0 ? (
            <Stack direction="row" align="center" gap="xs" wrap>
              {Object.entries(config.tagOverrides).map(([tag, target]) => (
                <Card key={tag} variant="panel" padding="xs">
                  <Stack direction="row" align="center" gap="2xs">
                    <Text as="strong" size="xs" weight="semibold" tone="accent">
                      {tag}
                    </Text>
                    <Text as="span" size="xs" tone="muted">
                      →
                    </Text>
                    {target.startsWith("#") ? (
                      <SwatchBadge color={target}>{target}</SwatchBadge>
                    ) : (
                      <Text as="span" size="xs" tone="primary">
                        {categoryLabelById.get(target) ?? target}
                      </Text>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      leftIcon="X"
                      onClick={() => handleRemoveTagOverride(tag)}
                      title="Remove override"
                      aria-label={`Remove override for ${tag}`}
                    />
                  </Stack>
                </Card>
              ))}
            </Stack>
          ) : null}

          <Stack
            direction="row"
            align="center"
            gap="xs"
            stackBelow="sm"
            fullWidth
          >
            <TextInput
              size="sm"
              fullWidth
              placeholder="Tag name (e.g. gore, protagonist)…"
              value={overrideTag}
              onChange={(e) => setOverrideTag(e.target.value)}
              aria-label="Override tag name"
            />
            <SimpleSelect
              size="sm"
              fullWidth
              value={overrideSelectValue}
              onChange={setOverrideSelectValue}
              options={overrideOptions}
              placeholder="Choose category or custom hex…"
              aria-label="Override target category"
            />
            {overrideSelectValue === CUSTOM_HEX_OPTION ? (
              <TextInput
                size="sm"
                placeholder="#ff0077"
                value={overrideHex}
                onChange={(e) => setOverrideHex(e.target.value)}
                aria-label="Custom override hex color"
              />
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleAddTagOverride}
              disabled={!overrideTag.trim() || !resolvedOverrideTarget}
            >
              Add Override
            </Button>
          </Stack>
        </Stack>
      </Card>

      <Separator spacing="none" />

      <Stack direction="row" align="center" justify="between" gap="sm" wrap>
        {status ? (
          <StatusMessage variant="inline" tone={status.tone}>
            {status.text}
          </StatusMessage>
        ) : (
          <span />
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={handleSave}
          disabled={saving}
          isLoading={saving}
        >
          {saving ? "Saving…" : "Save Taxonomy Settings"}
        </Button>
      </Stack>
    </Stack>
  );
}
