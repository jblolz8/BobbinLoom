import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { RegexScript } from "../../../schemas";
import {
  applyRegexScripts,
  parseStRegexArray,
  REGEX_PLACEMENT,
  SUBSTITUTE_FIND_REGEX,
} from "../../../engine/regexEngine";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  FormGrid,
  FormSection,
  Header,
  Modal,
  SearchBar,
  SimpleSelect,
  Stack,
  SwitchRow,
  Tabs,
  Text,
  TextArea,
  TextInput,
  type SimpleSelectOption,
} from "../base";
import { ConfirmModal, MarkdownView } from "../common";
import {
  getGlobalRegexScripts,
  getPromptConfig,
  importGlobalRegexScripts,
  patchPromptConfig,
  saveGlobalRegexScripts,
} from "../../api";

export type RegexPanelHandle = {
  flushPendingSave: () => Promise<void>;
  hasOpenSubDraft: () => boolean;
};

export type RegexScriptsPanelProps = {
  active?: boolean;
  panelRef?: React.Ref<RegexPanelHandle>;
};

type RegexScopeTab = "global" | "preset";

const SUBSTITUTE_OPTIONS: SimpleSelectOption<string>[] = [
  { value: "0", label: "None (raw regex)" },
  { value: "1", label: "Raw macros ({{user}}, {{char}})" },
  { value: "2", label: "Escaped macros (safe regex literals)" },
];

const PLACEMENT_OPTIONS: Array<{
  value: number;
  label: string;
  supported: boolean;
}> = [
  { value: REGEX_PLACEMENT.USER_INPUT, label: "User Input", supported: true },
  { value: REGEX_PLACEMENT.AI_OUTPUT, label: "AI Output", supported: true },
  {
    value: REGEX_PLACEMENT.WORLD_INFO,
    label: "World Info (ST-preserved)",
    supported: false,
  },
  {
    value: REGEX_PLACEMENT.REASONING,
    label: "Reasoning (ST-preserved)",
    supported: false,
  },
];

const SANDBOX_PREVIEW_TABS = [
  { id: "rendered" as const, label: "Rendered" },
  { id: "raw" as const, label: "Raw" },
];

function createBlankScript(): RegexScript {
  return {
    id: `rx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    scriptName: "New Regex Script",
    findRegex: "",
    replaceString: "",
    trimStrings: [],
    placement: [REGEX_PLACEMENT.AI_OUTPUT],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: SUBSTITUTE_FIND_REGEX.NONE,
    minDepth: null,
    maxDepth: null,
  };
}

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function RegexScriptsPanel({
  active = true,
  panelRef,
}: RegexScriptsPanelProps) {
  const [scopeTab, setScopeTab] = useState<RegexScopeTab>("global");
  const [globalScripts, setGlobalScripts] = useState<RegexScript[]>([]);
  const [presetScripts, setPresetScripts] = useState<RegexScript[]>([]);
  const [activePresetId, setActivePresetId] = useState<string>("default");
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | "display" | "prompt">(
    "all",
  );
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [busy, setBusy] = useState(false);

  const [editing, setEditing] = useState<{
    scope: RegexScopeTab;
    script: RegexScript;
    isNew: boolean;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    scope: RegexScopeTab;
    id: string;
    name: string;
  } | null>(null);

  // Quick live test sandbox
  const [testInput, setTestInput] = useState("");
  const [testMode, setTestMode] = useState<"display" | "prompt">("display");
  const [testPlacement, setTestPlacement] = useState<string>(
    String(REGEX_PLACEMENT.AI_OUTPUT),
  );
  const [testDepth, setTestDepth] = useState<string>("0");
  const [sandboxPreviewMode, setSandboxPreviewMode] = useState<
    "rendered" | "raw"
  >("rendered");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inFlightSaveRef = useRef<Promise<void>>(Promise.resolve());

  useImperativeHandle(
    panelRef,
    () => ({
      flushPendingSave: () => inFlightSaveRef.current,
      hasOpenSubDraft: () => Boolean(editing),
    }),
    [editing],
  );

  function reportStatus(msg: string | null, isError = false) {
    setStatus(msg);
    setStatusError(isError);
  }

  useEffect(() => {
    if (!status || statusError) return;
    const t = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(t);
  }, [status, statusError]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      try {
        await inFlightSaveRef.current;
        const [globalRes, configRes] = await Promise.all([
          getGlobalRegexScripts(),
          getPromptConfig(),
        ]);
        if (cancelled) return;
        setGlobalScripts(globalRes.scripts);
        setPresetScripts(configRes.promptConfig.regexScripts ?? []);
        setActivePresetId(configRes.activePresetId);
      } catch (e) {
        if (!cancelled) {
          reportStatus(e instanceof Error ? e.message : String(e), true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active]);

  function persistScope(scope: RegexScopeTab, next: RegexScript[]): Promise<void> {
    const task = (async () => {
      setBusy(true);
      try {
        if (scope === "global") {
          setGlobalScripts(next);
          const saved = await saveGlobalRegexScripts(next);
          setGlobalScripts(saved.scripts);
        } else {
          setPresetScripts(next);
          const saved = await patchPromptConfig({ regexScripts: next });
          setPresetScripts(saved.promptConfig.regexScripts ?? []);
        }
      } catch (e) {
        reportStatus(e instanceof Error ? e.message : String(e), true);
      } finally {
        setBusy(false);
      }
    })();
    inFlightSaveRef.current = inFlightSaveRef.current
      .catch(() => {})
      .then(() => task);
    return task;
  }

  const currentList = scopeTab === "global" ? globalScripts : presetScripts;

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return currentList.filter((s) => {
      if (modeFilter === "display" && !s.markdownOnly) return false;
      if (modeFilter === "prompt" && !s.promptOnly) return false;
      if (!q) return true;
      return (
        s.scriptName.toLowerCase().includes(q) ||
        s.findRegex.toLowerCase().includes(q)
      );
    });
  }, [currentList, search, modeFilter]);

  const sandboxResult = useMemo(() => {
    if (!testInput) return null;
    const combined = [...globalScripts, ...presetScripts];
    const parsedDepth = Number(testDepth);
    return applyRegexScripts(testInput, combined, {
      placement: Number(testPlacement),
      mode: testMode,
      depth: Number.isFinite(parsedDepth) ? parsedDepth : 0,
      macroContext: { userName: "Player", charName: "Character" },
    });
  }, [testInput, testMode, testPlacement, testDepth, globalScripts, presetScripts]);

  async function handleFileImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    reportStatus(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (scopeTab === "global") {
        const res = await importGlobalRegexScripts(parsed, false);
        setGlobalScripts(res.scripts);
        reportStatus(
          `Imported ${res.importedCount} global regex script${res.importedCount === 1 ? "" : "s"}${res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : ""}.`,
        );
      } else {
        const rawArray = Array.isArray(parsed)
          ? parsed
          : (parsed as { extensions?: { regex_scripts?: unknown } })?.extensions
              ?.regex_scripts;
        if (!Array.isArray(rawArray)) {
          throw new Error(
            "Expected a SillyTavern Regex Suite JSON array (or preset JSON with extensions.regex_scripts).",
          );
        }
        const { scripts: imported, skipped } = parseStRegexArray(rawArray);
        const merged = [...presetScripts, ...imported];
        const saved = await patchPromptConfig({ regexScripts: merged });
        setPresetScripts(saved.promptConfig.regexScripts ?? []);
        reportStatus(
          `Imported ${imported.length} preset regex script${imported.length === 1 ? "" : "s"}${skipped > 0 ? ` (${skipped} skipped)` : ""}.`,
        );
      }
    } catch (err) {
      reportStatus(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  function handleSaveEditing() {
    if (!editing) return;
    const list = editing.scope === "global" ? globalScripts : presetScripts;
    const next = editing.isNew
      ? [...list, editing.script]
      : list.map((s) => (s.id === editing.script.id ? editing.script : s));
    void persistScope(editing.scope, next);
    setEditing(null);
    reportStatus(`Saved "${editing.script.scriptName}".`);
  }

  function handleDeleteConfirm() {
    if (!deleteTarget) return;
    const list = deleteTarget.scope === "global" ? globalScripts : presetScripts;
    const next = list.filter((s) => s.id !== deleteTarget.id);
    void persistScope(deleteTarget.scope, next);
    setDeleteTarget(null);
    reportStatus(`Deleted "${deleteTarget.name}".`);
  }

  return (
    <>
      <Stack as="section" direction="column" align="stretch" gap="sm">
        <Card variant="panel" padding="xs">
          <Stack direction="column" align="stretch" gap="xs">
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
            >
              <Stack direction="row" align="center" gap="xs" wrap>
                <Text
                  as="span"
                  variant="label"
                  size="xs"
                  weight="semibold"
                  tone="secondary"
                >
                  Regex Scripts
                </Text>
                <Text as="span" size="xs" tone="muted">
                  Global rules apply across all presets; Preset rules travel with
                  the active Working Prompt Config ({activePresetId}).
                </Text>
                {status ? (
                  <Badge
                    variant={statusError ? "danger" : "success"}
                    size="xs"
                    leftIcon={statusError ? "AlertCircle" : "Check"}
                    onClick={() => reportStatus(null)}
                  >
                    {status}
                  </Badge>
                ) : null}
              </Stack>

              <Stack direction="row" align="center" gap="2xs" wrap>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(e) => void handleFileImport(e)}
                />
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Upload"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Import ST Regex JSON
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon="Download"
                  disabled={currentList.length === 0}
                  onClick={() =>
                    downloadJson(
                      `bobbinloom-${scopeTab}-regex-scripts.json`,
                      currentList,
                    )
                  }
                >
                  Export
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  leftIcon="Plus"
                  disabled={busy}
                  onClick={() =>
                    setEditing({
                      scope: scopeTab,
                      script: createBlankScript(),
                      isNew: true,
                    })
                  }
                >
                  Add Script
                </Button>
              </Stack>
            </Stack>

            <Tabs<RegexScopeTab>
              tabs={[
                {
                  id: "global",
                  label: "Global Regex Scope",
                  badge: globalScripts.length,
                },
                {
                  id: "preset",
                  label: "Preset Regex Scope",
                  badge: presetScripts.length,
                },
              ]}
              activeTab={scopeTab}
              onChange={setScopeTab}
              variant="underline"
              size="sm"
              ariaLabel="Regex scope"
            />
          </Stack>
        </Card>

        <Stack direction="row" align="center" gap="xs" wrap>
          <Stack direction="row" align="center" flex1>
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="Filter regex scripts by name or pattern…"
              size="sm"
              iconName="Filter"
              flex1
            />
          </Stack>
          <SimpleSelect
            value={modeFilter}
            onChange={(val) =>
              setModeFilter(val as "all" | "display" | "prompt")
            }
            options={[
              { value: "all", label: "All modes" },
              { value: "display", label: "Display-Only" },
              { value: "prompt", label: "Prompt-Only" },
            ]}
            size="sm"
            aria-label="Filter regex mode"
          />
        </Stack>

        <FormSection
          icon="Code"
          title={
            scopeTab === "global"
              ? "Global Regex Scripts"
              : "Preset-Scoped Regex Scripts"
          }
          tooltip="Display-Only transforms rendered story chat output (never mutating stored messages). Prompt-Only transforms transcript turns before history token budgeting (never mutating Engine Markers)."
        >
          <Stack direction="column" align="stretch" gap="xs">
            {filteredList.length === 0 ? (
              <Text size="sm" tone="muted">
                {currentList.length === 0
                  ? "No regex scripts in this scope yet. Import a SillyTavern Regex Suite JSON or click Add Script."
                  : "No regex scripts match the current filter."}
              </Text>
            ) : (
              filteredList.map((script) => (
                <Card key={script.id} variant="elevated" padding="xs">
                  <Stack
                    direction="row"
                    align="center"
                    justify="between"
                    gap="xs"
                    wrap
                  >
                    <Stack direction="row" align="center" gap="xs" flex1 wrap>
                      <Checkbox
                        checked={!script.disabled}
                        onChange={() => {
                          const next = currentList.map((s) =>
                            s.id === script.id
                              ? { ...s, disabled: !s.disabled }
                              : s,
                          );
                          void persistScope(scopeTab, next);
                        }}
                        label={
                          <Text
                            as="span"
                            size="sm"
                            weight="semibold"
                            tone={script.disabled ? "muted" : "primary"}
                          >
                            {script.scriptName}
                          </Text>
                        }
                      />
                      {script.markdownOnly ? (
                        <Badge variant="info" size="xs">
                          Display-Only
                        </Badge>
                      ) : null}
                      {script.promptOnly ? (
                        <Badge variant="warning" size="xs">
                          Prompt-Only
                        </Badge>
                      ) : null}
                      {script.minDepth !== null || script.maxDepth !== null ? (
                        <Badge variant="neutral" size="xs">
                          Depth {script.minDepth ?? 0}–{script.maxDepth ?? "∞"}
                        </Badge>
                      ) : null}
                    </Stack>

                    <Stack direction="row" align="center" gap="2xs">
                      <Button
                        variant="ghost"
                        size="xs"
                        iconOnly
                        leftIcon="Pencil"
                        tooltip={`Edit ${script.scriptName}`}
                        aria-label={`Edit ${script.scriptName}`}
                        onClick={() =>
                          setEditing({
                            scope: scopeTab,
                            script: structuredClone(script),
                            isNew: false,
                          })
                        }
                      />
                      <Button
                        variant="danger"
                        size="xs"
                        iconOnly
                        leftIcon="X"
                        tooltip={`Delete ${script.scriptName}`}
                        aria-label={`Delete ${script.scriptName}`}
                        onClick={() =>
                          setDeleteTarget({
                            scope: scopeTab,
                            id: script.id,
                            name: script.scriptName,
                          })
                        }
                      />
                    </Stack>
                  </Stack>
                </Card>
              ))
            )}
          </Stack>
        </FormSection>

        <FormSection
          icon="Terminal"
          title="Quick Regex Test Sandbox"
          tooltip="Preview how all enabled Global + Preset scripts transform sample text under the chosen mode, placement, and depth."
        >
          <Stack direction="column" align="stretch" gap="xs">
            <FormGrid cols={3} gap="xs">
              <SimpleSelect
                label="Execution Mode"
                value={testMode}
                onChange={(v) => setTestMode(v as "display" | "prompt")}
                options={[
                  { value: "display", label: "Display-Only" },
                  { value: "prompt", label: "Prompt-Only" },
                ]}
                size="sm"
              />
              <SimpleSelect
                label="Placement"
                value={testPlacement}
                onChange={setTestPlacement}
                options={PLACEMENT_OPTIONS.map((p) => ({
                  value: String(p.value),
                  label: p.label,
                  disabled: !p.supported,
                  description: p.supported
                    ? undefined
                    : "Preserved on SillyTavern import; not executed yet.",
                }))}
                size="sm"
              />
              <TextInput
                label="Message Depth"
                type="number"
                size="sm"
                value={testDepth}
                onChange={(e) => setTestDepth(e.target.value)}
              />
            </FormGrid>
            <TextArea
              label="Sample Input"
              rows={3}
              size="sm"
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              placeholder="Paste sample model output or user input to test active regex scripts…"
            />
            {sandboxResult ? (
              <Stack direction="column" align="stretch" gap="2xs">
                <Stack direction="row" align="center" justify="between" gap="xs">
                  <Text size="xs" tone="secondary">
                    Output ({sandboxResult.appliedCount} script
                    {sandboxResult.appliedCount === 1 ? "" : "s"} matched)
                  </Text>
                  {testMode === "display" ? (
                    <Tabs<"rendered" | "raw">
                      tabs={SANDBOX_PREVIEW_TABS}
                      activeTab={sandboxPreviewMode}
                      onChange={setSandboxPreviewMode}
                      variant="segmented"
                      size="sm"
                      ariaLabel="Sandbox preview mode"
                    />
                  ) : null}
                </Stack>
                {testMode === "display" && sandboxPreviewMode === "rendered" ? (
                  (() => {
                    const isUserPlacement =
                      testPlacement === String(REGEX_PLACEMENT.USER_INPUT);
                    return (
                      <div
                        className={`message ${isUserPlacement ? "user" : "assistant"}`}
                      >
                        <MarkdownView
                          content={sandboxResult.text}
                          allowHtml
                          surfaceRole={isUserPlacement ? "user" : "ai"}
                        />
                      </div>
                    );
                  })()
                ) : (
                  <TextArea
                    rows={3}
                    size="sm"
                    value={sandboxResult.text}
                    readOnly
                  />
                )}
                {sandboxResult.warnings.length > 0 ? (
                  <Text size="xs" tone="danger">
                    {sandboxResult.warnings.join(" ")}
                  </Text>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
        </FormSection>
      </Stack>

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="md"
        ariaLabel="Edit Regex Script"
      >
        <Header
          variant="modal"
          title={
            editing?.isNew
              ? "New Regex Script"
              : `Edit Regex: ${editing?.script.scriptName ?? ""}`
          }
          bordered
          actions={
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              leftIcon="X"
              onClick={() => setEditing(null)}
              aria-label="Close Edit Regex Script"
            />
          }
        />
        {editing ? (
          <>
            <Modal.Body>
              <Modal.Content>
                <Stack direction="column" align="stretch" gap="xs">
                  <TextInput
                    label="Script Name"
                    size="sm"
                    value={editing.script.scriptName}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: { ...editing.script, scriptName: e.target.value },
                      })
                    }
                  />
                  <TextInput
                    label="Find Regex"
                    size="sm"
                    value={editing.script.findRegex}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: { ...editing.script, findRegex: e.target.value },
                      })
                    }
                    placeholder='/pattern/gi'
                  />
                  <TextArea
                    label="Replace With"
                    size="sm"
                    rows={4}
                    value={editing.script.replaceString}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: {
                          ...editing.script,
                          replaceString: e.target.value,
                        },
                      })
                    }
                    placeholder="Supports {{match}}, $1, $<named>"
                  />
                  <TextArea
                    label="Trim Out (one per line)"
                    size="sm"
                    rows={2}
                    value={editing.script.trimStrings.join("\n")}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: {
                          ...editing.script,
                          trimStrings: e.target.value
                            .split("\n")
                            .filter((line) => line.length > 0),
                        },
                      })
                    }
                  />
                  <SimpleSelect
                    label="Macro Substitution in Find Regex"
                    value={String(editing.script.substituteRegex)}
                    onChange={(v) =>
                      setEditing({
                        ...editing,
                        script: {
                          ...editing.script,
                          substituteRegex: Number(v),
                        },
                      })
                    }
                    options={SUBSTITUTE_OPTIONS}
                    size="sm"
                  />
                  <FormGrid cols={2} gap="xs">
                    <TextInput
                      label="Min Depth (blank = none)"
                      type="number"
                      size="sm"
                      value={
                        editing.script.minDepth === null
                          ? ""
                          : String(editing.script.minDepth)
                      }
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          script: {
                            ...editing.script,
                            minDepth:
                              e.target.value.trim() === ""
                                ? null
                                : Math.trunc(Number(e.target.value)),
                          },
                        })
                      }
                    />
                    <TextInput
                      label="Max Depth (blank = none)"
                      type="number"
                      size="sm"
                      value={
                        editing.script.maxDepth === null
                          ? ""
                          : String(editing.script.maxDepth)
                      }
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          script: {
                            ...editing.script,
                            maxDepth:
                              e.target.value.trim() === ""
                                ? null
                                : Math.trunc(Number(e.target.value)),
                          },
                        })
                      }
                    />
                  </FormGrid>

                  <Stack direction="row" align="center" gap="sm" wrap>
                    {PLACEMENT_OPTIONS.map((opt) => {
                      const checked = editing.script.placement.includes(
                        opt.value,
                      );
                      return (
                        <Checkbox
                          key={opt.value}
                          label={opt.label}
                          checked={checked}
                          disabled={!opt.supported && !checked}
                          title={
                            opt.supported
                              ? undefined
                              : "Preserved on SillyTavern import; not executed by BobbinLoom yet."
                          }
                          onChange={() => {
                            const nextPlacement = checked
                              ? editing.script.placement.filter(
                                  (p) => p !== opt.value,
                                )
                              : [...editing.script.placement, opt.value];
                            setEditing({
                              ...editing,
                              script: {
                                ...editing.script,
                                placement: nextPlacement,
                              },
                            });
                          }}
                        />
                      );
                    })}
                  </Stack>

                  <SwitchRow
                    title="Display-Only (markdownOnly)"
                    description="Transforms rendered chat display without altering stored messages or outgoing prompts."
                    checked={editing.script.markdownOnly}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: {
                          ...editing.script,
                          markdownOnly: e.target.checked,
                        },
                      })
                    }
                  />
                  <SwitchRow
                    title="Prompt-Only (promptOnly)"
                    description="Transforms transcript messages before prompt budgeting without altering stored messages."
                    checked={editing.script.promptOnly}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        script: {
                          ...editing.script,
                          promptOnly: e.target.checked,
                        },
                      })
                    }
                  />
                </Stack>
              </Modal.Content>
            </Modal.Body>
            <Modal.Footer>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                leftIcon="Check"
                disabled={!editing.script.scriptName.trim()}
                onClick={handleSaveEditing}
              >
                Save
              </Button>
            </Modal.Footer>
          </>
        ) : null}
      </Modal>

      {deleteTarget ? (
        <ConfirmModal
          title={`Delete regex script "${deleteTarget.name}"?`}
          message="This removes the script from this scope immediately."
          confirmLabel="Delete"
          danger
          onConfirm={handleDeleteConfirm}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </>
  );
}
