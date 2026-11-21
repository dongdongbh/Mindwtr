#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const sourcePath = path.join(
  repoRoot,
  'apps/mobile/ios-app-intents/MindwtrSiriCaptureIntents.swift'
);
const source = fs.readFileSync(sourcePath, 'utf8');

const reminderSource = fs.readFileSync(path.join(path.dirname(sourcePath), 'MindwtrReminderIntents.swift'), 'utf8');
const schemaDeclarations = reminderSource.match(/@App(?:Intent|Entity|Enum)\(schema:/g) || [];
const availableSchemas = reminderSource.match(/@available\(iOS 27\.0, \*\)\s*\n@App(?:Intent|Entity|Enum)\(schema:/g) || [];
if (!reminderSource.startsWith('#if compiler(>=6.4) && (canImport(MindwtrIosSiriActions) || MINDWTR_NATIVE_APP_INTENTS)\n')
    || !reminderSource.trimEnd().endsWith('#endif')
    || schemaDeclarations.length === 0
    || schemaDeclarations.length !== availableSchemas.length) {
  console.error('The Reminders schemas require Swift 6.4, the Siri actions module, and iOS 27 availability.');
  process.exit(1);
}


const widgetsDir = path.join(repoRoot, 'apps/mobile/widgets-ios');
const widgetSources = fs
  .readdirSync(widgetsDir)
  .filter((name) => name.endsWith('.swift'))
  .map((name) => ({
    label: `widgets-ios/${name}`,
    text: fs.readFileSync(path.join(widgetsDir, name), 'utf8'),
  }));

const nativeSources = [
  'apps/ios-native/App/NativeCaptureIntents.swift',
].map((name) => ({ label: name, text: fs.readFileSync(path.join(repoRoot, name), 'utf8') }));

const supportedModesMatches = source.match(/static\s+var\s+supportedModes\s*:\s*IntentModes/g) || [];
if (supportedModesMatches.length === 0) {
  console.error('Expected at least one AppIntent supportedModes declaration.');
  process.exit(1);
}

for (const { label, text } of [{ label: 'ios-app-intents/MindwtrSiriCaptureIntents.swift', text: source }, ...widgetSources, ...nativeSources]) {
  const declared = text.match(/static\s+var\s+supportedModes\s*:\s*IntentModes/g) || [];
  const guarded = text.match(
    /#if compiler\(>=6\.0\)\s*\n\s*@available\(iOS 26\.0, \*\)\s*\n\s*static\s+var\s+supportedModes\s*:\s*IntentModes\s*\{/g
  ) || [];
  if (guarded.length !== declared.length) {
    console.error(
      `Every AppIntent supportedModes declaration in ${label} must be guarded; found ${guarded.length} guarded of ${declared.length}.`
    );
    console.error('IntentModes is iOS 26-only and the release archive targets older iOS versions.');
    process.exit(1);
  }
}

const appShortcutPhrases = source.match(/phrases:\s*\[[\s\S]*?\]/g) || [];
const nativeShortcutPhrases = nativeSources.flatMap(({ text }) => text.match(/phrases:\s*\[[\s\S]*?\]/g) || []);
if (appShortcutPhrases.length === 0) {
  console.error('Expected Mindwtr AppShortcut phrases.');
  process.exit(1);
}

const parameterWrappedValueDefaults = [source, ...nativeSources.map(({ text }) => text)].join('\n').match(
  /@Parameter\([^)]*\)\s*\n\s*var\s+\w+\s*:[^\n=]+=[^\n]+/g
) || [];
if (parameterWrappedValueDefaults.length > 0) {
  console.error(
    'AppIntent @Parameter defaults must use the default: argument instead of a wrapped property assignment.'
  );
  console.error(
    'Xcode 26 AppIntents rejects wrappedValue defaults for these parameters:'
  );
  console.error(parameterWrappedValueDefaults.join('\n---\n'));
  process.exit(1);
}

const stringParameterInterpolation = /\\\(\\\.\$(task|note|tags|project)\)/;
if ([...appShortcutPhrases, ...nativeShortcutPhrases].some((phraseBlock) => stringParameterInterpolation.test(phraseBlock))) {
  console.error(
    'Mindwtr AppShortcut phrases must not interpolate String parameters.'
  );
  console.error(
    'The iOS 26 AppIntents metadata processor only accepts AppEntity/AppEnum values in shortcut phrases.'
  );
  process.exit(1);
}

console.log('iOS App Intents availability guard is valid.');
