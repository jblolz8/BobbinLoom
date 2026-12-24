import { createElement } from "react";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { describe, expect, it } from "vitest";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  CheckboxRow,
  computeTagSidebarMaxHeight,
  DragGhost,
  DragHandle,
  Header,
  PageShell,
  SimpleSelect,
  Slider,
  SortSelect,
  Stack,
  SwitchRow,
  TagSidebar,
  Text,
  TextArea,
  TextInput,
} from "../src/client/components/base";
import { PlaythroughShelfContent } from "../src/client/components/library/PlaythroughLibrary";
import {
  CardFamilyModal,
  EditTagsModal,
} from "../src/client/components/common";
import { TimelineModal } from "../src/client/components/modals/TimelineModal";
import { DocsView } from "../src/client/components/views/DocsView";
import {
  CastStepPanel,
  CreateNewPlaythroughView,
  defaultSetupForm,
  SettingStepPanel,
} from "../src/client/components/views/CreateNewPlaythroughView";
import { SettingsModal } from "../src/client/components/modals/SettingsModal";
import { AppearanceSettingsPanel } from "../src/client/components/settings/AppearanceSettingsPanel";
import { ChatSettingsPanel } from "../src/client/components/settings/ChatSettingsPanel";
import { FilesStorageSettingsPanel } from "../src/client/components/settings/FilesStorageSettingsPanel";
import { InterfaceSettingsPanel } from "../src/client/components/settings/InterfaceSettingsPanel";
import {
  cleanupBackupFiles,
  computeStorageBreakdown,
  createCharacterTemplateRecord,
  createPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import { sweepOrphansWithStats } from "../src/server/imageStore";
import {
  formatEqual,
  imageEqual,
  PromptEditorPanel,
  promptConfigDiffers,
} from "../src/client/components/settings/PromptEditorPanel";
import {
  expandPlaythroughTagsMacro,
  formatPlaythroughTagsMacro,
} from "../src/engine/macros";
import { renderModules } from "../src/server/provider/promptBuilder";
import { ProviderConnectionCard } from "../src/client/components/settings/providers/ProviderConnectionList";
import { ImageConnectionEditor } from "../src/client/components/settings/providers/ImageConnectionEditor";
import { TextConnectionEditor } from "../src/client/components/settings/providers/TextConnectionEditor";
import { AppHeader } from "../src/client/components/navigation/AppHeader";
import {
  buildTextSamplingParams,
  resolveConnectionConfig,
} from "../src/server/providerConfig";
import { testProviderResponse } from "../src/server/providerRegistry";

const noop = () => {};

describe("AppHeader and base primitives (Header, Text, Stack, Button)", () => {
  it("renders AppHeader in home view using Header, Tabs, and Button primitives without legacy wrapper classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(AppHeader, {
          view: "home",
          activeHomeTab: "characters",
          onSelectHomeTab: noop,
          onOpenModal: noop,
          onGoHome: noop,
          onNewPlaythrough: noop,
          onOpenSettings: noop,
          onOpenDocs: noop,
        }),
      ),
    );

    expect(html).toContain('<header class="base-header base-header--app">');
    expect(html).not.toContain("app-header");
    expect(html).toContain("base-header__brand");
    expect(html).toContain(
      '<h1 class="base-header__logo"><button type="button" class="base-header__logo-btn">',
    );
    expect(html).toContain("base-header__nav");
    expect(html).toContain("base-tabs--segmented");
    expect(html).toContain("base-header__actions");
    expect(html).not.toContain("header-brand-group");
    expect(html).not.toContain("nav-tab-btn");
    expect(html).not.toContain("btn-label");
    expect(html).not.toContain("btn-icon");
    // In wide Home view, button labels ("New Playthrough", "Settings") are visible so tooltips stay disabled
    expect(html).not.toContain('data-state="closed"');
  });

  it("renders active playthrough Badge and enables icon-only action tooltips in compact play view", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(AppHeader, {
          view: "play",
          activeHomeTab: "playthroughs",
          activePlaythroughName: "Chronicles of Amber",
          isMobile: true,
          onSelectHomeTab: noop,
          onOpenModal: noop,
          onGoHome: noop,
          onNewPlaythrough: noop,
          onOpenSettings: noop,
          onOpenDocs: noop,
        }),
      ),
    );

    expect(html).toContain("base-header--compact");
    expect(html).toContain('data-variant="accent"');
    expect(html).toContain('data-pill="true"');
    expect(html).toContain("rounded-pill");
    expect(html).toContain("Chronicles of Amber");
    expect(html).toContain("base-btn--collapse-always");
    // In compact play view, Home, New Playthrough, Settings, and Nav are icon-only and all have active tooltip triggers
    expect(html).toMatch(/aria-label="Return to Home"[^>]*data-state="closed"/);
    expect(html).toMatch(
      /aria-label="New Playthrough"[^>]*data-state="closed"/,
    );
    expect(html).toMatch(/aria-label="Settings"[^>]*data-state="closed"/);
    expect(html).toMatch(
      /aria-label="Toggle navigation bar"[^>]*data-state="closed"/,
    );
  });

  it("renders Header page variant with structured title, subtitle, and actions", () => {
    const html = renderToStaticMarkup(
      createElement(Header, {
        variant: "page",
        title: "Character Library",
        subtitle: "Manage character templates for scenario generation.",
        actions: createElement(
          Button,
          { variant: "primary", size: "sm" },
          "Create",
        ),
      }),
    );

    expect(html).toContain("base-header base-header--page");
    expect(html).toContain('<h2 class="base-text m-0 base-header__title">');
    expect(html).toContain("Character Library");
    expect(html).toContain(
      "Manage character templates for scenario generation.",
    );
    expect(html).toContain("base-header__actions");
  });

  it("renders polymorphic Text and Stack primitives with theme-token classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        Stack,
        { direction: "row", align: "center", gap: "sm" },
        createElement(
          Text,
          {
            as: "p",
            size: "sm",
            tone: "secondary",
            weight: "semibold",
            truncate: true,
          },
          "Theme-aware text",
        ),
      ),
    );

    expect(html).toContain(
      "base-stack base-stack--row base-stack--align-center base-stack--gap-sm",
    );
    expect(html).toContain('data-size="sm"');
    expect(html).toContain('data-tone="secondary"');
    expect(html).toContain('data-weight="semibold"');
    expect(html).toContain('data-truncate="true"');
    expect(html).toContain("text-secondary");
    expect(html).toContain("font-semibold");
    expect(html).toContain("truncate");
    expect(html).toContain(">Theme-aware text</p>");
  });

  it("supports IconName strings directly on Button and Badge leftIcon/rightIcon with size-mapped icons", () => {
    const html = renderToStaticMarkup(
      createElement(
        Stack,
        { gap: "sm" },
        createElement(
          Badge,
          { variant: "accent", size: "sm", leftIcon: "BookOpen" },
          "Story",
        ),
        createElement(
          Button,
          {
            variant: "primary",
            size: "md",
            leftIcon: "Plus",
            rightIcon: "ArrowRight",
          },
          "New",
        ),
      ),
    );

    expect(html).toContain("base-badge");
    expect(html).toContain('data-variant="accent" data-size="sm"');
    expect(html).toContain('width="14" height="14"');
    expect(html).toContain('class="base-btn__icon base-btn__icon--left"><svg');
    expect(html).toContain('class="base-btn__icon base-btn__icon--right"><svg');
    expect(html).toContain('width="16" height="16"');
  });

  it("renders ChatSettingsPanel using Card, Badge, Header, FormGrid, and SwitchRow primitives", () => {
    const html = renderToStaticMarkup(
      createElement(ChatSettingsPanel, {
        choicesEnabled: true,
        setChoicesEnabled: noop,
        showDebug: false,
        setShowDebug: noop,
        showContextUsage: true,
        setShowContextUsage: noop,
        autoScrollBehavior: "start",
      }),
    );

    expect(html).toContain("base-header base-header--section");
    expect(html).toContain("base-header__title-icon");
    expect(html).toContain("base-header__subtitle");
    expect(html).toContain(
      "Choose which badges, metadata, and interactive controls appear on chat turns.",
    );
    expect(html).toContain(
      "Control where the chat viewport scrolls when a new AI response arrives.",
    );
    expect(html).toContain(
      "Configure how scene renders are prompted, triggered, and replaced in chat.",
    );
    expect(html).toContain(
      "Inspect raw prompt payloads, model responses, and state patches.",
    );
    expect(html).toContain(
      "base-card base-card--elevated base-card--pad-xs base-card--active base-card--hoverable",
    );
    expect(html).toContain("base-badge");
    expect(html).toContain('data-variant="accent" data-size="xs"');
    expect(html).toContain("Message Font Size");
    expect(html).toContain(
      "Adjust the text size for User and AI messages, inline Edit Mode, and the chat composer.",
    );
    expect(html).toContain("0.82rem");
    expect(html).toContain("Top of Message");
    expect(html).not.toContain("autoscroll-option-card");
    expect(html).not.toContain("chat-settings-section");
  });

  it("renders SettingsModal using Modal, Modal.Body, Modal.Content, and Tabs.Panel primitives without legacy layout classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(SettingsModal, {
          open: true,
          onClose: noop,
          choicesEnabled: true,
          setChoicesEnabled: noop,
          showDebug: false,
          setShowDebug: noop,
          showContextUsage: true,
          setShowContextUsage: noop,
        }),
      ),
    );

    expect(html).toContain(
      "base-modal-backdrop base-modal-backdrop--fullscreen-mobile",
    );
    expect(html).toContain(
      "base-modal base-modal--wide base-modal--fullscreen-mobile",
    );
    expect(html).toContain("base-tabs-scroll-shell");
    expect(html).toContain("base-tabs base-tabs--underline");
    expect(html).toContain('aria-label="Settings categories"');
    expect(html).toContain("base-modal__body base-modal__body--stack");
    expect(html).not.toContain("base-modal__body--split");
    expect(html).not.toContain("side-nav");
    expect(html).not.toContain("settings-category-nav");
    expect(html).toContain("base-modal__content");
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain("base-tab-panel");
    expect(html).not.toContain("settings-modal-wide");
    expect(html).not.toContain("settings-modal-body");
    expect(html).not.toContain("settings-tab-content");
  });

  it("renders TextConnectionEditor with Direction A ConnectionEditorShell, Core Generation sliders, and collapsed Advanced Sampling summary chips", () => {
    const apiKeyProps = {
      keyIntent: "unchanged" as const,
      hasStoredKey: false,
      apiKeyMasked: null,
      revealedKey: null,
      showKey: false,
      revealingKey: false,
      onChange: noop,
      onToggleShowKey: noop,
      onClearKey: noop,
      onUndoClear: noop,
    };

    const deepseekHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(TextConnectionEditor, {
          mode: "create",
          editing: null,
          isActive: false,
          isFirstOfKind: true,
          form: {
            kind: "text",
            label: "DeepSeek Cloud",
            baseUrl: "https://api.deepseek.com/v1",
            model: "deepseek-chat",
            textSource: "deepseek",
            temperature: 0.8,
            maxTokens: 2048,
            contextWindow: 65536,
          },
          setForm: noop as never,
          apiKey: apiKeyProps,
          models: ["deepseek-chat"],
          modelSpecs: {},
          modelsStatus: null,
          fetchingModels: false,
          onFetchModels: noop,
          busy: false,
          dirty: false,
          onSubmit: noop as never,
          onSaveAndActivate: noop,
          onActivate: noop,
          onTest: noop as never,
          onCancel: noop,
          onDelete: noop,
        }),
      ),
    );

    expect(deepseekHtml).toContain("base-slider");
    expect(deepseekHtml).toContain("base-tooltip-icon");
    expect(deepseekHtml).toContain("Core Generation");
    expect(deepseekHtml).toContain("Advanced Sampling (DeepSeek)");
    expect(deepseekHtml).toContain("Provider defaults");
    expect(deepseekHtml).toContain("Save &amp; Activate");
    expect(deepseekHtml).toContain('aria-label="Context Window slider"');
    expect(deepseekHtml).toContain('aria-label="Max Response Tokens slider"');
    expect(deepseekHtml).toContain('aria-label="Temperature slider"');
    expect(deepseekHtml).toContain("Default (32,768)");
    expect(deepseekHtml).toContain("Default (1,200)");
    expect(deepseekHtml).not.toContain("Stop Sequences");
    expect(deepseekHtml).not.toContain("Timeout (s)");
    // Optional sampling sliders are collapsed inside the Accordion by default
    expect(deepseekHtml).not.toContain('aria-label="Top K slider"');
    expect(deepseekHtml).not.toContain('aria-label="Min P slider"');

    const openrouterHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(TextConnectionEditor, {
          mode: "edit",
          editing: null,
          isActive: true,
          isFirstOfKind: false,
          form: {
            kind: "text",
            label: "OpenRouter",
            baseUrl: "https://openrouter.ai/api/v1",
            model: "anthropic/claude-3.7-sonnet",
            textSource: "openrouter",
            temperature: 0.8,
            topA: 0.1,
            minP: 0.05,
            maxTokens: 4096,
            contextWindow: 128000,
          },
          setForm: noop as never,
          apiKey: apiKeyProps,
          models: ["anthropic/claude-3.7-sonnet"],
          modelSpecs: {
            "anthropic/claude-3.7-sonnet": {
              contextLength: 200000,
              maxCompletionTokens: 16384,
            },
          },
          modelsStatus: null,
          fetchingModels: false,
          onFetchModels: noop,
          busy: false,
          dirty: false,
          onSubmit: noop as never,
          onSaveAndActivate: noop,
          onActivate: noop,
          onTest: noop as never,
          onCancel: noop,
          onDelete: noop,
        }),
      ),
    );

    // Collapsed Accordion summary displays active custom override chips
    expect(openrouterHtml).toContain("2 custom");
    expect(openrouterHtml).toContain("Min P 0.05");
    expect(openrouterHtml).toContain("Top A 0.1");
    expect(openrouterHtml).toContain("Model max context:");
    expect(openrouterHtml).toContain("200,000");
    expect(openrouterHtml).toContain("Model max output:");
    expect(openrouterHtml).toContain("16,384");
  });

  it("filters unsupported sampling parameters on the wire per Chat Completion Source", () => {
    const baseConn = {
      id: "test",
      kind: "text" as const,
      label: "Test",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      temperature: 0.7,
      maxTokens: 1000,
      contextWindow: 32768,
      topP: 0.9,
      minP: 0.05,
      topA: 0.1,
      topK: 40,
      frequencyPenalty: 0.2,
      presencePenalty: 0.3,
      repetitionPenalty: 1.1,
    };

    const deepseekParams = buildTextSamplingParams(
      resolveConnectionConfig({ ...baseConn, textSource: "deepseek" }),
    );
    expect(deepseekParams).toEqual({
      top_p: 0.9,
      frequency_penalty: 0.2,
      presence_penalty: 0.3,
    });

    const openrouterParams = buildTextSamplingParams(
      resolveConnectionConfig({
        ...baseConn,
        baseUrl: "https://openrouter.ai/api/v1",
        textSource: "openrouter",
      }),
    );
    expect(openrouterParams).toEqual({
      top_p: 0.9,
      min_p: 0.05,
      top_a: 0.1,
      top_k: 40,
      frequency_penalty: 0.2,
      presence_penalty: 0.3,
      repetition_penalty: 1.1,
    });
  });

  it("renders inline Live Response Test card, Reset test prompt button, and footer status banner", () => {
    const apiKeyProps = {
      keyIntent: "unchanged" as const,
      hasStoredKey: false,
      apiKeyMasked: null,
      revealedKey: null,
      showKey: false,
      revealingKey: false,
      onChange: noop,
      onToggleShowKey: noop,
      onClearKey: noop,
      onUndoClear: noop,
    };

    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(TextConnectionEditor, {
          mode: "edit",
          editing: null,
          isActive: true,
          isFirstOfKind: false,
          form: {
            kind: "text",
            label: "DeepSeek Cloud",
            baseUrl: "https://api.deepseek.com/v1",
            model: "deepseek-chat",
            textSource: "deepseek",
            temperature: 0.7,
            maxTokens: 1200,
            contextWindow: 65536,
          },
          setForm: noop as never,
          apiKey: apiKeyProps,
          models: ["deepseek-chat"],
          modelSpecs: {},
          modelsStatus: { kind: "ok", text: "1 model loaded." },
          fetchingModels: false,
          onFetchModels: noop,
          footerStatus: { kind: "ok", text: "Saved." },
          onDismissFooterStatus: noop,
          testPrompt: "Say hello in one sentence.",
          onTestPromptChange: noop,
          onSaveTestPrompt: noop,
          testResponseResult: {
            ok: true,
            latencyMs: 312,
            model: "deepseek-chat",
            reply: "Hello! Systems are online and ready.",
            usage: {
              promptTokens: 12,
              completionTokens: 8,
              totalTokens: 20,
            },
          },
          busy: false,
          dirty: false,
          onSubmit: noop as never,
          onSaveAndActivate: noop,
          onActivate: noop,
          onTest: noop as never,
          onTestResponse: noop as never,
          onCancel: noop,
          onDelete: noop,
        }),
      ),
    );

    expect(html).toContain('data-variant="inline" data-tone="ok"');
    expect(html).toContain("1 model loaded.");
    expect(html).toContain("Live Response Test");
    expect(html).toContain("Custom test prompt");
    expect(html).toContain("Global test prompt — shared across connections");
    expect(html).toContain('aria-label="Reset test prompt"');
    expect(html).toContain("Hello! Systems are online and ready.");
    expect(html).toContain("312ms");
    expect(html).toContain("12 in · 8 out");
    expect(html).toContain('data-variant="banner" data-tone="ok"');
    expect(html).toContain("Saved.");
    expect(html).toContain("Test response");
  });

  it("executes testProviderResponse against /chat/completions with source-filtered parameters", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};

    const mockFetch = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          model: "deepseek-chat",
          choices: [{ message: { content: "Online and ready!" } }],
          usage: { prompt_tokens: 14, completion_tokens: 5, total_tokens: 19 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await testProviderResponse(
      {
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        model: "deepseek-chat",
        textSource: "deepseek",
        prompt: "Ping test",
        temperature: 0.6,
        topP: 0.9,
        topK: 50, // Unsupported by DeepSeek — should be stripped on the wire
      },
      mockFetch,
    );

    expect(capturedUrl).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(capturedBody.model).toBe("deepseek-chat");
    expect(capturedBody.temperature).toBe(0.6);
    expect(capturedBody.top_p).toBe(0.9);
    expect(capturedBody.top_k).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.reply).toBe("Online and ready!");
    expect(result.model).toBe("deepseek-chat");
    expect(result.usage).toEqual({
      promptTokens: 14,
      completionTokens: 5,
      totalTokens: 19,
    });
  });

  it("renders ProviderConnectionCard with full-width header, source badge, action row with timestamp, and natural wrapping spec chips", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(ProviderConnectionCard, {
          connection: {
            id: "conn-1",
            kind: "text",
            label: "OpenRouter — Claude 3.7 Sonnet",
            baseUrl: "https://openrouter.ai/api/v1",
            model: "anthropic/claude-3.7-sonnet",
            hasApiKey: true,
            apiKeyMasked: "••••9a",
            temperature: 0.8,
            maxTokens: 2048,
            contextWindow: 128000,
          },
          isActive: true,
          sortBy: "lastActiveAt",
          onActivate: noop,
          onEdit: noop,
          onDuplicate: noop,
          onRemove: noop,
          headerTags: createElement(
            Badge,
            { variant: "info", size: "xs", leftIcon: "MessageSquare" },
            "OpenRouter",
          ),
          detailTags: createElement(
            Badge,
            { variant: "neutral", size: "xs", leftIcon: "Timer" },
            "120s timeout",
          ),
          overrideTags: createElement(
            Badge,
            { variant: "accent", size: "xs", leftIcon: "Sparkles" },
            "New Story",
          ),
        }),
      ),
    );

    expect(html).toContain("OpenRouter — Claude 3.7 Sonnet");
    expect(html).toContain("OpenRouter");
    expect(html).toContain("Active now");
    expect(html).toContain("https://openrouter.ai/api/v1");
    expect(html).toContain("anthropic/claude-3.7-sonnet");
    expect(html).toContain("••••9a");
    expect(html).toContain("120s timeout");
    expect(html).toContain("New Story");
    expect(html).not.toContain("base-form-grid");
  });

  it("renders ImageConnectionEditor with Direction A shell, IMAGE_DIALECTS gating, collapsed Additional Options, and calm Forge Couple summary", () => {
    const apiKeyProps = {
      keyIntent: "unchanged" as const,
      hasStoredKey: false,
      apiKeyMasked: null,
      revealedKey: null,
      showKey: false,
      revealingKey: false,
      onChange: noop,
      onToggleShowKey: noop,
      onClearKey: noop,
      onUndoClear: noop,
    };

    const veniceHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(ImageConnectionEditor, {
          mode: "create",
          editing: null,
          isActive: false,
          isFirstOfKind: true,
          form: {
            kind: "image",
            label: "Venice Images",
            baseUrl: "https://api.venice.ai/api/v1",
            model: "flux-dev",
            apiStyle: "venice",
            temperature: 0.7,
            maxTokens: 1200,
            contextWindow: 32768,
            size: "1024x1024",
            variants: 1,
            safeMode: false,
            hideWatermark: true,
          },
          setForm: noop as never,
          keyIntent: "unchanged",
          apiKey: apiKeyProps,
          models: ["flux-dev"],
          modelSpecs: {
            "flux-dev": {
              promptCharacterLimit: 1500,
              aspectRatios: ["1:1", "3:2"],
            },
          },
          modelsStatus: null,
          fetchingModels: false,
          onFetchModels: noop,
          busy: false,
          dirty: false,
          onSubmit: noop as never,
          onSaveAndActivate: noop,
          onActivate: noop,
          onTest: noop as never,
          onCancel: noop,
          onDelete: noop,
          textConnections: [],
        }),
      ),
    );

    expect(veniceHtml).toContain("Connection &amp; Endpoint");
    expect(veniceHtml).toContain("Connection Name");
    expect(veniceHtml).toContain("Canvas &amp; Prompting");
    expect(veniceHtml).toContain("Style Preset");
    expect(veniceHtml).toContain("Fetch styles");
    expect(veniceHtml).toContain("Aspect Ratio");
    // Hide Watermark is folded into collapsed Additional Options with summary chip
    expect(veniceHtml).toContain("Additional Options");
    expect(veniceHtml).toContain("Hide watermark");
    expect(veniceHtml).toContain("base-tooltip-icon");
    expect(veniceHtml).toContain("Prompt limit: 1500 characters.");
    expect(veniceHtml).not.toContain('aria-label="Steps slider"');

    const a1111Html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(ImageConnectionEditor, {
          mode: "edit",
          editing: null,
          isActive: true,
          isFirstOfKind: false,
          form: {
            kind: "image",
            label: "Local Forge SDXL",
            baseUrl: "http://127.0.0.1:7860",
            model: "sd_xl_base_1.0.safetensors",
            apiStyle: "a1111",
            temperature: 0.7,
            maxTokens: 1200,
            contextWindow: 32768,
            steps: 28,
            cfgScale: 6.5,
          },
          setForm: noop as never,
          keyIntent: "unchanged",
          apiKey: apiKeyProps,
          models: ["sd_xl_base_1.0.safetensors"],
          modelSpecs: {},
          dialectOptions: {
            samplers: ["DPM++ 2M", "Euler a"],
            schedulers: ["Automatic", "Karras"],
            forgeCouple: true,
          },
          modelsStatus: { kind: "ok", text: "1 checkpoint loaded." },
          fetchingModels: false,
          onFetchModels: noop,
          busy: false,
          dirty: false,
          onSubmit: noop as never,
          onSaveAndActivate: noop,
          onActivate: noop,
          onTest: noop as never,
          onCancel: noop,
          onDelete: noop,
          textConnections: [],
        }),
      ),
    );

    expect(a1111Html).toContain("Checkpoint");
    expect(a1111Html).toContain('aria-label="Steps slider"');
    expect(a1111Html).toContain('aria-label="CFG scale slider"');
    expect(a1111Html).toContain("Character Regions (Forge Couple)");
    expect(a1111Html).toContain("Active · Horizontal");
    expect(a1111Html).not.toContain("What this WebUI offers");
    expect(a1111Html).not.toContain("Style Preset");
    expect(a1111Html).not.toContain("Hide Watermark");
  });

  it("renders PromptEditorPanel and drag-and-drop Card / DragHandle / Checkbox / TextArea primitives without legacy settings.css classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(
          Stack,
          { direction: "column", gap: "sm" },
          createElement(PromptEditorPanel),
          createElement(
            Card,
            {
              variant: "elevated",
              padding: "xs",
              dragging: true,
              dropTarget: true,
            },
            createElement(Checkbox, {
              label: "Core Rules",
              tooltip: "Always sent at the top of the prompt.",
              checked: true,
              onChange: noop,
            }),
            createElement(DragHandle),
            createElement(TextArea, {
              label: "Expected Content",
              tooltip: "One line per bullet.",
              value: "Example bullet",
              onChange: noop,
            }),
          ),
          createElement(DragGhost, { x: 120, y: 240, name: "Core Rules" }),
        ),
      ),
    );

    expect(html).toContain("base-stack--sticky");
    expect(html).toContain("Working Prompt Config");
    expect(html).toContain("Turn Prompt Entries");
    expect(html).toContain("base-card--dragging");
    expect(html).toContain("base-card--drop-target");
    expect(html).toContain("base-drag-handle");
    expect(html).toContain("base-drag-ghost");
    expect(html).toContain("Core Rules");
    expect(html).toContain("base-tooltip-icon");
    expect(html).not.toContain("prompt-config-sticky");
    expect(html).not.toContain("preset-bar");
    expect(html).not.toContain("module-group");
  });

  it("compares CharacterFormatConfig and ImagePromptSettings independent of object property key order", () => {
    const formatFromZod = {
      intro: "Follow this layout.",
      closingRule: "End with tags.",
      sections: [
        {
          name: "Sexual Capabilities",
          order: 110,
          instruction: "Only include when relevant.",
          examples: ["Item 1", "Item 2"],
          exampleBody: "- Item 1\n- Item 2",
          inline: false,
        },
      ],
    };

    const formatFromRawJson = {
      closingRule: "End with tags.",
      intro: "Follow this layout.",
      sections: [
        {
          name: "Sexual Capabilities",
          order: 110,
          instruction: "Only include when relevant.",
          examples: ["Item 1", "Item 2"],
          inline: false,
          exampleBody: "- Item 1\n- Item 2",
        },
      ],
    };

    expect(formatEqual(formatFromZod, formatFromRawJson)).toBe(true);

    const imageA = {
      instruction: "Describe the scene.",
      instructionMode: "scene" as const,
      positivePrefix: "masterpiece",
      negativePrefix: "blurry",
      promptCharacterLimit: 1000,
      includeState: true,
      includeCast: true,
      historyMessages: 6,
      includePreviousAnswer: true,
    };

    const imageB = {
      includePreviousAnswer: true,
      historyMessages: 6,
      includeCast: true,
      includeState: true,
      promptCharacterLimit: 1000,
      negativePrefix: "blurry",
      positivePrefix: "masterpiece",
      instructionMode: "scene" as const,
      instruction: "Describe the scene.",
    };

    expect(imageEqual(imageA, imageB)).toBe(true);
    expect(
      promptConfigDiffers(
        {
          modules: { turn: [] },
          characterFormat: formatFromZod,
          imageGeneration: imageA,
        },
        {
          id: "default-nsfw",
          name: "Default NSFW",
          readonly: true,
          modules: { turn: [] },
          characterFormat: formatFromRawJson,
          imageGeneration: imageB,
        },
      ),
    ).toBe(false);
  });

  it("renders dirty warning highlights and Modified badges on Card, TextInput, TextArea, SimpleSelect, Slider, SwitchRow, and Checkbox", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(
          Stack,
          { direction: "column", gap: "sm" },
          createElement(
            Card,
            { variant: "elevated", padding: "xs", dirty: true },
            createElement(Checkbox, {
              label: "Core Rules",
              checked: true,
              dirty: true,
              onChange: noop,
            }),
            createElement(TextInput, {
              label: "Heading",
              value: "Modified Heading",
              dirty: true,
              onChange: noop,
            }),
            createElement(TextArea, {
              label: "Intro",
              value: "Modified intro",
              dirty: true,
              onChange: noop,
            }),
            createElement(SimpleSelect, {
              label: "Prompt Style",
              value: "natural",
              dirty: true,
              onChange: noop,
              options: [{ value: "natural", label: "Natural" }],
            }),
            createElement(Slider, {
              label: "Word Budget",
              value: 80,
              min: 20,
              max: 200,
              dirty: true,
              onChange: noop,
            }),
            createElement(SwitchRow, {
              title: "Enable Scene Image Prompts",
              checked: true,
              dirty: true,
              onChange: noop,
            }),
            createElement(CheckboxRow, {
              icon: "UserPlus",
              title: "Allow AI to invent additional characters",
              description:
                "Let the story introduce new characters organically.",
              checked: true,
              dirty: true,
              onChange: noop,
            }),
          ),
        ),
      ),
    );

    expect(html).toContain("base-card--dirty");
    expect(html).toContain("base-form-input--dirty");
    expect(html).toContain("base-select-trigger--dirty");
    expect(html).toContain("base-slider--dirty");
    expect(html).toContain("base-toggle-row--dirty");
    expect(html).toContain("base-toggle-row--checkbox");
    expect(html).toContain("base-toggle-row__checkbox-box");
    expect(html).toContain("base-badge");
    expect(html).toContain('data-variant="warning" data-size="xs"');
    expect(html).toContain("Modified");
  });

  it("renders InterfaceSettingsPanel using Header, Separator, FormGrid, Card, Badge, CoverAspectPreview, and SwitchRow primitives without legacy classes", () => {
    const html = renderToStaticMarkup(createElement(InterfaceSettingsPanel));

    expect(html).toContain("base-header base-header--section");
    expect(html).toContain("Characters &amp; Personas");
    expect(html).toContain("Playthrough Library");
    expect(html).toContain("Narrow Screens");
    expect(html).toContain("base-separator");
    expect(html).toContain('data-orientation="horizontal"');
    expect(html).toContain("base-form-grid base-form-grid--cols-3");
    expect(html).toContain(
      "base-card base-card--elevated base-card--pad-sm base-card--active base-card--hoverable",
    );
    expect(html).toContain("base-card base-card--panel base-card--pad-xs");
    expect(html).toContain("base-stack--mobile-only");
    expect(html).toContain("cover-aspect-preview");
    expect(html).toContain("Match Portrait &amp; Square Width in Landscape");
    expect(html).toContain("Show Full Playthrough Title");
    expect(html).toContain("Show Full List of Tags");
    expect(html).not.toContain("interface-preview-stage");
    expect(html).not.toContain("pane-swipe-setting");
    expect(html).not.toContain("shape-option-card");
    expect(html).not.toContain("avatar-shape-selector-grid");
    expect(html).not.toContain("shape-radio-indicator");
  });

  it("renders AppearanceSettingsPanel using Header, Tabs, FormGrid, Card, Badge, Separator, and Button primitives without legacy appearance classes", () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettingsPanel));

    expect(html).toContain("base-header base-header--section");
    expect(html).toContain("base-tabs base-tabs--segmented");
    expect(html).toContain("base-form-grid base-form-grid--cols-2");
    expect(html).toContain("Dark Themes");
    expect(html).toContain("Light Counterparts");
    expect(html).toContain("Sakura Blossom");
    expect(html).toContain("Live Theme &amp; Typography Preview");
    expect(html).toContain("Theme Color Palette (Active Tokens)");
    expect(html).not.toContain("Custom Palette Tweaks");
    expect(html).not.toContain("appearance-settings-panel");
    expect(html).not.toContain("theme-mode-segmented-bar");
    expect(html).not.toContain("preset-card");
    expect(html).not.toContain("custom-color-grid");
    expect(html).not.toContain("appearance-live-preview-box");
  });

  it("renders TagSidebar and PlaythroughShelfContent with bottom-only Pagination on 1 page and top+bottom on multiple pages", () => {
    const sidebarHtml = renderToStaticMarkup(
      createElement(TagSidebar, {
        taxonomy: "playthrough",
        tagCounts: [
          { tag: "lovecraftian_horror", count: 3 },
          { tag: "workplace", count: 2 },
          { tag: "femdom", count: 1 },
        ],
        activeTags: ["workplace"],
        onToggleTag: noop,
        onClearTags: noop,
      }),
    );

    expect(sidebarHtml).toContain("base-tag-sidebar");
    expect(sidebarHtml).toContain("Theme &amp; Genre");
    expect(sidebarHtml).toContain("Setting &amp; Backdrop");
    expect(sidebarHtml).toContain("Tropes, Dynamics &amp; Kinks");
    expect(sidebarHtml).toContain("lovecraftian_horror");

    const sampleItem = {
      id: "play_1",
      name: "Shadows Over Innsmouth Corp",
      turn: 12,
      castCount: 3,
      chapterCount: 2,
      imageCount: 0,
      visibleMessageCount: 8,
      lastMessagePreview: "The fluorescent lights hummed overhead.",
      isTimelineBranch: false,
      cover: null,
      tags: [
        "lovecraftian_horror",
        "workplace",
        "femdom",
        "dark_fantasy",
        "mystery",
        "noir",
      ],
      updatedAt: "2026-03-01T00:00:00.000Z",
    };

    const singlePageHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(PlaythroughShelfContent, {
          initialLoading: false,
          isFetching: false,
          total: 1,
          playthroughs: [sampleItem],
          search: "",
          selectedTags: [],
          viewMode: "grid",
          page: 1,
          pageSize: 12,
          onPageChange: noop,
          onPageSizeChange: noop,
          onClearSearch: noop,
          onToggleTag: noop,
          onSelect: noop,
          onRenameRequest: noop,
          onEditTagsRequest: noop,
          onDuplicated: noop,
          onDeleted: async () => {},
          onError: noop,
        }),
      ),
    );

    // 1 page: only 1 Pagination bar (bottom)
    expect(
      (singlePageHtml.match(/base-pagination__summary/g) ?? []).length,
    ).toBe(1);
    expect(singlePageHtml).toContain("base-separator");
    expect(singlePageHtml).toContain("base-form-grid--cols-cards");
    expect(singlePageHtml).toContain("base-card__title-btn");
    expect(singlePageHtml).toContain("base-card__interactive");
    expect(singlePageHtml).toContain("base-actions-menu");
    expect(singlePageHtml).toContain("line-clamp-2");
    expect(singlePageHtml).toContain("min-h-[calc(2*1.35em)]");
    expect(singlePageHtml).toContain("base-tag-row");
    expect(singlePageHtml).toContain('aria-label="2 more items:');
    expect(singlePageHtml).toContain("+2");
    expect(singlePageHtml).toContain("2 chapters");
    expect(singlePageHtml).toContain("0 images");
    expect(singlePageHtml).toContain("cat-theme");
    expect(singlePageHtml).toContain("cat-setting");
    expect(singlePageHtml).toContain("cat-trope");
    expect(singlePageHtml).not.toContain("playthrough-card");
    expect(singlePageHtml).not.toContain("playthrough-grid");

    const multiPageHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(PlaythroughShelfContent, {
          initialLoading: false,
          isFetching: false,
          total: 25,
          playthroughs: [sampleItem],
          search: "",
          selectedTags: [],
          viewMode: "grid",
          showFullTitle: true,
          showAllTags: true,
          page: 1,
          pageSize: 12,
          onPageChange: noop,
          onPageSizeChange: noop,
          onClearSearch: noop,
          onToggleTag: noop,
          onSelect: noop,
          onRenameRequest: noop,
          onEditTagsRequest: noop,
          onDuplicated: noop,
          onDeleted: async () => {},
          onError: noop,
        }),
      ),
    );

    // >1 page: both top and bottom Pagination bars (2 total)
    expect(
      (multiPageHtml.match(/base-pagination__summary/g) ?? []).length,
    ).toBe(2);
    // When showAllTags is true, TagRow wraps all tags without (+N) overflow trigger
    expect(multiPageHtml).toContain('data-wrap="true"');
    expect(multiPageHtml).not.toContain('aria-label="2 more items:');
  });

  it("computes TagSidebar max-height to fit available unscrolled viewport space on short lists and expand on scrolled long lists", () => {
    // Non-layout environment (containerHeight = 0) returns null
    expect(
      computeTagSidebarMaxHeight({
        containerHeight: 0,
        containerContentBottom: 0,
        scrollTop: 0,
        rowTop: 0,
        sidebarTop: 0,
        siblingHeight: 0,
      }),
    ).toBeNull();

    // Short list (e.g. 2 items in list view, siblingHeight = 260px) inside a 900px viewport
    // where containerContentBottom = 884px and unscrolled rowTop = 180px:
    // unscrolledAvailable = 884 - 180 - 1 = 703px.
    // Even if TagSidebar has many tags, it caps at 703px so the page does not overflow.
    expect(
      computeTagSidebarMaxHeight({
        containerHeight: 844,
        containerContentBottom: 884,
        scrollTop: 0,
        rowTop: 180,
        sidebarTop: 180,
        siblingHeight: 260,
      }),
    ).toBe(703);

    // Filtering from a scrolled long list down to a short list (siblingHeight = 260px,
    // scrollTop = 80px, rowTop = 100px => unscrolledRowTop = 180px):
    // shrinks back to unscrolledAvailable (703px) so the scrollbar can disappear cleanly.
    expect(
      computeTagSidebarMaxHeight({
        containerHeight: 844,
        containerContentBottom: 884,
        scrollTop: 80,
        rowTop: 100,
        sidebarTop: 100,
        siblingHeight: 260,
      }),
    ).toBe(703);

    // Long list (siblingHeight = 1600px) when scrolled down by 100px so the sticky
    // sidebar rests at sidebarTop = 76px (top: 1rem inside container starting at 60px):
    // currentVisibleAvailable = 884 - 76 - 1 = 807px (> unscrolledAvailable 703px).
    expect(
      computeTagSidebarMaxHeight({
        containerHeight: 844,
        containerContentBottom: 884,
        scrollTop: 100,
        rowTop: 80,
        sidebarTop: 76,
        siblingHeight: 1600,
      }),
    ).toBe(807);
  });

  it("expands {{playthroughTags}} into natural prefixed tags sorted by category or fallback when empty", () => {
    expect(formatPlaythroughTagsMacro([])).toBe(
      "determined by the scenario and story so far",
    );
    expect(formatPlaythroughTagsMacro(["dark_romance"])).toBe(
      "theme: dark romance",
    );
    expect(formatPlaythroughTagsMacro(["modern_day", "dark_romance"])).toBe(
      "theme: dark romance and setting: modern day",
    );
    expect(
      formatPlaythroughTagsMacro([
        "trope:power_play",
        "setting:modern_day",
        "theme:dark_romance",
        "trope:femdom",
      ]),
    ).toBe(
      "theme: dark romance, setting: modern day, trope: femdom, and trope: power play",
    );

    const template =
      "The themes, settings, and tropes of the story are {{playthroughTags}}.";
    expect(
      expandPlaythroughTagsMacro(template, [
        "theme:dark_romance",
        "setting:modern_day",
        "trope:femdom",
        "trope:power_play",
      ]),
    ).toBe(
      "The themes, settings, and tropes of the story are theme: dark romance, setting: modern day, trope: femdom, and trope: power play.",
    );
    expect(expandPlaythroughTagsMacro(template, [])).toBe(
      "The themes, settings, and tropes of the story are determined by the scenario and story so far.",
    );

    const rendered = renderModules(
      [
        {
          id: "story-theme",
          name: "Story Theme",
          description: "",
          order: 1,
          enabled: true,
          content:
            "The themes, settings, and tropes of the story for {{user}} are {{playthroughTags}}.",
        },
      ],
      {
        playthroughTags: ["theme:dark_romance", "setting:modern_day"],
        playerName: "Alex",
      },
    );
    expect(rendered).toBe(
      "The themes, settings, and tropes of the story for Alex are theme: dark romance and setting: modern day.",
    );
  });

  it("renders SortSelect as a joined split control with direction icon, label, and tooltip without legacy sort classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(
          Stack,
          { direction: "row", gap: "sm" },
          createElement(SortSelect, {
            value: "name",
            onChange: noop,
            direction: "asc",
            onToggleDirection: noop,
            options: [
              { value: "name", label: "Name" },
              { value: "updatedAt", label: "Updated Date" },
            ],
            size: "sm",
            groupAriaLabel: "Sort library",
            "aria-label": "Sort characters by",
          }),
          createElement(SortSelect, {
            value: "updatedAt",
            onChange: noop,
            direction: "desc",
            onToggleDirection: noop,
            options: [
              { value: "name", label: "Name" },
              { value: "updatedAt", label: "Updated Date" },
            ],
            size: "sm",
          }),
        ),
      ),
    );

    expect(html).toContain("base-sort-select base-sort-select--sm");
    expect(html).toContain("base-sort-select__trigger");
    expect(html).toContain("base-sort-select__dir-btn");
    expect(html).toContain("base-sort-select__dir-label");
    expect(html).toContain("A-Z");
    expect(html).toContain("Newest");
    expect(html).toContain('aria-label="Sort library"');
    expect(html).toContain('aria-label="Sort characters by"');
    expect(html).not.toContain("library-sort-control-group");
    expect(html).not.toContain("library-sort-dir-btn");
  });

  it("renders PageShell and PageShell.Section (standard and flush) without legacy home-workspace classes", () => {
    const html = renderToStaticMarkup(
      createElement(
        PageShell,
        null,
        createElement(PageShell.Section, null, "Workspace Content"),
        createElement(PageShell.Section, { flush: true }, "Flush Docs Content"),
      ),
    );

    expect(html).toMatch(/<main class="base-page-shell\b/);
    expect(html).not.toContain("app-shell");
    expect(html).toContain("base-page-shell__section");
    expect(html).toContain("base-page-shell__section--flush");
    expect(html).not.toContain("home-workspace-shell");
    expect(html).not.toContain("home-workspace-page");
  });

  it("renders reusable EditTagsModal for character taxonomy with Restore CCv2 Tags button and category tabs", () => {
    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(EditTagsModal, {
          entityName: "Aurelia Vance",
          taxonomy: "character",
          initialTags: ["species:elf", "class:mage"],
          originalTags: ["elf", "mage", "fantasy"],
          restoreOriginalLabel: "Restore CCv2 Tags",
          libraryTags: ["species:elf", "class:mage", "theme:fantasy"],
          busy: false,
          error: null,
          contextOptions: [
            {
              id: "content",
              icon: "FileText",
              title: "Character Sheet / Description",
              description: "Main character profile.",
              defaultChecked: true,
            },
            {
              id: "originalTags",
              icon: "Tag",
              title: "Original CCv2 Tags",
              description:
                "Include the card's original imported CCv2 tags on the Edit Tags with AI prompt.",
              defaultChecked: true,
            },
          ],
          onSuggestAiTags: async () => [],
          onSave: noop,
          onClose: noop,
        }),
      ),
    );

    expect(html).toContain("Edit Tags — Aurelia Vance");
    expect(html).toContain("Edit Tags with AI");
    expect(html).toContain("Restore CCv2 Tags");
    expect(html).toContain("Clear All");
    expect(html).toContain("All Tags");
    expect(html).toContain("Species &amp; Theme");
    expect(html).toContain("Rating &amp; Origin");
    expect(html).toContain("General Traits");
    expect(html).toContain("Save Tags");
  });

  it("renders CardFamilyModal with tree hierarchy, same-name suggestions, and Make Pure BL action", () => {
    const averiRoot = {
      id: "char_averi_1",
      name: "Averi",
      version: 1,
      content: "[Species]: Human",
      summary: "",
      startingClothing: [],
      ccv2Content: "Original Averi CCv2",
    };
    const averiBully = {
      id: "char_averi_2",
      parentId: "char_averi_1",
      name: "Averi",
      title: "Averi - Bully",
      version: 1,
      content: "[Species]: Human\n[Personality]\nBully",
      summary: "",
      startingClothing: [],
      ccv2Content: "Duplicate CCv2 source",
    };
    const averiUnlinked = {
      id: "char_averi_3",
      name: "Averi",
      title: "Averi - Fox",
      version: 1,
      content: "[Species]: Kitsune",
      summary: "",
      startingClothing: [],
    };

    const html = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(CardFamilyModal, {
          focusId: "char_averi_1",
          allTemplates: [averiRoot, averiBully, averiUnlinked],
          onSelectFocus: noop,
          onSetParent: noop,
          onDetachCcv2: noop,
          onCreateVariant: noop,
          onClose: noop,
        }),
      ),
    );

    expect(html).toContain("Card Family — Averi");
    expect(html).toContain("Family Hierarchy (2 cards)");
    expect(html).toContain("Root Parent");
    expect(html).toContain("Child Variant");
    expect(html).toContain("Averi - Bully");
    expect(html).toContain("Make Pure BL (Cut CCv2 Ties)");
    expect(html).toContain("Matching Character Name: Averi");
    expect(html).toContain("Averi - Fox");
  });

  it("renders DocsView in page and dialog variants using SideNav.Layout, SideNav.Trigger, Header, Modal, and DocMarkdownView primitives", () => {
    const samplePages = [
      { slug: "index", title: "BobbinLoom", section: "Overview", order: 1 },
      {
        slug: "playthroughs",
        title: "Playthroughs",
        section: "Playing",
        order: 10,
      },
    ];
    const samplePage = {
      slug: "index",
      title: "BobbinLoom",
      section: "Overview",
      order: 1,
      markdown: "# Welcome\n\nSee [Playthroughs](playthroughs.md).",
    };

    const pageHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(DocsView, {
          variant: "page",
          initialPages: samplePages,
          initialPage: samplePage,
        }),
      ),
    );

    expect(pageHtml).toContain("base-header base-header--page");
    expect(pageHtml).toContain("side-nav-layout");
    expect(pageHtml).toContain("side-nav-main");
    expect(pageHtml).toContain(
      "side-nav-toolbar side-nav-toolbar--bordered side-nav-toolbar--sticky",
    );
    expect(pageHtml).toContain("side-nav-trigger");
    expect(pageHtml).toContain("Hide Pages");
    expect(pageHtml).toContain("doc-markdown");
    expect(pageHtml).not.toContain("docs-view");
    expect(pageHtml).not.toContain("docs-toolbar");

    const dialogHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(DocsView, {
          variant: "dialog",
          open: true,
          onClose: noop,
          initialPages: samplePages,
          initialPage: samplePage,
        }),
      ),
    );

    expect(dialogHtml).toContain(
      "base-modal base-modal--wide base-modal--fullscreen-mobile",
    );
    expect(dialogHtml).toContain("base-header base-header--modal");
    expect(dialogHtml).toContain("side-nav-layout");
    expect(dialogHtml).toContain("doc-markdown");
    expect(dialogHtml).not.toContain("docs-overlay");
  });

  it("renders CreateNewPlaythroughView and SettingStepPanel using Modal, Tabs, Card, FormGrid, and CheckboxRow primitives without legacy setup classes", () => {
    const wizardHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(CreateNewPlaythroughView, {
          open: true,
          onClose: noop,
          personas: [
            {
              id: "persona_1",
              name: "Alden",
              description: "Wandering knight",
              bodyType: "Athletic",
              appearance: "Tall with scarred armor",
              initialClothing: [{ slot: "Torso", name: "Plate Armor" }],
              isDefault: true,
            },
          ],
          selectedPersonaId: "persona_1",
          onSelectPersona: noop,
          castLibrary: [],
          selectedCastIds: [],
          onToggleCastId: noop,
          lorebookLibrary: [],
          selectedLorebookIds: [],
          onToggleLorebookId: noop,
          cardSettings: [],
          setupForm: defaultSetupForm,
          onSetupFormChange: noop,
          generating: false,
          genError: null,
          onGenerate: noop,
          onCancelGenerate: noop,
          onStartBlank: noop,
          onBack: noop,
          onOpenPersonaManager: noop,
          onOpenLorebookManager: noop,
        }),
      ),
    );

    expect(wizardHtml).toContain(
      "base-modal base-modal--wide base-modal--fullscreen-mobile",
    );
    expect(wizardHtml).toContain("Create New Playthrough");
    expect(wizardHtml).toContain("base-tabs--segmented");
    expect(wizardHtml).toContain("1. Persona");
    expect(wizardHtml).toContain("2. Scenario");
    expect(wizardHtml).toContain("3. Cast");
    expect(wizardHtml).toContain("4. Setting");
    expect(wizardHtml).toContain("Manage Personas");
    expect(wizardHtml).toContain("base-card__select-indicator--checked");
    expect(wizardHtml).not.toContain("setup-wizard-modal");
    expect(wizardHtml).not.toContain("setup-wizard-tabs");

    const settingHtml = renderToStaticMarkup(
      createElement(SettingStepPanel, {
        lorebookLibrary: [
          { id: "lb_1", name: "Elder Lore", entryCount: 12, scanDepth: 4 },
        ],
        selectedLorebookIds: ["lb_1"],
        onToggleLorebookId: noop,
        onOpenLorebookManager: noop,
        cardSettings: [],
        setupForm: defaultSetupForm,
        onSetupFormChange: noop,
        textProviderOptions: [{ value: "", label: "Current active" }],
        onProviderChange: noop,
        characterProviderId: "",
        characterProviderOptions: [{ value: "", label: "Current active" }],
        onCharacterProviderChange: noop,
        providerChoiceError: null,
        genError: null,
        onGenerate: noop,
        onStartBlank: noop,
      }),
    );

    expect(settingHtml).toContain("base-accordion");
    expect(settingHtml).toContain("Manage Lorebooks");
    expect(settingHtml).toContain("Elder Lore");
    expect(settingHtml).toContain("base-separator");
    expect(settingHtml).toContain("Allow AI to invent additional characters");
    expect(settingHtml).toContain("Generate Initial Choices");
    expect(settingHtml).toContain("base-toggle-row__checkbox");

    const expandedSettingHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(SettingStepPanel, {
          lorebookLibrary: [
            { id: "lb_1", name: "Elder Lore", entryCount: 12, scanDepth: 4 },
          ],
          selectedLorebookIds: ["lb_1"],
          onToggleLorebookId: noop,
          onOpenLorebookManager: noop,
          showLorebooks: true,
          onChangeShowLorebooks: noop,
          cardSettings: [],
          setupForm: defaultSetupForm,
          onSetupFormChange: noop,
          textProviderOptions: [{ value: "", label: "Current active" }],
          onProviderChange: noop,
          characterProviderId: "",
          characterProviderOptions: [{ value: "", label: "Current active" }],
          onCharacterProviderChange: noop,
          providerChoiceError: null,
          genError: null,
          onGenerate: noop,
          onStartBlank: noop,
        }),
      ),
    );

    expect(expandedSettingHtml).toContain("base-accordion--open");
    expect(expandedSettingHtml).toContain("base-pagination");

    const sampleCastTemplate = {
      id: "char_1",
      name: "Lyra",
      version: 1,
      content: "Mage",
      summary: "",
      startingClothing: [],
      tags: ["magic"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const castStepHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(CastStepPanel, {
          castLibraryCount: 1,
          filteredCastCount: 1,
          paginatedCastGroups: [
            {
              key: "char_1",
              versions: [sampleCastTemplate],
            },
          ],
          selectedCastIds: ["char_1"],
          selectedCastTemplates: [sampleCastTemplate],
          onToggleCastId: noop,
          onSelectAllFilteredCast: noop,
          onClearCast: noop,
          castSearch: "",
          onChangeCastSearch: noop,
          sortBy: "name",
          onChangeSortBy: noop,
          sortDirection: "asc",
          onToggleSortDirection: noop,
          viewMode: "portrait",
          onChangeViewMode: noop,
          taxonomyConfig: null,
          allTagCounts: [{ tag: "magic", count: 1 }],
          activeFilterTags: [],
          onToggleTag: noop,
          onRemoveFilterTag: noop,
          sidebarViewMode: "grouped",
          onChangeSidebarViewMode: noop,
          collapsedCategories: new Set<string>(),
          onToggleCategoryCollapse: noop,
          page: 1,
          pageSize: 12,
          totalItems: 1,
          totalPages: 1,
          onPageChange: noop,
          onPageSizeChange: noop,
          onCommitCustomPageSize: () => true,
        }),
      ),
    );

    expect(castStepHtml).toContain("base-stack--scrollable-sm");
    expect(castStepHtml).toContain("base-form-grid--cols-portrait");

    const timelineHtml = renderToStaticMarkup(
      createElement(
        RadixTooltip.Provider,
        null,
        createElement(TimelineModal, {
          open: true,
          onClose: noop,
          activePlaythrough: {
            id: "pt_1",
            schemaVersion: 1,
            name: "Main Branch",
            branchId: "branch_1",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            turn: 3,
            playerCharacter: {
              name: "Alden",
              description: "",
              bodyType: "",
              appearance: "",
              clothing: [],
              conditions: [],
              flags: [],
            },
            worldState: [],
            characters: [],
            activeCharacters: [],
            characterTemplates: [],
            inventory: [],
            messages: [],
            chapters: [],
            storyMetaSummaries: [],
            currentChapterStartedAtTurn: 1,
            memoryEvents: [],
            lorebookIds: [],
          },
          onSwitchPlaythrough: noop,
        }),
      ),
    );

    expect(timelineHtml).toContain("base-header--modal");
    expect(timelineHtml).toContain("common-hierarchy-inspector");
  });

  it("computes storage breakdown, deduplicating shared branch images, and cleans up .bak backups and orphan images", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "bl-storage-test-"));
    try {
      const playthroughsDir = join(tmpRoot, "playthroughs");
      const charactersDir = join(tmpRoot, "characters");
      const personasDir = join(tmpRoot, "personas");
      const lorebooksDir = join(tmpRoot, "lorebooks");
      const imagesDir = join(tmpRoot, "images");
      mkdirSync(playthroughsDir, { recursive: true });
      mkdirSync(charactersDir, { recursive: true });
      mkdirSync(personasDir, { recursive: true });
      mkdirSync(lorebooksDir, { recursive: true });
      mkdirSync(imagesDir, { recursive: true });

      const pt1 = createPlaythroughRecord(playthroughsDir, "Chronicles Alpha");
      const refHash = `${"a".repeat(64)}.webp`;
      const orphanHash = `${"b".repeat(64)}.webp`;
      pt1.galleryImages = [
        { file: refHash, createdAt: "2026-01-01T00:00:00.000Z" },
      ];
      updatePlaythroughRecord(playthroughsDir, pt1);

      const pt1ImgDir = playthroughImagesDir(playthroughsDir, pt1.id);
      mkdirSync(pt1ImgDir, { recursive: true });
      writeFileSync(join(pt1ImgDir, refHash), Buffer.alloc(2048, 1));
      writeFileSync(join(pt1ImgDir, orphanHash), Buffer.alloc(1024, 2));

      // Second playthrough referencing the SAME content-addressed image hash
      const pt2 = createPlaythroughRecord(playthroughsDir, "Chronicles Branch");
      pt2.isTimelineBranch = true;
      pt2.rootPlaythroughId = pt1.id;
      pt2.galleryImages = [
        { file: refHash, createdAt: "2026-01-01T00:00:00.000Z" },
      ];
      updatePlaythroughRecord(playthroughsDir, pt2);
      const pt2ImgDir = playthroughImagesDir(playthroughsDir, pt2.id);
      mkdirSync(pt2ImgDir, { recursive: true });
      writeFileSync(join(pt2ImgDir, refHash), Buffer.alloc(2048, 1));

      // Create a character + a quarantined .bak folder
      createCharacterTemplateRecord("Seraphina", charactersDir);
      const bakFolder = join(charactersDir, "deleted-hero.bak");
      mkdirSync(bakFolder, { recursive: true });
      writeFileSync(join(bakFolder, "deleted-hero.json"), Buffer.alloc(512, 3));

      // Top-level settings file + a .bak.<timestamp> file
      writeFileSync(join(tmpRoot, "user-settings.json"), '{"theme":"dark"}');
      writeFileSync(
        join(tmpRoot, "user-settings.json.bak.20260101T000000Z"),
        Buffer.alloc(256, 4),
      );

      const breakdown = computeStorageBreakdown({
        playthroughsDir,
        charactersDir,
        personasDir,
        lorebooksDir,
        imagesDir,
        settingsDir: tmpRoot,
      });

      // Deduplicated physical playthrough images: refHash counted once (2048 B)
      expect(breakdown.categories.playthroughsImages.count).toBe(1);
      expect(breakdown.categories.playthroughsImages.bytes).toBe(2048);
      expect(breakdown.categories.playthroughsJson.count).toBe(2);
      expect(breakdown.categories.orphanImages.count).toBe(1);
      expect(breakdown.categories.orphanImages.bytes).toBe(1024);
      expect(breakdown.categories.backups.count).toBe(2);
      expect(breakdown.categories.backups.bytes).toBe(512 + 256);
      expect(breakdown.largestPlaythroughs.length).toBe(2);
      expect(breakdown.largestCharacters.length).toBe(1);
      expect(breakdown.largestCharacters[0].name).toBe("Seraphina");

      // Sweep orphans and verify freed bytes
      const sweepRes = sweepOrphansWithStats(playthroughsDir, imagesDir);
      expect(sweepRes.removed).toBe(1);
      expect(sweepRes.freedBytes).toBe(1024);

      // Clean up .bak files and verify freed bytes
      const backupRes = cleanupBackupFiles({
        playthroughsDir,
        charactersDir,
        personasDir,
        lorebooksDir,
        imagesDir,
        settingsDir: tmpRoot,
      });
      expect(backupRes.removed).toBe(2);
      expect(backupRes.freedBytes).toBe(768);

      const afterBreakdown = computeStorageBreakdown({
        playthroughsDir,
        charactersDir,
        personasDir,
        lorebooksDir,
        imagesDir,
        settingsDir: tmpRoot,
      });
      expect(afterBreakdown.categories.orphanImages.count).toBe(0);
      expect(afterBreakdown.categories.backups.count).toBe(0);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("renders FilesStorageSettingsPanel with Storage Overview, Storage Maintenance, Largest Items tabs, and Individual Export Format below", () => {
    const sampleStorage = {
      totalBytes: 5 * 1024 * 1024,
      categories: {
        playthroughsJson: { bytes: 512 * 1024, count: 3 },
        playthroughsImages: { bytes: 3 * 1024 * 1024, count: 14 },
        characters: { bytes: 1024 * 1024, count: 6 },
        personas: { bytes: 128 * 1024, count: 2 },
        lorebooks: { bytes: 64 * 1024, count: 1 },
        settingsAndPresets: { bytes: 32 * 1024, count: 4 },
        orphanImages: { bytes: 160 * 1024, count: 2 },
        backups: {
          bytes: 96 * 1024,
          count: 1,
          items: [
            {
              name: "old-char.bak",
              category: "characters" as const,
              kind: "folder" as const,
              bytes: 96 * 1024,
            },
          ],
        },
      },
      largestPlaythroughs: [
        {
          id: "play_1",
          name: "Velvet Citadel",
          turn: 42,
          isTimelineBranch: false,
          jsonBytes: 300 * 1024,
          imageBytes: 2 * 1024 * 1024,
          imageCount: 9,
          totalBytes: 2348 * 1024,
          updatedAt: "2026-03-01T00:00:00.000Z",
        },
      ],
      largestCharacters: [
        {
          id: "char_1",
          name: "Evelyn Thorne",
          slug: "evelyn-thorne",
          versionCount: 3,
          hasCcv2Card: true,
          format: "bl" as const,
          jsonBytes: 48 * 1024,
          imageBytes: 640 * 1024,
          totalBytes: 688 * 1024,
          updatedAt: "2026-03-01T00:00:00.000Z",
        },
      ],
    };

    const playthroughsTabHtml = renderToStaticMarkup(
      createElement(FilesStorageSettingsPanel, {
        initialStorage: sampleStorage,
        initialLargestTab: "playthroughs",
      }),
    );

    expect(playthroughsTabHtml).toContain("Storage Overview");
    expect(playthroughsTabHtml).toContain("base-storage-bar");
    expect(playthroughsTabHtml).toContain("Playthrough Media");
    expect(playthroughsTabHtml).toContain("Storage Maintenance");
    expect(playthroughsTabHtml).toContain("Sweep Orphaned Images");
    expect(playthroughsTabHtml).toContain("Clean Up .bak Backups");
    expect(playthroughsTabHtml).toContain("Largest Items");
    expect(playthroughsTabHtml).toContain("Velvet Citadel");
    expect(playthroughsTabHtml).toContain("Turn 42");
    expect(playthroughsTabHtml).toContain("Individual Export Format");

    // Verify section ordering: Storage Overview -> Storage Maintenance -> Largest Items -> Individual Export Format
    const overviewIdx = playthroughsTabHtml.indexOf("Storage Overview");
    const maintenanceIdx = playthroughsTabHtml.indexOf("Storage Maintenance");
    const largestIdx = playthroughsTabHtml.indexOf("Largest Items");
    const exportIdx = playthroughsTabHtml.indexOf("Individual Export Format");
    expect(overviewIdx).toBeLessThan(maintenanceIdx);
    expect(maintenanceIdx).toBeLessThan(largestIdx);
    expect(largestIdx).toBeLessThan(exportIdx);

    const charactersTabHtml = renderToStaticMarkup(
      createElement(FilesStorageSettingsPanel, {
        initialStorage: sampleStorage,
        initialLargestTab: "characters",
      }),
    );
    expect(charactersTabHtml).toContain("Evelyn Thorne");
    expect(charactersTabHtml).toContain("3 versions");
    expect(charactersTabHtml).toContain("Original Card Kept");
  });
});
