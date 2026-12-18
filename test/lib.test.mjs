import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyPreferenceActionToState,
  areEmulatedPreferencesEqual,
  buildBaseSelectEnforcementCss,
  buildDirectRecordingUrl,
  buildGistRawUrl,
  buildHeadInjectionTags,
  buildOverlayScrollbarControllerSource,
  buildPortableRecordingObject,
  buildPreferenceNotificationCss,
  computePreferenceNotificationTiming,
  computeSmoothScrollIntoViewDurationMs,
  convertSourceUrl,
  createDefaultStep,
  createOverlayScrollbarController,
  DEFAULT_EMULATED_PREFERENCES,
  DEFAULT_FPS,
  DEFAULT_PREFERENCE_DURATION_MS,
  DEFAULT_PREFERENCE_NOTIFICATION_DURATION_MS,
  DEFAULT_PREFERENCE_STEP_DURATION_MS,
  emulatedPreferencesToMediaFeatures,
  escapeInlineScriptContent,
  escapeInlineStyleContent,
  estimateStepDurationMs,
  estimateTotalDurationMs,
  extractRecordingStemFromUrl,
  findHeadEndInsertionIndex,
  FOCUSED_ELEMENT_SELECTOR,
  formatPreferenceNotificationText,
  getInitialEmulatedPreferences,
  getPreferenceStepDurationMs,
  hasHeadInjection,
  hasNonDefaultEmulatedPreferences,
  HEAD_INJECTION_ATTR,
  HIDE_SCROLLBARS_CSS,
  HIDE_SCROLLBARS_STYLE_ID,
  injectHeadCodeIntoHtml,
  isFocusedElementSelector,
  isPreferenceAction,
  isRemoteRecordingUrl,
  isRootScrollerTarget,
  isStepEnabled,
  isValidScrollIntoViewOption,
  MAX_INJECTED_CODE_CHARS,
  normalizeEmulatedPreferences,
  normalizeHeadInjectionConfig,
  normalizePreferenceValue,
  normalizeScriptInjectionType,
  normalizeScrollbarOption,
  OVERLAY_SCROLLBAR_DEFAULTS,
  OVERLAY_SCROLLBAR_LAYER_ID,
  OVERLAY_SCROLLBAR_STYLE_ID,
  PREFERENCE_ACTIONS,
  PREFERENCE_NOTIFICATION_HUD_ID,
  PREFERENCE_NOTIFICATION_TITLE,
  PREFERENCE_NOTIFICATION_TITLE_ATTR,
  PREFERENCE_NOTIFICATION_VALUE_ATTR,
  PREFERENCE_SPECS,
  SCROLLBAR_PROBE_ATTR,
  parseCoordinate,
  parseImportedRecordingJson,
  parseScrollTarget,
  resolveScrollIntoViewMode,
  ROOT_SCROLLER_TARGET,
  suggestExportFilename,
  summarizeStep,
  validateRecordingConfig,
  validateRemoteRecordingUrl,
} from "../dist/lib/index.js";

describe("democorder-lib scroll & coordinate helpers", () => {
  it("createDefaultStep('scroll') defaults to auto axis so horizontal and vertical scrollers work", () => {
    const step = createDefaultStep("scroll");
    assert.equal(step.action, "scroll");
    assert.equal(step.axis, "auto");
    assert.equal(step.to, "100%");
    assert.equal("by" in step, false);
  });

  it("parseScrollTarget resolves percentages, numeric pixels, and px-suffixed strings", () => {
    assert.equal(parseScrollTarget("0%", 2000), 0);
    assert.equal(parseScrollTarget("50%", 2000), 1000);
    assert.equal(parseScrollTarget("100%", 2000), 2000);
    assert.equal(parseScrollTarget(400, 2000), 400);
    assert.equal(parseScrollTarget("400px", 2000), 400);
    assert.equal(parseScrollTarget(" 250PX ", 2000), 250);
    assert.equal(parseScrollTarget("400", 2000), 400);
    // Clamping bounds
    assert.equal(parseScrollTarget(-50, 2000), 0);
    assert.equal(parseScrollTarget("9999px", 2000), 2000);
    assert.equal(parseScrollTarget("150%", 2000), 2000);
    // Invalid values throw
    assert.throws(() => parseScrollTarget("not-a-distance", 2000));
  });

  it("parseCoordinate handles numbers, px strings, and percentages", () => {
    assert.equal(parseCoordinate(120, 960), 120);
    assert.equal(parseCoordinate("480px", 960), 480);
    assert.equal(parseCoordinate("50%", 960), 480);
    assert.throws(() => parseCoordinate("invalid", 960));
  });

  it("summarizeStep formats scroll 'to' (px & %) and 'by' cleanly", () => {
    assert.equal(
      summarizeStep({ action: "scroll", target: ".cards", axis: "auto", to: "50%" }),
      ".cards to 50%"
    );
    assert.equal(
      summarizeStep({ action: "scroll", target: ".cards", to: 400 }),
      ".cards to 400px"
    );
    assert.equal(
      summarizeStep({ action: "scroll", by: 500 }),
      "by 500px"
    );
    assert.equal(
      summarizeStep({ action: "scroll", target: "#scroll-list", axis: "vertical", to: "100%" }),
      "#scroll-list vertical to 100%"
    );
    assert.equal(
      summarizeStep({ action: "scroll", target: ROOT_SCROLLER_TARGET, to: "100%" }),
      "rootScroller to 100%"
    );
    assert.equal(
      summarizeStep({ action: "scroll", selector: "#post-37027", block: "center" }),
      "to #post-37027"
    );
    assert.equal(
      summarizeStep({ action: "scroll", target: "#scroll-list", selector: ".scroll-item:nth-of-type(7)", block: "end" }),
      "#scroll-list to .scroll-item:nth-of-type(7)"
    );
  });

  it("recognizes rootScroller target and common aliases", () => {
    assert.equal(ROOT_SCROLLER_TARGET, "rootScroller");
    assert.equal(isRootScrollerTarget("rootScroller"), true);
    assert.equal(isRootScrollerTarget(" rootscroller "), true);
    assert.equal(isRootScrollerTarget(":root"), true);
    assert.equal(isRootScrollerTarget("html"), true);
    assert.equal(isRootScrollerTarget("document"), true);
    assert.equal(isRootScrollerTarget("window"), true);
    assert.equal(isRootScrollerTarget("#scroll-list"), false);
    assert.equal(isRootScrollerTarget(""), false);
    assert.equal(isRootScrollerTarget(undefined), false);
  });

  it("validates and serializes scroll steps cleanly without dropping 'by' or 'to'", () => {
    const cfg = {
      url: "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/",
      steps: [
        { action: "scroll", target: ".cards", axis: "auto", to: "50%", duration: 1200 },
        { action: "scroll", target: ".cards", by: 500, duration: 800 },
      ],
    };
    const res = validateRecordingConfig(cfg);
    assert.equal(res.valid, true);
    assert.deepEqual(res.warnings, []);

    const portable = buildPortableRecordingObject(cfg);
    assert.equal(portable.steps.length, 2);
    assert.equal(portable.steps[0].to, "50%");
    assert.equal("by" in portable.steps[0], false);
    assert.equal(portable.steps[1].by, 500);
    assert.equal("to" in portable.steps[1], false);
  });

  it("validates and serializes scroll-to-element steps with block/inline options and strips legacy per-step clickEffect", () => {
    const cfg = {
      url: "https://example.com/",
      clickEffect: true,
      steps: [
        { action: "scroll", selector: "#post-37027", block: "center", inline: "nearest", duration: 900 },
        { action: "click", selector: "#btn", clickEffect: false, duration: 250 },
      ],
    };
    const res = validateRecordingConfig(cfg);
    assert.equal(res.valid, true);
    assert.deepEqual(res.warnings, []);

    const portable = buildPortableRecordingObject(cfg);
    assert.equal(portable.clickEffect, true);
    assert.equal(portable.steps[0].selector, "#post-37027");
    assert.equal(portable.steps[0].block, "center");
    assert.equal(portable.steps[0].inline, "nearest");
    assert.equal("clickEffect" in portable.steps[1], false);

    const imported = parseImportedRecordingJson(JSON.stringify(cfg));
    assert.equal("clickEffect" in imported.config.steps[1], false);

    const badBlock = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "scroll", selector: "#a", block: "middle" }],
    });
    assert.equal(badBlock.valid, false);
    assert.match(badBlock.errors[0], /invalid "block"/i);

    const badInline = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "scroll", selector: "#a", inline: "left" }],
    });
    assert.equal(badInline.valid, false);
    assert.match(badInline.errors[0], /invalid "inline"/i);
  });

  it("preserves full CodePen URLs as stored and resolves ordered *.codepen.dev preview candidates behind the scenes", () => {
    const direct = convertSourceUrl(
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/"
    );
    assert.equal(direct.kind, "codepen-dev");
    assert.equal(direct.converted, false);
    assert.equal(
      direct.url,
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/"
    );
    assert.deepEqual(direct.previewUrls, [
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/",
    ]);

    const v2Public = convertSourceUrl(
      "https://codepen.io/bramus/pen/01839e40-85b0-751f-b738-ab96c6e018a7"
    );
    assert.equal(v2Public.kind, "codepen-v2");
    assert.equal(v2Public.converted, true);
    assert.equal(
      v2Public.url,
      "https://codepen.io/bramus/pen/01839e40-85b0-751f-b738-ab96c6e018a7"
    );
    assert.equal(
      v2Public.previewUrl,
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/?animations=run&type=embed"
    );
    assert.deepEqual(v2Public.previewUrls, [
      "https://01839e40-85b0-751f-b738-ab96c6e018a7.codepen.dev/?animations=run&type=embed",
    ]);

    const v2WithSecret = convertSourceUrl(
      "https://codepen.io/editor/web-dot-dev/pen/01a1f89b-2fee-7b8c-9fc5-4d0258aa3589/6c82eac1d909410022b811d1fbb554e7"
    );
    assert.equal(v2WithSecret.kind, "codepen-v2");
    assert.equal(v2WithSecret.converted, true);
    assert.equal(
      v2WithSecret.url,
      "https://codepen.io/editor/web-dot-dev/pen/01a1f89b-2fee-7b8c-9fc5-4d0258aa3589/6c82eac1d909410022b811d1fbb554e7"
    );
    assert.equal(v2WithSecret.penId, "01a1f89b-2fee-7b8c-9fc5-4d0258aa3589");
    assert.equal(v2WithSecret.secretHash, "6c82eac1d909410022b811d1fbb554e7");
    assert.deepEqual(v2WithSecret.previewUrls, [
      "https://01a1f89b-2fee-7b8c-9fc5-4d0258aa3589.codepen.dev/?animations=run&type=embed",
      "https://6c82eac1d909410022b811d1fbb554e7.codepen.dev/?animations=run&type=embed",
    ]);

    const imported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://codepen.io/editor/web-dot-dev/pen/01a1f89b-2fee-7b8c-9fc5-4d0258aa3589/6c82eac1d909410022b811d1fbb554e7",
        steps: [{ action: "wait", duration: 200 }],
      })
    );
    assert.equal(
      imported.config.url,
      "https://codepen.io/editor/web-dot-dev/pen/01a1f89b-2fee-7b8c-9fc5-4d0258aa3589/6c82eac1d909410022b811d1fbb554e7"
    );
    assert.equal(imported.urlConvertedNote, undefined);
  });

  it("buildBaseSelectEnforcementCss enforces base-select by default, respects opt-out, and scopes mixed steps", () => {
    assert.equal(buildBaseSelectEnforcementCss([{ action: "wait", duration: 200 }]), "");

    const defaultCss = buildBaseSelectEnforcementCss([
      { action: "select", selector: "#preset", value: "emerald" },
    ]);
    assert.ok(defaultCss.includes("@supports (appearance: base-select)"));
    assert.ok(defaultCss.includes("select,\n  select::picker(select)"));
    assert.ok(defaultCss.includes("appearance: base-select !important;"));

    assert.equal(
      buildBaseSelectEnforcementCss([
        { action: "select", selector: "#preset", value: "emerald", enforceBaseSelect: false },
      ]),
      ""
    );

    const mixedCss = buildBaseSelectEnforcementCss([
      { action: "select", selector: "#a", value: "1" },
      { action: "select", selector: "#b", value: "2", enforceBaseSelect: false },
    ]);
    assert.ok(mixedCss.includes("#a,\n  #a::picker(select)"));
    assert.equal(mixedCss.includes("#b"), false);
  });

  it("supports $0 focused-element selector for type steps while keeping selector required", () => {
    assert.equal(FOCUSED_ELEMENT_SELECTOR, "$0");
    assert.equal(isFocusedElementSelector("$0"), true);
    assert.equal(isFocusedElementSelector(" $0 "), true);
    assert.equal(isFocusedElementSelector("#input-caption"), false);
    assert.equal(isFocusedElementSelector(""), false);
    assert.equal(isFocusedElementSelector(undefined), false);

    assert.equal(
      summarizeStep({ action: "type", selector: "$0", text: "Hello world" }),
      '"Hello world" → $0'
    );

    // $0 skips pointer move & click overhead in duration estimates
    const focusedDur = estimateStepDurationMs({
      action: "type",
      selector: "$0",
      text: "Hi",
      charDelay: 50,
      duration: 200,
    });
    const targetedDur = estimateStepDurationMs({
      action: "type",
      selector: "#input",
      text: "Hi",
      charDelay: 50,
      duration: 200,
    });
    assert.equal(focusedDur, 300);
    assert.ok(targetedDur > focusedDur);

    const validFocused = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "type", selector: "$0", text: "Hello" }],
    });
    assert.equal(validFocused.valid, true);
    assert.deepEqual(validFocused.warnings, []);

    const portable = buildPortableRecordingObject({
      url: "https://example.com/",
      steps: [{ action: "type", selector: "$0", text: "Hello" }],
    });
    assert.equal(portable.steps[0].selector, "$0");

    const missingSel = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "type", text: "Hello" }],
    });
    assert.equal(missingSel.valid, true);
    assert.equal(missingSel.warnings.length, 1);
    assert.match(missingSel.warnings[0], /requires a "selector"/i);
  });

  it("validates, serializes, imports, and uses optional project 'name' in filenames", () => {
    const cfg = {
      name: "  Stack Navigator Demo  ",
      url: "https://view-transitions.chrome.dev/stack-navigator/navigation-api/",
      steps: [{ action: "wait", duration: 300 }],
    };
    const res = validateRecordingConfig(cfg);
    assert.equal(res.valid, true);

    const portable = buildPortableRecordingObject(cfg);
    assert.equal(portable.name, "Stack Navigator Demo");
    assert.deepEqual(Object.keys(portable).slice(0, 2), ["name", "url"]);

    const imported = parseImportedRecordingJson(JSON.stringify(cfg));
    assert.equal(imported.config.name, "Stack Navigator Demo");

    const blankImported = parseImportedRecordingJson(
      JSON.stringify({ name: "   ", url: "https://example.com/", steps: [] })
    );
    assert.equal("name" in blankImported.config, false);

    const badType = validateRecordingConfig({
      name: 42,
      url: "https://example.com/",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(badType.valid, false);
    assert.match(badType.errors[0], /"name" must be a string/i);

    const tooLong = validateRecordingConfig({
      name: "a".repeat(161),
      url: "https://example.com/",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(tooLong.valid, false);
    assert.match(tooLong.errors[0], /at most 160/i);

    assert.equal(
      suggestExportFilename("https://example.com/demo", "Stack Navigator Demo"),
      "stack-navigator-demo.recording.json"
    );
    assert.equal(
      suggestExportFilename("https://example.com/my-demo.html", "   "),
      "my-demo.recording.json"
    );
  });

  it("detects, validates, and extracts safe stems from remote recording JSON URLs and builds Gist raw URLs", () => {
    assert.equal(isRemoteRecordingUrl("https://gist.githubusercontent.com/user/id/raw/demo.recording.json"), true);
    assert.equal(isRemoteRecordingUrl("http://127.0.0.1:5173/demo.json"), true);
    assert.equal(isRemoteRecordingUrl("  HTTPS://example.com/a.json "), true);
    assert.equal(isRemoteRecordingUrl("./demo.recording.json"), false);
    assert.equal(isRemoteRecordingUrl("/tmp/demo.json"), false);
    assert.equal(isRemoteRecordingUrl("demo.json"), false);

    assert.equal(
      validateRemoteRecordingUrl("https://example.com/foo.recording.json").href,
      "https://example.com/foo.recording.json"
    );
    assert.throws(() => validateRemoteRecordingUrl("file:///etc/passwd"));
    assert.throws(() => validateRemoteRecordingUrl("https://user:pass@example.com/a.json"));
    assert.throws(() => validateRemoteRecordingUrl("http://not a valid url"));

    assert.equal(
      extractRecordingStemFromUrl(
        "https://gist.githubusercontent.com/bramus/abc123/raw/scroll-snap.recording.json"
      ),
      "scroll-snap"
    );
    assert.equal(
      extractRecordingStemFromUrl("https://example.com/demos/my_demo.json?v=2"),
      "my_demo"
    );
    assert.equal(
      extractRecordingStemFromUrl("https://example.com/..%2F..%2Fetc%2Fpasswd.json"),
      "passwd"
    );
    assert.equal(extractRecordingStemFromUrl("https://example.com/api/recording?id=1"), null);

    assert.equal(
      buildGistRawUrl("bramus", "0123456789abcdef", "scroll-snap.recording.json"),
      "https://gist.githubusercontent.com/bramus/0123456789abcdef/raw/scroll-snap.recording.json"
    );
    assert.throws(() => buildGistRawUrl("bramus", "id", "../evil.json"));

    assert.equal(
      buildDirectRecordingUrl(
        "https://democorder.bram.us/",
        "rec-0123456789abcdef",
        "scroll-snap.recording.json",
        "tok_abcDEF0123456789"
      ),
      "https://democorder.bram.us/r/rec-0123456789abcdef/tok_abcDEF0123456789/scroll-snap.recording.json"
    );
    assert.equal(
      buildDirectRecordingUrl(
        "https://democorder.bram.us",
        "rec-0123456789abcdef",
        "scroll-snap.recording.json"
      ),
      "https://democorder.bram.us/r/rec-0123456789abcdef/scroll-snap.recording.json"
    );
    assert.equal(
      extractRecordingStemFromUrl(
        buildDirectRecordingUrl(
          "https://democorder.bram.us",
          "rec-0123456789abcdef",
          "scroll-snap.recording.json",
          "tok_abcDEF0123456789"
        )
      ),
      "scroll-snap"
    );
    assert.throws(() =>
      buildDirectRecordingUrl("javascript://evil", "rec-0123456789abcdef", "demo.json")
    );
    assert.throws(() =>
      buildDirectRecordingUrl("https://democorder.bram.us", "../bad", "demo.json")
    );
    assert.throws(() =>
      buildDirectRecordingUrl("https://democorder.bram.us", "rec-0123456789abcdef", "../evil.json")
    );
    assert.throws(() =>
      buildDirectRecordingUrl("https://democorder.bram.us", "rec-0123456789abcdef", "demo.txt")
    );
    assert.throws(() =>
      buildDirectRecordingUrl("https://democorder.bram.us", "rec-0123456789abcdef", "demo.json", "bad/tok")
    );
  });

  it("supports per-step enabled flag (defaulting to true), excludes disabled steps from total duration & base-select CSS, and omits redundant enabled:true", () => {
    assert.equal(isStepEnabled({ action: "wait", duration: 200 }), true);
    assert.equal(isStepEnabled({ action: "wait", duration: 200, enabled: true }), true);
    assert.equal(isStepEnabled({ action: "wait", duration: 200, enabled: false }), false);

    const cfg = {
      url: "https://example.com/",
      steps: [
        { action: "wait", duration: 500, enabled: true },
        { action: "wait", duration: 1200, enabled: false },
        { action: "select", selector: "#preset", value: "a", enabled: false },
      ],
    };

    const valid = validateRecordingConfig(cfg);
    assert.equal(valid.valid, true);
    assert.equal(estimateStepDurationMs(cfg.steps[1]), 1200);
    assert.equal(estimateTotalDurationMs(cfg), 500);
    assert.equal(buildBaseSelectEnforcementCss(cfg.steps), "");

    const portable = buildPortableRecordingObject(cfg);
    assert.equal("enabled" in portable.steps[0], false, "enabled: true should be omitted on export");
    assert.equal(portable.steps[1].enabled, false, "enabled: false must be preserved on export");

    const imported = parseImportedRecordingJson(JSON.stringify(cfg));
    assert.equal("enabled" in imported.config.steps[0], false);
    assert.equal(imported.config.steps[1].enabled, false);

    const invalid = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "wait", duration: 200, enabled: "no" }],
    });
    assert.equal(invalid.valid, false);
    assert.match(invalid.errors[0], /\.enabled must be a boolean/i);
  });

  it("defaults recording FPS to 60 when omitted", () => {
    assert.equal(DEFAULT_FPS, 60);
    const imported = parseImportedRecordingJson(
      JSON.stringify({ url: "https://example.com/", steps: [] })
    );
    assert.equal(imported.config.fps, 60);
  });

  it("normalizes boolean scrollbar setting, omits false by default, and auto-migrates legacy selector strings to true", () => {
    assert.equal(normalizeScrollbarOption(true), true);
    assert.equal(normalizeScrollbarOption(false), false);
    assert.equal(normalizeScrollbarOption("#scroll-list"), true);
    assert.equal(normalizeScrollbarOption("  .cards  "), true);
    assert.equal(normalizeScrollbarOption("   "), undefined);
    assert.equal(normalizeScrollbarOption(undefined), undefined);

    const offCfg = buildPortableRecordingObject({
      url: "https://example.com/",
      scrollbar: false,
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal("scrollbar" in offCfg, false);

    const onCfg = buildPortableRecordingObject({
      url: "https://example.com/",
      scrollbar: true,
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(onCfg.scrollbar, true);

    const legacyValidation = validateRecordingConfig({
      url: "https://example.com/",
      scrollbar: "#scroll-list",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(legacyValidation.valid, true);
    assert.equal(legacyValidation.warnings.length, 1);
    assert.match(legacyValidation.warnings[0], /deprecated/i);

    const legacyImported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://example.com/",
        scrollbar: "#scroll-list",
        steps: [{ action: "wait", duration: 100 }],
      })
    );
    assert.equal(legacyImported.config.scrollbar, true);
    assert.equal(legacyImported.warnings.length, 1);

    const falseImported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://example.com/",
        scrollbar: false,
        steps: [{ action: "wait", duration: 100 }],
      })
    );
    assert.equal("scrollbar" in falseImported.config, false);

    const emptyStringInvalid = validateRecordingConfig({
      url: "https://example.com/",
      scrollbar: "   ",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(emptyStringInvalid.valid, false);
    assert.match(emptyStringInvalid.errors[0], /"scrollbar" must be a boolean/i);

    const numberInvalid = validateRecordingConfig({
      url: "https://example.com/",
      scrollbar: 123,
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(numberInvalid.valid, false);
    assert.match(numberInvalid.errors[0], /"scrollbar" must be a boolean/i);
  });

  it("exports valid standalone overlay scrollbar hide CSS and controller source", () => {
    assert.equal(HIDE_SCROLLBARS_STYLE_ID, "__democorder_hide_scrollbars_style");
    assert.equal(OVERLAY_SCROLLBAR_STYLE_ID, "__democorder_scrollbar_styles");
    assert.equal(OVERLAY_SCROLLBAR_LAYER_ID, "__democorder_scrollbar_layer");
    assert.equal(OVERLAY_SCROLLBAR_DEFAULTS.thickness, 7);
    assert.equal(OVERLAY_SCROLLBAR_DEFAULTS.holdMs, 800);
    assert.equal(OVERLAY_SCROLLBAR_DEFAULTS.fadeMs, 250);
    assert.match(HIDE_SCROLLBARS_CSS, /scrollbar-width:\s*none\s*!important/);

    const src = buildOverlayScrollbarControllerSource();
    assert.ok(src.startsWith("function createOverlayScrollbarController("));
    assert.equal(src.includes("innerHTML"), false, "Must never use innerHTML");
    assert.equal(src.includes("outerHTML"), false, "Must never use outerHTML");
    // Verify the serialized controller source parses cleanly as standalone JS
    const factory = new Function(`return (${src});`)();
    assert.equal(typeof factory, "function");
  });

  it("overlay scrollbar controller supports CSP-safe adoptedStyleSheets and accumulates sub-0.25px scroll deltas", () => {
    class MockCSSStyleSheet {
      constructor() {
        this.cssText = "";
        this.disabled = false;
      }
      replaceSync(css) {
        this.cssText = css;
      }
    }

    const createdTags = [];
    const makeStyleMap = () => {
      const map = new Map();
      return {
        setProperty(k, v) {
          map.set(k, v);
        },
        removeProperty(k) {
          map.delete(k);
        },
        getPropertyValue(k) {
          return map.get(k) ?? "";
        },
      };
    };

    const makeEl = (tag) => {
      const attrs = new Map();
      const children = [];
      const el = {
        tagName: tag.toUpperCase(),
        nodeType: 1,
        id: "",
        dataset: {},
        style: makeStyleMap(),
        children,
        parentNode: null,
        isConnected: false,
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === SCROLLBAR_PROBE_ATTR) probeAttrSetCount += 1;
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        removeAttribute(k) {
          attrs.delete(k);
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        appendChild(child) {
          child.parentNode = el;
          child.isConnected = el.isConnected;
          children.push(child);
          return child;
        },
        remove() {
          if (this.parentNode) {
            const idx = this.parentNode.children.indexOf(this);
            if (idx >= 0) this.parentNode.children.splice(idx, 1);
            this.parentNode = null;
          }
          this.isConnected = false;
        },
        matches() {
          return false;
        },
      };
      return el;
    };

    const head = makeEl("head");
    head.isConnected = true;
    const body = makeEl("body");
    body.isConnected = true;
    const html = makeEl("html");
    html.isConnected = true;
    html.clientWidth = 800;
    html.clientHeight = 500;
    html.scrollWidth = 800;
    html.scrollHeight = 2000;

    let scrollY = 0;
    let fakeNow = 1000;
    let probeAttrSetCount = 0;
    let sawProbeAttrDuringProbe = false;
    let sawGlobalSheetDisabled = false;

    const doc = {
      head,
      body,
      documentElement: html,
      scrollingElement: html,
      readyState: "complete",
      adoptedStyleSheets: [],
      getElementById(id) {
        for (const root of [head, body]) {
          const found = root.children.find((c) => c.id === id);
          if (found) return found;
        }
        return null;
      },
      createElement(tag) {
        createdTags.push(tag);
        return makeEl(tag);
      },
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    };

    const win = {
      CSSStyleSheet: MockCSSStyleSheet,
      innerWidth: 800,
      innerHeight: 500,
      get scrollX() {
        return 0;
      },
      get scrollY() {
        return scrollY;
      },
      performance: { now: () => fakeNow },
      setTimeout() {
        return 1;
      },
      clearTimeout() {},
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle(targetEl) {
        const hideSheet = doc.adoptedStyleSheets.find((s) =>
          s.cssText.includes("scrollbar-width: none !important")
        );
        if (hideSheet && hideSheet.disabled) {
          sawGlobalSheetDisabled = true;
        }
        const probed = Boolean(targetEl && typeof targetEl.hasAttribute === "function" && targetEl.hasAttribute(SCROLLBAR_PROBE_ATTR));
        if (probed) {
          sawProbeAttrDuringProbe = true;
        }
        if (targetEl && targetEl.id === "hidden-scroller") {
          return {
            scrollbarWidth: "none",
            overflowX: "hidden",
            overflowY: "auto",
            direction: "ltr",
            backgroundColor: "rgb(255, 255, 255)",
            color: "rgb(0, 0, 0)",
          };
        }
        return {
          scrollbarWidth: hideSheet && !probed ? "none" : "auto",
          overflowX: "visible",
          overflowY: "visible",
          direction: "ltr",
          backgroundColor: "rgb(255, 255, 255)",
          color: "rgb(0, 0, 0)",
        };
      },
    };

    const ctrl = createOverlayScrollbarController({
      doc,
      win,
      enabled: true,
      forceHideNative: true,
      allowInlineStyleInjection: false,
    });

    assert.equal(createdTags.includes("style"), false, "Must not inject inline <style> when allowInlineStyleInjection=false");
    assert.equal(doc.adoptedStyleSheets.length, 2, "Both hide and overlay stylesheets should be pre-adopted when enabled");

    // Advance in sub-0.25px increments (0.1 -> 0.2 -> 0.35): must accumulate and show pill at 0.35px
    scrollY = 0.1;
    ctrl.notifyScrolled(html);
    assert.equal(body.children.length, 0, "Sub-threshold 0.1px alone should not show pill yet");

    scrollY = 0.2;
    ctrl.notifyScrolled(html);
    assert.equal(body.children.length, 0, "Sub-threshold 0.2px alone should not show pill yet");

    scrollY = 0.35;
    ctrl.notifyScrolled(html);
    const layer = body.children.find((c) => c.id === OVERLAY_SCROLLBAR_LAYER_ID);
    assert.ok(layer, "Cumulative sub-pixel scroll > 0.25px must create overlay scrollbar layer");
    assert.equal(layer.children.length, 1, "Vertical overlay pill should be mounted");
    assert.equal(layer.children[0].dataset.visible, "true");
    assert.equal(sawProbeAttrDuringProbe, true, "Targeted probe attribute must be set on element during style probe");
    assert.equal(html.hasAttribute(SCROLLBAR_PROBE_ATTR), false, "Targeted probe attribute must be cleaned up synchronously after probe");
    assert.equal(sawGlobalSheetDisabled, false, "Global hide stylesheet must never be disabled during probe");
    assert.equal(createdTags.includes("style"), false, "Overlay stylesheet must also use adoptedStyleSheets without inline <style>");
    assert.equal(doc.adoptedStyleSheets.length, 2, "Both hide and overlay stylesheets should remain adopted without re-injecting on scroll");

    // Continuous scroll on a container with author `scrollbar-width: none` must NOT re-probe mid-scroll
    const hiddenScroller = makeEl("div");
    hiddenScroller.id = "hidden-scroller";
    hiddenScroller.isConnected = true;
    hiddenScroller.clientWidth = 300;
    hiddenScroller.clientHeight = 300;
    hiddenScroller.scrollWidth = 300;
    hiddenScroller.scrollHeight = 1200;
    hiddenScroller.scrollLeft = 0;
    hiddenScroller.scrollTop = 0;
    const probesBeforeHidden = probeAttrSetCount;
    for (let step = 1; step <= 20; step++) {
      fakeNow += 100; // 2000ms total continuous scroll (> old 250ms TTL!)
      hiddenScroller.scrollTop = step * 10;
      ctrl.notifyScrolled(hiddenScroller);
    }
    assert.equal(
      probeAttrSetCount - probesBeforeHidden,
      1,
      "Continuous scrolling on a scrollbar-width:none container must probe only once"
    );

    ctrl.destroy();
    assert.equal(doc.adoptedStyleSheets.length, 0, "destroy() must unadopt both constructed stylesheets");
  });

  it("overlay scrollbar controller avoids per-frame top-layer promotion and redundant style writes during continuous scroll", () => {
    const styleWrites = [];
    const makeStyleMap = () => {
      const map = new Map();
      return {
        setProperty(k, v) {
          styleWrites.push(k);
          map.set(k, v);
        },
        removeProperty(k) {
          styleWrites.push(`-${k}`);
          map.delete(k);
        },
        getPropertyValue(k) {
          return map.get(k) ?? "";
        },
      };
    };

    const makeEl = (tag) => {
      const attrs = new Map();
      const children = [];
      const el = {
        tagName: tag.toUpperCase(),
        nodeType: 1,
        id: "",
        dataset: {},
        style: makeStyleMap(),
        children,
        parentNode: null,
        isConnected: false,
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        removeAttribute(k) {
          attrs.delete(k);
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        appendChild(child) {
          child.parentNode = el;
          child.isConnected = el.isConnected;
          children.push(child);
          return child;
        },
        remove() {
          if (this.parentNode) {
            const idx = this.parentNode.children.indexOf(this);
            if (idx >= 0) this.parentNode.children.splice(idx, 1);
            this.parentNode = null;
          }
          this.isConnected = false;
        },
        matches() {
          return false;
        },
      };
      return el;
    };

    const head = makeEl("head");
    head.isConnected = true;
    const body = makeEl("body");
    body.isConnected = true;
    const host = makeEl("div");
    host.id = "__record_overlay";
    body.appendChild(host);

    const html = makeEl("html");
    html.isConnected = true;
    html.clientWidth = 1000;
    html.clientHeight = 600;
    html.scrollWidth = 1000;
    html.scrollHeight = 4000;

    let scrollY = 0;
    let ensureOverlayCalls = 0;
    let fakeNow = 1000;

    const doc = {
      head,
      body,
      documentElement: html,
      scrollingElement: html,
      readyState: "complete",
      getElementById(id) {
        for (const root of [head, body]) {
          const found = root.children.find((c) => c.id === id);
          if (found) return found;
        }
        return null;
      },
      createElement(tag) {
        const el = makeEl(tag);
        if (tag === "style") el.sheet = {};
        return el;
      },
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
    };

    const win = {
      innerWidth: 1000,
      innerHeight: 600,
      get scrollX() {
        return 0;
      },
      get scrollY() {
        return scrollY;
      },
      performance: { now: () => fakeNow },
      setTimeout() {
        return 1;
      },
      clearTimeout() {},
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle() {
        return {
          scrollbarWidth: "auto",
          overflowX: "visible",
          overflowY: "visible",
          direction: "ltr",
          backgroundColor: "rgb(255, 255, 255)",
          color: "rgb(0, 0, 0)",
        };
      },
    };

    const ctrl = createOverlayScrollbarController({
      doc,
      win,
      enabled: true,
      forceHideNative: false,
      getOverlayHost: () => host,
      onEnsureOverlay: () => {
        ensureOverlayCalls += 1;
      },
    });

    assert.ok(
      head.children.some((c) => c.id === OVERLAY_SCROLLBAR_STYLE_ID),
      "Overlay scrollbar stylesheet should be pre-injected before the first scroll frame"
    );
    const headChildrenBeforeScroll = head.children.length;

    // First scroll frame mounts & promotes the overlay pill without injecting new <style> tags
    scrollY = 20;
    ctrl.notifyScrolled(html);
    assert.equal(head.children.length, headChildrenBeforeScroll, "First scroll frame must not inject new <style> tags into <head>");
    assert.equal(ensureOverlayCalls, 1, "onEnsureOverlay should run once when pill first becomes visible");

    // Subsequent 30 scroll frames should NOT call onEnsureOverlay or rewrite width/height
    styleWrites.length = 0;
    for (let i = 2; i <= 31; i++) {
      fakeNow += 16.67;
      scrollY = i * 20;
      ctrl.notifyScrolled(html);
      // Simulate duplicate native scroll event at same scrollY on same frame
      ctrl.notifyScrolled(html);
    }

    assert.equal(
      ensureOverlayCalls,
      1,
      "onEnsureOverlay must not run on subsequent frames while pill is already visible"
    );
    assert.equal(
      styleWrites.every((prop) => prop === "transform"),
      true,
      `Expected only compositor-friendly transform updates during steady scroll, saw: ${styleWrites.join(", ")}`
    );
    assert.equal(styleWrites.length, 30, "Each unique scroll frame should write transform exactly once");

    ctrl.destroy();
  });

  it("validates ChangeInputStep charDelay and estimates typing duration cleanly", () => {
    const cfg = {
      url: "https://example.com/",
      steps: [
        { action: "changeInput", selector: "#pct", value: "150", charDelay: 50, duration: 300 },
        { action: "changeInput", selector: "#pct", value: "", moveTo: false, duration: 200 },
      ],
    };
    const res = validateRecordingConfig(cfg);
    assert.equal(res.valid, true);
    const portable = buildPortableRecordingObject(cfg);
    assert.equal(portable.steps[0].charDelay, 50);
    assert.equal(portable.steps[1].moveTo, false);
  });

  it("validates, normalizes, imports, and exports top-level style, script, and scriptType options", () => {
    assert.equal(normalizeScriptInjectionType("module"), "module");
    assert.equal(normalizeScriptInjectionType("blocking"), "blocking");
    assert.equal(normalizeScriptInjectionType(undefined), "blocking");
    assert.equal(hasHeadInjection(null), false);
    assert.equal(hasHeadInjection({ style: "   ", script: "" }), false);
    assert.equal(hasHeadInjection({ style: ".ad { display: none; }" }), true);
    assert.equal(hasHeadInjection({ script: "window.x = 1;" }), true);
    assert.deepEqual(
      normalizeHeadInjectionConfig({
        style: ".ad { display: none; }",
        script: "window.x = 1;",
        scriptType: "module",
      }),
      {
        style: ".ad { display: none; }",
        script: "window.x = 1;",
        scriptType: "module",
      }
    );

    const blockingCfg = {
      url: "https://example.com/",
      style: ".banner { display: none; }",
      script: "document.documentElement.dataset.ready = '1';",
      scriptType: "blocking",
      steps: [{ action: "wait", duration: 100 }],
    };
    assert.equal(validateRecordingConfig(blockingCfg).valid, true);
    const portableBlocking = buildPortableRecordingObject(blockingCfg);
    assert.equal(portableBlocking.style, ".banner { display: none; }");
    assert.equal(portableBlocking.script, "document.documentElement.dataset.ready = '1';");
    assert.equal(
      "scriptType" in portableBlocking,
      false,
      "Default blocking scriptType should be omitted on export"
    );

    const moduleCfg = {
      url: "https://example.com/",
      script: "await Promise.resolve();",
      scriptType: "module",
      steps: [{ action: "wait", duration: 100 }],
    };
    assert.equal(validateRecordingConfig(moduleCfg).valid, true);
    const portableModule = buildPortableRecordingObject(moduleCfg);
    assert.equal(portableModule.script, "await Promise.resolve();");
    assert.equal(portableModule.scriptType, "module");

    // scriptType without script is omitted on export and cleaned on import
    const scriptTypeOnly = buildPortableRecordingObject({
      url: "https://example.com/",
      style: "   ",
      script: "   ",
      scriptType: "module",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal("style" in scriptTypeOnly, false);
    assert.equal("script" in scriptTypeOnly, false);
    assert.equal("scriptType" in scriptTypeOnly, false);

    const imported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://example.com/",
        style: "  ",
        script: "console.log(1);",
        scriptType: "blocking",
        steps: [],
      })
    );
    assert.equal("style" in imported.config, false);
    assert.equal(imported.config.script, "console.log(1);");
    assert.equal("scriptType" in imported.config, false);

    // Invalid types and lengths fail validation
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        style: 123,
        steps: [{ action: "wait", duration: 100 }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        script: true,
        steps: [{ action: "wait", duration: 100 }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        script: "x = 1",
        scriptType: "defer",
        steps: [{ action: "wait", duration: 100 }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        style: "a".repeat(MAX_INJECTED_CODE_CHARS + 1),
        steps: [{ action: "wait", duration: 100 }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        script: "a".repeat(MAX_INJECTED_CODE_CHARS + 1),
        steps: [{ action: "wait", duration: 100 }],
      }).valid,
      false
    );
  });

  it("injects style and blocking/module script tags safely into <head> while skipping comments and raw text", () => {
    assert.equal(
      escapeInlineStyleContent(".x { content: '</style>'; }"),
      ".x { content: '<\\/style>'; }"
    );
    assert.equal(
      escapeInlineScriptContent("const s = '</script><!--';"),
      "const s = '<\\/script><\\!--';"
    );

    // Must ignore fake </head> inside HTML comments or inline scripts
    const trickyHtml = [
      "<!doctype html>",
      "<html>",
      "<head>",
      "<!-- </head> -->",
      "<script>const fake = '</head><body>';</script>",
      "<link rel='stylesheet' href='app.css'>",
      "</head>",
      "<body><div class='ad'>Ad</div></body>",
      "</html>",
    ].join("\n");

    const pos = findHeadEndInsertionIndex(trickyHtml);
    assert.equal(pos.wrapInHead, false);
    assert.equal(trickyHtml.slice(pos.index, pos.index + 7), "</head>");

    const injectedBlocking = injectHeadCodeIntoHtml(trickyHtml, {
      style: ".ad { display: none; }",
      script: "document.documentElement.dataset.ok = 'yes';",
      scriptType: "blocking",
    });
    const styleIdx = injectedBlocking.indexOf(`<style ${HEAD_INJECTION_ATTR}="style">.ad { display: none; }</style>`);
    const scriptIdx = injectedBlocking.indexOf(`<script ${HEAD_INJECTION_ATTR}="script">`);
    const closeHeadIdx = injectedBlocking.lastIndexOf("</head>");
    const linkIdx = injectedBlocking.indexOf("<link rel='stylesheet'");
    assert.ok(styleIdx > linkIdx, "Injected style should appear after existing <head> stylesheets");
    assert.ok(scriptIdx > styleIdx, "Injected script should follow injected style inside <head>");
    assert.ok(closeHeadIdx > scriptIdx, "Injected tags must appear before </head>");

    const injectedModule = injectHeadCodeIntoHtml(trickyHtml, {
      script: "import x from './x.js'; await Promise.resolve(x);",
      scriptType: "module",
    });
    assert.ok(
      injectedModule.includes(`<script type="module" ${HEAD_INJECTION_ATTR}="script">`),
      "Module mode should emit <script type=\"module\">"
    );
    assert.ok(
      injectedModule.includes(`${HEAD_INJECTION_ATTR}="tracker-bind"`),
      "Module mode should bind error listener"
    );

    // Fallback when </head> is omitted before <body>
    const noCloseHead = "<!doctype html><html><head><title>Hi</title><body><p>Body</p></body></html>";
    const injectedNoClose = injectHeadCodeIntoHtml(
      noCloseHead,
      { style: "body { color: red; }" },
      { trackScriptExecution: false }
    );
    assert.equal(
      injectedNoClose,
      `<!doctype html><html><head><title>Hi</title><style ${HEAD_INJECTION_ATTR}="style">body { color: red; }</style><body><p>Body</p></body></html>`
    );

    // Fallback for bare HTML fragment without <head> or <body>
    const bare = "<div>Hello</div>";
    const injectedBare = injectHeadCodeIntoHtml(
      bare,
      { style: "div { color: blue; }" },
      { trackScriptExecution: false }
    );
    assert.equal(
      injectedBare,
      `<head><style ${HEAD_INJECTION_ATTR}="style">div { color: blue; }</style></head><div>Hello</div>`
    );

    // Empty injection returns original HTML unchanged
    assert.equal(buildHeadInjectionTags({}), "");
    assert.equal(injectHeadCodeIntoHtml(bare, { style: "  ", script: "" }), bare);
  });

  it("supports all five user-preference steps with showNotification validation, duration defaults, serialization, and shared notification CSS", () => {
    assert.deepEqual(PREFERENCE_ACTIONS, [
      "setColorScheme",
      "setReducedMotion",
      "setForcedColors",
      "setContrast",
      "setReducedTransparency",
    ]);
    assert.equal(PREFERENCE_NOTIFICATION_TITLE, "Applied user preference");
    assert.equal(PREFERENCE_NOTIFICATION_HUD_ID, "__record_pref_hud");
    assert.equal(isPreferenceAction("setColorScheme"), true);
    assert.equal(isPreferenceAction("setReducedMotion"), true);
    assert.equal(isPreferenceAction("setForcedColors"), true);
    assert.equal(isPreferenceAction("setContrast"), true);
    assert.equal(isPreferenceAction("setReducedTransparency"), true);
    assert.equal(isPreferenceAction("wait"), false);

    // Default steps and summaries
    assert.deepEqual(createDefaultStep("setColorScheme"), {
      action: "setColorScheme",
      value: "dark",
      duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
    });
    assert.deepEqual(createDefaultStep("setReducedMotion"), {
      action: "setReducedMotion",
      value: "reduce",
      duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
    });
    assert.deepEqual(createDefaultStep("setForcedColors"), {
      action: "setForcedColors",
      value: "active",
      duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
    });
    assert.deepEqual(createDefaultStep("setContrast"), {
      action: "setContrast",
      value: "more",
      duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
    });
    assert.deepEqual(createDefaultStep("setReducedTransparency"), {
      action: "setReducedTransparency",
      value: "reduce",
      duration: DEFAULT_PREFERENCE_STEP_DURATION_MS,
    });

    assert.equal(
      summarizeStep({ action: "setColorScheme", value: "light" }),
      "prefers-color-scheme: light"
    );
    assert.equal(
      summarizeStep({ action: "setReducedMotion", value: "reduce" }),
      "prefers-reduced-motion: reduce"
    );
    assert.equal(
      summarizeStep({ action: "setForcedColors", value: "active" }),
      "forced-colors: active"
    );
    assert.equal(
      summarizeStep({ action: "setContrast", value: "custom" }),
      "prefers-contrast: custom"
    );
    assert.equal(
      summarizeStep({ action: "setReducedTransparency", value: "no-preference" }),
      "prefers-reduced-transparency: no-preference"
    );
    assert.equal(
      formatPreferenceNotificationText("setContrast", "less"),
      "prefers-contrast: less"
    );
    assert.equal(normalizePreferenceValue("setForcedColors", "ACTIVE"), "active");
    assert.equal(normalizePreferenceValue("setForcedColors", "invalid"), null);
    assert.deepEqual(PREFERENCE_SPECS.setContrast.values, [
      "no-preference",
      "more",
      "less",
      "custom",
    ]);

    // Duration & notification timing defaults
    assert.equal(getPreferenceStepDurationMs({}), DEFAULT_PREFERENCE_DURATION_MS);
    assert.equal(
      getPreferenceStepDurationMs({ showNotification: true }),
      DEFAULT_PREFERENCE_NOTIFICATION_DURATION_MS
    );
    assert.equal(
      estimateStepDurationMs({ action: "setReducedMotion", value: "reduce", showNotification: true }),
      DEFAULT_PREFERENCE_NOTIFICATION_DURATION_MS
    );
    assert.equal(
      estimateStepDurationMs({ action: "setReducedMotion", value: "reduce", duration: 900 }),
      900
    );
    assert.deepEqual(computePreferenceNotificationTiming(1500), {
      visibleMs: 1300,
      exitMs: 200,
    });
    assert.deepEqual(computePreferenceNotificationTiming(400), {
      visibleMs: 300,
      exitMs: 100,
    });
    assert.deepEqual(computePreferenceNotificationTiming(0), {
      visibleMs: 0,
      exitMs: 0,
    });

    // Validation & portable serialization
    const validCfg = {
      url: "https://example.com/",
      steps: [
        { action: "setColorScheme", value: "dark", showNotification: true },
        { action: "setReducedMotion", value: "reduce", showNotification: false },
        { action: "setForcedColors", value: "active", showNotification: true, duration: 1800 },
        { action: "setContrast", value: "less", showNotification: true },
        { action: "setReducedTransparency", value: "reduce", showNotification: true },
      ],
    };
    const validRes = validateRecordingConfig(validCfg);
    assert.equal(validRes.valid, true);
    assert.deepEqual(validRes.warnings, []);

    const portable = buildPortableRecordingObject(validCfg);
    assert.equal(portable.steps[0].showNotification, true);
    assert.equal("showNotification" in portable.steps[1], false, "showNotification:false must be omitted");
    assert.equal(portable.steps[2].showNotification, true);

    const imported = parseImportedRecordingJson(JSON.stringify(validCfg));
    assert.equal(imported.config.steps[0].showNotification, true);
    assert.equal("showNotification" in imported.config.steps[1], false);

    // Invalid values and non-boolean showNotification rejected
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setColorScheme", value: "sepia" }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setReducedMotion", value: "slow" }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setForcedColors", value: "on" }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setContrast", value: "high" }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setReducedTransparency", value: "opaque" }],
      }).valid,
      false
    );
    assert.equal(
      validateRecordingConfig({
        url: "https://example.com/",
        steps: [{ action: "setForcedColors", value: "active", showNotification: "yes" }],
      }).valid,
      false
    );

    // Notification CSS output
    const css = buildPreferenceNotificationCss("#__record_pref_hud", {
      position: "fixed",
      important: true,
      respectReducedMotion: true,
    });
    assert.match(css, /background:\s*rgb\(0 0 0 \/ 0\.78\)\s*!important/);
    assert.match(css, /color:\s*#ffffff\s*!important/);
    assert.match(css, /border-radius:\s*14px\s*!important/);
    assert.match(css, /forced-color-adjust:\s*none\s*!important/);
    assert.ok(css.includes(`[${PREFERENCE_NOTIFICATION_TITLE_ATTR}]`));
    assert.ok(css.includes(`[${PREFERENCE_NOTIFICATION_VALUE_ATTR}]`));
    assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"));
  });

  it("validates, normalizes, and serializes top-level default recording user preferences", () => {
    const defaults = getInitialEmulatedPreferences({});
    assert.deepEqual(defaults, DEFAULT_EMULATED_PREFERENCES);
    assert.equal(hasNonDefaultEmulatedPreferences(defaults), false);
    assert.deepEqual(emulatedPreferencesToMediaFeatures(defaults), {
      "prefers-color-scheme": "light",
      "prefers-reduced-motion": "no-preference",
      "forced-colors": "none",
      "prefers-contrast": "no-preference",
      "prefers-reduced-transparency": "no-preference",
    });

    const updated = applyPreferenceActionToState(defaults, "setForcedColors", "active");
    assert.equal(updated.forcedColors, "active");
    assert.equal(hasNonDefaultEmulatedPreferences(updated), true);
    assert.equal(areEmulatedPreferencesEqual(defaults, updated), false);

    assert.deepEqual(
      normalizeEmulatedPreferences({
        colorScheme: "DARK",
        reducedMotion: "invalid",
        forcedColors: "active",
        contrast: "more",
        reducedTransparency: "reduce",
      }),
      {
        colorScheme: "dark",
        reducedMotion: "no-preference",
        forcedColors: "active",
        contrast: "more",
        reducedTransparency: "reduce",
      }
    );

    const cfgWithAll = {
      url: "https://example.com/",
      colorScheme: "dark",
      reducedMotion: "reduce",
      forcedColors: "active",
      contrast: "more",
      reducedTransparency: "reduce",
      steps: [{ action: "wait", duration: 200 }],
    };
    const valid = validateRecordingConfig(cfgWithAll);
    assert.equal(valid.valid, true);
    assert.deepEqual(valid.warnings, []);

    const portableAll = buildPortableRecordingObject(cfgWithAll);
    assert.equal(portableAll.colorScheme, "dark");
    assert.equal(portableAll.reducedMotion, "reduce");
    assert.equal(portableAll.forcedColors, "active");
    assert.equal(portableAll.contrast, "more");
    assert.equal(portableAll.reducedTransparency, "reduce");

    // Default values are omitted from portable JSON export
    const portableDefaults = buildPortableRecordingObject({
      url: "https://example.com/",
      colorScheme: "light",
      reducedMotion: "no-preference",
      forcedColors: "none",
      contrast: "no-preference",
      reducedTransparency: "no-preference",
      steps: [{ action: "wait", duration: 200 }],
    });
    assert.equal("colorScheme" in portableDefaults, false);
    assert.equal("reducedMotion" in portableDefaults, false);
    assert.equal("forcedColors" in portableDefaults, false);
    assert.equal("contrast" in portableDefaults, false);
    assert.equal("reducedTransparency" in portableDefaults, false);

    // Import normalizes casing on top-level preference fields
    const imported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://example.com/",
        colorScheme: "DARK",
        forcedColors: "ACTIVE",
        contrast: "LESS",
        reducedTransparency: "REDUCE",
        steps: [{ action: "wait", duration: 100 }],
      })
    );
    assert.equal(imported.config.colorScheme, "dark");
    assert.equal(imported.config.forcedColors, "active");
    assert.equal(imported.config.contrast, "less");
    assert.equal(imported.config.reducedTransparency, "reduce");

    // Invalid top-level preference values are rejected
    for (const [key, badVal] of [
      ["colorScheme", "sepia"],
      ["reducedMotion", "slow"],
      ["forcedColors", "yes"],
      ["contrast", "high"],
      ["reducedTransparency", "opaque"],
    ]) {
      const res = validateRecordingConfig({
        url: "https://example.com/",
        [key]: badVal,
        steps: [{ action: "wait", duration: 100 }],
      });
      assert.equal(res.valid, false, `Expected ${key}=${badVal} to fail validation`);
      assert.match(res.errors[0], new RegExp(`"${key}" has invalid value`));
    }
  });

  it("defaults moveDuration to 300ms and validates/serializes moveDuration & easing on Keyboard & Forms steps", () => {
    // Default moveDuration of 300ms in duration estimates
    assert.equal(
      estimateStepDurationMs({ action: "focus", selector: "#btn", duration: 200 }),
      300 + 200
    );
    assert.equal(
      estimateStepDurationMs({ action: "focus", selector: "#btn", moveTo: false, duration: 200 }),
      200
    );
    assert.equal(
      estimateStepDurationMs({ action: "type", selector: "#input", text: "Hi", charDelay: 50, duration: 200 }),
      300 + 260 + 100 + 200
    );
    assert.equal(
      estimateStepDurationMs({ action: "changeInput", selector: "#slider", value: 50, duration: 900 }),
      300 + 120 + 900
    );
    assert.equal(
      estimateStepDurationMs({ action: "select", selector: "#preset", index: 1, duration: 350 }),
      300 + 280 + 350
    );

    // Custom moveDuration overrides the 300ms default
    assert.equal(
      estimateStepDurationMs({ action: "focus", selector: "#btn", moveDuration: 450, duration: 200 }),
      450 + 200
    );
    assert.equal(
      estimateStepDurationMs({ action: "type", selector: "#input", text: "Hi", charDelay: 50, moveDuration: 0, duration: 200 }),
      0 + 260 + 100 + 200
    );
    assert.equal(
      estimateStepDurationMs({ action: "select", selector: "#preset", index: 1, moveDuration: 500, duration: 350 }),
      500 + 280 + 350
    );

    // Validation & portable serialization preserve moveDuration and easing
    const cfg = {
      url: "https://example.com/",
      steps: [
        { action: "type", selector: "#name", text: "Ada", moveDuration: 420, easing: "easeOutCubic" },
        { action: "changeInput", selector: "#slider", value: 80, moveDuration: 350, easing: "linear" },
        { action: "select", selector: "#country", value: "be", moveDuration: 400, easing: "easeInOutQuad" },
        { action: "focus", selector: "#submit", moveTo: true, moveDuration: 250, easing: "easeOutQuad" },
      ],
    };
    const res = validateRecordingConfig(cfg);
    assert.equal(res.valid, true);
    assert.deepEqual(res.warnings, []);

    const portable = buildPortableRecordingObject(cfg);
    assert.equal(portable.steps[0].moveDuration, 420);
    assert.equal(portable.steps[0].easing, "easeOutCubic");
    assert.equal(portable.steps[1].moveDuration, 350);
    assert.equal(portable.steps[1].easing, "linear");
    assert.equal(portable.steps[2].moveDuration, 400);
    assert.equal(portable.steps[2].easing, "easeInOutQuad");
    assert.equal(portable.steps[3].moveDuration, 250);
    assert.equal(portable.steps[3].easing, "easeOutQuad");

    // Invalid easing is rejected on Keyboard & Forms steps
    const badEasing = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "select", selector: "#country", value: "be", easing: "bounce" }],
    });
    assert.equal(badEasing.valid, false);
    assert.match(badEasing.errors[0], /unknown easing/i);
  });

  it("resolves, validates, normalizes, and serializes smooth/instant/disabled scrollIntoView options", () => {
    assert.equal(isValidScrollIntoViewOption("smooth"), true);
    assert.equal(isValidScrollIntoViewOption("instant"), true);
    assert.equal(isValidScrollIntoViewOption(true), true);
    assert.equal(isValidScrollIntoViewOption(false), true);
    assert.equal(isValidScrollIntoViewOption("auto"), false);
    assert.equal(isValidScrollIntoViewOption(123), false);

    // Default is "smooth"
    assert.equal(resolveScrollIntoViewMode(undefined, undefined), "smooth");
    assert.equal(resolveScrollIntoViewMode(true, undefined), "smooth");
    assert.equal(resolveScrollIntoViewMode("smooth", undefined), "smooth");
    assert.equal(resolveScrollIntoViewMode(undefined, "instant"), "instant");
    assert.equal(resolveScrollIntoViewMode(undefined, false), false);
    // Step overrides config default
    assert.equal(resolveScrollIntoViewMode("smooth", "instant"), "smooth");
    assert.equal(resolveScrollIntoViewMode(true, false), "smooth");
    assert.equal(resolveScrollIntoViewMode("instant", "smooth"), "instant");
    assert.equal(resolveScrollIntoViewMode(false, "smooth"), false);

    // Distance-scaled smooth duration
    assert.equal(computeSmoothScrollIntoViewDurationMs(0), 0);
    assert.equal(computeSmoothScrollIntoViewDurationMs(1), 0);
    assert.equal(computeSmoothScrollIntoViewDurationMs(50), 300);
    assert.ok(computeSmoothScrollIntoViewDurationMs(400) > 300 && computeSmoothScrollIntoViewDurationMs(400) < 650);
    assert.equal(computeSmoothScrollIntoViewDurationMs(2000), 650);

    // Validation accepts valid values and rejects invalid ones
    const validCfg = {
      url: "https://example.com/",
      scrollIntoView: "instant",
      steps: [
        { action: "click", selector: "#a", scrollIntoView: "smooth" },
        { action: "changeInput", selector: "#b", value: 0.5, scrollIntoView: false },
        { action: "click", selector: "#c", scrollIntoView: true },
      ],
    };
    const validRes = validateRecordingConfig(validCfg);
    assert.equal(validRes.valid, true);

    const portable = buildPortableRecordingObject(validCfg);
    assert.equal(portable.scrollIntoView, "instant");
    assert.equal(portable.steps[0].scrollIntoView, "smooth");
    assert.equal(portable.steps[1].scrollIntoView, false);

    // Default top-level "smooth" / true is omitted in portable output and normalized on import
    const smoothPortable = buildPortableRecordingObject({
      url: "https://example.com/",
      scrollIntoView: "smooth",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal("scrollIntoView" in smoothPortable, false);

    const imported = parseImportedRecordingJson(
      JSON.stringify({
        url: "https://example.com/",
        scrollIntoView: true,
        steps: [{ action: "click", selector: "#a", scrollIntoView: "instant" }],
      })
    );
    assert.equal("scrollIntoView" in imported.config, false);
    assert.equal(imported.config.steps[0].scrollIntoView, "instant");

    const badTop = validateRecordingConfig({
      url: "https://example.com/",
      scrollIntoView: "auto",
      steps: [{ action: "wait", duration: 100 }],
    });
    assert.equal(badTop.valid, false);
    assert.match(badTop.errors[0], /scrollIntoView/i);

    const badStep = validateRecordingConfig({
      url: "https://example.com/",
      steps: [{ action: "click", selector: "#a", scrollIntoView: "fast" }],
    });
    assert.equal(badStep.valid, false);
    assert.match(badStep.errors[0], /scrollIntoView/i);
  });
});
